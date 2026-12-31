/**
 * Station groups — one owner groups several of their stations so one playlist,
 * schedule, rotation or live source is applied to all of them at once.
 *
 * A family of stations (a main channel and its spin-offs) otherwise means
 * repeating the same steps in each station's tabs. A group records which
 * stations belong together and which one is the main station; the operations
 * here copy the programming from a source member to every other member and
 * report what happened on each one, because one target failing (a missing
 * track, a full rotation) must not stop the rest.
 *
 * Ownership lives here, not only in the route: every operation checks that the
 * group and every station involved belong to the caller. Crew access to a
 * station is not permission to reprogram it.
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { index, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { db } from "./db";
import { listenerStats, mediaFiles, playlistItems, playlists, stations, users } from "./schema";
import { applyTemplate } from "./network";
import { refreshRotationFor } from "./rotation";
import { radioAutomation, saveRadioAutomation } from "./radio-tools";
import { assertPublicHttpUrl } from "./net-guard";
import { appUrl } from "./mailer";

/** Group members: the main station and the stations that follow it. */
export const stationGroups = pgTable(
  "station_groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // The station other members relay when their own AutoDJ has nothing to play.
    mainStationId: uuid("main_station_id").references(() => stations.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`now()`),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().default(sql`now()`),
  },
  (t) => [index("station_groups_user_idx").on(t.userId)]
);

export const stationGroupMembers = pgTable(
  "station_group_members",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => stationGroups.id, { onDelete: "cascade" }),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.groupId, t.stationId], name: "station_group_members_pkey" }),
    index("station_group_members_station_idx").on(t.stationId),
  ]
);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_NAME = 80;
const MAX_MEMBERS = 20;
/** playlists.name is capped at 60 characters by the playlists route. */
const PLAYLIST_NAME_MAX = 60;

export type OwnedStation = {
  id: string;
  name: string;
  status: string;
  kind: string;
};

export type GroupStation = OwnedStation & { listeners: number | null };

export type GroupView = {
  id: string;
  name: string;
  mainStationId: string | null;
  createdAt: string;
  stations: GroupStation[];
};

/** One target station's outcome of an applied operation. */
export type ApplyOutcome = {
  stationId: string;
  stationName: string;
  ok: boolean;
  detail: string;
};

export type GroupError = { ok: false; error: string };

/** The stations this account owns — the only ones it may put in a group. */
export async function ownedStations(userId: string): Promise<OwnedStation[]> {
  return db()
    .select({ id: stations.id, name: stations.name, status: stations.status, kind: stations.kind })
    .from(stations)
    .where(eq(stations.userId, userId))
    .orderBy(asc(stations.name));
}

function parseStationIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const ids: string[] = [];
  for (const value of raw) {
    if (typeof value !== "string" || !UUID_RE.test(value)) return null;
    if (!ids.includes(value)) ids.push(value);
  }
  return ids;
}

function parseName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim();
  if (!name || name.length > MAX_NAME) return null;
  return name;
}

/** All groups this account owns, with their member stations. */
export async function listGroups(userId: string): Promise<GroupView[]> {
  const rows = await db()
    .select()
    .from(stationGroups)
    .where(eq(stationGroups.userId, userId))
    .orderBy(asc(stationGroups.createdAt));
  if (rows.length === 0) return [];

  const memberRows = await db()
    .select({
      groupId: stationGroupMembers.groupId,
      id: stations.id,
      name: stations.name,
      status: stations.status,
      kind: stations.kind,
    })
    .from(stationGroupMembers)
    .innerJoin(stations, eq(stations.id, stationGroupMembers.stationId))
    .where(
      inArray(
        stationGroupMembers.groupId,
        rows.map((g) => g.id)
      )
    )
    .orderBy(asc(stations.name));

  // Latest listener sample per member: one batch, newest first, first row wins.
  const stationIds = [...new Set(memberRows.map((m) => m.id))];
  const latest = new Map<string, number>();
  if (stationIds.length > 0) {
    const samples = await db()
      .select({ stationId: listenerStats.stationId, listeners: listenerStats.listeners })
      .from(listenerStats)
      .where(inArray(listenerStats.stationId, stationIds))
      .orderBy(desc(listenerStats.ts))
      .limit(5000);
    for (const s of samples) {
      if (!latest.has(s.stationId)) latest.set(s.stationId, s.listeners);
    }
  }

  return rows.map((g) => ({
    id: g.id,
    name: g.name,
    mainStationId: g.mainStationId,
    createdAt: g.createdAt.toISOString(),
    stations: memberRows
      .filter((m) => m.groupId === g.id)
      .map((m) => ({
        id: m.id,
        name: m.name,
        status: m.status,
        kind: m.kind,
        listeners: latest.get(m.id) ?? null,
      })),
  }));
}

