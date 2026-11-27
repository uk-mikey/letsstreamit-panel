/**
 * Newsletters (feature 8) — beehiiv (primary) or Buttondown.
 *
 * Station owners collect listener email addresses on their public page; the
 * list itself lives in the newsletter platform, which handles deliverability,
 * unsubscribe and the archive. The panel keeps a local row per signup so it can
 * show counts and answer "already subscribed?" without an API round trip.
 *
 * Whichever key is present wins; with neither, the form says so instead of
 * pretending to subscribe anyone.
 *
 * Keys come from Admin → Integrations (src/lib/integration-env.ts), or from the
 * server's own environment, which wins.
 */
import { desc, eq, sql } from "drizzle-orm";
import { db } from "./db";
import { integrationValue } from "./integration-env";
import { newsletterSubscribers } from "./schema";

export type NewsletterProvider = "beehiiv" | "buttondown";

function beehiivKey(): string {
  return integrationValue("BEEHIIV_API_KEY");
}

function beehiivPublication(): string {
  return integrationValue("BEEHIIV_PUBLICATION_ID");
}

function buttondownKey(): string {
  return integrationValue("BUTTONDOWN_API_KEY");
}

/** First configured provider, or null. */
export function newsletterProvider(): NewsletterProvider | null {
  if (beehiivKey() && beehiivPublication()) return "beehiiv";
  if (buttondownKey()) return "buttondown";
  return null;
}

export function newsletterConfigured(): boolean {
  return newsletterProvider() !== null;
}

/** Basic shape check — a typo'd address must not be sent to the provider. */
export function validEmail(email: string): boolean {
  const e = email.trim();
  return e.length >= 6 && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
}

export type SubscribeInput = {
  email: string;
  stationName?: string | null;
  source?: string;
  /** Referrer/UTM so the newsletter platform can attribute the signup. */
  referringSite?: string | null;
};

/**
 * Subscribe one address through the configured provider. Pure HTTP — the local
 * audit row is written by `subscribe()`, so this is what the mock-server tests
 * exercise directly.
 */
export async function subscribeToProvider(
  input: SubscribeInput
): Promise<{ ok: boolean; provider: NewsletterProvider | null; error?: string; duplicate?: boolean }> {
  const provider = newsletterProvider();
  if (!provider) {
    return {
      ok: false,
      provider: null,
      error: "Newsletters are not configured — add beehiiv or Buttondown keys in Admin → Integrations.",
    };
  }
  if (!validEmail(input.email)) {
    return { ok: false, provider, error: "That does not look like an email address." };
  }
  const email = input.email.trim();

  try {
    if (provider === "beehiiv") {
      const res = await fetch(
        `https://api.beehiiv.com/v2/publications/${encodeURIComponent(beehiivPublication())}/subscriptions`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${beehiivKey()}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            email,
            reactivate_existing: true,
            send_welcome_email: false,
            utm_source: input.source || "letsstreamit",
            utm_medium: "station-page",
            ...(input.referringSite ? { referring_site: input.referringSite } : {}),
            ...(input.stationName
              ? { custom_fields: [{ name: "station", value: input.stationName }] }
              : {}),
          }),
          signal: AbortSignal.timeout(8000),
          cache: "no-store",
        }
      );
      const body = (await res.json().catch(() => ({}))) as { errors?: { message?: string }[] };
      if (res.status === 409) return { ok: true, provider, duplicate: true };
      if (!res.ok) {
        return { ok: false, provider, error: body.errors?.[0]?.message || `beehiiv error (HTTP ${res.status})` };
      }
      return { ok: true, provider };
    }

    const res = await fetch("https://api.buttondown.email/v1/subscribers", {
      method: "POST",
      headers: {
        Authorization: `Token ${buttondownKey()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email_address: email,
        tags: ["letsstreamit", ...(input.stationName ? [`station:${input.stationName}`] : [])],
      }),
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    if (res.status === 409) return { ok: true, provider, duplicate: true };
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { detail?: string; email_address?: string[] };
      const detail = body.detail || body.email_address?.[0];
      return { ok: false, provider, error: detail || `Buttondown error (HTTP ${res.status})` };
    }
    return { ok: true, provider };
  } catch (err) {
    return { ok: false, provider, error: `${provider} request failed: ${(err as Error).message}` };
  }
}

/** Provider call + local audit row (idempotent per email per station). */
export async function subscribe(
  input: SubscribeInput & { stationId?: string | null }
): Promise<{ ok: boolean; provider: NewsletterProvider | null; error?: string; duplicate?: boolean }> {
  const result = await subscribeToProvider(input);
  if (!result.ok) return result;
  await db()
    .insert(newsletterSubscribers)
    .values({
      stationId: input.stationId ?? null,
      email: input.email.trim().toLowerCase(),
      source: input.source || "station-page",
    })
    .onConflictDoNothing();
  return result;
}

/** Subscribers per station (and panel-wide when stationId is omitted). */
export async function subscriberCount(stationId?: string): Promise<number> {
  const rows = await db()
    .select({ count: sql<number>`count(*)` })
    .from(newsletterSubscribers)
    .where(stationId ? eq(newsletterSubscribers.stationId, stationId) : sql`true`);
  return Number(rows[0]?.count ?? 0);
}

export async function recentSubscribers(stationId?: string, limit = 20) {
  return db()
    .select()
    .from(newsletterSubscribers)
    .where(stationId ? eq(newsletterSubscribers.stationId, stationId) : sql`true`)
    .orderBy(desc(newsletterSubscribers.createdAt))
    .limit(limit);
}
