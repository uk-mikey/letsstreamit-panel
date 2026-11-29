import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { recordListenerHit } from "@/lib/history";
import { activeMembership, stationHasTiers } from "@/lib/memberships";
import { isIcecast } from "@/lib/streams";
import { isHlsEngine } from "@/lib/engines";
import { capture } from "@/lib/analytics";
import { stationCapacity } from "@/lib/capacity";
import { verifyStreamToken } from "@/lib/stream-token";

/**
 * Public HTTPS stream proxy — the "SSL back end" listener path.
 * Browsers (and embeds on any origin) play the station over the platform's
 * TLS-terminated origin while we relay bytes from the local engine with
 * Range passthrough and no buffering.
 */
export const dynamic = "force-dynamic";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-encoding",
]);

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  // Signed tune-in token (members-only streams): a short-lived URL minted by
  // /api/stations/<id>/stream-token for a member, so a player that cannot send a
  // session cookie — a native app, a hardware radio, VLC — can still tune in.
  // The token is scoped to this station, expires on its own, and is only ever
  // minted after the same membership check the proxy applies below.
  const token = new URL(req.url).searchParams.get("token");
  const tokenUser = token ? verifyStreamToken(st.sourcePassword, st.id, token) : null;
  if (token && !tokenUser) {
    return Response.json(
      { error: "This tune-in link is not valid any more. Get a fresh one from the station." },
      { status: 403 }
    );
  }

  // Capacity guard: a station at its listener limit answers with a sentence and
  // Retry-After instead of an engine failure the player cannot explain. The
  // owner and admins are exempt, so a full station can still be checked by the
  // people running it.
  const capacity = await stationCapacity(st);
  if (capacity.full) {
    const user = await getCurrentUser();
    if (!user || (user.role !== "admin" && user.id !== st.userId)) {
      return Response.json(
        { error: "This station is at its listener limit right now. Try again in a moment.", capacity: true },
        {
          status: 503,
          headers: {
            "Retry-After": String(capacity.retryAfterSeconds),
            "Access-Control-Allow-Origin": "*",
          },
        }
      );
    }
  }

  // Subscriber-only gating (F16) with listener memberships (feature 1):
  // signed-in listeners get in; when the station actually sells memberships,
  // everyone except the owner/admin needs an active one. A valid signed token
  // stands in for the session here, which is the whole point of minting one.
  if (st.subscriberOnly && !tokenUser) {
    const user = await getCurrentUser();
    if (!user) {
      return Response.json(
        { error: "This station is for subscribers only. Sign in to listen." },
        { status: 401 }
      );
    }
    const privileged = user.role === "admin" || user.id === st.userId;
    if (!privileged && (await stationHasTiers(st.id))) {
      const member = await activeMembership(user.id, st.id);
      if (!member) {
        return Response.json(
          { error: "A listener membership is required to hear this station." },
          { status: 402 }
        );
      }
    }
  }

  // Listener analytics (F17): one hit per connection, best effort.
  void recordListenerHit(st.id, req.headers);
  // Product analytics (feature 7) — how many people actually press play.
  void capture("tune_in", "listener", { stationId: st.id, stationName: st.name, engine: st.engine });

  const requested = new URL(req.url).searchParams.get("bitrate");
  const allowed = (st.ladder || "").split(",").map(Number).filter((n) => Number.isInteger(n) && n >= 32 && n < st.bitrate);
  if (
    requested !== null &&
    (!isIcecast(st.engine) ||
      isHlsEngine(st.engine) ||
      !/^\d+$/.test(requested) ||
      !allowed.includes(Number(requested)))
  )
    return Response.json({ error: "This bitrate is not configured." }, { status: 400 });
  const mount = `${st.mount}${requested ? `_${Number(requested)}` : ""}`;
  const candidates =
    isIcecast(st.engine)
      ? [`http://127.0.0.1:${st.port}${mount}`]
      : [`http://127.0.0.1:${st.port}/`, `http://127.0.0.1:${st.port}/;stream`];

  const headers: Record<string, string> = {};
  const range = req.headers.get("range");
  if (range) headers["range"] = range;
  // In-stream metadata: the *client* asks with `Icy-MetaData: 1`, and the
  // engine answers with the `icy-metaint` interval it is about to interleave
  // (that response header is relayed below). The ask has to survive the proxy,
  // because a player only ever sees a track title if it was asked for — reading
  // `icy-metaint` off the request passed nothing, so every player through this
  // proxy got audio with no metadata at all.
  const icyAsk = req.headers.get("icy-metadata");
  if (icyAsk) headers["icy-metadata"] = icyAsk;

  const ctrl = new AbortController();
  // Only bound the *connection* phase; once headers arrive the body may
  // stream indefinitely. Client disconnect aborts the relay.
  const timer = setTimeout(() => ctrl.abort(), 8000);
  const onAbort = () => ctrl.abort();
  req.signal.addEventListener("abort", onAbort);

  let upstream: Response | null = null;
  try {
    for (const url of candidates) {
      try {
        const res = await fetch(url, { headers, signal: ctrl.signal, cache: "no-store" });
        if (res.ok && res.body) {
          upstream = res;
          break;
        }
        res.body?.cancel().catch(() => {});
      } catch {
        /* try next candidate */
      }
    }
  } finally {
    clearTimeout(timer);
  }

  if (!upstream) {
    req.signal.removeEventListener("abort", onAbort);
    return Response.json(
      { error: "Stream is offline. Start the station (or AutoDJ) first." },
      { status: 502 }
    );
  }

  const outHeaders = new Headers({ "Access-Control-Allow-Origin": "*" });
  upstream.headers.forEach((value, key) => {
    if (!HOP_BY_HOP.has(key.toLowerCase())) outHeaders.set(key, value);
  });
  outHeaders.set("Cache-Control", "no-store, no-cache");

  const body = upstream.body;
  const cleanup = () => {
    req.signal.removeEventListener("abort", onAbort);
    body?.cancel().catch(() => {});
  };
  // Free the upstream connection when the client goes away.
  req.signal.addEventListener("abort", cleanup, { once: true });

  return new Response(body, { status: upstream.status, headers: outHeaders });
}