type GroupWithMembers = {
  group: { id: string; userId: string; name: string; mainStationId: string | null };
  members: { id: string; name: string; status: string; kind: string }[];
};

/** Load a group and its members, only when it belongs to the caller. */
async function loadGroup(userId: string, groupId: string): Promise<GroupWithMembers | GroupError> {
  if (!UUID_RE.test(groupId)) return { ok: false, error: "Group not found." };
  const rows = await db()
    .select({
      id: stationGroups.id,
      userId: stationGroups.userId,
      name: stationGroups.name,
      mainStationId: stationGroups.mainStationId,
    })
    .from(stationGroups)
    .where(and(eq(stationGroups.id, groupId), eq(stationGroups.userId, userId)))
    .limit(1);
  const group = rows[0];
  if (!group) return { ok: false, error: "Group not found." };
  const members = await db()
    .select({ id: stations.id, name: stations.name, status: stations.status, kind: stations.kind })
    .from(stationGroupMembers)
    .innerJoin(stations, eq(stations.id, stationGroupMembers.stationId))
    .where(eq(stationGroupMembers.groupId, group.id))
    .orderBy(asc(stations.name));
  return { group, members };
}

function isError(value: unknown): value is GroupError {
  return typeof value === "object" && value !== null && (value as GroupError).ok === false;
}

/** Confirm every id is a station the caller owns. */
async function ownedIds(userId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db()
    .select({ id: stations.id })
    .from(stations)
    .where(and(eq(stations.userId, userId), inArray(stations.id, ids)));
  return new Set(rows.map((r) => r.id));
}

export type CreateGroupResult = { ok: true; groupId: string } | GroupError;

export async function createGroup(
  userId: string,
  input: { name: unknown; stationIds: unknown }
): Promise<CreateGroupResult> {
  const name = parseName(input.name);
  if (!name) return { ok: false, error: `Group name must be 1-${MAX_NAME} characters.` };
  const stationIds = parseStationIds(input.stationIds);
  if (!stationIds || stationIds.length === 0) {
    return { ok: false, error: "Choose at least one of your stations." };
  }
  if (stationIds.length > MAX_MEMBERS) {
    return { ok: false, error: `A group holds at most ${MAX_MEMBERS} stations.` };
  }
  const owned = await ownedIds(userId, stationIds);
  if (owned.size !== stationIds.length) {
    return { ok: false, error: "Choose only stations you own." };
  }

  const groupId = await db().transaction(async (tx) => {
    const [group] = await tx
      .insert(stationGroups)
      .values({ userId, name, mainStationId: stationIds[0] })
      .returning({ id: stationGroups.id });
    await tx
      .insert(stationGroupMembers)
      .values(stationIds.map((stationId) => ({ groupId: group.id, stationId })));
    return group.id;
  });
  return { ok: true, groupId };
}

export type UpdateGroupPatch = {
  name?: unknown;
  mainStationId?: unknown;
  stationIds?: unknown;
};

export async function updateGroup(
  userId: string,
  groupId: string,
  patch: UpdateGroupPatch
): Promise<{ ok: true } | GroupError> {
  const loaded = await loadGroup(userId, groupId);
  if (isError(loaded)) return loaded;
  const { group, members } = loaded;

  let nextName = group.name;
  if (patch.name !== undefined) {
    const parsed = parseName(patch.name);
    if (!parsed) return { ok: false, error: `Group name must be 1-${MAX_NAME} characters.` };
    nextName = parsed;
  }

  let nextIds = members.map((m) => m.id);
  if (patch.stationIds !== undefined) {
    const parsed = parseStationIds(patch.stationIds);
    if (!parsed || parsed.length === 0) return { ok: false, error: "Choose at least one of your stations." };
    if (parsed.length > MAX_MEMBERS) {
      return { ok: false, error: `A group holds at most ${MAX_MEMBERS} stations.` };
    }
    const owned = await ownedIds(userId, parsed);
    if (owned.size !== parsed.length) return { ok: false, error: "Choose only stations you own." };
    nextIds = parsed;
  }

  // Keep the main station consistent with the membership: an explicit pick must
  // be a member; a removed main station falls back to the first remaining one.
  let nextMain: string | null = group.mainStationId;
  if (patch.mainStationId !== undefined) {
    if (patch.mainStationId === null || patch.mainStationId === "") {
      nextMain = nextIds[0] ?? null;
    } else if (typeof patch.mainStationId === "string" && nextIds.includes(patch.mainStationId)) {
      nextMain = patch.mainStationId;
    } else {
      return { ok: false, error: "The main station must be a member of the group." };
    }
  }
  if (nextMain && !nextIds.includes(nextMain)) nextMain = nextIds[0] ?? null;

  await db().transaction(async (tx) => {
    await tx
      .update(stationGroups)
      .set({ name: nextName, mainStationId: nextMain, updatedAt: new Date() })
      .where(and(eq(stationGroups.id, group.id), eq(stationGroups.userId, userId)));
    if (patch.stationIds !== undefined) {
      await tx.delete(stationGroupMembers).where(eq(stationGroupMembers.groupId, group.id));
      await tx
        .insert(stationGroupMembers)
        .values(nextIds.map((stationId) => ({ groupId: group.id, stationId })));
    }
  });
  return { ok: true };
}

