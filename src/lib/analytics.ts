/**
 * Product analytics (feature 7) — PostHog.
 *
 * The panel already knows how many listeners a station has; this answers the
 * product questions: how many visitors become DJs, which stations actually get
 * tuned in, where signup drops off. Events are captured server-side (no client
 * bundle needed) and the browser snippet is optional.
 *
 * Without keys every capture is a no-op that reports "not configured", so the
 * call sites never need to branch.
 *
 * Keys come from Admin → Integrations (src/lib/integration-env.ts), or from the
 * server's own environment, which wins.
 */
import { integrationValue } from "./integration-env";

function serverKey(): string {
  return integrationValue("POSTHOG_API_KEY") || integrationValue("POSTHOG_PROJECT_KEY");
}

function publicKey(): string {
  return integrationValue("NEXT_PUBLIC_POSTHOG_KEY");
}

function host(): string {
  return (
    integrationValue("POSTHOG_HOST") ||
    integrationValue("NEXT_PUBLIC_POSTHOG_HOST") ||
    "https://us.i.posthog.com"
  ).replace(/\/+$/, "");
}

export function analyticsConfigured(): boolean {
  return serverKey() !== "" || publicKey() !== "";
}

export type AnalyticsEvent =
  | "station_created"
  | "station_started"
  | "station_stopped"
  | "tune_in"
  | "song_requested"
  | "tip_paid"
  | "membership_started"
  | "newsletter_subscribed"
  | "show_scheduled"
  | "replay_published"
  | "user_signed_up"
  | "callin_received"
  | "search_performed";

/**
 * Capture one event. Fire-and-forget by design: analytics must never fail or
 * slow a listener-facing request, so callers may ignore the result.
 */
export async function capture(
  event: AnalyticsEvent,
  distinctId: string,
  properties: Record<string, unknown> = {}
): Promise<{ ok: boolean; error?: string }> {
  const key = serverKey() || publicKey();
  if (!key) {
    return { ok: false, error: "Product analytics is not configured — add a PostHog key in Admin → Integrations." };
  }
  try {
    const res = await fetch(`${host()}/capture/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: key,
        event,
        distinct_id: distinctId,
        timestamp: new Date().toISOString(),
        properties: { ...properties, $lib: "letsstreamit-server" },
      }),
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    return res.ok ? { ok: true } : { ok: false, error: `PostHog error (HTTP ${res.status})` };
  } catch (err) {
    return { ok: false, error: `PostHog request failed: ${(err as Error).message}` };
  }
}

/** Data the browser snippet needs — public key only, never the server key. */
export function publicAnalyticsConfig(): { key: string; host: string } | null {
  const key = publicKey();
  if (!key) return null;
  return { key, host: host() };
}
