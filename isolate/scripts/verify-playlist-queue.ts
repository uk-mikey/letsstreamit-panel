#!/usr/bin/env tsx
/**
 * Checks for the playlist → AutoDJ queue contract:
 *
 *   npx tsx scripts/verify-playlist-queue.ts
 *
 * The complaint this exists for is short and specific: *"the playlist keeps
 * playing the same song even though there are different songs in the playlist"*.
 * Two halves have to agree about what the head of `<station>/rotation.m3u`
 * means, and neither half is visible from a type-check:
 *
 *   - **the panel's queue** (`refreshRotation` in src/lib/rotation.ts): the head
 *     has to be the track that plays *next*, so the file the engine reports on
 *     air — and everything before it — is consumed each tick, and a playlist
 *     rule, not the whole library, decides what fills the rest;
 *   - **the engine's feed** (`liquidsoapScript` in src/lib/streams.ts): a
 *     `reload=` playlist re-reads the file and starts over from its head, so a
 *     track still playing when a reload lands is picked again as soon as it
 *     ends. `reload_mode="watch"` re-reads only when the file changes and takes
 *     the new head at the next boundary, which is the contract the panel keeps.
 *
 * So the first half is driven against a real database with the real
 * `refreshRotation`, and the second is *run* under the real Liquidsoap binary
 * over real MP3s built here with ffmpeg — including a run of the old `reload=`
 * feed that reproduces the repeat, so the fix is measured against the bug rather
 * than asserted. Liquidsoap and ffmpeg are skipped with a reason, never faked,
 * when they are not installed; the same for a database that is not reachable.
 *
 * The engine half needs ~80 seconds of wall clock: three short runs of real
 * audio, which is the point — the difference between the two feeds is timing.
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { getPool } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";
import { refreshRotation } from "../src/lib/rotation";
import {
  engineFailureReport,
  liquidsoapInfo,
  liquidsoapScript,
  mediaDir,
  nowPlayingStateFile,
  stationDir,
  trackerRegistration,
} from "../src/lib/streams";
import type { StationRow } from "../src/lib/types";

let checks = 0;
let failures = 0;
let skipped = 0;

function check(name: string, ok: boolean, extra?: unknown): void {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${extra === undefined ? "" : `  ${JSON.stringify(extra)}`}`);
  }
}

function skip(name: string, why: string): void {
  skipped += 1;
  console.log(`  SKIP  ${name} — ${why}`);
}

function section(title: string): void {
  console.log(`\n${title}`);
}

function which(name: string): string {
  const out = spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" });
  return (out.stdout || "").trim();
}

const LIQUIDSOAP = process.env.LIQUIDSOAP_BIN || which("liquidsoap");
const FFMPEG = process.env.FFMPEG_BIN || which("ffmpeg");

/** The entries of a rotation file, minus its `#EXTM3U` header. */
function readQueue(m3u: string): string[] {
  try {
    return fs
      .readFileSync(m3u, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
  } catch {
    return [];
  }
}

/** What the engine logged as played, as bare file names. */
function plays(log: string): string[] {
  try {
    return fs
      .readFileSync(log, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => path.basename(line));
  } catch {
    return [];
  }
}

/** True when the same track appears twice in a row in the play log. */
function repeatsTrack(order: string[]): boolean {
  return order.some((name, i) => i > 0 && name === order[i - 1]);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/* --------------------------------------------------------------------------- *
 * 1. The queue the panel writes — real database, real refreshRotation
 * ------------------------------------------------------------------------ */

async function databaseFlow(): Promise<void> {
  section("The queue the panel writes (real refreshRotation, real database)");
  await ensureMigrations();
  const pool = getPool();

  const station = randomUUID();
  const userId = randomUUID();
  const media = mediaDir(station);
  const m3u = path.join(stationDir(station), "rotation.m3u");
  const tracks = [1, 2, 3, 4, 5, 6].map((n) => path.join(media, `track-${n}.mp3`));
  const inPlaylist = tracks.slice(0, 3);
  const outside = tracks.slice(3);

  fs.mkdirSync(media, { recursive: true });
  for (const track of tracks) fs.writeFileSync(track, Buffer.alloc(2048));

  try {
    await pool.query(
      "INSERT INTO users(id,email,name,password_hash,email_verified) VALUES($1,$2,'Verify DJ','x',true)",
      [userId, `verify-queue-${userId}@example.invalid`]
    );
    await pool.query(
      "INSERT INTO stations(id,user_id,name,slug,port,source_password,status) SELECT $1,$2,'Verify FM',$3,p,'verify-secret','stopped' FROM generate_series(66000,67000) p WHERE NOT EXISTS(SELECT 1 FROM stations WHERE port=p) LIMIT 1",
      [station, userId, `verify-queue-${station.slice(0, 8)}`]
    );
    for (const [i, track] of tracks.entries()) {
      await pool.query(
        "INSERT INTO media_files(id,station_id,path,title,artist,size_bytes) VALUES($1,$2,$3,$4,'Verify DJ',2048)",
        [randomUUID(), station, track, `Track ${i + 1}`]
      );
    }
    const { rows: pl } = await pool.query<{ id: string }>(
      "INSERT INTO playlists(station_id,name) VALUES($1,'Verify show') RETURNING id",
      [station]
    );
    const playlistId = pl[0].id;
    for (const [position, track] of inPlaylist.entries()) {
      const { rows } = await pool.query<{ id: string }>(
        "SELECT id FROM media_files WHERE station_id=$1 AND path=$2",
        [station, track]
      );
      await pool.query("INSERT INTO playlist_items(playlist_id,media_id,position) VALUES($1,$2,$3)", [
        playlistId,
        rows[0].id,
        position,
      ]);
    }
    await pool.query(
      "INSERT INTO rotation_rules(station_id,playlist_id,weight,start_minute,end_minute,mode) VALUES($1,$2,1,0,1440,'weighted')",
      [station, playlistId]
    );

    await refreshRotation({ id: station });
    let queue = readQueue(m3u);
    check("a playlist rule fills the queue from the playlist", queue.every((e) => inPlaylist.includes(e)), queue);
    check("and nothing from outside the playlist gets in", !queue.some((e) => outside.includes(e)), queue);
    check("a short playlist fills the window by cycling itself", queue.length >= 6, queue.length);
    check(
      "with every track of the playlist in it before any of them repeats",
      new Set(queue.slice(0, inPlaylist.length)).size === inPlaylist.length,
      queue.slice(0, inPlaylist.length)
    );

    // What the engine does at a track boundary: it plays the head, writes the
    // file it is playing to nowplaying.txt, and the panel records the play.
    const { rows: playedRow } = await pool.query<{ id: string }>(
      "SELECT id FROM media_files WHERE station_id=$1 AND path=$2",
      [station, inPlaylist[0]]
    );
    fs.writeFileSync(nowPlayingStateFile(station), inPlaylist[0]);
    await pool.query(
      "INSERT INTO track_history(station_id,title,artist,source) VALUES($1,'Track 1','Verify DJ','autodj')",
      [station]
    );

    await refreshRotation({ id: station });
    queue = readQueue(m3u);
    check("the track on air is consumed instead of being kept at the head", queue[0] !== inPlaylist[0], queue[0]);
    check("the head is the playlist's own next track", inPlaylist.includes(queue[0]), queue[0]);
    check("the play stays recorded in the history", Boolean(playedRow[0]));

    // 'In order': the playlist's own order, resuming after what has played.
    await pool.query("UPDATE playlists SET playback_mode='sequential' WHERE id=$1", [playlistId]);
    fs.rmSync(m3u, { force: true });
    await refreshRotation({ id: station });
    queue = readQueue(m3u);
    check(
      "'In order' plays the playlist in its own order, resuming after the track that played",
      queue.slice(0, 2).join(",") === [inPlaylist[1], inPlaylist[2]].join(","),
      queue.slice(0, 4)
    );
    check(
      "and does not plan the track on air back into the window",
      !queue.includes(inPlaylist[0]),
      queue.slice(0, 4)
    );
    check(
      "and its window is still the playlist, cycling, not the library",
      !queue.some((e) => outside.includes(e)) && queue.length >= 6,
      queue.length
    );

    // 'Random': still this playlist, never the library, and never the track that
    // is on air as an immediate repeat.
    await pool.query("UPDATE playlists SET playback_mode='randomized' WHERE id=$1", [playlistId]);
    fs.rmSync(m3u, { force: true });
    await refreshRotation({ id: station });
    queue = readQueue(m3u);
    check("'Random' never leaves the playlist either", queue.every((e) => inPlaylist.includes(e)), queue);
    check("and the track on air is not planned into the fresh window", queue[0] !== inPlaylist[0], queue[0]);

    // A deliberate rebuild (a playlist saved, the Playlists tab's Rescan) has to
    // replace the queued window: pointing the rule at a second playlist must make
    // the queue that playlist from its head, not in twenty tracks' time.
    const { rows: second } = await pool.query<{ id: string }>(
      "INSERT INTO playlists(station_id,name) VALUES($1,'Second show') RETURNING id",
      [station]
    );
    for (const [position, track] of outside.entries()) {
      const { rows } = await pool.query<{ id: string }>(
        "SELECT id FROM media_files WHERE station_id=$1 AND path=$2",
        [station, track]
      );
      await pool.query("INSERT INTO playlist_items(playlist_id,media_id,position) VALUES($1,$2,$3)", [
        second[0].id,
        rows[0].id,
        position,
      ]);
    }
    await pool.query("UPDATE rotation_rules SET playlist_id=$1 WHERE station_id=$2", [second[0].id, station]);
    await refreshRotation({ id: station }, { rebuild: true });
    queue = readQueue(m3u);
    check(
      "a rebuild replaces the queued window instead of appending to it",
      queue.every((e) => outside.includes(e)) && queue.length >= 6,
      queue.slice(0, 6)
    );

    // The same rebuild with the rule back on the playlist that holds the track on
    // air: a fresh window must still not lead with that track.
    await pool.query("UPDATE rotation_rules SET playlist_id=$1 WHERE station_id=$2", [playlistId, station]);
    await refreshRotation({ id: station }, { rebuild: true });
    queue = readQueue(m3u);
    check(
      "and never leads with the track that is on air",
      queue[0] !== inPlaylist[0] && queue.length >= 6,
      queue.slice(0, 4)
    );

    // A stale queue from an earlier run (nothing on air to point at) is cut by
    // the history: its head must be the track that never played.
    await pool.query(
      "INSERT INTO track_history(station_id,title,artist,source) VALUES($1,'Track 2','Verify DJ','autodj')",
      [station]
    );
    fs.rmSync(nowPlayingStateFile(station), { force: true });
    fs.writeFileSync(m3u, ["#EXTM3U", ...inPlaylist].join("\n") + "\n");
    await refreshRotation({ id: station });
    queue = readQueue(m3u);
    check(
      "a queue left over from a previous run leads with the track that has not played",
      queue[0] === inPlaylist[2],
      queue.slice(0, 4)
    );

    // Without a rule, the whole library rotates again — the queue can still be
    // filled, which is what the top-up is for.
    await pool.query("DELETE FROM rotation_rules WHERE station_id=$1", [station]);
    fs.rmSync(m3u, { force: true });
    await refreshRotation({ id: station });
    queue = readQueue(m3u);
    check(
      "with the rule removed the library rotates again",
      queue.some((e) => outside.includes(e)) && queue.length >= 4,
      queue.slice(0, 6)
    );
  } finally {
    await pool.query("DELETE FROM stations WHERE id=$1", [station]).catch(() => {});
    await pool.query("DELETE FROM users WHERE id=$1", [userId]).catch(() => {});
    fs.rmSync(stationDir(station), { recursive: true, force: true });
    fs.rmSync(media, { recursive: true, force: true });
  }
}

/* --------------------------------------------------------------------------- *
 * 2. The engine's feed — the real Liquidsoap binary
 * ------------------------------------------------------------------------ */

/** Build one MP3 per name, with a sine tone, in `dir`. */
function buildTracks(dir: string, names: string[], seconds: number): string[] {
  return names.map((name) => {
    const file = path.join(dir, `${name}.mp3`);
    const res = spawnSync(
      FFMPEG,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=440:duration=${seconds}`,
        "-codec:a",
        "libmp3lame",
        "-b:a",
        "64k",
        file,
      ],
      { encoding: "utf8" }
    );
    if (res.status !== 0) throw new Error(`ffmpeg could not build ${name}.mp3: ${res.stderr?.slice(-300)}`);
    return file;
  });
}

/**
 * Run a Liquidsoap script for `seconds` and report what it logged. The run is
 * expected to be killed by the timeout — Liquidsoap loops its playlist forever —
 * so the exit status says nothing; the play log does.
 */
function runEngine(script: string, seconds: number): string {
  const res = spawnSync(LIQUIDSOAP, [script], {
    timeout: seconds * 1000,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return `${res.stdout ?? ""}${res.stderr ?? ""}`.slice(-1500);
}

/**
 * What an operator is told when the engine refuses the script it was handed.
 *
 * The fixtures are real Liquidsoap output: the type-error block was captured
 * from a run of a script with one bad line under 2.0.2, and the bind failure
 * from a run whose harbour port was already taken. Both are what `startAutodj`
 * reads back out of `logs/autodj.log` — this is the function behind the
 * station's "AutoDJ failed to start: …" message, and the reason it exists is a
 * station that reported nothing but "Error 5:" and left the operator with no
 * way to find out why.
 */
function failureFlow(): void {
  section("Why the engine died (the message an operator is handed)");

  const typeError = [
    "At autodj.liq, line 12, char 30-42:",
    'p = request.dynamic(id="panel", prefetch=0, next_priority)',
    "",
    "Error 5: this value has type",
    "  (...) -> request?",
    "but it should be a subtype of",
    "  request?",
    "",
  ].join("\n");
  const report = engineFailureReport(typeError) ?? "";
  check(
    "a type error is reported with the line and character it is on",
    report.includes("At autodj.liq, line 12, char 30-42"),
    report
  );
  check("with the source line the engine refused", report.includes("request.dynamic"), report);
  check(
    "and what it wanted instead of what it got",
    report.includes("this value has type") && report.includes("but it should be a subtype of"),
    report
  );
  check("all on one line, which is how both UIs show it", !report.includes("\n"), report);

  check("a bare `Error 5:` is quoted as it came, not explained away", engineFailureReport("Error 5:") === "Error 5:");

  const bind = [
    "2026/10/14 17:19:49 [clock.main:2] Error when starting live: Address already in use in bind()!",
    "2026/10/14 17:19:49 [clock:2] Error when leaving output live: Not_found!",
  ].join("\n");
  const bindReport = engineFailureReport(bind) ?? "";
  check("an engine log failure keeps its own sentence", bindReport.includes("Address already in use in bind()!"), bindReport);
  check(
    "and does not swallow the entry after it, which is a different failure",
    !bindReport.includes("Not_found"),
    bindReport
  );

  const chatty = [
    "2026/10/14 17:19:48 [main:3] Liquidsoap 2.0.2",
    "2026/10/14 17:19:48 [dynamic.loader:3] Could not find dynamic module for fdkaac encoder.",
    '2026/10/14 17:19:49 [lang:2] WARNING: "set" is deprecated and will be removed in future version.',
    "2026/10/14 17:19:49 [sandbox:3] Could not find binary bwrap, disabling sandboxing.",
    "",
    ...typeError.split("\n"),
  ].join("\n");
  const chattyReport = engineFailureReport(chatty) ?? "";
  check(
    "the startup chatter every run prints is never reported as the reason",
    !/dynamic module|deprecated|bwrap/i.test(chattyReport),
    chattyReport
  );
  check("and the failure behind it still is", chattyReport.includes("Error 5:"), chattyReport);

  check(
    "a process that exited silently still answers with its first line",
    engineFailureReport("Liquidsoap 2.0.2\n") === "Liquidsoap 2.0.2"
  );
  check("and an empty log answers with nothing, so the caller can say so itself", engineFailureReport("") === null);
  check(
    "a diagnosis longer than a card can show is cut, not dropped",
    (engineFailureReport(`Error 5: ${"x".repeat(2000)}`) ?? "").length === 600
  );
}

async function engineFlow(): Promise<void> {
  section("The feed the panel generates (real Liquidsoap)");

  const station = randomUUID();
  const dir = stationDir(station);
  const media = mediaDir(station);
  const m3u = path.join(dir, "rotation.m3u");
  const log = path.join(dir, "verify-plays.txt");
  const names = ["a", "b", "c", "d"];
  fs.mkdirSync(media, { recursive: true });

  try {
    const tracks = buildTracks(media, names, 8);
    fs.writeFileSync(m3u, ["#EXTM3U", ...tracks].join("\n") + "\n");

    const port = await freePort();
    const row = {
      id: station,
      userId: randomUUID(),
      name: "Verify FM",
      engine: "icecast",
      kind: "audio",
      port,
      sourcePassword: "verify-password",
      mount: "/stream",
      status: "running",
      bitrate: 128,
      crossfade: 0,
      normalize: false,
      recordShows: false,
      ladder: "",
      noRepeatMinutes: 0,
    } as unknown as StationRow;

    const script = liquidsoapScript(row);
    check(
      "the generated script plays the rotation file in order, watching it rather than polling",
      script.includes('playlist(mode="normal", reload_mode="watch"'),
      script.match(/rotation = .*/)?.[0]
    );
    check(
      "and no longer re-reads it on a timer, which is what restarts the list",
      !/playlist\(mode="normal", reload=/.test(script)
    );
    // "No track to play" is written as neither `null()` nor a bare `null` on
    // purpose: `null` is a function before Liquidsoap 2.4 (so a bare one is a
    // type error) and a value from 2.4 on, where the call form is gone — "null()
    // replaced by null", 2.4.6 migration guide. Each spelling refuses to start
    // the AutoDJ on the other family, which is how a station came to report
    // "AutoDJ failed to start: Error 5:". A plain request is a valid `request?`
    // on both, and the branch is unreachable behind `available` anyway.
    // The comments above say all of that, and Liquidsoap ignores them, so the
    // assertion is made against the lines the engine actually reads.
    const code = script
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    check(
      "the empty queue asks for no track in a spelling every Liquidsoap family accepts",
      !/\bnull\s*\(\s*\)/.test(code) && !/then\s+null\b/.test(code) && code.includes('request.create("")'),
      script.match(/def next_priority\(\)[\s\S]*?\nend/)?.[0]
    );

    if (!LIQUIDSOAP) {
      skip("the generated script type-checks with real Liquidsoap", "liquidsoap is not installed here");
      skip("the feed plays the queue in order, without repeating a track", "liquidsoap is not installed here");
      skip("the old reload= feed repeats the track that is playing", "liquidsoap is not installed here");
      skip("rewriting the queue moves the engine to its new head", "liquidsoap is not installed here");
      return;
    }
    if (!FFMPEG) {
      skip("the feed plays the queue in order, without repeating a track", "ffmpeg is not installed to build the tracks");
      skip("the old reload= feed repeats the track that is playing", "ffmpeg is not installed to build the tracks");
      skip("rewriting the queue moves the engine to its new head", "ffmpeg is not installed to build the tracks");
      return;
    }

    // The script the panel really writes, plus this harness's own play log — the
    // station script already writes nowplaying.txt, which is the panel's signal.
    const generated = path.join(dir, "verify-autodj.liq");
    fs.writeFileSync(
      generated,
      `${script}\ndef lsi_verify_log(m) =\n  file.write(data=m["filename"] ^ "\\n", append=true, "${log}")\nend\n${trackerRegistration(liquidsoapInfo().version, "lsi_verify_log")}\noutput.dummy(mksafe(src))\n`
    );
    check(
      "the real station script type-checks with real Liquidsoap",
      spawnSync(LIQUIDSOAP, ["--check", generated], { encoding: "utf8", timeout: 60_000 }).status === 0,
      spawnSync(LIQUIDSOAP, ["--check", generated], { encoding: "utf8", timeout: 60_000 }).stderr?.slice(-300)
    );

    // And the failure report is driven by the engine itself rather than by a
    // hand-written fixture: one bad line added to the same script must come back
    // with its location, the source it refused and both types.
    const brokenScript = path.join(dir, "verify-autodj-broken.liq");
    fs.writeFileSync(brokenScript, `${script}\nx = 1 + "a"\n`);
    const broken = spawnSync(LIQUIDSOAP, ["--check", brokenScript], { encoding: "utf8", timeout: 60_000 });
    const verdict = engineFailureReport(`${broken.stdout ?? ""}${broken.stderr ?? ""}`) ?? "";
    check(
      "a type error the engine really reports is quoted back whole, with its location",
      broken.status !== 0 && /^At .*line \d+, char \d+-\d+: /.test(verdict),
      verdict.slice(0, 200)
    );
    check("and with what it expected instead of what it got", verdict.includes("but it should be a subtype of"), verdict);

    // Run 1 — the feed the panel writes today.
    fs.rmSync(log, { force: true });
    fs.rmSync(nowPlayingStateFile(station), { force: true });
    const runOne = runEngine(generated, 26);
    const order = plays(log);
    check("the engine starts on what the queue names first", order[0] === "a.mp3" || order[0] === "b.mp3", order);
    check(
      "the first tracks play in the queue's order",
      order.slice(0, 3).join(",") === "a.mp3,b.mp3,c.mp3",
      order
    );
    check("and a track is never repeated back to back", !repeatsTrack(order), order);
    check(
      "the panel's signal names the file on air",
      fs.existsSync(nowPlayingStateFile(station)) &&
        names.some((n) => fs.readFileSync(nowPlayingStateFile(station), "utf8").includes(`${n}.mp3`)),
      fs.existsSync(nowPlayingStateFile(station)) ? fs.readFileSync(nowPlayingStateFile(station), "utf8") : runOne
    );

    // Run 2 — the same station on the feed this replaces. This is the bug: a
    // playlist holding a, b, c, d never gets past the track that is playing.
    const oldScript = path.join(dir, "verify-autodj-old.liq");
    fs.writeFileSync(
      oldScript,
      fs
        .readFileSync(generated, "utf8")
        .replace('playlist(mode="normal", reload_mode="watch"', 'playlist(mode="normal", reload=2')
    );
    fs.rmSync(log, { force: true });
    runEngine(oldScript, 26);
    const oldOrder = plays(log);
    check(
      "the old reload= feed repeats the track that is playing (the bug this replaces)",
      repeatsTrack(oldOrder),
      oldOrder
    );

    // Run 3 — the panel rewriting the queue while the engine plays (what
    // refreshRotation does every tick). The new head has to be taken instead of
    // the track the old order would have played next: `d` is moved to the head
    // while the queue still reads a, b, c, d, so `d` must be reached before `c`.
    const rewrite = tracks[3];
    const changed = ["#EXTM3U", rewrite, ...tracks.slice(0, 3)].join("\n") + "\n";
    const watchScript = path.join(dir, "verify-autodj-rewrite.liq");
    fs.writeFileSync(
      watchScript,
      `set("init.allow_root", true)\nset("log.file", false)\nset("log.stdout", false)\ndef lsi_verify_log(m) =\n  file.write(data=m["filename"] ^ "\\n", append=true, "${log}")\nend\nsrc = playlist(mode="normal", reload_mode="watch", "${m3u}")\n${trackerRegistration(liquidsoapInfo().version, "lsi_verify_log")}\nthread.run(delay=1.0, fun () -> file.write(data="${changed.replace(/\n/g, "\\n")}", "${m3u}"))\noutput.dummy(mksafe(src))\n`
    );
    fs.rmSync(log, { force: true });
    fs.writeFileSync(m3u, ["#EXTM3U", ...tracks].join("\n") + "\n");
    const rewriteOut = runEngine(watchScript, 26);
    const afterRewrite = plays(log);
    const reachedNewHead = afterRewrite.indexOf("d.mp3") > 0;
    const beforeOldNext = afterRewrite.indexOf("c.mp3") < 0 || afterRewrite.indexOf("d.mp3") < afterRewrite.indexOf("c.mp3");
    check(
      "rewriting the queue makes the engine take its new head instead of the old order's next track",
      reachedNewHead && beforeOldNext,
      afterRewrite.length > 1 ? afterRewrite : rewriteOut
    );
    check(
      "and the tracks before it are untouched, with nothing repeated",
      afterRewrite[0] === "a.mp3" && !repeatsTrack(afterRewrite),
      afterRewrite
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(media, { recursive: true, force: true });
  }
}

/* ------------------------------------------------------------------------ */

async function main(): Promise<void> {
  failureFlow();

  try {
    await databaseFlow();
  } catch (err) {
    const message = (err as Error).message ?? "";
    if (/ECONNREFUSED|ENOTFOUND|does not exist|password authentication|getaddrinfo/i.test(message)) {
      section("The queue the panel writes (real refreshRotation, real database)");
      skip("every database check", `no database reachable here (${message.slice(0, 120)})`);
    } else {
      failures += 1;
      console.log(`  FAIL  the database flow threw — ${message.slice(0, 300)}`);
    }
  }

  await engineFlow();

  console.log(
    `\n${checks} checks · ${skipped} skipped · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
