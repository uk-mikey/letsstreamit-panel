#!/usr/bin/env tsx
/**
 * Scratch diagnostic (not shipped): the Playlists tab as a browser uses it.
 *
 * Creates an account with a real session, a station with a playlist of two
 * tracks and a rotation rule that plays it, then drives the same HTTP the tab
 * drives: the play-order save, the Rescan button, the page itself and the
 * ownership gate. The interesting assertion is that after a rescan the AutoDJ
 * queue holds the playlist's tracks and not the one that is on air — the
 * complaint this whole change exists for.
 *
 *   (dev server on :3000) npx tsx scripts/_diag-playlists.ts
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getPool } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";
import { mediaDir, nowPlayingStateFile, stationDir } from "../src/lib/streams";

const BASE = process.env.PANEL_URL || "http://127.0.0.1:3000";
let failures = 0;

function check(label: string, ok: boolean, extra?: unknown) {
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok || extra === undefined ? "" : ` — ${JSON.stringify(extra)}`}`);
}

async function call(method: string, urlPath: string, cookie?: string, body?: unknown) {
  const res = await fetch(`${BASE}${urlPath}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: `lss_session=${cookie}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* HTML */
  }
  return { status: res.status, text, json: json as Record<string, unknown> | null };
}

async function main() {
  await ensureMigrations();
  const pool = getPool();

  const owner = { id: randomUUID(), token: randomBytes(32).toString("hex") };
  const stranger = { id: randomUUID(), token: randomBytes(32).toString("hex") };
  const station = randomUUID();
  const dir = stationDir(station);
  const media = mediaDir(station);
  const m3u = path.join(dir, "rotation.m3u");
  const tracks = ["one", "two"].map((n) => path.join(media, `${n}.mp3`));

  fs.mkdirSync(media, { recursive: true });
  for (const track of tracks) fs.writeFileSync(track, Buffer.alloc(1024));

  try {
    for (const [i, p] of [owner, stranger].entries()) {
      await pool.query(
        "INSERT INTO users (id,email,password_hash,name,email_verified) VALUES ($1,$2,'no-login-password',$3,true)",
        [p.id, `diag-playlists-${i}-${p.id}@example.invalid`, `Diag playlists ${i}`]
      );
      await pool.query(
        "INSERT INTO sessions (user_id,token_hash,expires_at) VALUES ($1,$2,now()+interval '30 minutes')",
        [p.id, createHash("sha256").update(p.token).digest("hex")]
      );
    }
    await pool.query(
      "INSERT INTO stations(id,user_id,name,slug,port,source_password,status) SELECT $1,$2,'Diag Playlist FM',$3,p,'diag-secret','stopped' FROM generate_series(61000,62000) p WHERE NOT EXISTS(SELECT 1 FROM stations WHERE port=p) LIMIT 1",
      [station, owner.id, `diag-playlists-${station.slice(0, 8)}`]
    );
    for (const [i, track] of tracks.entries()) {
      await pool.query(
        "INSERT INTO media_files(id,station_id,path,title,artist,size_bytes) VALUES($1,$2,$3,$4,'Diag DJ',1024)",
        [randomUUID(), station, track, `Diag ${i + 1}`]
      );
    }
    const { rows: pl } = await pool.query<{ id: string }>(
      "INSERT INTO playlists(station_id,name) VALUES($1,'Diag show') RETURNING id",
      [station]
    );
    const playlistId = pl[0].id;
    for (const [position, track] of tracks.entries()) {
      const { rows } = await pool.query<{ id: string }>("SELECT id FROM media_files WHERE path=$1", [track]);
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

    const list = await call("GET", `/api/stations/${station}/playlists`, owner.token);
    check(
      "the playlists API lists the playlist with its play order",
      list.status === 200 && (list.json as { playlists?: { playbackMode?: string }[] })?.playlists?.[0]?.playbackMode === "",
      list.status
    );

    const saved = await call("PATCH", `/api/stations/${station}/playlists`, owner.token, {
      playlistId,
      playbackMode: "shuffled",
    });
    const after = await call("GET", `/api/stations/${station}/playlists`, owner.token);
    check(
      "saving a play order stores it",
      saved.status === 200 &&
        (after.json as { playlists?: { playbackMode?: string }[] })?.playlists?.[0]?.playbackMode === "shuffled",
      (after.json as { playlists?: { playbackMode?: string }[] })?.playlists?.[0]?.playbackMode
    );

    const bogus = await call("PATCH", `/api/stations/${station}/playlists`, owner.token, {
      playlistId,
      playbackMode: "sideways",
    });
    check("a play order nobody offers is refused with a reason", bogus.status === 400 && Boolean(bogus.json?.error), bogus.json);

    // The engine plays the first track: the panel records it, exactly as the
    // scheduler does, and the Rescan button then has to move the queue past it.
    fs.writeFileSync(nowPlayingStateFile(station), tracks[0]);
    await pool.query(
      "INSERT INTO track_history(station_id,title,artist,source) VALUES($1,'Diag 1','Diag DJ','autodj')",
      [station]
    );

    // A file that appeared outside the panel (FTP, copied in by hand).
    fs.writeFileSync(path.join(media, "dropped-in.mp3"), Buffer.alloc(1024));

    const rescan = await call("POST", `/api/stations/${station}/playlists/rescan`, owner.token, { playlistId });
    const report = rescan.json as {
      added?: number;
      playlist?: { tracks?: number; playOrder?: string };
      queueLength?: number;
      next?: string;
      message?: string;
    };
    check("the Rescan button answers with a report", rescan.status === 200 && report?.playlist?.tracks === 2, report);
    check("it imports the file that appeared in the folder", report?.added === 1, report?.added);
    check("it names the play order it kept", report?.playlist?.playOrder === "Shuffle", report?.playlist?.playOrder);
    check("and it rebuilds the AutoDJ queue", (report?.queueLength ?? 0) > 0, report?.queueLength);

    const queue = fs
      .readFileSync(m3u, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
    check(
      "the queue the engine will read holds the playlist's tracks, not the library",
      queue.length > 0 && queue.every((entry) => tracks.includes(entry)),
      queue
    );
    check(
      "and its head is the next track, not the one on air",
      queue[0] !== tracks[0] && queue.includes(tracks[1]),
      queue.slice(0, 3)
    );
    check(
      "the report says so in words",
      typeof report?.message === "string" && /Diag show|AutoDJ queue rebuilt/.test(report.message),
      report?.message
    );

    const page = await call("GET", `/dashboard/stations/${station}/playlists`, owner.token);
    check(
      "the Playlists tab renders the play order and the Rescan button",
      page.status === 200 && /Play order/.test(page.text) && /Rescan/.test(page.text) && /Shuffle/.test(page.text),
      page.status
    );

    const rotationPage = await call("GET", `/dashboard/stations/${station}/rotation`, owner.token);
    check(
      "the Rotation tab still renders and shows which order the rule follows",
      rotationPage.status === 200 && /Rotation rules/.test(rotationPage.text) && /playlist order:/.test(rotationPage.text),
      rotationPage.status
    );

    const foreign = await call("POST", `/api/stations/${station}/playlists/rescan`, stranger.token, { playlistId });
    check("a foreign account cannot rescan this station", foreign.status === 404, foreign.status);
    const foreignSave = await call("PATCH", `/api/stations/${station}/playlists`, stranger.token, {
      playlistId,
      playbackMode: "sequential",
    });
    check("nor change its play order", foreignSave.status === 404, foreignSave.status);
    const missing = await call("POST", `/api/stations/${station}/playlists/rescan`, owner.token, {
      playlistId: randomUUID(),
    });
    check("an unknown playlist is reported as not found", missing.status === 404, missing.status);
  } finally {
    await pool.query("DELETE FROM stations WHERE id=$1", [station]).catch(() => {});
    for (const p of [owner, stranger]) await pool.query("DELETE FROM users WHERE id=$1", [p.id]).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(media, { recursive: true, force: true });
  }

  console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
