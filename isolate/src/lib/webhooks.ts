/**
 * Station webhooks.
 *
 * Every station can POST its events to any URL: Discord and Telegram get their
 * own message shape, everything else receives the full JSON event (optionally
 * HMAC-signed with `X-Lsi-Signature`). Deliveries are retried once and every
 * attempt is written to `webhook_deliveries`, so the Integrations tab can show
 * exactly what left the server and what the receiver answered.
 *
 * Firing happens from the scheduler loop, so the whole path is bounded: one
 * attempt gets 5s, hooks run in parallel, and nothing here ever throws into the
 * caller.
 */
import { createHmac } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "./db";
import { assertPublicHttpUrl, isBlockedHost, parseHttpUrl } from "./net-guard";
import { webhookDeliveries, webhooks } from "./schema";
import type { StationRow } from "./types";
import { WEBHOOK_EVENTS, type DeliveryEvent, type DeliveryView, type WebhookEvent, type WebhookView } from "./webhook-shared";

// Re-exported so server callers (routes, pages) have one import for webhooks.
export { WEBHOOK_EVENTS };
export type { DeliveryEvent, DeliveryView, WebhookEvent, WebhookView };

export type WebhookRow = typeof webhooks.$inferSelect;

/** Delivery outcomes are capped so one hostile endpoint cannot fill the log. */
const ATTEMPTS = 2; // one try + one retry
const TIMEOUT_MS = 5000;
const BACKOFF_MS = 400;
const MAX_RESPONSE_CHARS = 300;
const MAX_HOOKS = 20;
const MAX_DELIVERIES = 1000;

/* ---------------------------------------------------------------------------
 * Validation & shapes
 * ------------------------------------------------------------------------ */

/** Longest accepted webhook URL. */
const MAX_URL_CHARS = 500;

/** Shown whenever the pasted value is not a usable URL at all. */
const URL_HELP = "Enter a full http(s) URL, e.g. https://discord.com/api/webhooks/…";

/**
 * Synchronous shape check: absolute http(s), a host, no `user:pass@`, and not a
 * literal local address. Everything else (bare hosts, file:, javascript:) is
 * rejected before it is stored, so a saved webhook can never turn into a local
 * file read.
 *
 * This cannot see what a hostname *resolves* to — use {@link validateWebhookUrl}
 * for that; it is what the write path and the delivery path both call.
 */
export function normalizeWebhookUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || value.length > MAX_URL_CHARS) return null;
  const parsed = parseHttpUrl(value);
  if (!parsed.ok) return null;
  if (isBlockedHost(parsed.value.hostname)) return null;
  return parsed.value.toString().slice(0, MAX_URL_CHARS);
}

/**
 * A webhook URL must be a *public* http(s) endpoint. It is fetched by the
 * scheduler from inside your network, so storing `http://127.0.0.1:8080/…`,
 * `http://169.254.169.254/…` or any name that resolves into the LAN would give
 * a station owner a reachability oracle for the services behind this box.
 * Rejected before storage, and re-checked before every delivery.
 */
export async function validateWebhookUrl(
  raw: unknown
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value || value.length > MAX_URL_CHARS) return { ok: false, error: URL_HELP };
  const checked = await assertPublicHttpUrl(value);
  if (!checked.ok) {
    return { ok: false, error: checked.code === "parse" ? URL_HELP : checked.error };
  }
  return { ok: true, url: checked.value.toString().slice(0, MAX_URL_CHARS) };
}

export function parseEvents(csv: string | null | undefined): WebhookEvent[] {
  const known = new Set<string>(WEBHOOK_EVENTS.map((e) => e.id));
  const parts = (csv ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => known.has(s));
  const unique = [...new Set(parts)] as WebhookEvent[];
  return unique.length > 0 ? unique : ["track"];
}

export function eventsToCsv(events: readonly string[] | undefined): string {
  const known = new Set<string>(WEBHOOK_EVENTS.map((e) => e.id));
  const clean = [...new Set((events ?? []).filter((e) => known.has(e)))];
  return (clean.length > 0 ? clean : ["track"]).join(",");
}

function targetKind(url: string): "discord" | "telegram" | "generic" {
  if (/discord(?:app)?\.com\/api\/webhooks/i.test(url)) return "discord";
  if (/api\.telegram\.org\/bot/i.test(url)) return "telegram";
  return "generic";
}

