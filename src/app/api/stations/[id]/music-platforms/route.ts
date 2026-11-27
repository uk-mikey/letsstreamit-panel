import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import {
  MUSIC_PLATFORMS,
  clearMusicPlatform,
  musicPlatformConfig,
  musicPlatformLinksFor,
  saveMusicPlatform,
  type MusicPlatform,
} from "@/lib/music-platforms";

/**
 * Per-station SoundCloud & Mixcloud (features 14/15).
 *
 *   GET    /api/stations/<id>/music-platforms            → links + embed widgets
 *   PUT    /api/stations/<id>/music-platforms            → { platform, url?, token? }
 *   DELETE /api/stations/<id>/music-platforms?platform=  → unlink + forget token
 *
 * Owner (or site admin) only: the PUT/DELETE half can store an access token, so
 * it must not be reachable by DJ crew or by an API key. The GET response never
 * includes a token — only whether one is saved.
 */
async function ownedStation(id: string, userId: string, admin: boolean) {
  const rows = await db()
    .select()
    .from(stations)
    .where(admin ? eq(stations.id, id) : and(eq(stations.id, id), eq(stations.userId, userId)))
    .limit(1);
  return rows[0] ?? null;
}

function isPlatform(value: unknown): value is MusicPlatform {
  return MUSIC_PLATFORMS.some((p) => p.platform === value);
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const st = await ownedStation(id, user.id, user.role === "admin");
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  return Response.json({
    stationId: st.id,
    platforms: musicPlatformConfig(st),
    embeds: musicPlatformLinksFor(st),
    available: MUSIC_PLATFORMS.map((p) => ({
      platform: p.platform,
      label: p.label,
      placeholder: p.placeholder,
      docsUrl: p.docsUrl,
    })),
  });
}

export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const st = await ownedStation(id, user.id, user.role === "admin");
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  let body: { platform?: unknown; url?: unknown; token?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (!isPlatform(body.platform)) {
    return Response.json(
      { error: `platform must be one of: ${MUSIC_PLATFORMS.map((p) => p.platform).join(", ")}.` },
      { status: 400 }
    );
  }

  const result = await saveMusicPlatform(st.id, {
    platform: body.platform,
    url: body.url === undefined ? undefined : body.url === null ? null : String(body.url),
    token: body.token === undefined ? undefined : body.token === null ? null : String(body.token),
  });
  if (!result.ok) return Response.json({ error: result.error }, { status: 400 });

  const [row] = await db().select().from(stations).where(eq(stations.id, st.id)).limit(1);
  return Response.json({
    stationId: st.id,
    platforms: row ? musicPlatformConfig(row) : [],
    embeds: row ? musicPlatformLinksFor(row) : [],
  });
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const st = await ownedStation(id, user.id, user.role === "admin");
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const platform = new URL(req.url).searchParams.get("platform");
  if (!isPlatform(platform)) {
    return Response.json(
      { error: `platform must be one of: ${MUSIC_PLATFORMS.map((p) => p.platform).join(", ")}.` },
      { status: 400 }
    );
  }

  await clearMusicPlatform(st.id, platform);
  return Response.json({ ok: true, platform });
}
