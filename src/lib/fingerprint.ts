/**
 * Abuse protection (feature 13) — Fingerprint.
 *
 * The panel rate-limits by IP already, which fails against a botnet spread over
 * residential proxies and punishes everyone behind one NAT. Fingerprint adds a
 * device-level identity: the same visitor is recognised across requests, so a
 * visitor spamming song requests or a message form can be slowed down while a normal
 * listener on a shared connection is left alone.
 *
 * With no key the guard still works — it just falls back to a hash of the
 * IP + user agent, and the panel keeps its existing limits.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "./db";
import { abuseFlags } from "./schema";
import { integrationValue } from "./integration-env";

function secretKey(): string {
  return integrationValue("FINGERPRINT_API_KEY");
}

function region(): string {
  const r = integrationValue("FINGERPRINT_REGION").toLowerCase();
  return r === "eu" || r === "ap" ? r : "us";
}

export function fingerprintConfigured(): boolean {
  return secretKey() !== "";
}

/** Public API key for the browser agent (optional; the hash fallback works without it). */
export function fingerprintPublicKey(): string {
  return integrationValue("NEXT_PUBLIC_FINGERPRINT_PUBLIC_KEY");
}

/**
 * The visitor's requests are hashed, never stored raw: this is an abuse signal,
 * not a tracking profile.
 */
export function visitorHash(input: {
  ip?: string | null;
  userAgent?: string | null;
  visitorId?: string | null;
}): string {
  const material = [input.visitorId || "", input.ip || "", input.userAgent || ""].join("|");
  return createHash("sha256").update(material).digest("hex").slice(0, 32);
}

/**
 * Resolve a Fingerprint `requestId` (produced by the browser agent) into a
 * visitor id. `GET {region}.api.fpjs.io/events/{request_id}?ii=<secret>`.
 */
export async function resolveVisitor(requestId: string): Promise<{
  ok: boolean;
  visitorId?: string;
  confidence?: number;
  bot?: string | null;
  error?: string;
}> {
  const key = secretKey();
  if (!key) {
    return {
      ok: false,
      error: "Abuse protection is not configured — add its Fingerprint secret key in Admin → Integrations.",
    };
  }
  if (!requestId) return { ok: false, error: "A request id is required." };

  const host = region() === "us" ? "https://api.fpjs.io" : `https://${region()}.api.fpjs.io`;
  try {
    const res = await fetch(`${host}/events/${encodeURIComponent(requestId)}?ii=${encodeURIComponent(key)}`, {
      signal: AbortSignal.timeout(6000),
      cache: "no-store",
    });
    const body = (await res.json().catch(() => ({}))) as {
      products?: {
        identification?: { data?: { visitor_id?: string; confidence?: { score?: number } } };
        botd?: { data?: { bot?: { result?: string } } };
      };
      error?: { message?: string };
    };
    if (!res.ok) {
      return { ok: false, error: body.error?.message || `Fingerprint error (HTTP ${res.status})` };
    }
    const id = body.products?.identification?.data?.visitor_id;
    return {
      ok: Boolean(id),
      visitorId: id,
      confidence: body.products?.identification?.data?.confidence?.score,
      bot: body.products?.botd?.data?.bot?.result ?? null,
      error: id ? undefined : "No visitor id in the Fingerprint response.",
    };
  } catch (err) {
    return { ok: false, error: `Fingerprint request failed: ${(err as Error).message}` };
  }
}

export type AbuseGuard = {
  allowed: boolean;
  reason?: string;
  visitorHash: string;
  source: "fingerprint" | "hash";
};

/**
 * Every action this guard meters. Auth kinds are driven by
 * `src/lib/auth-throttle.ts`.
 */
export type AbuseKind =
  | "request"
  | "chat"
  | "signup"
  | "tip"
  | "signin"
  | "password_reset"
  | "verify_email"
  | "totp";

/**
 * Rate-limit one action per visitor. Counts recent flags of the same kind, so
 * the limit is enforced without extra state. Called by song requests, the message forms,
 * signup and the authentication endpoints (via `auth-throttle.ts`).
 */
export async function guardAbuse(input: {
  kind: AbuseKind;
  stationId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  /** From the browser agent, when present. */
  requestId?: string | null;
  limit?: number;
  windowMs?: number;
  /** Word used in the refusal; defaults to the kind plus an "s". */
  label?: string;
}): Promise<AbuseGuard> {
  const limit = input.limit ?? 12;
  const windowMs = input.windowMs ?? 10 * 60_000;

  let visitorId: string | null = null;
  let source: "fingerprint" | "hash" = "hash";
  if (input.requestId && fingerprintConfigured()) {
    const resolved = await resolveVisitor(input.requestId);
    if (resolved.ok && resolved.visitorId) {
      visitorId = resolved.visitorId;
      source = "fingerprint";
      if (resolved.bot === "bad") {
        await flag({ kind: input.kind, stationId: input.stationId, hash: visitorHash({ visitorId }), reason: "bot" });
        return { allowed: false, reason: "Automated traffic detected.", visitorHash: visitorHash({ visitorId }), source };
      }
    }
  }

  const hash = visitorHash({ ip: input.ip, userAgent: input.userAgent, visitorId });
  const since = new Date(Date.now() - windowMs);
  const rows = await db()
    .select({ count: sql<number>`count(*)` })
    .from(abuseFlags)
    .where(and(eq(abuseFlags.kind, input.kind), eq(abuseFlags.visitorHash, hash), gte(abuseFlags.createdAt, since)));
  const count = Number(rows[0]?.count ?? 0);

  if (count >= limit) {
    return {
      allowed: false,
      reason: `Too many ${input.label ?? `${input.kind}s`} from this device — try again in a few minutes.`,
      visitorHash: hash,
      source,
    };
  }
  return { allowed: true, visitorHash: hash, source };
}

/** Record one allowed action (that is what the guard counts next time). */
export async function flag(input: {
  kind: string;
  stationId?: string | null;
  hash: string;
  reason?: string;
}): Promise<void> {
  await db().insert(abuseFlags).values({
    stationId: input.stationId ?? null,
    kind: input.kind,
    visitorHash: input.hash,
    reason: input.reason ?? "",
  });
}

/** Newest flags, for Admin → Integrations. */
export async function recentFlags(limit = 25) {
  return db().select().from(abuseFlags).orderBy(desc(abuseFlags.createdAt)).limit(limit);
}

export async function flagCount(sinceHours = 24): Promise<number> {
  const since = new Date(Date.now() - sinceHours * 3_600_000);
  const rows = await db()
    .select({ count: sql<number>`count(*)` })
    .from(abuseFlags)
    .where(gte(abuseFlags.createdAt, since));
  return Number(rows[0]?.count ?? 0);
}