const MESSAGES: Record<DeliveryEvent, (name: string, detail: string) => string> = {
  track: (name, detail) => `🎵 Now playing on ${name}: ${detail}`,
  go_live: (name, detail) => `🎙️ ${name} is LIVE: ${detail}`,
  offline: (name, detail) => `⚠️ ${name} went offline: ${detail}`,
  test: (name) => `✅ Test delivery from ${name} — your webhook is wired up.`,
};

/** Payload adapts to the target, so pasting a Discord/Telegram URL just works. */
export function payloadFor(
  url: string,
  event: DeliveryEvent,
  st: Pick<StationRow, "id" | "name">,
  detail: string
): unknown {
  const message = MESSAGES[event](st.name, detail);
  const kind = targetKind(url);
  if (kind === "discord") return { content: message, username: st.name };
  if (kind === "telegram") return { text: message };
  return {
    event,
    station: { id: st.id, name: st.name },
    detail,
    message,
    at: new Date().toISOString(),
  };
}

export function signBody(secret: string, body: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

/* ---------------------------------------------------------------------------
 * CRUD
 * ------------------------------------------------------------------------ */

export async function listWebhooks(stationId: string): Promise<WebhookRow[]> {
  return db()
    .select()
    .from(webhooks)
    .where(eq(webhooks.stationId, stationId))
    .orderBy(desc(webhooks.createdAt));
}

export type WebhookInput = {
  stationId: string;
  url: unknown;
  events?: unknown;
  secret?: unknown;
  enabled?: unknown;
};

export async function createWebhook(
  input: WebhookInput
): Promise<{ ok: true; hook: WebhookRow } | { ok: false; error: string }> {
  const checked = await validateWebhookUrl(input.url);
  if (!checked.ok) return { ok: false, error: checked.error };
  const url = checked.url;

  const existing = await listWebhooks(input.stationId);
  if (existing.length >= MAX_HOOKS)
    return { ok: false, error: `A station can have at most ${MAX_HOOKS} webhooks.` };

  const secret =
    typeof input.secret === "string" && input.secret.trim()
      ? input.secret.trim().slice(0, 120)
      : null;

  const [hook] = await db()
    .insert(webhooks)
    .values({
      stationId: input.stationId,
      url,
      secret,
      events: eventsToCsv(Array.isArray(input.events) ? (input.events as string[]) : undefined),
      enabled: input.enabled === false ? false : true,
    })
    .returning();
  return { ok: true, hook };
}

export async function updateWebhook(
  stationId: string,
  hookId: string,
  patch: { url?: unknown; events?: unknown; secret?: unknown; enabled?: unknown }
): Promise<{ ok: true; hook: WebhookRow } | { ok: false; error: string }> {
  const set: Partial<typeof webhooks.$inferInsert> = {};
  if (patch.url !== undefined) {
    const checked = await validateWebhookUrl(patch.url);
    if (!checked.ok) return { ok: false, error: checked.error };
    set.url = checked.url;
  }
  if (patch.events !== undefined) {
    if (!Array.isArray(patch.events)) return { ok: false, error: "Events must be a list." };
    set.events = eventsToCsv(patch.events as string[]);
  }
  if (patch.secret !== undefined) {
    set.secret =
      typeof patch.secret === "string" && patch.secret.trim()
        ? patch.secret.trim().slice(0, 120)
        : null;
  }
  if (patch.enabled !== undefined) set.enabled = patch.enabled === true;
  if (Object.keys(set).length === 0) return { ok: false, error: "Nothing to update." };

  const [hook] = await db()
    .update(webhooks)
    .set(set)
    .where(and(eq(webhooks.id, hookId), eq(webhooks.stationId, stationId)))
    .returning();
  if (!hook) return { ok: false, error: "Webhook not found." };
  return { ok: true, hook };
}

export async function deleteWebhook(stationId: string, hookId: string): Promise<boolean> {
  const rows = await db()
    .delete(webhooks)
    .where(and(eq(webhooks.id, hookId), eq(webhooks.stationId, stationId)))
    .returning({ id: webhooks.id });
  return rows.length > 0;
}

/* ---------------------------------------------------------------------------
 * Delivery
 * ------------------------------------------------------------------------ */

export type DeliveryResult = {
  ok: boolean;
  status: number | null;
  durationMs: number;
  response: string | null;
  error: string | null;
  attempts: number;
};

function snippet(text: string): string | null {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return null;
  return clean.length > MAX_RESPONSE_CHARS ? `${clean.slice(0, MAX_RESPONSE_CHARS)}…` : clean;
}

async function logAttempt(input: {
  hook: WebhookRow;
  event: DeliveryEvent;
  attempt: number;
  result: DeliveryResult;
}): Promise<void> {
  try {
    await db()
      .insert(webhookDeliveries)
      .values({
        webhookId: input.hook.id,
        stationId: input.hook.stationId,
        event: input.event,
        attempt: input.attempt,
        ok: input.result.ok,
        status: input.result.status,
        durationMs: input.result.durationMs,
        response: input.result.response,
        error: input.result.error,
      });
  } catch {
    /* the log must never break delivery */
  }
}

/**
 * Send one event to one hook, retrying once. Every attempt is logged and the
 * hook's own `last_status`/`last_fired_at` keep a single-glance summary.
 */
export async function deliver(
  st: Pick<StationRow, "id" | "name">,
  hook: WebhookRow,
  event: DeliveryEvent,
  detail: string
): Promise<DeliveryResult> {
  const body = JSON.stringify(payloadFor(hook.url, event, st, detail));
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Lsi-Event": event,
    "User-Agent": "LetsStreamIt-Webhooks/1.0",
  };
  // Unprefixed hex HMAC-SHA256 — the format this panel has always sent, so
  // existing receivers keep verifying unchanged.
  if (hook.secret) headers["X-Lsi-Signature"] = signBody(hook.secret, body);

  let result: DeliveryResult = {
    ok: false,
    status: null,
    durationMs: 0,
    response: null,
    error: null,
    attempts: 0,
  };

  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    const started = Date.now();
    let attemptResult: DeliveryResult;
    try {
      // Re-checked on every attempt, not just on write: a hostname that has
      // since started answering with a private address must not be dialled.
      const allowed = await assertPublicHttpUrl(hook.url);
      if (!allowed.ok) throw new Error(allowed.error);
      const res = await fetch(hook.url, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const text = await res.text().catch(() => "");
      attemptResult = {
        ok: res.ok,
        status: res.status,
        durationMs: Date.now() - started,
        response: snippet(text),
        error: res.ok ? null : `HTTP ${res.status}`,
        attempts: attempt,
      };
    } catch (err) {
      attemptResult = {
        ok: false,
        status: null,
        durationMs: Date.now() - started,
        response: null,
        error: (err as Error).message.slice(0, 200),
        attempts: attempt,
      };
    }

    result = attemptResult;
    await logAttempt({ hook, event, attempt, result: attemptResult });
    if (attemptResult.ok) break;
    if (attempt < ATTEMPTS) await new Promise((r) => setTimeout(r, BACKOFF_MS));
  }

  try {
    await db()
      .update(webhooks)
      .set({
        lastStatus: result.ok
          ? String(result.status ?? 200)
          : (result.error ?? "failed").slice(0, 200),
        lastFiredAt: new Date(),
      })
      .where(eq(webhooks.id, hook.id));
  } catch {
    /* summary is best effort */
  }

  return result;
}

