/**
 * Scratch: tick the real rotation engine the way the scheduler does and report
 * what `rotation.m3u`'s head is after each tick — i.e. the next track the engine
 * will play. A station whose head never changes is the "same song on repeat"
 * report. Deleted once it has run.
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { eq } from "drizzle-orm";
import { getPool } from "../src/lib/db";
import { db } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";
import { mediaFiles, playlistItems, playlists, rotationRules, stations } from "../src/lib/schema";
import { mediaDir, nowPlayingStateFile, stationDir } from "../src/lib/streams";
import { refreshRotation } from "../src/lib/rotation";
import { recordTrack } from "../src/lib/history";

async function main() {
  await ensureMigrations();
  const pool = getPool();
  const userId = randomUUID();
  const stationId = randomUUID();
  const playlistId = randomUUID();
  const titles = ["Alpha", "Bravo", "Charlie", "Delta", "Echo"];
  try {
    await pool.query(
      "INSERT INTO users(id,email,name,password_hash,email_verified) VALUES($1,$2,'Rotation diag','no-login',true)",
      [userId, `rotdiag-${userId}@example.invalid`]
    );
    await pool.query(
      "INSERT INTO stations(id,user_id,name,slug,port,source_password,status) SELECT $1,$2,'Rotation diag',$3,p,'fixture','stopped' FROM generate_series(59000,60000) p WHERE NOT EXISTS(SELECT 1 FROM stations WHERE port=p) LIMIT 1",
      [stationId, userId, `rotdiag-${stationId}`]
    );
    const dir = stationDir(stationId);
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(mediaDir(stationId), { recursive: true });

    const rows = titles.map((title, i) => {
      const abs = path.join(mediaDir(stationId), `${title.toLowerCase()}.mp3`);
      execFileSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", `sine=frequency=${200 + i * 100}:duration=3`,
        "-metadata", `title=${title}`, "-metadata", "artist=Diag", "-y", abs,
      ]);
      return { id: randomUUID(), title, abs };
    });
    for (const r of rows) {
      await db().insert(mediaFiles).values({ id: r.id, stationId, path: r.abs, title: r.title, artist: "Diag" });
    }
    await db().insert(playlists).values({ id: playlistId, stationId, name: "Diag list" });
    for (const [i, r] of rows.entries()) {
      await db().insert(playlistItems).values({ playlistId, mediaId: r.id, position: i });
    }
    // One rule for the whole playlist, active all day — the shape the rotation
    // form writes by default.
    await db().insert(rotationRules).values({ stationId, playlistId, weight: 1, startMinute: 0, endMinute: 1440 });

    const m3u = path.join(dir, "rotation.m3u");
    fs.writeFileSync(m3u, ["#EXTM3U", ...rows.map((r) => r.abs)].join("\n") + "\n");
    const state = nowPlayingStateFile(stationId);

    const head = (): string => {
      const lines = fs.readFileSync(m3u, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
      return lines[0] ? path.basename(lines[0]) : "(empty)";
    };
    console.log("window size:", fs.readFileSync(m3u, "utf8").split("\n").filter((l) => l.trim() && !l.startsWith("#")).length);

    // The scheduler's own order: record the on-air title, then refresh.
    let onAir = rows[0];
    const seen: string[] = [];
    for (let tick = 1; tick <= 8; tick += 1) {
      fs.writeFileSync(state, onAir.abs);
      await recordTrack({ id: stationId }, `${onAir.title}`, "autodj");
      await refreshRotation({ id: stationId });
      const next = head();
      const size = fs.readFileSync(m3u, "utf8").split("\n").filter((l) => l.trim() && !l.startsWith("#")).length;
      console.log(`tick ${tick}: on air ${onAir.title} → head ${next} (window ${size})`);
      seen.push(next);
      const match = rows.find((r) => `${r.title.toLowerCase()}.mp3` === next);
      if (match) onAir = match;
    }
    console.log("distinct heads:", new Set(seen).size, "of", seen.length);
  } finally {
    await pool.query("DELETE FROM users WHERE id=$1", [userId]);
    await pool.query("DELETE FROM stations WHERE id=$1", [stationId]);
    fs.rmSync(stationDir(stationId), { recursive: true, force: true });
    fs.rmSync(mediaDir(stationId), { recursive: true, force: true });
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