export async function deleteGroup(userId: string, groupId: string): Promise<{ ok: true } | GroupError> {
  if (!UUID_RE.test(groupId)) return { ok: false, error: "Group not found." };
  const deleted = await db()
    .delete(stationGroups)
    .where(and(eq(stationGroups.id, groupId), eq(stationGroups.userId, userId)))
    .returning({ id: stationGroups.id });
  return deleted.length > 0 ? { ok: true } : { ok: false, error: "Group not found." };
}

/** The library file's name — how a track is matched between two stations. */
function trackKey(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return (parts[parts.length - 1] || "").trim().toLowerCase();
}

function playlistCopyName(sourceName: string, sourceStationName: string): string {
  const station = sourceStationName.trim().slice(0, 20);
  const suffix = ` (from ${station})`;
  const base = sourceName.trim().slice(0, Math.max(1, PLAYLIST_NAME_MAX - suffix.length));
  return `${base}${suffix}`.slice(0, PLAYLIST_NAME_MAX);
}

/**
 * Copy one playlist from a member station to every other member of the group.
 *
 * A playlist item points at a row in the *source* station's library, so the
 * same id cannot be reused on a target: each track is matched by file name
 * against the target's own library, and tracks the target does not have are
 * skipped and counted. The copy is named "<playlist> (from <station>)" and an
 * existing copy with that name is replaced, so applying twice updates it
 * instead of piling up duplicates.
 */
