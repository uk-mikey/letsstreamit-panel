import { and, eq, isNotNull } from "drizzle-orm";
import { notFound } from "next/navigation";
import { isResponse, requireUser, requireUserApi, type SessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { playlists, rotationRules, shows, stationCrew, stations } from "@/lib/schema";
import { getPortRange } from "@/lib/settings";
import {
  presetById,
  presetPlaylists,
  presetShows,
  presetThemeId,
  type StationPreset,
} from "@/lib/station-presets";
import { normalizeThemeConfig, serializeThemeConfig, themeById } from "@/lib/themes";
import {
  allocatePort,
  isIcecast,
  isShoutcast,
  mediaDir,
  mountIssues,
  newSourcePassword,
  normalizeMount,
  stationDir,
} from "@/lib/streams";
import { engineFromValue } from "@/lib/engines";
import { uniqueSlug } from "@/lib/slug";
import { HD_BITRATE, parseDiskQuotaMb } from "@/lib/station-limits";
import { ensureIngest, newStreamKey } from "@/lib/video";

type Station = typeof stations.$inferSelect;

/**
 * What this user may do with a station.
 *
 *  - `owner` — the account that created it: every tab, including settings,
 *    branding and deleting it.
 *  - `admin` — a site admin: same as owner.
 *  - `dj`    — crew invited via `station_crew` (src/lib/crew.ts): the
 *    operational tabs (overview, media, playlists, schedule, rotation, fans,
 *    analytics, going live) but not settings, branding or integrations.
 */
export type StationRole = "owner" | "admin" | "dj";

/**
 * What a caller may ask for when creating a station. Every field but `name`
 * and `userId` is optional and defaulted here, so the two callers that create
 * stations — POST /api/stations for a signed-in user, and the provisioning API
 * for a billing platform (src/lib/provisioning.ts) — validate and default
 * exactly once, in one place.
 */
export type NewStationInput = {
  userId: string;
  name: string;
  engine?: string;
  kind?: string;
  mount?: string;
  maxListeners?: number;
  bitrate?: number;
  autodj?: boolean;
  /** HD sound: pin the encode to 320 kbps / 48 kHz stereo (HD_BITRATE). */
  hdAudio?: boolean;
  /** This station's own media allocation in MB; null = the server-wide quota. */
  diskQuotaMb?: number | null;
  /**
   * A station preset (src/lib/station-presets.ts): a public theme, genre and
   * tagline, the shoutbox switch, empty starter playlists with rotation rules
   * and open show slots. Unknown ids are refused before a port is allocated.
   * A preset never chooses the name, engine, mount or port — those stay the
   * caller's answer.
   */
  preset?: string;
};

/**
 * Create a station: validate, allocate a port, mint a source password, reserve
 * the on-disk directories and (for video) make sure the RTMP ingest is up.
 *
 * Returns `{ error }` for anything the caller should be told about — a name
 * that is missing or too long, a bad mount, an absurd bitrate — and `{ station }`
 * once the row exists. Defaults deliberately mirror what the create form does,
 * so a station made by a billing module is indistinguishable from one made in
 * the panel.
 */
export type CreateStationResult =
  | { station: Station }
  | { error: string };

export async function createStation(input: NewStationInput): Promise<CreateStationResult> {
  const name = (input.name || "").trim();
  if (!name) return { error: "Station name is required." };
  if (name.length > 60) return { error: "Station name is too long." };

  // Resolve the preset before anything is allocated: an unknown id must fail
  // without leaving a port or a half-made station behind.
  const presetId = typeof input.preset === "string" ? input.preset.trim() : "";
  const preset = presetId ? presetById(presetId) : null;
  if (presetId && !preset) {
    return { error: "That station preset does not exist." };
  }

  const kind = input.kind === "video" ? "video" : "audio";
  // Which server serves this station. A radio station gets the engine it asked
  // for — Icecast 2, Icecast KH, DNAS 2 or the legacy 1.9.8 (anything unknown
  // falls back to Icecast 2) — while a video station gets MediaMTX, SRS, Red5 Free, Red5
  // Pro or NGINX RTMP, the ingests the panel runs. See src/lib/engines.ts
  // (`engineFromValue`), which the transfer bundles and the billing API share, so
  // an engine id can never mean two different things.
  const engine = engineFromValue(input.engine, kind);
  // A video station is fed by RTMP (OBS) and has no Icecast mount of its own;
  // the audio stream is the video's own audio track.
  const mount =
    kind === "video" ? "/" : isShoutcast(engine) ? "/" : normalizeMount(input.mount || "/stream");
  // The mount reaches the generated Icecast config and the Liquidsoap script.
  if (kind === "audio" && isIcecast(engine)) {
    const issue = mountIssues(mount);
    if (issue) return { error: issue };
  }

  const requested = input.maxListeners;
  const maxListeners =
    typeof requested === "number" && requested >= 1 && requested <= 10000
      ? Math.floor(requested)
      : 100;
  // Listen slots, HD sound and bitrate only affect the audio engine
  // (Liquidsoap); a video station's audio track is whatever OBS publishes.
  const hdAudio = kind === "audio" && input.hdAudio === true;
  // HD sound is a preset, not a hint: 320 kbps at 48 kHz stereo, which is what
  // the encoder does when the flag is set (mp3Encoder in src/lib/streams.ts).
  // Asking for HD *and* 96 kbps is two answers to one question, so HD wins and
  // the bitrate stored is the one the stream will actually use — the form shows
  // it pinned while HD is on, and PATCH refuses the contradiction later.
  const bitrate = hdAudio
    ? HD_BITRATE
    : typeof input.bitrate === "number" && Number.isFinite(input.bitrate)
      ? Math.floor(input.bitrate)
      : 128;
  if (bitrate < 32 || bitrate > 320) return { error: "Bitrate must be between 32 and 320 kbps." };
  const autodjEnabled = kind === "audio" && input.autodj === true;
  // Disk allocation: null keeps the server-wide quota (the default), a number
  // gives this station a budget of its own (src/lib/media-guard.ts,
  // stationQuotaBytes). Clamped rather than refused, like the server-wide one.
  const diskQuotaMb = parseDiskQuotaMb(input.diskQuotaMb);

  const { min, max } = await getPortRange();
  const port = await allocatePort(min, max);
  const sourcePassword = newSourcePassword();
  const streamKey = kind === "video" ? newStreamKey() : null;
  const slug = await uniqueSlug(name);
  // The preset's look is written with the station row itself, so a station is
  // never briefly created with the default look and then restyled. The accent
  // is left unset in the theme config on purpose: an unset accent means "the
  // theme's own colour" (stationTheme in src/lib/themes.ts), and the station's
  // accent column carries the same hex for badges and the panel.
  const presetTheme = preset
    ? {
        theme: serializeThemeConfig(
          normalizeThemeConfig({
            id: presetThemeId(preset),
            accent: null,
            radius: themeById(presetThemeId(preset)).radius,
          })
        ),
        accent: preset.accent,
        genre: preset.genre,
        tagline: preset.tagline,
        chatEnabled: preset.chatEnabled,
      }
    : {};
  const [row] = await db()
    .insert(stations)
    .values({
      userId: input.userId,
      name,
      engine,
      kind,
      streamKey,
      mount,
      port,
      sourcePassword,
      maxListeners,
      bitrate,
      hdAudio,
      diskQuotaMb,
      autodjEnabled,
      slug,
      ...presetTheme,
    })
    .returning();
  // Prepare directories up front so the first upload never races the engine.
  mediaDir(row.id);
  stationDir(row.id);
  // Starter playlists, their rotation rules and the open show slots. The
  // station already exists at this point, so a failure here is logged and the
  // station is still returned — an empty extra is not worth losing a station
  // (and its allocated port) over.
  if (preset) {
    try {
      await applyStationPreset(row.id, preset);
    } catch (err) {
      console.error("[stations] preset setup failed:", (err as Error).message);
    }
  }
  // Video stations need their chosen ingest path (and, for MediaMTX, its
  // generated config) before the first broadcast.
  if (kind === "video") await ensureIngest(engine);
  return { station: row };
}

/**
 * Write a preset's starter content onto a station that already exists: its
 * playlists, one always-on rotation rule per playlist (weighted by the
 * preset's shares so the AutoDJ mixes them as soon as music is uploaded) and
 * the weekly schedule's open slots (presenter left empty, ready to be claimed).
 *
 * One transaction: a station must not end up with two of three playlists or a
 * rotation rule pointing at a playlist that was never created.
 */
async function applyStationPreset(stationId: string, preset: StationPreset): Promise<void> {
  const starter = presetPlaylists(preset);
  const openShows = presetShows(preset);
  if (starter.length === 0 && openShows.length === 0) return;
  await db().transaction(async (tx) => {
    for (const pl of starter) {
      const [created] = await tx
        .insert(playlists)
        .values({ stationId, name: pl.name })
        .returning({ id: playlists.id });
      await tx.insert(rotationRules).values({
        stationId,
        playlistId: created.id,
        weight: pl.weight,
        // Every minute of every day, with the rule's default pick mode — the
        // preset is a starting mix, not a daypart planner.
        alwaysOn: true,
      });
    }
    if (openShows.length > 0) {
      await tx.insert(shows).values(
        openShows.map((s) => ({
          stationId,
          userId: null,
          title: s.title,
          description: s.description,
          dayOfWeek: s.day,
          startMinute: s.startMinute,
          endMinute: s.endMinute,
        }))
      );
    }
  });
}

/** Roles allowed to change ownership-level settings. */
const OWNS = new Set<StationRole>(["owner", "admin"]);

export function canManageStation(role: StationRole): boolean {
  return OWNS.has(role);
}

export function roleLabel(role: StationRole): string {
  if (role === "owner") return "Owner";
  if (role === "admin") return "Admin";
  return "DJ";
}

/**
 * Resolve a station *and* this user's role on it, or null when they have no
 * business there. Crew membership counts only once the invite is accepted.
 */
export async function stationAccess(
  user: SessionUser,
  id: string
): Promise<{ st: Station; role: StationRole } | null> {
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return null;
  if (user.role === "admin") return { st, role: "admin" };
  if (st.userId === user.id) return { st, role: "owner" };

  const crew = await db()
    .select({ id: stationCrew.id })
    .from(stationCrew)
    .where(
      and(
        eq(stationCrew.stationId, st.id),
        eq(stationCrew.userId, user.id),
        isNotNull(stationCrew.acceptedAt)
      )
    )
    .limit(1);
  return crew[0] ? { st, role: "dj" } : null;
}

/**
 * Auth + ownership guard shared by every station tab page
 * (/dashboard/stations/[id]/…). Admins may open any station, owners their own,
 * crew members the stations they were invited to. Anything else 404s — a
 * foreign station must not be distinguishable from a missing one.
 */
export async function requireStation(
  id: string
): Promise<{ user: SessionUser; st: Station; role: StationRole }> {
  const user = await requireUser();
  const access = await stationAccess(user, id);
  if (!access) notFound();
  return { user, st: access.st, role: access.role };
}

/**
 * API-side guard for the operational station routes (media, playlists,
 * AutoDJ, start/stop, go-live, stats). Resolves the station *and* the caller's
 * role, and returns the Response to send when they are signed out (401) or
 * have no access (404 — a foreign station must look missing).
 */
export async function requireStationApi(
  id: string,
  opts: { owner?: boolean } = {}
): Promise<{ user: SessionUser; st: Station; role: StationRole } | Response> {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const access = await stationAccess(user, id);
  if (!access || (opts.owner && !canManageStation(access.role)))
    return Response.json({ error: "Station not found." }, { status: 404 });
  return { user, st: access.st, role: access.role };
}

/**
 * Guard for the ownership-only tabs (settings, branding, integrations, crew):
 * crew members get the 404 page, exactly as if the station were not theirs.
 */
export async function requireStationOwner(
  id: string
): Promise<{ user: SessionUser; st: Station; role: StationRole }> {
  const ctx = await requireStation(id);
  if (!canManageStation(ctx.role)) notFound();
  return ctx;
}
