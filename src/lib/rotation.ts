import { asc, eq, sql } from "drizzle-orm";
import fs from "node:fs";
import path from "node:path";
import { db } from "./db";
import {
  mediaFiles,
  playlistItems,
  playlists,
  requestVotes,
  rotationRules,
  songRequests,
  spotPlays,
  trackHistory,
  voiceTracks,
} from "./schema";
import { mediaDir, nowPlayingStateFile, stationDir } from "./streams";
import { engineCommand } from "./radio-tools";
import { harmonicOrder } from "./harmonic";
import { claimSpot, nextDueSpot } from "./spot-campaigns";
import { serialiseByStation } from "./station-lock";
import { livePolicyOf, spotGate } from "./spot-policy";
import { archiveForNow } from "./archive-hour";
import { feedbackSort, feedbackWeights, mediaTrackKey } from "./track-feedback";
import {
  consumeQueue,
  effectiveRuleMode,
  parsePlaylistMode,
  parseRotationMode,
  planRotation,
  type PlaylistMode,
  type RotationRule,
  type RotationMode,
} from "./rotation-shared";

/**
 * Rotation engine (F9 voice tracks, F10 rotation rules, F15 sponsor/jingle
 * spots, F11 approved requests next-up).
 *
 * Every scheduler tick appends to `<station>/rotation.m3u` — the ordered play
 * list the AutoDJ (Liquidsoap `playlist(mode="normal", reload=…)` reading that
 * file) works through. The generator combines:
 *
 *   - rotation rules: dayparted, per-rule playlist pick — weighted, randomized,
 *     sequential or shuffled, each with an optional "do not select from …
 *     until …" window (src/lib/rotation-shared.ts)
 *   - no-repeat window: tracks played within N minutes are skipped
 *   - spots: sponsor/jingle audio injected every `interval_minutes`
 *   - voice tracks: DJ drops injected every `interval_tracks` music tracks
 *   - approved song requests: placed at the head of the queue, marked played
 *   - listener feedback: liked tracks move up the planned window and skipped
 *     or disliked ones move down (src/lib/track-feedback.ts)
 *
 * The file is a **window, not a log**: the entries that have already played are
 * dropped, so its head is always the track that should play next.
 *
 * That contract is what makes a reloading playlist behave. The engine plays
 * `<station>/rotation.m3u` as `playlist(mode="normal", reload_mode="watch")` —
 * in file order, re-read only when the file changes (see `liquidsoapScript` in
 * src/lib/streams.ts, where the alternative and the bug it caused are spelled
 * out). So the panel's only job is to keep the head pointing at the next track:
 *
 *   * the file the engine reports on air (`nowplaying.txt`, from Liquidsoap's
 *     `source.on_track`) and everything before it is consumed, which is exact
 *     and does not depend on a title surviving tags and metadata;
 *   * tracks the history says have played are dropped wherever they sit, which
 *     covers a queue left over from an earlier run;
 *   * what remains is topped up by the next window, planned from the active
 *     rules — so a playlist rule, not the whole library, is what plays next.
 *
 * Until this was the case the generator appended the entire library on every
 * tick and never cut the head: the head stayed on the track that was already
 * playing, and the engine — a `reload=` playlist, which restarts at the head of
 * the file it just re-read — picked that same track again every time it ended.
 */

type MediaRow = typeof mediaFiles.$inferSelect;

/**
 * How many tracks to keep queued ahead of the engine (the head is what plays).
 *
 * A rule with **Queue the whole playlist** on is the one exception: it adds its
 * entire playlist behind this window, so a station that plays one playlist
 * through in its own order is not re-planned — and re-shuffled — every twenty
 * tracks. See step 3 in `refreshRotation`.
 */
const WANT_WINDOW = 20;

function m3uPath(st: { id: string }): string {
  return path.join(stationDir(st.id), "rotation.m3u");
}

