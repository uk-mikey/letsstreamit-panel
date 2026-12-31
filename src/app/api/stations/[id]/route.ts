import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { validSlug } from "@/lib/slug";
import { HD_BITRATE, parseDiskQuotaMb } from "@/lib/station-limits";
import { deleteStationRuntime, isIcecast, mountIssues, stationStatus, stopEngine } from "@/lib/streams";
import { ensureIngest, stopOverlayHls, stopRed5FreeHls, stopTestSignal } from "@/lib/video";
import { DEFAULT_MUSES_SKIN, validMusesSkin } from "@/lib/muses";
import {
  SOCIAL_PLATFORMS,
  normalizeSocialUrl,
  type SocialField,
  type SocialPlatform,
} from "@/lib/social";
import { isThemeId, normalizeThemeConfig, serializeThemeConfig } from "@/lib/themes";
import { recordAudit } from "@/lib/audit";

async function findStation(id: string, userId: string, admin: boolean) {
  const rows = await db()
    .select()
    .from(stations)
    .where(admin ? eq(stations.id, id) : and(eq(stations.id, id), eq(stations.userId, userId)))
    .limit(1);
  return rows[0] ?? null;
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const st = await findStation(id, user.id, user.role === "admin");
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });
  const status = await stationStatus(st);
  return Response.json({ station: st, runtime: status });
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const st = await findStation(id, user.id, user.role === "admin");
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  let body: {
    name?: string;
    maxListeners?: number;
    bitrate?: number;
    hdAudio?: boolean;
    diskQuotaMb?: number | null;
    mount?: string;
    tagline?: string;
    accent?: string;
    slug?: string;
    backgroundPreset?: string | null;
    theme?: { id?: unknown; accent?: unknown; radius?: unknown } | string | null;
    genre?: string;
    directoryOptIn?: boolean;
    musesEnabled?: boolean;
    musesSkin?: string;
    musesVolume?: number;
    musesAutoplay?: boolean;
    crossfade?: number;
    normalize?: boolean;
    noRepeatMinutes?: number;
    subscriberOnly?: boolean;
    ladder?: string;
    recordShows?: boolean;
    socialFacebook?: string | null;
    socialX?: string | null;
    socialYoutube?: string | null;
    socialInstagram?: string | null;
    socialWebsite?: string | null;
  };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  // Engine and plan limits belong to the panel administrator: an owner can read
  // the listener cap, bitrate, HD sound and disk allocation, but not set them.
  // The Settings form does not send them for an owner, so a request that really
  // changes one came from somewhere else — refuse it by name. A value identical
  // to what is stored is dropped instead of refused, so an older client that
  // echoes back the form it rendered still saves its other fields.
  if (user.role !== "admin") {
    const refused: string[] = [];
    if (typeof body.maxListeners === "number" && Math.floor(body.maxListeners) !== st.maxListeners)
      refused.push("max listeners");
    if (typeof body.bitrate === "number" && Math.floor(body.bitrate) !== st.bitrate)
      refused.push("bitrate");
    if (typeof body.hdAudio === "boolean" && body.hdAudio !== st.hdAudio) refused.push("HD sound");
    if (
      body.diskQuotaMb !== undefined &&
      parseDiskQuotaMb(body.diskQuotaMb) !== st.diskQuotaMb
    )
      refused.push("disk allocation");
    if (refused.length)
      return Response.json(
        { error: `Only a panel administrator can change these: ${refused.join(", ")}.` },
        { status: 403 }
      );
    delete body.maxListeners;
    delete body.bitrate;
    delete body.hdAudio;
    delete body.diskQuotaMb;
  }

  const patch: Partial<typeof stations.$inferInsert> = {};
  if (typeof body.name === "string") {
    const name = body.name.trim();
    if (!name || name.length > 60)
      return Response.json({ error: "Name must be 1-60 characters." }, { status: 400 });
    patch.name = name;
  }
  if (typeof body.maxListeners === "number") {
    if (body.maxListeners < 1 || body.maxListeners > 10000)
      return Response.json({ error: "Max listeners must be 1-10000." }, { status: 400 });
    patch.maxListeners = Math.floor(body.maxListeners);
  }
  // HD sound and the bitrate answer the same question, so they are settled
  // together: HD pins the encode to 320 kbps (hdAudio in src/lib/streams.ts),
  // and a request that asks for both HD and another bitrate is refused rather
  // than having one of the two silently win.
  if (typeof body.hdAudio === "boolean") {
    const hd = body.hdAudio && st.kind === "audio";
    if (hd && typeof body.bitrate === "number" && Math.floor(body.bitrate) !== HD_BITRATE) {
      return Response.json(
        { error: `HD sound pins the bitrate to ${HD_BITRATE} kbps — choose ${HD_BITRATE}, or turn HD off to pick another.` },
        { status: 400 }
      );
    }
    patch.hdAudio = hd;
    if (hd) patch.bitrate = HD_BITRATE;
  }
  if (typeof body.bitrate === "number") {
    if (!Number.isFinite(body.bitrate) || body.bitrate < 32 || body.bitrate > 320)
      return Response.json({ error: "Bitrate must be 32-320 kbps." }, { status: 400 });
    // Still HD after this request? Then the bitrate is already decided.
    const stillHd = typeof body.hdAudio === "boolean" ? patch.hdAudio : st.hdAudio;
    if (stillHd && Math.floor(body.bitrate) !== HD_BITRATE)
      return Response.json(
        { error: `This station has HD sound on, which pins the bitrate to ${HD_BITRATE} kbps. Turn HD off first.` },
        { status: 400 }
      );
    patch.bitrate = Math.floor(body.bitrate);
  }
  // Disk allocation: a number gives this station a budget of its own, null (or
  // 0/'') puts it back on the server-wide one. Clamped, never refused.
  if (body.diskQuotaMb !== undefined) patch.diskQuotaMb = parseDiskQuotaMb(body.diskQuotaMb);
  if (typeof body.mount === "string" && isIcecast(st.engine)) {
    const m = body.mount.trim();
    const mountIssue = mountIssues(m);
    if (mountIssue) return Response.json({ error: mountIssue }, { status: 400 });
    patch.mount = m;
  }
  if (typeof body.tagline === "string") {
    const t = body.tagline.trim();
    if (t.length > 140)
      return Response.json({ error: "Tagline must be 140 characters or fewer." }, { status: 400 });
    patch.tagline = t;
  }
  if (typeof body.accent === "string") {
    if (!/^#[0-9a-fA-F]{6}$/.test(body.accent.trim()))
      return Response.json({ error: "Accent must be a hex color like #ff6a1a." }, { status: 400 });
    patch.accent = body.accent.trim().toLowerCase();
  }
  // Public directory (src/app/stations): the genre shown beside the station and
  // the explicit opt-in that puts it there.
  if (typeof body.genre === "string") {
    const g = body.genre.trim();
    if (g.length > 40)
      return Response.json({ error: "Genre must be 40 characters or fewer." }, { status: 400 });
    patch.genre = g;
  }
  if (typeof body.directoryOptIn === "boolean") patch.directoryOptIn = body.directoryOptIn;
  if (typeof body.slug === "string") {
    const s = body.slug.trim().toLowerCase();
    if (!validSlug(s))
      return Response.json(
        { error: "Page address must be 1-48 chars: lowercase letters, digits, hyphens (no leading/trailing hyphen)." },
        { status: 400 }
      );
    const taken = await db().select({ id: stations.id }).from(stations).where(eq(stations.slug, s)).limit(1);
    if (taken[0] && taken[0].id !== st.id)
      return Response.json({ error: "That page address is already taken." }, { status: 409 });
    patch.slug = s;
  }
  if (body.backgroundPreset !== undefined) {
    if (body.backgroundPreset === null || body.backgroundPreset === "") {
      patch.backgroundPreset = null;
    } else if (typeof body.backgroundPreset === "string") {
      patch.backgroundPreset = body.backgroundPreset.trim().slice(0, 60);
    }
  }
  // Public page theme: a preset config, or null/'' to fall back to the
  // station default. Unknown presets are rejected rather than silently
  // replaced, so a typo in a client never repaints someone's public page.
  if (body.theme !== undefined) {
    const raw = body.theme;
    if (raw === null || raw === "") {
      patch.theme = null;
    } else if (typeof raw === "object") {
      const id = raw.id;
      if (id !== undefined && id !== null && !isThemeId(id))
        return Response.json({ error: "Unknown theme preset." }, { status: 400 });
      patch.theme = serializeThemeConfig(
        normalizeThemeConfig({ id, accent: raw.accent ?? null, radius: raw.radius })
      );
    } else {
      return Response.json(
        { error: "Theme must be a preset config or null." },
        { status: 400 }
      );
    }
  }
  // Muses Radio Player settings. The skin must be one Muses' own hosted
  // generator accepts, otherwise the emitted player would not render.
  if (typeof body.musesEnabled === "boolean") {
    patch.musesEnabled = body.musesEnabled && st.kind === "audio";
  }
  if (body.musesSkin !== undefined) {
    if (body.musesSkin === null || body.musesSkin === "") {
      patch.musesSkin = DEFAULT_MUSES_SKIN;
    } else if (typeof body.musesSkin === "string" && validMusesSkin(body.musesSkin)) {
      patch.musesSkin = body.musesSkin;
    } else {
      return Response.json({ error: "Unknown Muses skin." }, { status: 400 });
    }
  }
  if (typeof body.musesVolume === "number") {
    if (!Number.isFinite(body.musesVolume) || body.musesVolume < 0 || body.musesVolume > 100) {
      return Response.json({ error: "Muses volume must be 0-100." }, { status: 400 });
    }
    patch.musesVolume = Math.round(body.musesVolume);
  }
  if (typeof body.musesAutoplay === "boolean") patch.musesAutoplay = body.musesAutoplay;

  // Playback polish (F12), bitrate ladder (F13) and subscriber gating (F16).
  if (typeof body.crossfade === "number") {
    if (!Number.isFinite(body.crossfade) || body.crossfade < 0 || body.crossfade > 12)
      return Response.json({ error: "Crossfade must be 0-12 seconds." }, { status: 400 });
    patch.crossfade = Math.round(body.crossfade);
  }
  if (typeof body.normalize === "boolean") patch.normalize = body.normalize;
  if (typeof body.noRepeatMinutes === "number") {
    if (!Number.isFinite(body.noRepeatMinutes) || body.noRepeatMinutes < 0 || body.noRepeatMinutes > 1440)
      return Response.json({ error: "No-repeat window must be 0-1440 minutes." }, { status: 400 });
    patch.noRepeatMinutes = Math.round(body.noRepeatMinutes);
  }
  if (typeof body.subscriberOnly === "boolean") patch.subscriberOnly = body.subscriberOnly;
  if (typeof body.recordShows === "boolean") patch.recordShows = body.recordShows;
  if (typeof body.ladder === "string" && isIcecast(st.engine)) {
    const parts = body.ladder
      .split(",")
      .map((s) => Math.floor(Number(s.trim())))
      .filter((n) => Number.isFinite(n) && n >= 32 && n <= 320);
    if (parts.length > 4)
      return Response.json({ error: "Ladder supports at most 4 renditions." }, { status: 400 });
    patch.ladder = parts.join(",");
  }

  // Social links are stored already normalised (absolute https), so the
  // public page never has to interpret raw user input. Anything that cannot
  // be made a safe http(s) URL is rejected instead of being saved quietly.
  const SOCIAL_FIELDS = [
    ["socialFacebook", "facebook"],
    ["socialX", "x"],
    ["socialYoutube", "youtube"],
    ["socialInstagram", "instagram"],
    ["socialWebsite", "website"],
  ] as const satisfies readonly (readonly [SocialField, SocialPlatform])[];

  for (const [field, platform] of SOCIAL_FIELDS) {
    const raw = body[field];
    if (raw === undefined) continue;
    if (raw === null || raw === "") {
      patch[field] = null;
      continue;
    }
    const label = SOCIAL_PLATFORMS.find((p) => p.platform === platform)?.label ?? platform;
    const normalized = normalizeSocialUrl(platform, raw);
    if (!normalized) {
      return Response.json(
        { error: `${label} link must be a valid http(s) web address.` },
        { status: 400 }
      );
    }
    patch[field] = normalized;
  }
  if (Object.keys(patch).length === 0) return Response.json({ error: "Nothing to update." }, { status: 400 });

  const [row] = await db().update(stations).set(patch).where(eq(stations.id, st.id)).returning();
  // Audit trail (src/lib/audit.ts): which fields changed, never the values — a
  // settings change can include a password, and a log is not a place for one.
  await recordAudit({
    stationId: st.id,
    actorId: user.id,
    actorName: user.name || user.email,
    action: "station.settings",
    detail: `Changed ${Object.keys(patch).sort().join(", ")}.`,
  });
  return Response.json({ station: row });
}

export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const st = await findStation(id, user.id, user.role === "admin");
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  await stopEngine(st.id); // ensure processes are gone before cascade delete
  stopTestSignal(st.id);   // video test signal, if this was a video station
  if (st.kind === "video" && st.streamKey) {
    stopRed5FreeHls(st.streamKey);
    // Lower-third bridge (src/lib/video-overlay.ts), if this station ran one.
    stopOverlayHls(st.streamKey);
  }
  // No audit row for the deletion itself: station_audit cascades with the
  // station, so a row written here would be gone in the same statement. The
  // absence of the station is the record — Admin → Audit lists what remains.
  await db().delete(stations).where(eq(stations.id, st.id));
  await deleteStationRuntime(st.id);
  // Drop the deleted station's ingest path from the running config.
  if (st.kind === "video") await ensureIngest(st.engine);
  return Response.json({ ok: true });
}
