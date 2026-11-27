import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chromium } from "@playwright/test";
import { getPool } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";
import { mediaDir, stationDir } from "../src/lib/streams";

/**
 * Media rescan (Media tab → Rescan files).
 *
 * The point of the feature is that a station's folder is not written only by the
 * panel: files arrive over FTP, or are deleted outside it. This drives the real
 * HTTP endpoint and then reads the database and the generated `rotation.m3u`, so
 * it proves the promise end to end — a dropped-in file becomes a library row the
 * AutoDJ can queue, a vanished file leaves the library, and the library's own
 * `GET` reconciles the same way when nobody presses anything.
 *
 * Runs against the panel on RADIO_TEST_ORIGIN (default http://127.0.0.1:3000):
 *
 *   npx tsx scripts/verify-media-rescan.ts
 */
async function main() {
  const origin = process.env.RADIO_TEST_ORIGIN || "http://127.0.0.1:3000";
  const alive = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(5000) })
    .then((r) => r.ok)
    .catch(() => false);
  if (!alive) {
    console.error(`\nThe panel is not answering on ${origin} — start it, then run this again.`);
    process.exit(1);
  }

  await ensureMigrations();
  const pool = getPool();
  const station = randomUUID();
  const users = Array.from({ length: 2 }, () => ({
    id: randomUUID(),
    token: randomBytes(32).toString("hex"),
  }));
  const dir = mediaDir(station);
  const m3u = path.join(stationDir(station), "rotation.m3u");
  const mp3 = path.join(dir, "dropped-in.mp3");

  const call = (url: string, who: number | null, method = "POST") =>
    fetch(origin + url, {
      method,
      headers: who === null ? {} : { Cookie: `lss_session=${users[who].token}` },
      signal: AbortSignal.timeout(30_000),
      redirect: "manual",
    });
  // A file lands in the folder the way an FTP upload leaves it. Each call takes
  // its own name: reusing one path would overwrite the previous fixture and the
  // library would legitimately see no change.
  const drop = (name: string, title: string, hz: number) =>
    execFileSync("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", `sine=frequency=${hz}:duration=3`,
      "-metadata", `title=${title}`, "-metadata", "artist=Fixture DJ", "-y", path.join(dir, name),
    ]);
  const count = async () =>
    (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM media_files WHERE station_id=$1", [station])).rows[0].n;

  try {
    for (const [i, u] of users.entries()) {
      await pool.query(
        "INSERT INTO users(id,email,name,password_hash,email_verified) VALUES($1,$2,$3,'test-no-login',true)",
        [u.id, `rescan-${u.id}@example.invalid`, `Rescan test ${i}`]
      );
      await pool.query(
        "INSERT INTO sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '15 minutes')",
        [u.id, createHash("sha256").update(u.token).digest("hex")]
      );
    }
    // `kind` and `autodj_enabled` take their defaults: this is an audio station,
    // which is the only kind with an AutoDJ queue to refresh.
    await pool.query(
      "INSERT INTO stations(id,user_id,name,slug,port,source_password,status) SELECT $1,$2,'Rescan fixture',$3,p,'fixture-secret','stopped' FROM generate_series(58000,60000) p WHERE NOT EXISTS(SELECT 1 FROM stations WHERE port=p) LIMIT 1",
      [station, users[0].id, `rescan-${station}`]
    );
    const url = `/api/stations/${station}/media/rescan`;

    assert.equal((await call(url, null)).status, 401, "a signed-out rescan is refused");
    assert.equal((await call(url, 1)).status, 404, "someone else's station looks missing, not forbidden");

    const empty = await call(url, 0);
    const emptyBody = await empty.json();
    assert.equal(empty.status, 200);
    assert.equal(emptyBody.added, 0, "an empty folder imports nothing");
    assert.equal(emptyBody.scanned, 0);

    // A file appears on disk the way an FTP upload leaves it.
    drop("dropped-in.mp3", "Rescanned", 440);
    const first = await call(url, 0);
    const firstBody = await first.json();
    assert.equal(first.status, 200);
    assert.equal(firstBody.added, 1, `the dropped-in file is imported (${JSON.stringify(firstBody)})`);
    assert.equal(firstBody.removed, 0);
    assert.equal(firstBody.scanned, 1);
    assert.match(String(firstBody.message), /1 new file/, `the reply says what changed (${firstBody.message})`);

    const rows = await pool.query<{ title: string; artist: string; path: string }>(
      "SELECT title, artist, path FROM media_files WHERE station_id=$1",
      [station]
    );
    assert.equal(rows.rows.length, 1, "exactly one library row");
    assert.equal(rows.rows[0].title, "Rescanned", "the file's own tag becomes the library title");
    assert.equal(rows.rows[0].artist, "Fixture DJ", "and the artist comes through");
    assert.equal(rows.rows[0].path, mp3);

    // The AutoDJ queue was rebuilt, so the new track can actually go on air.
    assert.ok(fs.existsSync(m3u), "a rotation.m3u is written so AutoDJ can pick the track up");
    assert.ok(fs.readFileSync(m3u, "utf8").includes(mp3), "and it names the rescanned file");

    // Idempotent: pressing the button twice is not a second import.
    const again = await call(url, 0);
    const againBody = await again.json();
    assert.equal(againBody.added, 0, "a second scan of an unchanged folder adds nothing");
    assert.equal(againBody.removed, 0);
    assert.equal(await count(), 1, "and leaves one row, not two");

    // A file deleted behind the panel's back leaves the library.
    fs.rmSync(mp3, { force: true });
    const gone = await call(url, 0);
    const goneBody = await gone.json();
    assert.equal(goneBody.removed, 1, "a vanished file is dropped from the library");
    assert.equal(await count(), 0);

    // The Media tab's own GET reconciles too, so an FTP drop shows up without
    // anyone pressing Rescan at all.
    drop("browsed.mp3", "Browsed", 660);
    const list = await call(`/api/stations/${station}/media`, 0, "GET");
    const listed = await list.json();
    assert.equal(list.status, 200);
    assert.ok(
      listed.files.some((f: { title: string }) => f.title === "Browsed"),
      "opening the library shows a file that arrived over FTP"
    );

    // The button itself, in the page an operator actually uses.
    drop("clicked.mp3", "Clicked", 880);
    const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
    try {
      const browserOrigin = process.env.RADIO_BROWSER_ORIGIN || origin;
      const context = await browser.newContext();
      await context.addCookies([{ name: "lss_session", value: users[0].token, url: browserOrigin }]);
      const tab = await context.newPage();
      const runtimeErrors: string[] = [];
      tab.on("pageerror", (e) => runtimeErrors.push(e.message));
      await tab.goto(`${browserOrigin}/dashboard/stations/${station}/media`);
      const button = tab.getByRole("button", { name: /Rescan files/ });
      await button.waitFor();
      await button.click();
      // The button reports what changed, not merely that a scan ran. The page's
      // own text is quoted when it does not, because "the notice is missing" and
      // "the notice says something else" are different bugs.
      await tab.getByText(/Rescan finished: 1 new file/).waitFor({ timeout: 15_000 }).catch(async (err: Error) => {
        const text = await tab.locator("body").innerText().catch(() => "<no body>");
        throw new Error(`${err.message}\n--- page text ---\n${text.slice(0, 2000)}`);
      });
      await tab.getByRole("cell", { name: "Clicked", exact: true }).waitFor();
      assert.deepEqual(runtimeErrors, [], "the media page raises no runtime errors");
      await context.close();
    } finally {
      await browser.close();
    }

    console.log("media rescan: ALL CHECKS PASSED");
  } finally {
    await pool.query("DELETE FROM stations WHERE id=$1", [station]).catch(() => {});
    await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [users.map((u) => u.id)]).catch(() => {});
    fs.rmSync(mediaDir(station), { recursive: true, force: true });
    fs.rmSync(stationDir(station), { recursive: true, force: true });
    await pool.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error("verify-media-rescan failed:", err);
  process.exit(1);
});