export async function applyPlaylist(
  userId: string,
  groupId: string,
  sourceStationId: string,
  playlistId: string
): Promise<{ ok: true; results: ApplyOutcome[] } | GroupError> {
  if (!UUID_RE.test(sourceStationId) || !UUID_RE.test(playlistId)) {
    return { ok: false, error: "Choose a source station and a playlist." };
  }
  const loaded = await loadGroup(userId, groupId);
  if (isError(loaded)) return loaded;
  const { members } = loaded;
  const sourceStation = members.find((m) => m.id === sourceStationId);
  if (!sourceStation) return { ok: false, error: "The source station is not in this group." };

  const [sourcePlaylist] = await db()
    .select()
    .from(playlists)
    .where(and(eq(playlists.id, playlistId), eq(playlists.stationId, sourceStationId)))
    .limit(1);
  if (!sourcePlaylist) return { ok: false, error: "Playlist not found on that station." };

  const items = await db()
    .select({ mediaId: playlistItems.mediaId, position: playlistItems.position })
    .from(playlistItems)
    .where(eq(playlistItems.playlistId, sourcePlaylist.id))
    .orderBy(asc(playlistItems.position));
  if (items.length === 0) return { ok: false, error: "That playlist has no tracks to copy." };

  const mediaIds = [...new Set(items.map((i) => i.mediaId))];
  const sourceMedia = await db()
    .select({ id: mediaFiles.id, path: mediaFiles.path })
    .from(mediaFiles)
    .where(inArray(mediaFiles.id, mediaIds));
  const keyById = new Map(sourceMedia.map((m) => [m.id, trackKey(m.path)]));

  const targets = members.filter((m) => m.id !== sourceStationId);
  if (targets.length === 0) {
    return { ok: false, error: "A group needs at least one other station to copy to." };
  }

  const copyName = playlistCopyName(sourcePlaylist.name, sourceStation.name);
  const results: ApplyOutcome[] = [];

  for (const target of targets) {
    try {
      const targetMedia = await db()
        .select({ id: mediaFiles.id, path: mediaFiles.path })
        .from(mediaFiles)
        .where(eq(mediaFiles.stationId, target.id));
      const byKey = new Map<string, string>();
      for (const m of targetMedia) {
        const key = trackKey(m.path);
        if (key && !byKey.has(key)) byKey.set(key, m.id);
      }

      // Same order as the source; a track appears at most once per playlist
      // (playlist_items has a (playlist, media) primary key).
      const copied: { mediaId: string; position: number }[] = [];
      const used = new Set<string>();
      let skipped = 0;
      for (const item of items) {
        const key = keyById.get(item.mediaId);
        const match = key ? byKey.get(key) : undefined;
        if (!match || used.has(match)) {
          skipped += 1;
          continue;
        }
        used.add(match);
        copied.push({ mediaId: match, position: copied.length });
      }

      if (copied.length === 0) {
        results.push({
          stationId: target.id,
          stationName: target.name,
          ok: false,
          detail: `None of the ${items.length} track(s) are in this station's library; nothing changed.`,
        });
        continue;
      }

      const existing = (
        await db()
          .select({ id: playlists.id, name: playlists.name })
          .from(playlists)
          .where(eq(playlists.stationId, target.id))
      ).find((p) => p.name.trim().toLowerCase() === copyName.toLowerCase());

      await db().transaction(async (tx) => {
        let targetPlaylistId: string;
        if (existing) {
          targetPlaylistId = existing.id;
          await tx
            .update(playlists)
            .set({ name: copyName, playbackMode: sourcePlaylist.playbackMode })
            .where(eq(playlists.id, existing.id));
          await tx.delete(playlistItems).where(eq(playlistItems.playlistId, existing.id));
        } else {
          const [created] = await tx
            .insert(playlists)
            .values({
              stationId: target.id,
              name: copyName,
              playbackMode: sourcePlaylist.playbackMode,
            })
            .returning({ id: playlists.id });
          targetPlaylistId = created.id;
        }
        await tx
          .insert(playlistItems)
          .values(copied.map((item) => ({ playlistId: targetPlaylistId, mediaId: item.mediaId, position: item.position })));
      });

      // The queue follows the playlist change now rather than at the next tick,
      // the same as saving a playlist in the station's own tab.
      if (target.kind === "audio") await refreshRotationFor(target.id, { rebuild: true });

      results.push({
        stationId: target.id,
        stationName: target.name,
        ok: true,
        detail: `${existing ? "Updated" : "Created"} "${copyName}": ${copied.length} of ${items.length} track(s) copied${
          skipped ? `, ${skipped} not in this station's library` : ""
        }.`,
      });
    } catch (err) {
      results.push({
        stationId: target.id,
        stationName: target.name,
        ok: false,
        detail: (err as Error).message || "Copy failed.",
      });
    }
  }
  return { ok: true, results };
}

async function applyGroupTemplate(
  userId: string,
  groupId: string,
  sourceStationId: string,
  kind: "schedule" | "rotation"
): Promise<{ ok: true; results: ApplyOutcome[] } | GroupError> {
  if (!UUID_RE.test(sourceStationId)) return { ok: false, error: "Choose a source station." };
  const loaded = await loadGroup(userId, groupId);
  if (isError(loaded)) return loaded;
  const { members } = loaded;
  if (!members.some((m) => m.id === sourceStationId)) {
    return { ok: false, error: "The source station is not in this group." };
  }
  const targets = members.filter((m) => m.id !== sourceStationId);
  if (targets.length === 0) {
    return { ok: false, error: "A group needs at least one other station to copy to." };
  }
  try {
    const applied = await applyTemplate(
      sourceStationId,
      targets.map((t) => t.id),
      kind
    );
    const nameById = new Map(targets.map((t) => [t.id, t.name]));
    const results: ApplyOutcome[] = applied.map((r) => {
      const name = nameById.get(r.stationId) ?? r.stationName;
      if (kind === "schedule") {
        return {
          stationId: r.stationId,
          stationName: name,
          ok: true,
          detail: `Copied ${r.copied} show(s); this station's previous schedule was replaced.`,
        };
      }
      if (r.copied === 0 && r.skipped > 0) {
        return {
          stationId: r.stationId,
          stationName: name,
          ok: false,
          detail: `No rule copied: no playlist here has the same name (${r.skipped} skipped), so this station's own rules were kept.`,
        };
      }
      return {
        stationId: r.stationId,
        stationName: name,
        ok: true,
        detail: `Copied ${r.copied} rule(s)${r.skipped ? `, ${r.skipped} skipped for a missing playlist` : ""}.`,
      };
    });
    return { ok: true, results };
  } catch (err) {
    return { ok: false, error: (err as Error).message || "Copy failed." };
  }
}

