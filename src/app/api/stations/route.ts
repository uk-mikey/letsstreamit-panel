import { NextRequest } from "next/server";
import { asc, eq } from "drizzle-orm";
import { isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { stations, users } from "@/lib/schema";
import { capture } from "@/lib/analytics";
import { createStation } from "@/lib/stations";
import { stationCount, streamAllowance } from "@/lib/provisioning";
import { panelLicenseActive, panelLicenseLockedResponse } from "@/lib/panel-license";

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

  // A locked panel creates no stations, including by an administrator. The
  // create page is already behind the dashboard gate; this covers direct POSTs.
  if (!(await panelLicenseActive())) return panelLicenseLockedResponse();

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
    /** The account that will own the station — administrators only. */
    userId?: string;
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
    // Building a station for somebody else is an administrator's action, so
    // every other caller's `userId` is dropped before it can reach
    // createStation; the form at Admin → New station is the only one that
    // sends it.
    delete body.userId;
  }

  // Who the station belongs to. An administrator can create one for any
  // account (Admin → New station): it is owned by that account from the first
  // row, and the operator still reaches it through the admin role's access to
  // every station. A suspended or missing account is refused here rather than
  // left with a station nobody can sign in to.
  let owner = { id: user.id, streamingEngine: user.streamingEngine ?? "" };
  if (typeof body.userId === "string" && body.userId && body.userId !== user.id) {
    const rows = await db()
      .select({ id: users.id, suspended: users.suspended, streamingEngine: users.streamingEngine })
      .from(users)
      .where(eq(users.id, body.userId))
      .limit(1);
    const target = rows[0];
    if (!target) return Response.json({ error: "That account does not exist." }, { status: 404 });
    if (target.suspended) {
      return Response.json(
        { error: "That account is suspended — unsuspend it before creating a station for it." },
        { status: 400 }
      );
    }
    owner = { id: target.id, streamingEngine: target.streamingEngine };
  }

  // A streaming server assigned to an account (Admin → Users) decides what
  // serves its new radio stations. For the account's own request the
  // assignment always wins, and the create form shows it as fixed. When an
  // administrator builds the station, it applies only if they left the engine
  // unspecified — their picker is the deliberate answer — which keeps a script
  // or a hand-written POST from landing on a server the host did not assign.
  // A video station still chooses its own ingest; the assignment is an audio
  // engine.
  const kind = body.kind === "video" ? "video" : "audio";
  const assigned = user.role === "admin" ? (body.engine ? "" : owner.streamingEngine) : owner.streamingEngine;
  if (kind === "audio" && assigned) body.engine = assigned;

  // A plan sold by a hosting company covers a number of streams (stations).
  // The cap follows the account that owns the stations, so a station created
  // on somebody's behalf counts against their plan, not the operator's.
  const allowance = await streamAllowance(owner.id);
  if (allowance !== null && (await stationCount(owner.id)) >= allowance) {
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
      userId: owner.id,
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
    if ("error" in created) {
      const locked = created.code === "license_required";
      return Response.json(
        { error: created.error, ...(locked ? { code: "license_required" } : {}) },
        { status: locked ? 402 : 400 }
      );
    }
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