/**
 * Fire all matching, enabled webhooks for a station event. Hooks run in parallel
 * and never throw — the scheduler calls this every minute and must keep going.
 */
export async function dispatchWebhooks(
  st: StationRow,
  event: WebhookEvent,
  detail: string
): Promise<void> {
  let hooks: WebhookRow[] = [];
  try {
    hooks = await db()
      .select()
      .from(webhooks)
      .where(and(eq(webhooks.stationId, st.id), eq(webhooks.enabled, true)));
  } catch {
    return;
  }
  const matching = hooks.filter((h) => parseEvents(h.events).includes(event));
  if (matching.length === 0) return;

  await Promise.allSettled(matching.map((hook) => deliver(st, hook, event, detail)));
}

/** Deliver a test event through one hook, whatever its event selection says. */
export async function testWebhook(
  stationId: string,
  hookId: string,
  st: Pick<StationRow, "id" | "name">
): Promise<{ ok: true; result: DeliveryResult } | { ok: false; error: string }> {
  const rows = await db()
    .select()
    .from(webhooks)
    .where(and(eq(webhooks.id, hookId), eq(webhooks.stationId, stationId)))
    .limit(1);
  const hook = rows[0];
  if (!hook) return { ok: false, error: "Webhook not found." };
  const result = await deliver(st, hook, "test", "test delivery from the panel");
  return { ok: true, result };
}

