import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { and, asc, eq, gte, inArray, or, sql } from "drizzle-orm";
import { db } from "./db";
import { aiCredentials, listenerStats, settings, stations, users } from "./schema";
import { crewStationIds } from "./crew";
import { getSettings, setSetting } from "./settings";
import { PANEL_LICENSE_PRO_MESSAGES, panelLicenseState } from "./panel-license";
import { getNowPlaying } from "./nowplaying";
import { recentTracks, topTracks } from "./history";
import { stationShows } from "./schedule";
import { stationAccess } from "./stations";
import type { SessionUser } from "./auth";
import type { StationRow } from "./types";
import {
  mergeSameRoleTurns,
  normalizeGeminiModel,
  parseActionProposal,
  parseAiResponse,
  parseLookup,
  startsLookup,
  streamError,
  streamTextDelta,
  stripDirectives,
  type ChatTurn,
} from "./ai-response";
import { executeLookup, LOOKUP_GUIDE } from "./ai-tools";
import { aiActionLabel, isAiActionName, type AiActionName } from "./ai-actions";
import { readSse } from "./ai-stream";
import {
  aiKeyHint,
  aiProvider,
  aiProviderLabel,
  isAiProvider,
  parseAiProviders,
  type AiCredentialView,
  type AiProvider,
  type AiProviderId,
} from "./ai-shared";

/**
 * The server half of the AI section (`src/lib/ai-shared.ts` is the half the
 * browser may see).
 *
 * What it owns:
 *
 *   * **The customer's key, encrypted.** A key is written with AES-256-GCM under
 *     a panel secret (AI_KEY_SECRET, or a random value made on first use and
 *     kept in settings). It is never sent back to a browser and never logged;
 *     the page sees the last four characters.
 *   * **The six providers.** One small adapter each — Anthropic Messages,
 *     OpenAI Chat Completions, Google Generative Language and three
 *     OpenAI-compatible endpoints (xAI, Groq and OpenRouter). The panel calls
 *     the provider directly, so the customer pays for their own tokens. Groq
 *     and OpenRouter have free plans, so a customer can start without a bill.
 *   * **The context.** A compact snapshot of the stations the account can read:
 *     status, what is on air, listeners, this week's top tracks and the shows.
 *     It is built on the server from the same tables the dashboard reads, so the
 *     assistant cannot see a station the account cannot.
 *
 * The assistant is read-only by design, with one exception: it may propose an
 * AutoDJ start, stop or restart. The page shows a Confirm button and the action
 * module re-checks access before it runs. Every other change stays in the panel.
 */

const KEY_FORMAT = "v1";

export class AiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type AdminAiCredentialView = AiCredentialView & {
  id: string;
  userId: string;
  ownerName: string;
  ownerEmail: string;
};

export type AiSettings = { enabled: boolean; providers: AiProviderId[] };

export async function getAiSettings(): Promise<AiSettings> {
  const values = await getSettings(["ai_enabled", "ai_providers"]);
  return {
    enabled: (values.ai_enabled ?? "1") !== "0",
    providers: parseAiProviders(values.ai_providers ?? ""),
  };
}

export async function saveAiSettings(input: { enabled?: boolean; providers?: unknown }): Promise<void> {
  if (typeof input.enabled === "boolean") {
    await setSetting("ai_enabled", input.enabled ? "1" : "0");
  }
  if (input.providers !== undefined) {
    await setSetting("ai_providers", parseAiProviders(input.providers).join(","));
  }
}

/* ------------------------------------------------------------------ crypto */

/**
 * The panel secret. AI_KEY_SECRET in the environment wins, so a host that keeps
 * its secrets outside the database keeps this one there too. Otherwise the value
 * is created once and stored; `onConflictDoNothing` makes two first requests
 * agree on one secret instead of each writing its own.
 */
async function panelSecret(): Promise<string> {
  const env = (process.env.AI_KEY_SECRET || "").trim();
  if (env) return env;
  await db()
    .insert(settings)
    .values({ key: "ai_secret", value: randomBytes(32).toString("hex") })
    .onConflictDoNothing();
  const rows = await db().select({ value: settings.value }).from(settings).where(eq(settings.key, "ai_secret")).limit(1);
  const stored = rows[0]?.value ?? "";
  if (!stored) throw new AiError(500, "The panel's AI secret could not be read. Set AI_KEY_SECRET on the server.");
  return stored;
}

