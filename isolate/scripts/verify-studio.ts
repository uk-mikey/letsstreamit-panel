import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { getPool } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";
import { isHandoverStatus, isUuid, studioText, tracklistCsv } from "../src/lib/studio-shared";

async function main() {
  assert.equal(studioText("  Show  ", 120), "Show");
  for (const input of [null, {}, [], 2, " ", "a".repeat(121)]) assert.equal(studioText(input, 120), null);
  assert.equal(isHandoverStatus("ready"), true);
  assert.equal(isHandoverStatus("on-air"), false);
  assert.equal(isUuid("not-a-uuid"), false);
  const csv = tracklistCsv([{ startedAt: new Date("2026-10-07T12:00:00Z"), artist: '=HYPERLINK("evil")', title: 'A, "track"\nline', source: "live" }]);
  assert.ok(csv.includes('"\'=HYPERLINK(""evil"")"'));
  assert.ok(csv.includes('"A, ""track""\nline"'));
  assert.ok(csv.includes("2026-10-07T12:00:00.000Z"));
  assert.equal(tracklistCsv([]), "Started at (UTC),Artist,Title,Source\r\n");

  await ensureMigrations();
  const pool = getPool();
  const people = Array.from({ length: 3 }, () => ({ id: randomUUID(), token: randomBytes(32).toString("hex") }));
  const station = randomUUID();
  const origin = process.env.STUDIO_TEST_ORIGIN || "http://127.0.0.1:3000";
  async function request(path: string, who: number | null, body?: unknown) {
    const headers: Record<string, string> = {};
    if (who !== null) headers.Cookie = `lss_session=${people[who].token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    return fetch(`${origin}${path}`, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
  }
  const endpoint = `/api/stations/${station}/studio`;
  try {
    for (const [i, person] of people.entries()) {
      await pool.query("INSERT INTO users (id,email,password_hash,name,email_verified) VALUES ($1,$2,$3,$4,true)", [person.id, `studio-${person.id}@example.invalid`, "test-no-password", `Studio verifier ${i}`]);
      await pool.query("INSERT INTO sessions (user_id,token_hash,expires_at) VALUES ($1,$2,now()+interval '10 minutes')", [person.id, createHash("sha256").update(person.token).digest("hex")]);
    }
    // Select an unused fixture port; no streaming engine is started.
    await pool.query("INSERT INTO stations (id,user_id,name,port,source_password) SELECT $1,$2,'Studio verification',p,'not-a-real-source-secret' FROM generate_series(60000,65000) p WHERE NOT EXISTS (SELECT 1 FROM stations WHERE port=p) LIMIT 1", [station, people[0].id]);
    await pool.query("INSERT INTO station_crew (station_id,user_id,email,accepted_at) VALUES ($1,$2,$3,now())", [station, people[1].id, `studio-${people[1].id}@example.invalid`]);
    assert.equal((await request(endpoint, null)).status, 401);
    assert.equal((await request(endpoint, 2)).status, 404);
    assert.equal((await request(endpoint, 0)).status, 200);
    assert.equal((await request(endpoint, 1, { action: "join", title: 23 })).status, 400);
    assert.equal((await request(endpoint, 1, null)).status, 400);
    const joins = await Promise.all([request(endpoint, 1, { action: "join", title: "Guest set" }), request(endpoint, 1, { action: "join", title: "Duplicate set" })]);
    assert.deepEqual(joins.map((r) => r.status).sort(), [200, 409]);
    const state = await (await request(endpoint, 0)).json();
    assert.equal(state.handovers.length, 1);
    const id = state.handovers[0].id;
    assert.equal((await request(endpoint, 1, { action: "status", id, status: "ready" })).status, 200);
    await request(endpoint, 0, { action: "join", title: "Owner set" });
    const second = await (await request(endpoint, 0)).json();
    const own = second.handovers.find((h: { userId: string }) => h.userId === people[0].id);
    assert.equal((await request(endpoint, 1, { action: "status", id: own.id, status: "completed" })).status, 409);
    assert.equal((await request(endpoint, 0, { action: "status", id, status: "completed" })).status, 200);
    for (let i = 0; i < 12; i++) assert.equal((await request(endpoint, 1, { action: "cue", body: `Stand by ${i}` })).status, 200);
    assert.equal((await request(endpoint, 1, { action: "cue", body: "Too many" })).status, 409);
    const cues = await (await request(endpoint, 1)).json();
    assert.equal(cues.cues.length, 12);
    await pool.query("INSERT INTO studio_cues (station_id,user_id,author,body,created_at) VALUES ($1,$2,'Old cue','Expired',now()-interval '8 days')", [station, people[0].id]);
    assert.equal((await (await request(endpoint, 0)).json()).cues.length, 12);
    await pool.query("INSERT INTO track_history (station_id,title,artist,source) VALUES ($1,$2,$3,'live')", [station, '=SUM(1,2)', "Test artist"]);
    const exportPath = `/api/stations/${station}/tracklist`;
    assert.equal((await request(exportPath, null)).status, 401);
    assert.equal((await request(exportPath, 2)).status, 404);
    const exported = await request(exportPath, 1);
    assert.equal(exported.status, 200);
    assert.ok(exported.headers.get("content-disposition")?.includes("attachment"));
    assert.ok((await exported.text()).includes('"\'=SUM(1,2)"'));
    const page = await request(`/dashboard/stations/${station}/studio`, 1);
    assert.equal(page.status, 200);
    assert.ok((await page.text()).includes("Good shows start backstage."));
    for (const [path, marker] of [["/", "Private station studio"], ["/features", "Local microphone soundcheck"]]) {
      const res = await request(path, null);
      assert.equal(res.status, 200);
      assert.ok((await res.text()).includes(marker));
    }
    console.log("PASS: input validation, CSV safety, concurrent joins, access isolation, readiness controls, cue limits/expiry, CSV download, authenticated Studio HTML, and public pages.");
  } finally {
    await pool.query("DELETE FROM stations WHERE id=$1", [station]);
    for (const person of people) await pool.query("DELETE FROM users WHERE id=$1", [person.id]);
    await pool.end();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
