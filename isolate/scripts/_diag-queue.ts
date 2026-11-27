#!/usr/bin/env tsx
/**
 * Scratch diagnostic (not shipped): what does the AutoDJ queue hold after a
 * playlist edit? Seeds a fixture station with 6 media rows, a playlist holding
 * 2 of them, a rotation rule pointing at that playlist, then prints the
 * generated rotation.m3u.
 */
import path from "node:path";
import { randomUUID } from "node:crypto";
import { getPool } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";
import { mediaDir, stationDir } from "../src/lib/streams";
import { refreshRotation } from "../src/lib/rotation";

async function main() {
  await ensureMigrations();
  const pool = getPool();
  const station = randomUUID();
  const userId = randomUUID();
  const dir = mediaDir(station);

  await pool.query(
    "INSERT INTO users(id,email,name,password_hash,email_verified) VALUES($1,$2,'Diag','x',true)",
    [userId, `diag-${userId}@example.invalid`]
  );
  await pool.query(
    "INSERT INTO stations(id,user_id,name,slug,port,source_password,status) SELECT $1,$2,'Diag FM',$3,p,'diag-secret','stopped' FROM generate_series(62000,64000) p WHERE NOT EXISTS(SELECT 1 FROM stations WHERE port=p) LIMIT 1",
    [station, userId, `diag-${station}`]
  );
  await pool.query("INSERT INTO settings(key,value) VALUES('x','y') ON CONFLICT DO NOTHING");

  const ids: string[] = [];
  for (let i = 1; i <= 6; i += 1) {
    const id = randomUUID();
    ids.push(id);
    await pool.query(
      "INSERT INTO media_files(id,station_id,path,title,artist,size_bytes) VALUES($1,$2,$3,$4,'Diag DJ',1000)",
      [id, station, `track-${i}.mp3`, `Track ${i}`]
    );
  }
  const { rows: pl } = await pool.query<{ id: string }>(
    "INSERT INTO playlists(station_id,name) VALUES($1,'Diag show') RETURNING id",
    [station]
  );
  // Only tracks 1 and 2 are in the playlist; 3..6 are deselected.
  for (const [idx, mid] of [ids[0], ids[1]].entries()) {
    await pool.query("INSERT INTO playlist_items(playlist_id,media_id,position) VALUES($1,$2,$3)", [
      pl[0].id,
      mid,
      idx,
    ]);
  }
  await pool.query(
    "INSERT INTO rotation_rules(station_id,playlist_id,weight,start_minute,end_minute,mode) VALUES($1,$2,3,0,1440,'weighted')",
    [station, pl[0].id]
  );

  await refreshRotation({ id: station });
  const fs = await import("node:fs");
  const m3u = path.join(stationDir(station), "rotation.m3u");
  const lines = fs.readFileSync(m3u, "utf8").split("\n").filter(Boolean);
  console.log(`rotation.m3u for playlist of 2 (of 6 library files):`);
  lines.forEach((l, i) => console.log(`  ${i}. ${l}`));
  console.log("media dir:", dir);

  await pool.query("DELETE FROM stations WHERE id=$1", [station]);
  await pool.query("DELETE FROM users WHERE id=$1", [userId]);
  fs.rmSync(stationDir(station), { recursive: true, force: true });
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
