import { statusSnapshot } from "@/lib/status";

/**
 * Public status JSON (feature 2): panel, database, scheduler, every station and
 * — when configured — the external uptime monitors. Read-only and safe to poll;
 * no credentials, no listener identities.
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  const snapshot = await statusSnapshot(host);
  return Response.json(snapshot, {
    status: snapshot.panel.database === "up" ? 200 : 503,
    headers: { "Cache-Control": "no-store, no-cache", "Access-Control-Allow-Origin": "*" },
  });
}