/** Copy the source member's weekly schedule to every other member. */
export function applySchedule(
  userId: string,
  groupId: string,
  sourceStationId: string
): Promise<{ ok: true; results: ApplyOutcome[] } | GroupError> {
  return applyGroupTemplate(userId, groupId, sourceStationId, "schedule");
}

/** Copy the source member's rotation rules to every other member. */
export function applyRotation(
  userId: string,
  groupId: string,
  sourceStationId: string
): Promise<{ ok: true; results: ApplyOutcome[] } | GroupError> {
  return applyGroupTemplate(userId, groupId, sourceStationId, "rotation");
}

/**
 * Point every other member's backup stream at the main station's stream, so a
 * member whose own AutoDJ has nothing to play falls back to the main station's
 * audio (the station-local backup source in src/lib/radio-tools.ts).
 *
 * The backup URL is validated the same way the station's own Tools tab does
 * (a public http/https address), and — like there — the engine only picks it
 * up after the member's AutoDJ is restarted; the result says so.
 */
export async function applyRelay(
  userId: string,
  groupId: string,
  mainStationId: string | null | undefined,
  origin?: string
): Promise<{ ok: true; results: ApplyOutcome[] } | GroupError> {
  const loaded = await loadGroup(userId, groupId);
  if (isError(loaded)) return loaded;
  const { group, members } = loaded;
  const mainId = typeof mainStationId === "string" && mainStationId ? mainStationId : group.mainStationId;
  const main = members.find((m) => m.id === mainId);
  if (!main) return { ok: false, error: "Choose a main station in this group first." };
  const targets = members.filter((m) => m.id !== main.id);
  if (targets.length === 0) {
    return { ok: false, error: "A group needs at least one other station to relay the main station." };
  }
  if (main.kind !== "audio") {
    return { ok: false, error: "The main station must be an audio station: the backup source plays audio." };
  }

  let base = (origin || "").trim().replace(/\/+$/, "");
  if (!base) base = (await appUrl()).trim().replace(/\/+$/, "");
  if (!base) {
    return {
      ok: false,
      error: "The panel has no public address. Set the public address in Admin → Server settings (or APP_URL) first.",
    };
  }
  const backupUrl = `${base}/api/stations/${main.id}/stream`;
  const valid = await assertPublicHttpUrl(backupUrl);
  if (!valid.ok) {
    return { ok: false, error: `The main station's stream URL cannot be used as a backup source: ${valid.error}` };
  }

  const results: ApplyOutcome[] = [];
  for (const target of targets) {
    try {
      const current = await radioAutomation(target.id);
      await saveRadioAutomation(target.id, { ...current, backupUrl });
      results.push({
        stationId: target.id,
        stationName: target.name,
        ok: true,
        detail: `Backup stream set to "${main.name}". Restart this station's AutoDJ to apply it.`,
      });
    } catch (err) {
      results.push({
        stationId: target.id,
        stationName: target.name,
        ok: false,
        detail: (err as Error).message || "Could not save the backup stream.",
      });
    }
  }
  return { ok: true, results };
}

/** Playlists of one member station, for the group page's copy picker. */
export async function memberPlaylists(
  userId: string,
  groupId: string,
  stationId: string
): Promise<{ ok: true; playlists: { id: string; name: string; itemCount: number; playbackMode: string }[] } | GroupError> {
  if (!UUID_RE.test(stationId)) return { ok: false, error: "Choose a source station." };
  const loaded = await loadGroup(userId, groupId);
  if (isError(loaded)) return loaded;
  if (!loaded.members.some((m) => m.id === stationId)) {
    return { ok: false, error: "The station is not in this group." };
  }
  const rows = await db()
    .select({
      id: playlists.id,
      name: playlists.name,
      playbackMode: playlists.playbackMode,
      itemCount: sql<number>`(SELECT count(*)::int FROM playlist_items pi WHERE pi.playlist_id = ${playlists.id})`,
    })
    .from(playlists)
    .where(eq(playlists.stationId, stationId))
    .orderBy(asc(playlists.createdAt));
  return {
    ok: true,
    playlists: rows.map((r) => ({
      id: r.id,
      name: r.name,
      playbackMode: r.playbackMode,
      itemCount: Number(r.itemCount) || 0,
    })),
  };
}