function secretKey(secret: string): Buffer {
  return createHash("sha256").update(`letsstreamit-ai:${secret}`).digest();
}

async function encryptKey(plain: string): Promise<string> {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secretKey(await panelSecret()), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [KEY_FORMAT, iv.toString("base64url"), tag.toString("base64url"), body.toString("base64url")].join(":");
}

/** Null means “the secret changed or the row is damaged — ask for the key again”. */
async function decryptKey(stored: string): Promise<string | null> {
  try {
    const [version, iv, tag, body] = String(stored).split(":");
    if (version !== KEY_FORMAT || !iv || !tag || !body) return null;
    const decipher = createDecipheriv("aes-256-gcm", secretKey(await panelSecret()), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------- credentials */

type CredentialRow = typeof aiCredentials.$inferSelect;

function view(row: CredentialRow): AiCredentialView {
  const provider = isAiProvider(row.provider) ? row.provider : "openai";
  return {
    provider,
    providerLabel: aiProviderLabel(provider),
    model: row.model,
    keyHint: row.keyHint,
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function credentialRow(userId: string): Promise<CredentialRow | null> {
  const rows = await db().select().from(aiCredentials).where(eq(aiCredentials.userId, userId)).limit(1);
  return rows[0] ?? null;
}

export async function getAiCredential(userId: string): Promise<AiCredentialView | null> {
  const row = await credentialRow(userId);
  return row ? view(row) : null;
}

/**
 * Save a key, or update the model.
 *
 * A key is provider-specific: switching provider without pasting the new key is
 * refused rather than keeping a credential that will be rejected by the new
 * endpoint. Same provider with an empty key field means “keep the key, change
 * the model” — which is what the page's edit form does.
 */
export async function saveAiCredential(input: {
  userId: string;
  provider: string;
  apiKey?: string;
  model?: string;
}): Promise<AiCredentialView> {
  if (!isAiProvider(input.provider)) throw new AiError(400, "Choose a provider from the list.");
  const provider = aiProvider(input.provider);
  if (!provider) throw new AiError(400, "Choose a provider from the list.");

  const apiKey = String(input.apiKey ?? "").trim();
  const model = String(input.model ?? "").trim().slice(0, 100);
  if (apiKey.length > 500) throw new AiError(400, "That key is too long to be an API key.");

  const existing = await credentialRow(input.userId);
  if (!apiKey) {
    if (!existing) throw new AiError(400, "Paste the provider's API key.");
    if (existing.provider !== provider.id) {
      throw new AiError(400, `Paste a ${provider.label} key too — a key only works with the provider that issued it.`);
    }
    const updated = await db()
      .update(aiCredentials)
      .set({ model, updatedAt: new Date() })
      .where(eq(aiCredentials.id, existing.id))
      .returning();
    if (!updated[0]) throw new AiError(409, "The key was removed while saving. Save it again.");
    return view(updated[0]);
  }

  if (apiKey.length < 20) throw new AiError(400, "That does not look like an API key — paste the whole value.");
  if (/\s/.test(apiKey)) throw new AiError(400, "The key contains spaces. Copy it again from the provider's page.");

  const keyCipher = await encryptKey(apiKey);
  const rows = await db()
    .insert(aiCredentials)
    .values({
      userId: input.userId,
      provider: provider.id,
      model,
      keyCipher,
      keyHint: aiKeyHint(apiKey),
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: aiCredentials.userId,
      set: { provider: provider.id, model, keyCipher, keyHint: aiKeyHint(apiKey), updatedAt: new Date() },
    })
    .returning();
  if (!rows[0]) throw new AiError(500, "The key could not be stored. Try again.");
  return view(rows[0]);
}

export async function deleteAiCredential(userId: string): Promise<boolean> {
  const rows = await db().delete(aiCredentials).where(eq(aiCredentials.userId, userId)).returning({ id: aiCredentials.id });
  return rows.length > 0;
}

/** Every key on the install, for Admin → AI. Never includes the key itself. */
export async function listAiCredentials(): Promise<AdminAiCredentialView[]> {
  const rows = await db()
    .select({
      credential: aiCredentials,
      name: users.name,
      email: users.email,
    })
    .from(aiCredentials)
    .innerJoin(users, eq(users.id, aiCredentials.userId))
    .orderBy(asc(aiCredentials.updatedAt));
  return rows.map((r) => ({
    ...view(r.credential),
    id: r.credential.id,
    userId: r.credential.userId,
    ownerName: r.name || r.email,
    ownerEmail: r.email,
  }));
}

export async function adminDeleteAiCredential(id: string): Promise<boolean> {
  const rows = await db().delete(aiCredentials).where(eq(aiCredentials.id, id)).returning({ id: aiCredentials.id });
  return rows.length > 0;
}

/* ------------------------------------------------------------------ context */

type AccessibleStation = {
  id: string;
  name: string;
  slug: string | null;
  status: string;
  engine: string;
  kind: string;
  timezone: string;
  lastError: string | null;
};

async function accessibleStations(userId: string, role: string): Promise<AccessibleStation[]> {
  if (role === "admin") {
    return await db()
      .select({
        id: stations.id,
        name: stations.name,
        slug: stations.slug,
        status: stations.status,
        engine: stations.engine,
        kind: stations.kind,
        timezone: stations.timezone,
        lastError: stations.lastError,
      })
      .from(stations)
      .orderBy(asc(stations.createdAt));
  }
  const crew = await crewStationIds(userId);
  return await db()
    .select({
      id: stations.id,
      name: stations.name,
      slug: stations.slug,
      status: stations.status,
      engine: stations.engine,
      kind: stations.kind,
      timezone: stations.timezone,
      lastError: stations.lastError,
    })
    .from(stations)
    .where(crew.length > 0 ? or(eq(stations.userId, userId), inArray(stations.id, crew)) : eq(stations.userId, userId))
    .orderBy(asc(stations.createdAt));
}

function showLine(s: { title: string; dayOfWeek: number; startMinute: number; endMinute: number; djName: string | null }): string {
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return `${days[s.dayOfWeek] ?? "?"} ${clock(s.startMinute)}–${clock(s.endMinute)} ${s.title}${s.djName ? ` (${s.djName})` : ""}`;
}

/**
 * The data the model is allowed to see. Compact on purpose: a long document
 * costs tokens and makes the answer worse, not better.
 */
export async function buildAiContext(input: {
  userId: string;
  role: string;
  stationId?: string | null;
}): Promise<string> {
  const all = await accessibleStations(input.userId, input.role);
  const chosen = input.stationId ? all.filter((s) => s.id === input.stationId) : all;
  if (input.stationId && chosen.length === 0) {
    throw new AiError(404, "That station is not on this account.");
  }
  if (chosen.length === 0) return "This account has no stations yet.";

  // One grouped query for the week's listeners, so the assistant can answer
  // “how busy were we?” without eight extra round trips.
  const ids = chosen.slice(0, 8).map((s) => s.id);
  const weekAgo = new Date(Date.now() - 7 * 86_400_000);
  const weekly = ids.length
    ? await db()
        .select({
          stationId: listenerStats.stationId,
          average: sql<number>`round(avg(${listenerStats.listeners}))::int`,
          peak: sql<number>`max(${listenerStats.listeners})::int`,
        })
        .from(listenerStats)
        .where(and(inArray(listenerStats.stationId, ids), gte(listenerStats.ts, weekAgo)))
        .groupBy(listenerStats.stationId)
    : [];
  const weeklyBy = new Map(weekly.map((row) => [row.stationId, row]));

  const lines: string[] = [];
  lines.push(`Panel date: ${new Date().toISOString().slice(0, 10)}.`);
  lines.push(`Stations this account can read: ${all.length}.`);
  if (!input.stationId && all.length > chosen.length) {
    lines.push(`The first ${chosen.length} are described below.`);
  }

  for (const st of chosen.slice(0, 8)) {
    const [np, top, shows, recent] = await Promise.all([
      getNowPlaying(st as unknown as StationRow).catch(() => null),
      topTracks(st.id, 30, 5).catch(() => []),
      stationShows(st.id).catch(() => []),
      input.stationId ? recentTracks(st.id, 10).catch(() => []) : Promise.resolve([]),
    ]);
    const week = weeklyBy.get(st.id);
    lines.push("");
    // The timezone is part of the schedule's meaning: “Mon 09:00” means 09:00
    // where the station is, not where the reader is.
    lines.push(`Station: ${st.name} (id ${st.id}, ${st.kind}, ${st.engine}, schedule timezone ${st.timezone || "UTC"})`);
    lines.push(`Status: ${st.status}; listeners: ${np?.listeners ?? "unknown"}; source connected: ${np?.sourceConnected ?? "unknown"}.`);
    if (week) lines.push(`Listeners, last 7 days: average ${week.average ?? 0}, peak ${week.peak ?? 0}.`);
    if (np?.title) lines.push(`On air: ${np.artist ? `${np.artist} — ` : ""}${np.title}`);
    if (st.lastError) lines.push(`Last error: ${st.lastError.replace(/\s+/g, " ").slice(0, 200)}`);
    if (top.length > 0) lines.push(`Top tracks this month: ${top.map((t) => `${t.title} (${t.plays})`).join("; ")}`);
    if (shows.length > 0) lines.push(`Shows: ${shows.slice(0, 4).map(showLine).join("; ")}`);
    if (recent.length > 0) {
      lines.push(`Recently played: ${recent.map((r) => (r.artist ? `${r.artist} — ${r.title}` : r.title)).join("; ")}`);
    }
  }
  if (all.length > chosen.length) {
    lines.push("");
    // Ids are included so a look-up can fetch any of these even when the
    // summary stops at eight stations.
    lines.push(
      `Other stations not described: ${all
        .slice(chosen.length)
        .map((s) => `${s.name} (id ${s.id})`)
        .join(", ")}.`
    );
  }
  return lines.join("\n").slice(0, 12_000);
}

/* ---------------------------------------------------------------- providers */

const SYSTEM_PROMPT = [
  "You are the assistant inside LetsStreamIt Panel, a self-hosted radio and video streaming control panel.",
  "Answer from the station data in the user's message. If the data does not contain the answer, say so and name the panel screen where the user can find it.",
  "Never invent listener numbers, tracks or errors. Be brief: short paragraphs or a handful of bullets.",
  "You cannot change anything by yourself. You may propose one AutoDJ action, but a person must confirm it before it runs.",
].join(" ");

const ACTION_GUIDE = [
  "AutoDJ actions: a person may ask you to start, stop or restart the AutoDJ.",
  'Answer in one short sentence that it needs their confirmation, then append exactly: [[action]]{"action":"autodj_start","stationId":"<id>"}[[/action]]',
  'Use only "autodj_start", "autodj_stop" or "autodj_restart", and only a station id that appears in the panel data.',
  "Never say the action is done. If the person did not ask for one of these actions, do not include the block.",
].join("\n");

function systemPrompt(options: { lookups: boolean; actions: boolean }): string {
  return [
    SYSTEM_PROMPT,
    options.lookups ? LOOKUP_GUIDE : "",
    options.actions ? ACTION_GUIDE : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function cleanMessages(input: unknown): ChatTurn[] {
  if (!Array.isArray(input)) throw new AiError(400, "Send the conversation as a messages array.");
  const turns: ChatTurn[] = [];
  for (const item of input.slice(-14)) {
    const role = (item as { role?: unknown })?.role;
    const content = String((item as { content?: unknown })?.content ?? "").trim();
    if ((role !== "user" && role !== "assistant") || !content) continue;
    turns.push({ role, content: content.slice(0, 4000) });
  }
  const messages = mergeSameRoleTurns(turns);
  if (messages.length === 0) throw new AiError(400, "Type a question first.");
  if (messages[messages.length - 1].role !== "user") {
    throw new AiError(400, "The last message must be your question.");
  }
  return messages;
}

async function providerError(res: Response, providerLabel: string): Promise<AiError> {
  let detail = "";
  try {
    const text = await res.text();
    try {
      const json = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
      detail = typeof json.error === "string" ? json.error : json.error?.message || json.message || text;
    } catch {
      detail = text;
    }
  } catch {
    /* no body */
  }
  detail = detail.replace(/\s+/g, " ").trim().slice(0, 240);
  // Google answers a bad key with 400 INVALID_ARGUMENT, not 401, so the body
  // decides for a 400. Anthropic, OpenAI and xAI use 401.
  if (res.status === 401 || (res.status === 400 && /api key not valid|api_key_invalid|invalid api key|incorrect api key/i.test(detail))) {
    return new AiError(400, `${providerLabel} rejected the key. Check it, or paste a new one.`);
  }
  // A 403 is not always a bad key: Google says 403 when the API is not enabled
  // for the key's project, and Anthropic says 403 when the key lacks access to
  // the model. Keep the provider's own words, which say which one it is.
  if (res.status === 403) {
    return new AiError(
      400,
      `${providerLabel} refused the request. ${detail || "The key may be restricted, or the model may not be enabled for it."}`
    );
  }
  if (res.status === 429) {
    return new AiError(429, `${providerLabel} says the rate limit or credit is used up. ${detail}`);
  }
  if (res.status === 404) {
    return new AiError(400, `${providerLabel} does not know that model. Check the model name. ${detail}`);
  }
  return new AiError(502, `${providerLabel} answered ${res.status}. ${detail || "No detail was returned."}`);
}

/**
 * Turn a parsed success reply into either text or the sentence the customer
 * sees. A refusal and a blocked prompt are HTTP 200, so this is the only place
 * they can be caught before “the provider returned an empty answer” hides them.
 */
function answerText(providerLabel: string, reply: { text: string; finishReason: string; refusal: string }): string {
  if (reply.refusal) throw new AiError(400, `${providerLabel} did not answer: ${reply.refusal}`);
  if (!reply.text) {
    throw new AiError(
      502,
      `${providerLabel} returned no text${reply.finishReason ? ` (${reply.finishReason})` : ""}. Try asking again.`
    );
  }
  return reply.text;
}

/**
 * Send one request to the chosen provider and return the response when it is
 * 2xx. The body differs per provider but the error handling does not, so this
 * is the one place that sees a timeout, a network failure and an HTTP error.
 * The chat and the key test share it.
 */
async function sendProvider(
  provider: AiProvider,
  input: {
    key: string;
    model: string;
    system: string;
    messages: ChatTurn[];
    maxTokens: number;
    stream?: boolean;
  }
): Promise<Response> {
  const signal = AbortSignal.timeout(60_000);
  const chatUrl = provider.chatUrl ?? "";
  if (provider.id !== "anthropic" && provider.id !== "gemini" && !chatUrl) {
    throw new AiError(500, `No endpoint is set for ${provider.label}.`);
  }
  let res: Response;

  try {
    if (provider.id === "anthropic") {
      res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        signal,
        headers: {
          "content-type": "application/json",
          "x-api-key": input.key,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: input.model,
          max_tokens: input.maxTokens,
          system: input.system,
          messages: input.messages,
          stream: input.stream === true,
        }),
      });
    } else if (provider.id === "gemini") {
      res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(normalizeGeminiModel(input.model))}:${
          input.stream === true ? "streamGenerateContent?alt=sse" : "generateContent"
        }`,
        {
          method: "POST",
          signal,
          headers: { "content-type": "application/json", "x-goog-api-key": input.key },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: input.system }] },
            contents: input.messages.map((m) => ({
              role: m.role === "assistant" ? "model" : "user",
              parts: [{ text: m.content }],
            })),
            generationConfig: { maxOutputTokens: input.maxTokens },
          }),
        }
      );
    } else {
      // OpenAI, xAI, Groq and OpenRouter share the Chat Completions shape.
      res = await fetch(chatUrl, {
        method: "POST",
        signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${input.key}` },
        body: JSON.stringify({
          model: input.model,
          // OpenAI deprecated max_tokens and rejects it on reasoning models;
          // max_completion_tokens is the supported name. xAI still documents
          // max_tokens, so it keeps that one.
          ...(provider.id === "openai" ? { max_completion_tokens: input.maxTokens } : { max_tokens: input.maxTokens }),
          messages: [{ role: "system", content: input.system }, ...input.messages],
          stream: input.stream === true,
        }),
      });
    }
  } catch (err) {
    if ((err as Error).name === "TimeoutError" || (err as Error).name === "AbortError") {
      throw new AiError(504, `${provider.label} did not answer in time. Try again.`);
    }
    throw new AiError(502, `Could not reach ${provider.label}. Check the server's internet connection.`);
  }

  if (!res.ok) throw await providerError(res, provider.label);
  return res;
}