function loadM3u(st: { id: string }): string[] {
  try {
    return fs
      .readFileSync(m3uPath(st), "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
  } catch {
    return [];
  }
}

function saveM3u(st: { id: string }, entries: string[]): void {
  const body = ["#EXTM3U", ...entries].join("\n") + "\n";
  const file = m3uPath(st);
  try {
    // The engine watches this file, so an identical rewrite is skipped rather
    // than sent: it would trigger a reload that changes nothing.
    if (fs.readFileSync(file, "utf8") === body) return;
  } catch {
    /* first write for this station */
  }
  fs.writeFileSync(file, body);
}

/**
 * The file the AutoDJ itself reports it has on air (`nowplaying.txt`), written
 * by Liquidsoap's `source.on_track` — the exact path the engine was asked to
 * play. Empty when nothing is on air (a live DJ on the harbor, no engine run
 * yet), which is why callers treat it as optional.
 */
export function playingFile(st: { id: string }): string {
  try {
    const raw = fs.readFileSync(nowPlayingStateFile(st.id), "utf8").trim();
    return raw.includes("/") ? raw : "";
  } catch {
    return "";
  }
}

/** Absolute path for a media row. */
function mediaAbs(row: MediaRow): string {
  return path.isAbsolute(row.path) ? row.path : path.join(mediaDir(row.stationId), row.path);
}

/** Minutes since local midnight. */
function minuteNow(d = new Date()): number {
  return d.getHours() * 60 + d.getMinutes();
}

type RuleInput = RotationRule & { mode: RotationMode; harmonicFlow: boolean };

/**
 * Build the next rotation window and write it to the station's M3U.
 *
 * Runs one at a time per station (`serialiseByStation`): the queue is built in
 * memory and saved in one write, so two overlapping runs — a scheduler tick and
 * a playlist rebuild — would race on the file, and the later save could drop a
 * spot the earlier run had already queued and counted.
 *
 * Idempotent per tick: called by the scheduler, the AutoDJ start, an upload and
 * a playlist save/rescan.
 */
export async function refreshRotation(
  st: { id: string },
  options: { rebuild?: boolean } = {}
): Promise<void> {
  return serialiseByStation(st.id, () => refreshRotationNow(st, options));
}

/** The build itself, run behind `refreshRotation`'s per-station queue. */
async function refreshRotationNow(
  st: { id: string },
  options: { rebuild?: boolean }
): Promise<void> {
  const media = await db().select().from(mediaFiles).where(eq(mediaFiles.stationId, st.id));
  if (media.length === 0) return;

  const allHistory = await db().select().from(trackHistory).where(eq(trackHistory.stationId, st.id));
  const rules = await db().select().from(rotationRules).where(eq(rotationRules.stationId, st.id));
  // Each playlist's own Play order (the Playlists tab). A rule that plays a
  // playlist follows it unless the rule chose a mode of its own.
  const playlistRows = await db().select().from(playlists).where(eq(playlists.stationId, st.id));
  const playlistModes = new Map<string, PlaylistMode>(
    playlistRows.map((p) => [p.id, parsePlaylistMode(p.playbackMode)])
  );
  const now = minuteNow();
  const nowMs = Date.now();
  const noRepeat = (st as { noRepeatMinutes?: number }).noRepeatMinutes ?? 0;

  const byId = new Map(media.map((m) => [m.id, m]));

  // Each rule's playlist, in playlist order — position is what makes
  // `sequential` and `shuffled` mean anything.
  const ruleInputs: RuleInput[] = [];
  for (const rule of rules) {
    let subset: MediaRow[] = media;
    if (rule.playlistId) {
      const items = await db()
        .select()
        .from(playlistItems)
        .where(eq(playlistItems.playlistId, rule.playlistId))
        .orderBy(asc(playlistItems.position));
      subset = items
        .map((i) => byId.get(i.mediaId))
        .filter((m): m is MediaRow => m !== undefined);
    }
    ruleInputs.push({
      id: rule.id,
      playlistId: rule.playlistId,
      weight: Math.max(1, rule.weight),
      startMinute: rule.startMinute,
      endMinute: rule.endMinute,
      mode: effectiveRuleMode(
        parseRotationMode(rule.mode),
        rule.playlistId ? playlistModes.get(rule.playlistId) ?? "" : ""
      ),
      harmonicFlow: rule.harmonicFlow,
      alwaysOn: rule.alwaysOn,
      queueWhole: rule.queueWhole,
      excludeStartMinute: rule.excludeStartMinute ?? null,
      excludeEndMinute: rule.excludeEndMinute ?? null,
      mediaIds: subset.map((m) => m.id),
    });
  }

  // Plays today (drives a sequential rule's resume point) and the last play of
  // each track (the no-repeat window). History stores titles, so the match is by
  // title as elsewhere in this engine.
  const titleToIds = new Map<string, string[]>();
  for (const m of media) {
    const key = (m.title || m.path || "").trim();
    if (!key) continue;
    const list = titleToIds.get(key) ?? [];
    list.push(m.id);
    titleToIds.set(key, list);
  }
  const plays: Record<string, number> = {};
  const lastPlayed = new Map<string, number>();
  const dayStart = new Date(nowMs);
  dayStart.setHours(0, 0, 0, 0);
  for (const h of allHistory) {
    const at = h.startedAt.getTime();
    for (const id of titleToIds.get(h.title) ?? []) {
      if (at >= dayStart.getTime()) plays[id] = (plays[id] ?? 0) + 1;
      const prev = lastPlayed.get(id);
      if (prev === undefined || at > prev) lastPlayed.set(id, at);
    }
  }

  /** Is this track still inside the no-repeat window? */
  const blocked = (id: string): boolean => {
    if (noRepeat <= 0) return false;
    const last = lastPlayed.get(id);
    return last !== undefined && nowMs - last < noRepeat * 60_000;
  };

  // The queue is *consumed*, not accumulated. The head of the file is the next
  // track the engine will take, so everything up to and including the file the
  // engine reports on air is dropped — see consumeQueue in rotation-shared.ts
  // for why that is the exact signal rather than a title match.
  const playedAbs = new Set(media.filter((m) => lastPlayed.has(m.id)).map((m) => mediaAbs(m)));
  const playing = playingFile(st);
  // A deliberate rebuild — a playlist saved, the Playlists tab's Rescan — starts a
  // fresh window from the rules instead of keeping what is already queued. The
  // operator has just changed what should play: without this the change would
  // only reach the engine once the twenty tracks already queued had drained.
  // The periodic tick always consumes instead, which is what keeps the head of
  // the file on the next track rather than replanning the whole window.
  const queue = options.rebuild
    ? []
    : consumeQueue(loadM3u(st), { playing, played: playedAbs });
  const queued = new Set(queue);

  // The planner reasons in media ids while the file holds paths, so the queue is
  // translated before it is handed over as "already spoken for". The file on air
  // counts as spoken for as well: it is being consumed, but planning it into the
  // fresh window is exactly the immediate repeat this engine is fixing.
  const idByAbs = new Map(media.map((m) => [mediaAbs(m), m.id]));
  const queuedIds = queue
    .map((abs) => idByAbs.get(abs))
    .filter((id): id is string => id !== undefined);
  const playingId = idByAbs.get(playing);
  if (playingId && !queuedIds.includes(playingId)) queuedIds.push(playingId);

  // The no-repeat window must not leave the engine with nothing to play, so it
  // is dropped entirely when it would exclude the whole library.
  const freeIds = media.map((m) => m.id).filter((id) => !blocked(id));
  const allIds = freeIds.length > 0 ? freeIds : media.map((m) => m.id);
  const freeSet = new Set(allIds);
  // Rules that asked for their whole playlist ("Queue the whole playlist" in the
  // rules form), in playlist order and limited to what the no-repeat window
  // allows. They are appended after the planned window — see step 3 below.
  const wholePools = ruleInputs
    .filter((r) => r.queueWhole)
    .map((r) => r.mediaIds.filter((id) => freeSet.has(id)))
    .filter((pool) => pool.length > 0);

  let musicSinceInsert = 0;
  const append = (abs: string): void => {
    if (queued.has(abs)) return;
    queue.push(abs);
    queued.add(abs);
  };

  // 1. The rule-driven window: what the rotation says should play next.
  const planned = planRotation({
    mediaIds: allIds,
    rules: ruleInputs
      .map((r) => ({ ...r, mediaIds: r.mediaIds.filter((id) => freeSet.has(id)) }))
      .filter((r) => r.mediaIds.length > 0),
    minute: now,
    window: WANT_WINDOW,
    random: Math.random,
    queued: queuedIds,
    plays,
  });
  // The file on air is not "next" — it is playing, and planning it into the
  // window is what puts it back at the head the moment it ends. It is only kept
  // when the plan has nothing else to offer, because a one-track playlist still
  // has to play its one track.
  const fresh = playingId ? planned.filter((id) => id !== playingId) : planned;

  // Rotation feedback (src/lib/track-feedback.ts): listeners like, skip or
  // dislike what is on air. A track's weight moves it up or down the planned
  // window — a heavy track is planned sooner, a light one later, and past the
  // twenty-track window it is cut for this pass and planned less often. Tracks
  // with no feedback weigh 1 and keep the plan's own order, so a station with
  // no votes gets exactly the rotation it had before. A weights read that
  // fails (a database mid-upgrade, say) means no feedback rather than a failed
  // rotation.
  const weights = await feedbackWeights(st.id).catch((err) => {
    console.error("[rotation] feedback weights failed:", (err as Error).message);
    return new Map<string, number>();
  });
  const weightOfId = (id: string): number => {
    const row = byId.get(id);
    return row ? weights.get(mediaTrackKey(row)) ?? 1 : 1;
  };

  // Harmonic flow: the rules decided *which* tracks; this decides the order,
  // starting from what is on air so the transition the listener hears right now
  // is the one being smoothed. Only reordered when a rule asked for it and the
  // library has at least two analysed tracks — otherwise it is a no-op. When
  // both apply, the harmonic order wins: it is an explicit rule on the station.
  const flowWanted = ruleInputs.some((r) => r.harmonicFlow);
  const candidates = feedbackSort(fresh.length > 0 ? fresh : planned, weightOfId);
  const inOrder = flowWanted
    ? harmonicOrder(
        candidates.map((id) => {
          const row = byId.get(id);
          return { id, bpm: row?.bpm ?? null, key: row?.musicalKey ?? null };
        }),
        {
          startBpm: playingId ? byId.get(playingId)?.bpm ?? null : null,
          startKey: playingId ? byId.get(playingId)?.musicalKey ?? null : null,
        }
      ).map((t) => t.id)
    : candidates;

  const fromPlan: string[] = [];
  for (const id of inOrder) {
    if (queue.length >= WANT_WINDOW) break;
    const row = byId.get(id);
    if (!row) continue;
    const abs = mediaAbs(row);
    if (queued.has(abs)) continue;
    queue.push(abs);
    queued.add(abs);
    fromPlan.push(abs);
    musicSinceInsert += 1;
  }

  // 2. A playlist smaller than the window fills it by playing itself again — the
  //    engine loops the file anyway — never by reaching for the rest of the
  //    library. This is what the old "append every file in the library" pass got
  //    wrong: a two-track playlist ended up behind twenty library tracks, so those
  //    two were what the head never got past.
  for (let i = 0; fromPlan.length > 0 && queue.length < WANT_WINDOW; i += 1) {
    const abs = fromPlan[i % fromPlan.length];
    queue.push(abs);
    queued.add(abs);
  }

  // Voice track cadence (F9): every N music tracks.
  if (musicSinceInsert > 0 && queue.length % 5 === 0) {
    const voices = await db().select().from(voiceTracks).where(eq(voiceTracks.stationId, st.id));
    const due = voices.filter((v) => v.enabled && (v.intervalTracks || 5) > 0);
    if (due.length > 0) {
      const pickV = due[Math.floor(Math.random() * due.length)];
      const rows = await db().select().from(mediaFiles).where(eq(mediaFiles.id, pickV.mediaId));
      if (rows[0]) {
        append(mediaAbs(rows[0]));
        await db()
          .update(voiceTracks)
          .set({ plays: (pickV.plays || 0) + 1 })
          .where(eq(voiceTracks.id, pickV.id));
      }
    }
  }

  // Sponsor/jingle spot (F15): due by interval, then by its campaign.
  // `nextDueSpot` owns the whole decision now — interval, flight dates, daypart
  // and the per-day/per-week caps a sponsorship is actually sold on
  // (src/lib/spot-campaigns.ts). A spot with no campaign behaves exactly as it
  // did before campaigns existed.
  //
  // A spot can only be *heard* while the AutoDJ owns the output. `playing` is the
  // file the engine's own track callback reports; it is empty during a live DJ
  // show (the callback writes an empty path when the harbour source is selected)
  // and while no engine is running. The spot gate is what keeps accounting
  // honest: the old code wrote a proof-of-play row the moment it appended the
  // file, so a three-hour show was billed for an airing every interval, and
  // `lastPlayedAt` moved forward far enough to suppress the airing that really
  // did happen after the show.
  //
  // Every write goes through `claimSpot`, never a plain read-modify-write: two
  // rotations can be running at once (the periodic tick and a rebuild from the
  // Playlists tab), and both would otherwise see the same spot as due, queue it
  // and count it. The claim is a single conditional UPDATE, so exactly one of
  // them wins and only the winner appends the file or writes a play row. It
  // commits before the append, so a failed write costs that one airing rather
  // than letting a second copy into the queue.
  //
  // One instant for the due test and the claim, so the predicate the scheduler
  // applied and the one the UPDATE re-checks are literally the same.
  const dueAt = new Date();
  const dueSpot = await nextDueSpot(st.id, dueAt);
  if (dueSpot) {
    const claimDue = (count: boolean) =>
      claimSpot({
        stationId: st.id,
        spotId: dueSpot.spot.id,
        intervalMinutes: dueSpot.spot.intervalMinutes,
        count,
        now: dueAt,
      });
    // `playingFile` already returns a trimmed path, or "" when nothing is on air.
    const gate = spotGate(playing !== "", livePolicyOf(dueSpot.spot.livePolicy));
    if (gate === "skip") {
      // The owner chose to give this interval to the show. Winning the claim
      // spends the interval atomically; nothing aired, so `plays` stays put.
      await claimDue(false);
    } else if (gate === "air") {
      const rows = await db().select().from(mediaFiles).where(eq(mediaFiles.id, dueSpot.spot.mediaId));
      if (rows[0]) {
        // Claim before queueing: the winner counts the play as it takes the spot
        // (one statement, so the counter cannot be based on a stale read).
        const won = await claimDue(true);
        if (won) {
          append(mediaAbs(rows[0]));
          // Sponsor reporting (feature 11): one row per actual airing, and the same
          // rows the campaign caps count.
          await db().insert(spotPlays).values({ spotId: dueSpot.spot.id, stationId: st.id });
        }
      }
    }
    // "hold" (wait/break): no queue entry, no play, no interval change — the
    // next tick reconsiders it, and it airs normally if the show ends.
  }

  // Approved song requests (F11) jump to the head of what's left — most-voted
  // first, so listener voting (feature 8) decides the order.
  const approved = await db().select().from(songRequests).where(eq(songRequests.stationId, st.id));
  const votes = await db()
    .select({ requestId: requestVotes.requestId, count: sql<number>`count(*)::int` })
    .from(requestVotes)
    .groupBy(requestVotes.requestId);
  const voteCount = new Map(votes.map((v) => [v.requestId, v.count]));
  for (const req of approved
    .filter((r) => r.status === "approved")
    .sort((a, b) => (voteCount.get(b.id) ?? 0) - (voteCount.get(a.id) ?? 0))) {
    const match = media.find(
      (m) =>
        (m.title || "").toLowerCase().includes(req.track.toLowerCase()) ||
        (m.artist || "").toLowerCase().includes(req.track.toLowerCase())
    );
    if (match) {
      // Queue approval in the live priority source; never mark it played just
      // because it appeared in an M3U which Liquidsoap may already have loaded.
      let queuedOk = false;
      try {
        queuedOk = /^\d+$/.test(await engineCommand(st.id, `panel.push ${mediaAbs(match)}`));
      } catch {
        /* leave approved until AutoDJ is available */
      }
      if (!queuedOk) continue;
      await db()
        .update(songRequests)
        .set({ status: "queued" })
        .where(eq(songRequests.id, req.id));
    }
  }

  // 3. A rule set to queue its whole playlist has everything it holds written
  //    into the file, after the planned head and after the spot/voice/request
  //    inserts above — so a scheduled spot still airs within the next twenty
  //    tracks while the rest of the playlist waits behind it. Without this the
  //    file is only ever twenty entries long, and a sixty-track playlist is
  //    re-planned before the operator has heard half of it: with a random or
  //    shuffled pick that also means tracks coming round again ahead of ones
  //    that have never played. The head is still the rotation's choice; this is
  //    only how far ahead the file looks.
  for (const pool of wholePools) {
    for (const id of pool) {
      const row = byId.get(id);
      if (row) append(mediaAbs(row));
    }
  }

  // Archive hour: a schedule slot backed by a recording goes to the head of the
  // queue once per occurrence (src/lib/archive-hour.ts). It is added after the
  // spot/voice/request inserts so the episode starts the block rather than
  // landing behind a jingle that was already due.
  const archive = await archiveForNow(st.id);
  if (archive && playing !== archive.filePath && queue[0] !== archive.filePath) {
    queue.unshift(archive.filePath);
    queued.add(archive.filePath);
  }

  saveM3u(st, queue);
}

/**
 * Refresh the queue because the library changed — called right after an upload,
 * a playlist save or a rescan, so a change reaches the AutoDJ now rather than at
 * the next scheduler tick. `rebuild` replaces the queued window instead of
 * appending to it (see `refreshRotation`). Best effort: a failure here must never
 * fail the upload or the save that already happened.
 */
export async function refreshRotationFor(
  stationId: string,
  options: { rebuild?: boolean } = {}
): Promise<void> {
  try {
    await refreshRotation({ id: stationId }, options);
  } catch (err) {
    console.error(`[rotation] refresh after a library change failed for ${stationId}:`, (err as Error).message);
  }
}

/** Current queued entries (for UI previews). */
export function queuedTracks(st: { id: string }): string[] {
  return loadM3u(st).map((p) => path.basename(p));
}
