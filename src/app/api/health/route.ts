import { databaseUp } from "@/lib/status";
import { heartbeatStatus } from "@/lib/heartbeat";

/**
 * Panel liveness (feature 2). Deliberately tiny: this is the URL an external
 * monitor hits every few minutes, so it must not touch engines or third parties.
 * Answers 200 while the process, the database and the scheduler are alive, and
 * 503 when the scheduler looks wedged — a monitor watching only HTTP status then
 * catches a stuck loop as well as a dead box.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const db = await databaseUp();
  const scheduler = heartbeatStatus();
  const ok = db.ok && !scheduler.stale;
  return Response.json(
    {
      ok,
      at: new Date().toISOString(),
      database: { ok: db.ok, latencyMs: db.latencyMs },
      scheduler: {
        configured: scheduler.configured,
        stale: scheduler.stale,
        lastPingAgoMs: scheduler.lastPingAgoMs,
        ticks: scheduler.ticks,
      },
    },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store, no-cache" } }
  );
}