async function callProvider(input: {
  provider: AiProvider;
  key: string;
  model: string;
  system: string;
  messages: ChatTurn[];
}): Promise<string> {
  const { provider } = input;
  // Gemini gets a larger budget because thinking models spend part of it on
  // reasoning; the other three answer in a sentence or two.
  const maxTokens = provider.id === "gemini" ? 2048 : 1200;
  const res = await sendProvider(provider, {
    key: input.key,
    model: input.model,
    system: input.system,
    messages: input.messages,
    maxTokens,
  });
  return answerText(provider.label, parseAiResponse(provider.id, await res.json()));
}

/** The account's saved key, after the panel switch and the account checks. */
async function usableCredential(
  userId: string
): Promise<{ provider: AiProvider; model: string; key: string; credentialId: string }> {
  // AI is a Pro feature. The API routes check this before they reach here;
  // this also stops background callers (the digest intro) on a locked panel.
  // Saving or deleting a key does not call a provider, so it stays available.
  const licence = await panelLicenseState().catch(() => null);
  if (!licence?.active) {
    throw new AiError(402, "This panel's licence is not active. Activate it on the Licence page first.");
  }
  if (!licence.pro) {
    throw new AiError(402, PANEL_LICENSE_PRO_MESSAGES.ai);
  }
  const settings = await getAiSettings();
  if (!settings.enabled) throw new AiError(403, "The AI section is switched off by the panel administrator.");
  if (settings.providers.length === 0) throw new AiError(403, "No AI provider is allowed on this panel. Ask the administrator.");

  const row = await credentialRow(userId);
  if (!row) throw new AiError(400, "Add your own AI API key first.");
  if (!isAiProvider(row.provider)) throw new AiError(400, "The stored provider is not recognised. Add your key again.");
  if (!settings.providers.includes(row.provider)) {
    throw new AiError(403, `${aiProviderLabel(row.provider)} is switched off on this panel. Choose another provider, or ask the administrator.`);
  }

  const key = await decryptKey(row.keyCipher);
  if (!key) throw new AiError(400, "The stored key can no longer be read (the panel secret changed). Paste it again.");

  const provider = aiProvider(row.provider);
  if (!provider) throw new AiError(400, "The stored provider is not recognised. Add your key again.");
  return { provider, model: row.model.trim() || provider.model, key, credentialId: row.id };
}

