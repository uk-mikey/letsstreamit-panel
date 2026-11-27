import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { parseTuneOut, recordTuneOut } from "@/lib/tune-out";
import { clientIp } from "@/lib/turnstile";
import { RateWindow } from "@/lib/rate-window";
import { readJsonBody } from "@/lib/request-body";

export const dynamic = "force-dynamic";

/**
 * Listener session ended → one row (src/lib/tune-out.ts).
 *
 * Public, because listeners are not signed in. The payload is small, validated,
 * and carries no identity beyond the browser's own random session key.
 *
 * Two budgets, both generous for a real player and small for a script:
 *
 *   * per caller — the address comes from `clientIp`, the panel's one reader of
 *     proxy headers, never from a header typed by the caller;
 *   * per station — so a botnet with many addresses cannot flood one station's
 *     table by rotating them.
 *
 * The in-memory window is best-effort flood control: a panel is one process, and
 * a restart clearing the counters costs nothing that matters.
 */
const perCaller = new RateWindow(60_000, 120);
const perStation = new RateWindow(60_000, 600);

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  // A value that cannot be read is one shared bucket, which is stricter than
  // inventing an identity the caller did not earn.
  const caller = clientIp(req.headers) ?? "unknown";
  if (!perCaller.hit(caller)) {
    return Response.json({ error: "Too many reports — slow down." }, { status: 429 });
  }
  if (!perStation.hit(id)) {
    return Response.json({ error: "Too many reports for this station — slow down." }, { status: 429 });
  }

  const rows = await db().select({ id: stations.id }).from(stations).where(eq(stations.id, id)).limit(1);
  if (!rows[0]) return Response.json({ error: "Station not found." }, { status: 404 });

  // A session report is a few hundred bytes. Refusing a larger body before it is
  // parsed keeps an anonymous route from being a way to make the panel allocate
  // (src/lib/request-body.ts).
  const read = await readJsonBody<unknown>(req, 8 * 1024);
  if (!read.ok) return read.response;
  const parsed = parseTuneOut(read.body);
  if (!parsed.value) return Response.json({ error: parsed.error }, { status: 400 });

  await recordTuneOut(id, parsed.value);
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}
