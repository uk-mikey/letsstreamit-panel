import { NextRequest } from "next/server";
import { asc, eq } from "drizzle-orm";
import { isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { capture } from "@/lib/analytics";
import { createStation } from "@/lib/stations";
import { stationCount, streamAllowance } from "@/lib/provisioning";

export async function GET() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const rows = await db()
    .select()
    .from(stations)
    .where(eq(stations.userId, user.id))
    .orderBy(asc(stations.createdAt));
  return Response.json({ stations: rows });
}

export async function POST(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;

  let body: {
    name?: string;
    engine?: string;
    kind?: string;
    mount?: string;
    maxListeners?: number;
    bitrate?: number;
    autodj?: boolean;
    hdAudio?: boolean;
    diskQuotaMb?: number | null;
  };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  // Engine/plan limits belong to the panel administrator: the New station wizard
  // hides these four for an owner, and a request that names them anyway is
  // created at the server defaults (100 listeners, 128 kbps, no HD, the
  // server-wide disk quota) rather than refused — those are createStation's own
  // fallbacks, so a stale form or a script keeps working.
  if (user.role !== "admin") {
    delete body.maxListeners;
    delete body.bitrate;
    delete body.hdAudio;
    delete body.diskQuotaMb;
  }

  // A streaming server assigned to this account (Admin → Users) decides what
  // serves its new radio stations. The create form shows the assignment as
  // fixed, and this is what keeps a stale form, a script or a hand-written POST
  // from landing a station on a server the host did not assign. A video
  // station still chooses its own ingest — the assignment is an audio engine.
  if (user.role !== "admin" && user.streamingEngine) {
    const kind = body.kind === "video" ? "video" : "audio";
    if (kind === "audio") body.engine = user.streamingEngine;
  }

  // A plan sold by a hosting company covers a number of streams (stations).
  // Accounts with no plan attached — the operator's own — are not capped here.
  const allowance = await streamAllowance(user.id);
  if (allowance !== null && (await stationCount(user.id)) >= allowance) {
    return Response.json(
      {
        error: `This account's plan covers ${allowance} stream${allowance === 1 ? "" : "s"}, and they are all in use. Ask your host for a plan with more.`,
      },
      { status: 403 }
    );
  }

  // Validation, port allocation and directory setup live in createStation so
  // this route and the provisioning API (src/lib/provisioning.ts) cannot drift.
  try {
    const created = await createStation({
      userId: user.id,
      name: (body.name || "").trim(),
      engine: body.engine,
      kind: body.kind,
      mount: body.mount,
      maxListeners: body.maxListeners,
      bitrate: body.bitrate,
      autodj: body.autodj,
      hdAudio: body.hdAudio,
      diskQuotaMb: body.diskQuotaMb,
    });
    if ("error" in created) return Response.json({ error: created.error }, { status: 400 });
    const row = created.station;
    // Product analytics (feature 7) — fire-and-forget, never blocks creation.
    void capture("station_created", user.id, {
      stationId: row.id,
      engine: row.engine,
      kind: row.kind,
      autodjEnabled: row.autodjEnabled,
      hdAudio: row.hdAudio,
      diskQuotaMb: row.diskQuotaMb,
    });
    return Response.json({ station: row }, { status: 201 });
  } catch (err) {
    console.error("[stations] create failed:", err);
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}