/**
 * Check a saved key with one tiny request, so the owner can see that the
 * provider accepts it before asking a real question. Any 2xx counts: a small
 * budget can end before a thinking model writes text, and the key is still good.
 */
export async function testAiKey(userId: string): Promise<{ providerLabel: string; model: string; ms: number }> {
  const { provider, model, key } = await usableCredential(userId);
  const started = Date.now();
  await sendProvider(provider, {
    key,
    model,
    system: "You are a connection test. Reply with the single word OK.",
    messages: [{ role: "user", content: "OK?" }],
    maxTokens: 64,
  });
  return { providerLabel: provider.label, model, ms: Date.now() - started };
}

/* --------------------------------------------------------------------- chat */

export type ChatProposal = {
  action: AiActionName;
  stationId: string;
  stationName: string;
  label: string;
};

/** Everything both chat paths share: key, conversation shape and panel data. */
async function prepareChat(user: SessionUser, messages: unknown, stationId?: string | null) {
  const { provider, model, key, credentialId } = await usableCredential(user.id);
  const clean = cleanMessages(messages);
  const context = await buildAiContext({ userId: user.id, role: user.role, stationId });
  const turns: ChatTurn[] = [
    ...clean.slice(0, -1),
    {
      role: "user",
      content: `Panel data:\n${context}\n\nQuestion: ${clean[clean.length - 1].content}`,
    },
  ];
  return { provider, model, key, credentialId, turns };
}

