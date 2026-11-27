import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { getPool } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";
import { currentShow, upcomingShows, wallTimeInstants } from "../src/lib/schedule-shared";
import { scheduleICal } from "../src/lib/schedule";
import { validTimezone, slotsOverlap, validateChapters } from "../src/lib/programming-shared";

async function main() {
  assert.ok(validTimezone("Europe/London")); assert.ok(!validTimezone("Mars/Test"));
  const show = { id: randomUUID(), title: "Sunday, selections", description: "A; B", dayOfWeek: 6, startMinute: 9 * 60, endMinute: 10 * 60, timezone: "Europe/London", stationId: randomUUID(), userId: null, createdAt: new Date(), djName: null, djBio: null };
  assert.ok(currentShow([show], new Date("2026-03-29T08:30:00Z")));
  assert.equal(currentShow([show], new Date("2026-03-22T08:30:00Z")), null);
  assert.ok(currentShow([show], new Date("2026-03-22T09:30:00Z")));
  assert.equal(wallTimeInstants(new Date("2026-03-29T00:00:00Z"), 90, "Europe/London").length, 0);
  assert.equal(wallTimeInstants(new Date("2026-10-25T00:00:00Z"), 90, "Europe/London").length, 2);
  const beforeDst = upcomingShows([show], new Date("2026-03-28T09:00:00Z"))[0];
  assert.equal(beforeDst.delta, 23 * 60); assert.equal(beforeDst.daysAhead, 1);
  const gap = upcomingShows([{ ...show, startMinute: 90, endMinute: 120 }], new Date("2026-03-28T09:00:00Z"))[0];
  assert.equal(gap.daysAhead, 8);
  assert.ok(!slotsOverlap(show, { ...show, startMinute: 600, endMinute: 660 }));
  assert.ok(slotsOverlap(show, { ...show, startMinute: 590, endMinute: 660 }));
  const calendar = scheduleICal("Station", [show], new Date("2026-03-28T09:00:00Z"));
  assert.ok(calendar.includes("DTSTART;TZID=Europe/London:20260322T090000"));
  assert.ok(calendar.includes("RRULE:FREQ=WEEKLY;BYDAY=SU"));
  assert.ok(calendar.includes("SUMMARY:Sunday\\, selections"));
  const midnightFeed = scheduleICal("Station", [{ ...show, endMinute: 1440 }], new Date("2026-03-28T09:00:00Z"));
  assert.ok(midnightFeed.includes("DTEND;TZID=Europe/London:20260323T000000"));
  assert.ok(!midnightFeed.includes("T240000"));
  assert.deepEqual(validateChapters([{ headline: "Later", start: 30 }, { headline: "Intro", start: 0 }], 100), [{ headline: "Intro", start: 0 }, { headline: "Later", start: 30 }]);
  for (const input of [[{ headline: "bad", start: 100 }], [{ headline: "bad", start: NaN }], [{ headline: "x", start: 1 }, { headline: "y", start: 1 }]]) assert.equal(validateChapters(input, 100), null);
  console.log("PASS: timezone validation, spring/fall DST, true upcoming elapsed time, overlap boundaries, TZID calendar escaping, chapter validation.");
  if (process.argv.includes("--pure")) return;
  await ensureMigrations();
  const pool = getPool();
  const people = Array.from({ length: 3 }, () => ({ id: randomUUID(), token: randomBytes(32).toString("hex") }));
  const station = randomUUID(), other = randomUUID(), recording = randomUUID();
  async function request(path: string, who: number | null, body?: unknown) {
    const headers: Record<string, string> = {};
    if (who !== null) headers.Cookie = `lss_session=${people[who].token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    return fetch(`http://127.0.0.1:3000${path}`, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual", signal: AbortSignal.timeout(15000) });
  }
  const endpoint = `/api/stations/${station}/schedule`;
  try {
    for (const [i, p] of people.entries()) {
      await pool.query("INSERT INTO users (id,email,password_hash,name,email_verified) VALUES ($1,$2,'no-login-password',$3,true)", [p.id, `programming-${p.id}@example.invalid`, `Programming tester ${i}`]);
      await pool.query("INSERT INTO sessions (user_id,token_hash,expires_at) VALUES ($1,$2,now()+interval '10 minutes')", [p.id, createHash("sha256").update(p.token).digest("hex")]);
    }
    for (const id of [station, other]) await pool.query("INSERT INTO stations (id,user_id,name,port,source_password) SELECT $1,$2,'Programming verification',p,'fixture-not-secret' FROM generate_series(61000,65000) p WHERE NOT EXISTS (SELECT 1 FROM stations WHERE port=p) LIMIT 1", [id, people[0].id]);
    await pool.query("INSERT INTO station_crew (station_id,user_id,email,accepted_at) VALUES ($1,$2,$3,now())", [station, people[1].id, `programming-${people[1].id}@example.invalid`]);
    assert.equal((await request(endpoint, null)).status, 401);
    assert.equal((await request(endpoint, 2)).status, 404);
    assert.equal((await request(endpoint, 1, { action: "timezone", timezone: "Europe/London" })).status, 403);
    assert.equal((await request(endpoint, 0, { action: "timezone", timezone: "Mars/Test" })).status, 400);
    assert.equal((await request(endpoint, 0, { action: "timezone", timezone: "Europe/London" })).status, 200);
    const create = { action: "create", title: "Test show", dayOfWeek: 6, startMinute: 540, endMinute: 600, userId: people[1].id };
    assert.equal((await request(endpoint, 0, { ...create, userId: people[2].id })).status, 409);
    const concurrent = await Promise.all([request(endpoint, 0, create), request(endpoint, 0, create)]);
    assert.deepEqual(concurrent.map((r) => r.status).sort(), [200, 409]);
    const data = await (await request(endpoint, 1)).json();
    assert.equal(data.timezone, "Europe/London"); assert.equal(data.shows.length, 1);
    const showId = data.shows[0].id;
    const foreign = randomUUID();
    await pool.query("INSERT INTO shows (id,station_id,title,day_of_week,start_minute,end_minute) VALUES ($1,$2,'Foreign show',0,0,60)", [foreign, other]);
    assert.equal((await request(endpoint, 0, { action: "delete", showId: foreign })).status, 409);
    assert.equal((await request(endpoint, 1, { action: "cover", showId, replacementId: people[0].id, reason: "Away" })).status, 200);
    const pending = await (await request(endpoint, 0)).json();
    const coverId = pending.covers[0].id;
    assert.equal((await request(endpoint, 1, { action: "review", coverId, status: "approved" })).status, 403);
    assert.equal((await request(endpoint, 0, { action: "review", coverId, status: "approved" })).status, 200);
    const approved = await (await request(endpoint, 0)).json();
    assert.equal(approved.shows[0].userId, people[0].id); assert.equal(approved.covers[0].status, "approved");
    assert.ok(approved.audit.some((a: { action: string }) => a.action === "schedule.review"));
    const feed = await request(`/api/stations/${station}/schedule.ics`, null);
    assert.equal(feed.status, 200); assert.ok((await feed.text()).includes("DTSTART;TZID=Europe/London:"));
    await pool.query("UPDATE stations SET slug=$1 WHERE id=$2", [`programming-${station}`, station]);
    await pool.query("INSERT INTO recordings (id,station_id,title,file_path,duration_secs) VALUES ($1,$2,'Chapter test','/nonexistent-verification.mp3',120)", [recording, station]);
    const archive = `/api/stations/${station}/recordings`;
    const chapters = { action: "chapters", recordingId: recording, chapters: [{ headline: "Intro", start: 0 }, { headline: "Interview", start: 60 }] };
    assert.equal((await request(archive, 1, chapters)).status, 403);
    assert.equal((await request(archive, 0, null)).status, 400);
    assert.equal((await request(archive, 0, { ...chapters, recordingId: "not-a-uuid" })).status, 400);
    assert.equal((await request(archive, 0, { ...chapters, chapters: [{ headline: "Out of bounds", start: 120 }] })).status, 400);
    assert.equal((await request(archive, 0, chapters)).status, 200);
    const episodes = await (await request(archive, null)).json();
    assert.deepEqual(episodes.episodes[0].chapters, chapters.chapters);
    const publicReplay = await request(`/s/programming-${station}/episodes`, null);
    assert.equal(publicReplay.status, 200);
    assert.ok((await publicReplay.text()).includes("Interview"));
    const page = await request(`/dashboard/stations/${station}/schedule`, 1);
    assert.equal(page.status, 200); assert.ok((await page.text()).includes("A lineup that runs on your time."));
    console.log("PASS: authenticated permissions, overlap race, foreign-show isolation, weekly cover approval, audit, TZID feed, chapter save/read/bounds, schedule HTML.");
  } finally {
    for (const id of [station, other]) await pool.query("DELETE FROM stations WHERE id=$1", [id]);
    for (const p of people) await pool.query("DELETE FROM users WHERE id=$1", [p.id]);
    await pool.end();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
