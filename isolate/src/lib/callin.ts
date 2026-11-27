/**
 * AI call-in line (feature 10) — Vapi, Retell or Bland.
 *
 * Listeners phone the station; a voice agent takes the request, and the finished
 * call is posted back here as a transcript. This module verifies that webhook,
 * pulls the caller + transcript out of whichever provider's shape arrived, and
 * turns the words into a song request the DJ already sees in the Requests tab.
 *
 * The parsing and the request extraction are pure functions so they can be
 * exercised directly; only `recordCallin` touches the database.
 */
import { timingSafeEqual } from "node:crypto";
import { desc, like } from "drizzle-orm";
import { db } from "./db";
import { integrationValue } from "./integration-env";
import { songRequests } from "./schema";

export type CallinProvider = "vapi" | "retell" | "bland";

/** The value in force for one key — a server variable wins over the value saved
 *  in Admin → Integrations (see src/lib/integration-env.ts). */
function env(key: string): string {
  return integrationValue(key);
}

export function callinProvider(): CallinProvider | null {
  if (env("VAPI_API_KEY")) return "vapi";
  if (env("RETELL_API_KEY")) return "retell";
  if (env("BLAND_API_KEY")) return "bland";
  return null;
}

export function callinConfigured(): boolean {
  return callinProvider() !== null && env("CALLIN_WEBHOOK_TOKEN") !== "";
}

/** The public number to print on the station page, when one is configured. */
export function callinNumber(): string | null {
  return env("CALLIN_PHONE_NUMBER") || null;
}

/** Constant-time check of the shared webhook token (query or header). */
export function verifyCallinToken(provided: string | null): boolean {
  const expected = env("CALLIN_WEBHOOK_TOKEN");
  if (!expected || !provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export type ParsedCallin = {
  provider: CallinProvider | null;
  from: string;
  transcript: string;
  summary: string;
  durationSecs: number | null;
  recordingUrl: string | null;
};

type Loose = Record<string, unknown>;

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Normalise a provider webhook into one shape. Handles:
 *   Vapi   — `{ message: { type: "end-of-call-report", call, artifact, analysis } }`
 *   Retell — `{ event: "call_analyzed", call: { from_number, transcript, call_analysis } }`
 *   Bland  — `{ status: "completed", from, concatenated_transcript | transcripts, summary }`
 */
export function parseCallin(payload: unknown): ParsedCallin {
  const body = (payload ?? {}) as Loose;
  const message = (body.message ?? {}) as Loose;
  const call = (body.call ?? message.call ?? {}) as Loose;

  // Retell
  if (body.event !== undefined || call.from_number !== undefined) {
    const analysis = (call.call_analysis ?? {}) as Loose;
    return {
      provider: "retell",
      from: str(call.from_number) || str(call.from),
      transcript: str(call.transcript),
      summary: str(analysis.call_summary) || str(call.call_summary),
      durationSecs: num(call.call_duration_ms) ? Math.round((num(call.call_duration_ms) as number) / 1000) : null,
      recordingUrl: str(call.recording_url) || null,
    };
  }

  // Vapi
  if (message.type !== undefined || body.type !== undefined) {
    const artifact = (message.artifact ?? {}) as Loose;
    const analysis = (message.analysis ?? {}) as Loose;
    const customer = (call.customer ?? {}) as Loose;
    const started = str(message.startedAt);
    const ended = str(message.endedAt);
    const seconds =
      started && ended ? Math.round((Date.parse(ended) - Date.parse(started)) / 1000) : null;
    return {
      provider: "vapi",
      from: str(customer.number) || str(call.phoneNumber),
      transcript: str(artifact.transcript) || str(message.transcript),
      summary: str(analysis.summary),
      durationSecs: Number.isFinite(seconds) ? seconds : null,
      recordingUrl: str(artifact.recordingUrl) || str(message.recordingUrl) || null,
    };
  }

  // Bland
  const transcripts = Array.isArray(body.transcripts) ? body.transcripts : [];
  const joined = transcripts
    .map((t) => str((t as Loose).text))
    .filter(Boolean)
    .join(" ");
  return {
    provider: body.from !== undefined ? "bland" : null,
    from: str(body.from),
    transcript: str(body.concatenated_transcript) || joined,
    summary: str(body.summary),
    durationSecs: num(body.call_length) ? Math.round(num(body.call_length) as number) : null,
    recordingUrl: str(body.recording_url) || null,
  };
}

/**
 * Pull a song request out of what the caller said.
 *   «can you play "Midnight City"?»        → track: Midnight City
 *   «play some Aphex Twin for me»          → track: some Aphex Twin
 *   «I love this station»                  → no track, note only
 */
export function extractRequest(transcript: string): { track: string; note: string } {
  const text = transcript.replace(/\s+/g, " ").trim();
  if (text === "") return { track: "", note: "" };

  const quoted = text.match(/["“”'‘’]([^"“”'‘’]{2,80})["“”'‘’]/);
  if (quoted) return { track: quoted[1].trim(), note: text };

  const play = text.match(/\b(?:play|put on|spin|request|hear)\s+(.{2,80}?)(?:\s+(?:please|for me|tonight|now)\b|[.?!]|$)/i);
  if (play) return { track: play[1].trim().replace(/^(?:some|the|a|any)\s+/i, ""), note: text };

  return { track: "", note: text };
}

/** The words the caller said, as the DJ should see them. */
export function callinLabel(from: string): string {
  return `☎ ${from || "unknown caller"}`;
}

/**
 * Store a finished call as a pending song request (or a note when no track was
 * named), so it lands in the station's existing Requests queue.
 */
export async function recordCallin(
  stationId: string,
  parsed: ParsedCallin
): Promise<{ ok: boolean; requestId?: string; error?: string }> {
  const { track, note } = extractRequest(parsed.transcript);
  const body = [parsed.summary, note].filter(Boolean).join(" — ");
  if (body === "") return { ok: false, error: "The call had no transcript or summary." };

  const inserted = await db()
    .insert(songRequests)
    .values({
      stationId,
      track: track || "(call-in shoutout)",
      requestedBy: callinLabel(parsed.from),
      note: body.slice(0, 600),
      status: "pending",
    })
    .returning({ id: songRequests.id });

  return { ok: true, requestId: inserted[0]?.id };
}

/** Recent call-ins (identified by the ☎ marker on the request row). */
export async function recentCallins(limit = 20) {
  return db()
    .select()
    .from(songRequests)
    .where(like(songRequests.requestedBy, "☎%"))
    .orderBy(desc(songRequests.createdAt))
    .limit(limit);
}