function touchCredential(credentialId: string): void {
  void db()
    .update(aiCredentials)
    .set({ lastUsedAt: new Date() })
    .where(eq(aiCredentials.id, credentialId))
    .catch(() => {});
}

/**
 * One answer, with up to two read-only look-ups and at most one action
 * proposal. The reply never contains the protocol blocks.
 */
export async function chatWithAi(input: {
  user: SessionUser;
  messages: unknown;
  stationId?: string | null;
}): Promise<{
  reply: string;
  provider: AiProviderId;
  providerLabel: string;
  model: string;
  proposal: ChatProposal | null;
}> {
  const prepared = await prepareChat(input.user, input.messages, input.stationId);
  let turns = prepared.turns;
  let reply = "";
  let lookups = 0;

  for (;;) {
    reply = await callProvider({
      provider: prepared.provider,
      key: prepared.key,
      model: prepared.model,
      system: systemPrompt({ lookups: true, actions: true }),
      messages: turns,
    });
    const lookup = parseLookup(reply);
    if (!lookup) break;
    lookups += 1;
    if (lookups > 2) {
      throw new AiError(502, "The assistant asked for too much data. Ask a simpler question.");
    }
    const result = await executeLookup(input.user.id, input.user.role, lookup);
    turns = [
      ...turns,
      { role: "assistant", content: reply },
      {
        role: "user",
        content: `Look-up result:\n${result}\n\nNow answer the original question with this data. Reply with the answer only.`,
      },
    ];
  }

  // A reply that starts a look-up block but never closes it is truncated, not
  // an answer; showing the raw marker would be worse than asking again.
  if (startsLookup(reply)) {
    throw new AiError(502, "The assistant sent an incomplete data request. Ask the question again.");
  }

  let proposal: ChatProposal | null = null;
  const wanted = parseActionProposal(reply);
  if (wanted && isAiActionName(wanted.action)) {
    const access = await stationAccess(input.user, wanted.stationId);
    if (access) {
      proposal = {
        action: wanted.action,
        stationId: access.st.id,
        stationName: access.st.name,
        label: aiActionLabel(wanted.action),
      };
    }
  }

  const text = stripDirectives(reply);
  if (!text) throw new AiError(502, "The assistant returned no text. Try again.");
  touchCredential(prepared.credentialId);
  return {
    reply: text,
    provider: prepared.provider.id,
    providerLabel: prepared.provider.label,
    model: prepared.model,
    proposal,
  };
}

