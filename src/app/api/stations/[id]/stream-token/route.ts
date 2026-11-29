import { eq } from "drizzle-orm";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { activeMembership, stationHasTiers } from "@/lib/memberships";
import { mintStreamToken, DEFAULT_STREAM_TOKEN_TTL } from "@/lib/stream-token";

/**
 * Mint a signed tune-in URL for a members-only station.
 *
 * The web player never needs this — it carries the session cookie, so the proxy
 * checks the membership directly. This exists for everything that cannot: a
 * native listener app, a hardware radio, a VLC playlist handed to a member. The
 * URL expires in an hour, is scoped to one station, and is refused outright for
 * a station that is not members-only (there is nothing to protect).
 */
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  if (!st.subscriberOnly) {
    return Response.json(
      { error: "This station is not members-only, so its stream needs no token." },
      { status: 409 }
    );
  }

  const user = await getCurrentUser();
  if (!user) {
    return Response.json({ error: "Sign in to get a tune-in link." }, { status: 401 });
  }

  // Same rule the proxy applies to a cookie-bearing request, so a token can
  // never grant something the browser proxy would refuse.
  const privileged = user.role === "admin" || user.id === st.userId;
  if (!privileged && (await stationHasTiers(st.id))) {
    const member = await activeMembership(user.id, st.id);
    if (!member) {
      return Response.json(
        { error: "A listener membership is required for this station." },
        { status: 402 }
      );
    }
  }

  const { token, expiresAt } = mintStreamToken(st.sourcePassword, {
    stationId: st.id,
    userId: user.id,
    ttlSeconds: DEFAULT_STREAM_TOKEN_TTL,
  });

  return Response.json(
    {
      token,
      expiresAt: new Date(expiresAt).toISOString(),
      // Relative on purpose: the panel may be reached by several hostnames, and
      // the caller already knows which one it used.
      url: `/api/stations/${st.id}/stream?token=${encodeURIComponent(token)}`,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