/* ---------------------------------------------------------------------------
 * Reporting
 * ------------------------------------------------------------------------ */

export type DeliveryRow = {
  id: number;
  webhookId: string;
  url: string;
  event: string;
  attempt: number;
  ok: boolean;
  status: number | null;
  durationMs: number | null;
  response: string | null;
  error: string | null;
  createdAt: Date;
};

/** Newest deliveries first, trimmed to a bounded window for the panel. */
export async function recentDeliveries(stationId: string, limit = 20): Promise<DeliveryRow[]> {
  const rows = await db()
    .select({
      id: webhookDeliveries.id,
      webhookId: webhookDeliveries.webhookId,
      url: webhooks.url,
      event: webhookDeliveries.event,
      attempt: webhookDeliveries.attempt,
      ok: webhookDeliveries.ok,
      status: webhookDeliveries.status,
      durationMs: webhookDeliveries.durationMs,
      response: webhookDeliveries.response,
      error: webhookDeliveries.error,
      createdAt: webhookDeliveries.createdAt,
    })
    .from(webhookDeliveries)
    .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
    .where(eq(webhookDeliveries.stationId, stationId))
    .orderBy(desc(webhookDeliveries.createdAt))
    .limit(Math.min(Math.max(limit, 1), 100));
  return rows;
}

export type WebhookStats = {
  /** Successful deliveries in the retained window. */
  delivered: number;
  /** Failed attempts (including retries of the same event). */
  failed: number;
  lastAt: Date | null;
  /** False when the newest delivery failed. */
  lastOk: boolean | null;
};

/**
 * The JSON shape the panel (and the API) hands to the UI — see
 * src/lib/webhook-shared.ts for the type itself.
 */
export function webhookViews(
  hooks: WebhookRow[],
  stats: Map<string, WebhookStats>
): WebhookView[] {
  return hooks.map((hook) => {
    const s = stats.get(hook.id);
    return {
      id: hook.id,
      url: hook.url,
      events: parseEvents(hook.events),
      hasSecret: !!hook.secret,
      enabled: hook.enabled,
      lastStatus: hook.lastStatus,
      lastFiredAt: hook.lastFiredAt ? hook.lastFiredAt.toISOString() : null,
      delivered: s?.delivered ?? 0,
      failed: s?.failed ?? 0,
      lastOk: s?.lastOk ?? null,
    };
  });
}

export function deliveryViews(rows: DeliveryRow[]): DeliveryView[] {
  return rows.map((r) => ({
    id: r.id,
    url: r.url,
    event: r.event,
    attempt: r.attempt,
    ok: r.ok,
    status: r.status,
    durationMs: r.durationMs,
    response: r.response,
    error: r.error,
    at: r.createdAt.toISOString(),
  }));
}

/** Per-hook counters for the list, from a single bounded query. */
export async function deliveryStats(hookIds: string[]): Promise<Map<string, WebhookStats>> {
  const out = new Map<string, WebhookStats>();
  if (hookIds.length === 0) return out;
  const rows = await db()
    .select({
      webhookId: webhookDeliveries.webhookId,
      ok: webhookDeliveries.ok,
      createdAt: webhookDeliveries.createdAt,
    })
    .from(webhookDeliveries)
    .where(inArray(webhookDeliveries.webhookId, hookIds))
    .orderBy(desc(webhookDeliveries.createdAt))
    .limit(MAX_DELIVERIES);

  for (const row of rows) {
    const current =
      out.get(row.webhookId) ?? { delivered: 0, failed: 0, lastAt: null, lastOk: null };
    if (row.ok) current.delivered += 1;
    else current.failed += 1;
    // Rows arrive newest-first, so the first one seen is the latest.
    if (!current.lastAt) {
      current.lastAt = row.createdAt;
      current.lastOk = row.ok;
    }
    out.set(row.webhookId, current);
  }
  return out;
}
