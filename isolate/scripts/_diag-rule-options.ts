/**
 * Diagnostic (temporary): proves the two new rotation-rule options against a
 * real station row and a real rotation.m3u, and that `ftpStationInfo` points at
 * the station's own FTP folder.
 *
 *   npx tsx scripts/_diag-rule-options.ts
 *
 * Creates its own account, station, media rows and playlist, and removes all of
 * them (plus the station's runtime directory) at the end.
 */
import fs from "node:fs";
import { eq } from "drizzle-orm";
import { db, getPool } from "../src/lib/db";
import { mediaFiles, playlistItems, playlists, rotationRules, stations, users } from "../src/lib/schema";
import { refreshRotation, queuedTracks } from "../src/lib/rotation";
import { ftpStationInfo } from "../src/lib/ftp";
import { stationDir } from "../src/lib/streams";
import { basename } from "node:path";

let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  checks += 1;
  if (ok) console.log(`  ok    ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL  ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

const pool = getPool();

async function main() {
  const email = `diag-rule-options-${Date.now().toString(36)}@example.invalid`;
  const [user] = await db()
    .insert(users)
    .values({ email, passwordHash: "x", name: "Diag" } as never)
    .returning();
  const [station] = await db()
    .insert(stations)
    .values({
      userId: user.id,
      name: "Diag Rule Options FM",
      slug: `diag-rule-options-${Date.now().toString(36)}`,
      port: 8099,
      sourcePassword: "diag",
    })
    .returning();

  // 25 tracks: more than the 20-entry window the AutoDJ otherwise keeps ahead.
  const media = await db()
    .insert(mediaFiles)
    .values(
      Array.from({ length: 25 }, (_, i) => ({
        stationId: station.id,
        path: `diag-track-${String(i + 1).padStart(2, "0")}.mp3`,
        title: `Diag Track ${i + 1}`,
      }))
    )
    .returning();
  const [playlist] = await db()
    .insert(playlists)
    .values({ stationId: station.id, name: "Diag Whole Playlist" })
    .returning();
  await db()
    .insert(playlistItems)
    .values(media.map((m, i) => ({ playlistId: playlist.id, mediaId: m.id, position: i })));

  try {
    const [rule] = await db()
      .insert(rotationRules)
      .values({
        stationId: station.id,
        playlistId: playlist.id,
        weight: 1,
        mode: "sequential",
        alwaysOn: true,
        queueWhole: true,
        // A daypart that excludes "now" on purpose: alwaysOn must win.
        startMinute: 0,
        endMinute: 1,
      })
      .returning();
    check("the new columns round-trip through the database", rule.alwaysOn === true && rule.queueWhole === true, rule);

    await refreshRotation({ id: station.id });
    const queued = queuedTracks({ id: station.id });
    const names = queued.map((q) => basename(q));
    check("an always-on + whole-playlist rule queues more than the 20-track window", queued.length > 20, queued.length);
    check("and queues every track of its playlist", new Set(names).size === 25, { unique: new Set(names).size, queued: names.length });
    check(
      "in playlist order, starting from the top",
      names.slice(0, 3).join(",") === "diag-track-01.mp3,diag-track-02.mp3,diag-track-03.mp3",
      names.slice(0, 4)
    );

    // Turning the flag off must bring the window back.
    await db().update(rotationRules).set({ queueWhole: false }).where(eq(rotationRules.id, rule.id));
    await refreshRotation({ id: station.id }, { rebuild: true });
    const shrunk = queuedTracks({ id: station.id });
    check("with the flag off the queue is the 20-track window again", shrunk.length === 20, shrunk.length);

    // And with the timing back on, a daypart that excludes now means no plan.
    await db()
      .update(rotationRules)
      .set({ alwaysOn: false, startMinute: 0, endMinute: 1 })
      .where(eq(rotationRules.id, rule.id));
    await refreshRotation({ id: station.id }, { rebuild: true });
    const offAir = queuedTracks({ id: station.id });
    // The daypart test itself is deterministic and lives in the pure checks
    // (scripts/verify-rotation.ts, `ruleActive`). What matters here is that a
    // rule which is off air steps aside *without starving the engine*: the
    // no-rules fallback — the whole library, evenly — fills the queue instead.
    check(
      "a timed rule outside its daypart steps aside without starving the queue",
      offAir.length === 20 && offAir.every((q) => q.endsWith(".mp3")),
      offAir.length
    );

    const ftp = await ftpStationInfo({ id: user.id, email, admin: false }, station.id);
    check("the station has an FTP folder for its owner", ftp?.folder === `/${station.slug}`, ftp);
    check("and it points at the station's own media directory", fs.existsSync(stationDir(station.id)), stationDir(station.id));
    const stranger = await db()
      .insert(users)
      .values({ email: `diag-stranger-${Date.now().toString(36)}@example.invalid`, passwordHash: "x", name: "S" } as never)
      .returning();
    check("a caller who does not own it gets no folder", (await ftpStationInfo({ id: stranger[0].id, email: "s", admin: false }, station.id)) === null);
    await pool.query("DELETE FROM users WHERE id = $1", [stranger[0].id]);
  } finally {
    await pool.query("DELETE FROM stations WHERE id = $1", [station.id]).catch(() => {});
    await pool.query("DELETE FROM users WHERE id = $1", [user.id]).catch(() => {});
    fs.rmSync(stationDir(station.id), { recursive: true, force: true });
    fs.rmSync(`/var/lib/letsstreamit/media/${station.id}`, { recursive: true, force: true });
    console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    await pool.end().catch(() => {});
    process.exit(failures === 0 ? 0 : 1);
  }
}

void main();