/**
 * The same conversation, streamed as Server-Sent Events.
 *
 * Streaming runs without look-ups or action proposals: both are markers inside
 * the text, and the reader would see them before the server could act. The page
 * says so on the switch. Provider errors before the stream starts still return a
 * normal JSON error, so a bad key reads the same in both modes.
 */
export async function openChatStream(input: {
  user: SessionUser;
  messages: unknown;
  stationId?: string | null;
}): Promise<{ body: ReadableStream<Uint8Array>; providerLabel: string; model: string }> {
  const prepared = await prepareChat(input.user, input.messages, input.stationId);
  const res = await sendProvider(prepared.provider, {
    key: prepared.key,
    model: prepared.model,
    system: systemPrompt({ lookups: false, actions: false }),
    messages: prepared.turns,
    maxTokens: prepared.provider.id === "gemini" ? 2048 : 1200,
    stream: true,
  });
  const upstream = res.body;
  if (!upstream) throw new AiError(502, `${prepared.provider.label} did not send a stream.`);

  const encoder = new TextEncoder();
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (cancelled) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          cancelled = true;
        }
      };
      send("meta", { providerLabel: prepared.provider.label, model: prepared.model });

      let full = "";
      try {
        await readSse(upstream, (payload) => {
          const error = streamError(payload);
          if (error) throw new AiError(502, `${prepared.provider.label} stopped the answer: ${error}`);
          const delta = streamTextDelta(prepared.provider.id, payload);
          if (delta) {
            full += delta;
            send("delta", { text: delta });
          }
        });
        if (!full.trim()) throw new AiError(502, `${prepared.provider.label} returned no text. Try again.`);
        send("done", { reply: full });
        touchCredential(prepared.credentialId);
      } catch (err) {
        send("error", {
          error: err instanceof AiError ? err.message : `The answer stopped early: ${(err as Error).message}`,
        });
      } finally {
        cancelled = true;
        try {
          controller.close();
        } catch {
          /* the reader is gone */
        }
      }
    },
    cancel() {
      cancelled = true;
    },
  });

  return { body, providerLabel: prepared.provider.label, model: prepared.model };
}

/**
 * One short answer for a feature outside the chat (the digest, the station
 * tools, a request review). Throws AiError, so a route can show why.
 */
export async function completeWithUserKey(
  userId: string,
  input: { system: string; prompt: string }
): Promise<string> {
  const { provider, model, key } = await usableCredential(userId);
  return callProvider({
    provider,
    key,
    model,
    system: input.system,
    messages: [{ role: "user", content: input.prompt }],
  });
}

/** The same, for a background send: any problem means "no AI text", not a failed email. */
export async function completeForOwner(
  userId: string,
  input: { system: string; prompt: string }
): Promise<string | null> {
  try {
    return await completeWithUserKey(userId, input);
  } catch {
    return null;
  }
}
