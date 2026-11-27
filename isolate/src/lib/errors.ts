import { desc, eq, sql } from "drizzle-orm";
import { db } from "./db";
import { integrationValue } from "./integration-env";
import { errorEvents } from "./schema";

/**
 * Error tracking (feature 12) — every failure the panel catches is written to
 * `error_events` (surfaced in Admin → Server settings → Debug) and forwarded to
 * Sentry when SENTRY_DSN is set. Self-hosted installs therefore get a working
 * error view with zero services, and a hosted Sentry project the moment they
 * add a DSN.
 *
 * Credential: SENTRY_DSN — set in Admin → Integrations, or in the server's own
 * environment, which wins (src/lib/integration-env.ts).
 */

const MAX_ROWS = 500;

export function sentryConfigured(): boolean {
  return integrationValue("SENTRY_DSN") !== "";
}

type SentryParts = { publicKey: string; host: string; projectId: string };

function sentryParts(): SentryParts | null {
  const dsn = integrationValue("SENTRY_DSN");
  if (!dsn) return null;
  try {
    const url = new URL(dsn);
    const projectId = url.pathname.replace(/^\//, "");
    if (!url.username || !projectId) return null;
    return { publicKey: url.username, host: url.host, projectId };
  } catch {
    return null;
  }
}

async function forwardToSentry(
  message: string,
  level: string,
  stack: string | null,
  context: string | null,
  path: string | null
): Promise<void> {
  const parts = sentryParts();
  if (!parts) return;
  try {
    await fetch(`https://${parts.host}/api/${parts.projectId}/store/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_client=letsstreamit/1.0, sentry_key=${parts.publicKey}`,
      },
      body: JSON.stringify({
        event_id: crypto.randomUUID().replace(/-/g, ""),
        timestamp: new Date().toISOString(),
        platform: "node",
        level,
        message,
        ...(stack ? { exception: { values: [{ type: "Error", value: message, stacktrace: { frames: [] } }] } } : {}),
        tags: { source: "letsstreamit", ...(path ? { path } : {}) },
        extra: { stack, context },
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    /* monitoring must never break the caller */
  }
}

/** Record an error locally and (optionally) report it to Sentry. */
export async function reportError(
  error: unknown,
  context?: { path?: string | null; level?: "error" | "warning" | "info"; extra?: string | null }
): Promise<void> {
  const err = error instanceof Error ? error : new Error(String(error));
  const message = err.message.slice(0, 500) || "Unknown error";
  const stack = err.stack ? err.stack.slice(0, 4_000) : null;
  const path = context?.path?.slice(0, 300) ?? null;
  const level = context?.level ?? "error";
  const extra = context?.extra?.slice(0, 2_000) ?? null;

  try {
    await db().insert(errorEvents).values({ level, message, stack, context: extra, path });
    // Keep the log bounded — oldest rows first.
    await db().execute(sql`
      DELETE FROM error_events
      WHERE id < (SELECT COALESCE(MAX(id), 0) - ${MAX_ROWS} FROM error_events)
    `);
  } catch {
    /* the log is best-effort; never mask the original failure */
  }

  void forwardToSentry(message, level, stack, extra, path);
}

export async function listErrors(limit = 100) {
  return await db().select().from(errorEvents).orderBy(desc(errorEvents.ts)).limit(limit);
}

export async function clearErrors(): Promise<void> {
  await db().delete(errorEvents).where(sql`true`);
}

export async function errorCount(): Promise<number> {
  const rows = await db().select({ id: errorEvents.id }).from(errorEvents).limit(1);
  return rows.length;
}

export async function markErrorRead(id: number): Promise<void> {
  await db().delete(errorEvents).where(eq(errorEvents.id, id));
}
