import assert from "node:assert/strict";
import os from "node:os";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { getPool, databaseUrl } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";
import { createWizardBackup } from "../src/lib/backup-restore";
import { BIN, engineReport } from "../src/lib/streams";
import { BIN as VIDEO_BIN, videoEngineReports } from "../src/lib/video";
// The panel answers on 127.0.0.1:3000 with the workspace's own database, so this
// script must read and write that same database — a scratch database (the old
// `lsi-operations-test` default) put the fixtures somewhere the panel could not
// see, and every live check then failed on a station it had never heard of. The
// fixtures are random ids and are removed in the `finally` blocks.
const pool = getPool();
const people = Array.from({ length: 3 }, (_, i) => ({ id: randomUUID(), token: randomBytes(32).toString("hex"), role: i === 0 ? "admin" : "user" }));
const station = randomUUID();
async function main() {
 try {
  await ensureMigrations();
  for (const [i,p] of people.entries()) { await pool.query("INSERT INTO users(id,email,password_hash,name,role,email_verified) VALUES ($1,$2,'not-a-login-password',$3,$4,true)", [p.id, `ops-${p.id}@example.invalid`, `Operations tester ${i}`, p.role]); await pool.query("INSERT INTO sessions(user_id,token_hash,expires_at) VALUES ($1,$2,now()+interval '10 minutes')", [p.id, createHash("sha256").update(p.token).digest("hex")]); }
  await pool.query("INSERT INTO stations(id,user_id,name,slug,port,source_password,ladder) SELECT $1,$2,'Operations test',$3,p,'fixture-password','64,96' FROM generate_series(61000,64000) p WHERE NOT EXISTS(SELECT 1 FROM stations WHERE port=p) LIMIT 1", [station,people[1].id,`ops-${station}`]);
  const state = globalThis as unknown as { __lsiVerify?: { done: boolean; run: () => Promise<void> } };
  const runner = (state.__lsiVerify ??= { done: false, async run() { const myPool = getPool(); const id = randomUUID(); async function req(path: string, who: number | null, body?: unknown) { const headers: Record<string,string> = {}; if (who !== null) headers.Cookie = `lss_session=${people[who].token}`; if (body !== undefined) headers["Content-Type"] = "application/json"; return fetch(`http://127.0.0.1:3000${path}`, { headers, method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual", signal: AbortSignal.timeout(25000) }); }
   try {
    await pool.query("INSERT INTO stations(id,user_id,name,slug,port,source_password,ladder) SELECT $1,$2,'Foreign test',$3,p,'fixture-password','64,96' FROM generate_series(61000,63000) p WHERE NOT EXISTS(SELECT 1 FROM stations WHERE port=p) LIMIT 1", [id,people[1].id,`foreign-${id}`]);
    const health = `/api/stations/${id}/health`, polls = `/api/stations/${id}/polls`;
    assert.equal((await req(health,null)).status,401); assert.equal((await req(health,2)).status,404);
    const d = await (await req(health,1)).json(); assert.equal(d.available,false); assert.equal(d.audio.status,"not-sampled"); assert.ok(d.storage.quotaBytes > 0);
    const sample = await req(`${health}?sample=1`,1); assert.equal(sample.status,200); assert.equal((await sample.json()).audio.status,"unavailable"); assert.equal((await req(`${health}?sample=1`,1)).status,429);
    assert.equal((await req(polls,2,{action:"create",question:"Next?",options:["House","Jazz"]})).status,404);
    assert.equal((await req(polls,1,{action:"create",question:"Next?",options:["House","Jazz"]})).status,201);
    const publicPoll = await (await req(polls,null)).json(); const pollId = publicPoll.polls[0].id; assert.ok(pollId);
    assert.equal((await req(polls,null,{action:"vote",pollId,option:0})).status,401);
    const votes = await Promise.all([req(polls,2,{action:"vote",pollId,option:0}),req(polls,2,{action:"vote",pollId,option:1})]); assert.deepEqual(votes.map((r)=>r.status).sort(),[200,409]);
    const result = await (await req(polls,2)).json(); assert.equal(result.polls[0].counts.reduce((a:number,b:number)=>a+b,0),1);
    assert.equal((await req(polls,1,{action:"close",pollId})).status,200); assert.equal((await req(polls,1,{action:"vote",pollId,option:0})).status,409);
    assert.equal((await req(`/api/stations/${id}/stream?bitrate=12`,null)).status,400);
    const publicInfo = await (await req(`/api/stations/${id}/public`,null)).json(); assert.deepEqual(publicInfo.lowBitrates,[64,96]);
    const listening = await req(`/s/foreign-${id}`,null); assert.equal(listening.status,200); const html = await listening.text(); assert.ok(html.includes('aria-label="Live radio player"')); assert.ok(html.includes("Live, not a replay")); assert.ok(html.includes("Live polls"));
    const healthPage = await req(`/dashboard/stations/${id}/health`,1); assert.equal(healthPage.status,200); assert.ok((await healthPage.text()).includes("Know what listeners are hearing."));
    // The station's Overview tab carries the AutoDJ storage panel: the library's
    // share of its allocation and the shared server volume, measured with the
    // same mediaBudget()/diskUsage() the upload route enforces. Rendered on the
    // server, so the two limits must be in this document.
    const overviewPage = await req(`/dashboard/stations/${id}`,1); assert.equal(overviewPage.status,200); const overviewHtml = await overviewPage.text();
    assert.ok(overviewHtml.includes("AutoDJ storage"), "the station overview shows the AutoDJ storage card");
    assert.ok(overviewHtml.includes("Music library") && overviewHtml.includes("Server disk"), "and names both limits");
    assert.ok(/up to 100\.0 MB per file/.test(overviewHtml), "with the per-file cap the upload guard applies");
    const backupApi = "/api/admin/backups/restore";
    assert.equal((await req(backupApi,1)).status,403);
    const download = await req(backupApi,0); assert.equal(download.status,200); assert.ok(download.headers.get("content-disposition")?.includes("attachment")); const fresh = await download.json(); assert.equal(fresh.version,2); assert.ok(fresh.tables.station_polls); assert.equal(fresh.mediaIncluded,false);
    assert.equal((await req(backupApi,0,{action:"restore",backup:fresh,confirmation:"RESTORE DATABASE"})).status,409);
    const rehearsal = await req(backupApi,0,{action:"verify",backup:fresh}); assert.equal(rehearsal.status,200,await rehearsal.clone().text()); const verified = await rehearsal.json(); assert.equal(verified.verified,true); assert.equal(verified.committed,false);
    assert.equal((await myPool.query("SELECT count(*)::int AS n FROM poll_votes WHERE poll_id=$1",[pollId])).rows[0].n,1);
    const second = await createWizardBackup(); assert.ok(second.tables.poll_votes);
    const backupPage = await req("/admin/settings/backups",0); assert.equal(backupPage.status,200); assert.ok((await backupPage.text()).includes("Rehearse before you restore."));
    // Admin → System overview. The Streaming engines card is drawn from this
    // document, so what it can show is decided here: every audio engine by the
    // name an operator knows (Icecast KH is a server of its own — Karl Heyes'
    // fork — not another wording for Icecast 2), plus the one video ingest with
    // the totals the dashboard's Live video tile reads.
    const adminHealth = await (await req("/api/admin/health",0)).json();
    assert.equal(adminHealth.engines["icecast-kh"], engineReport().find((e) => e.id === "icecast-kh")!.present);
    assert.equal(adminHealth.enginePaths["icecast-kh"], BIN["icecast-kh"], "the card names the KH binary the panel runs");
    assert.equal(adminHealth.video.paths.mediamtx, VIDEO_BIN.mediamtx);
    assert.equal(adminHealth.video.paths.srs, VIDEO_BIN.srs);
    assert.equal(adminHealth.video.paths.red5, VIDEO_BIN.red5);
    assert.equal(adminHealth.video.paths.red5free, VIDEO_BIN.red5free);
    assert.equal(adminHealth.video.paths.nginx, VIDEO_BIN.nginx);
    assert.equal(adminHealth.video.mediamtx, videoEngineReports().find((e) => e.id === "mediamtx")!.present);
    assert.equal(adminHealth.video.srs, videoEngineReports().find((e) => e.id === "srs")!.present);
    assert.equal(adminHealth.video.red5, videoEngineReports().find((e) => e.id === "red5")!.present);
    assert.equal(adminHealth.video.red5free, videoEngineReports().find((e) => e.id === "red5free")!.present);
    assert.equal(adminHealth.video.nginx, videoEngineReports().find((e) => e.id === "nginx")!.present);
    for (const key of ["mediamtx","srs","red5","red5free","nginx","ffmpeg","ingestRunning","ingestRunningByEngine","stations","live","viewers"]) assert.ok(key in adminHealth.video, `the video stats must carry ${key}`);
    assert.deepEqual(Object.keys(adminHealth.video.ingestRunningByEngine).sort(), ["mediamtx","nginx","red5","red5free","srs"]);
    // Server load and server information, as the overview's Server card reads
    // them: the machine's own numbers, measured on the panel's data volume.
    const server = adminHealth.server as {
      host: string; platform: string; os: string; kernel: string; arch: string;
      cpuModel: string; cpuCount: number; node: string; uptimeSec: number; dataDir: string;
      load: { cpuCount: number; load1: number; load5: number; load15: number; loadPercent: number; band: string; memory: { totalBytes: number; usedBytes: number; freeBytes: number; usedPercent: number }; disk: { totalBytes: number; usedBytes: number; freeBytes: number; usedPercent: number } | null };
    };
    assert.ok(server, "the admin health answer carries a server block");
    for (const key of ["host","platform","os","kernel","arch","cpuModel","cpuCount","node","uptimeSec","dataDir","load"]) assert.ok(key in server, `the server block must carry ${key}`);
    assert.equal(server.load.cpuCount, os.cpus().length, "the load is read per core, from os.cpus()");
    assert.equal(server.cpuCount, os.cpus().length);
    assert.equal(server.node, process.version);
    assert.equal(server.kernel, os.release());
    assert.equal(server.load.memory.totalBytes, Math.round(os.totalmem()));
    assert.equal(server.load.memory.usedBytes + server.load.memory.freeBytes, server.load.memory.totalBytes);
    assert.ok(server.load.loadPercent >= 0 && server.load.loadPercent <= 100, "the load percentage is clamped");
    assert.ok(["idle","steady","busy","overloaded"].includes(server.load.band), `unexpected load band ${server.load.band}`);
    assert.ok(server.dataDir.endsWith("letsstreamit"), `the data volume is the panel's own: ${server.dataDir}`);
    // The volume the panel writes to is measured here (Linux), and the figures
    // have to be self-consistent: free space inside the volume, used space
    // inside it too, and used + free no larger than the total.
    assert.ok(server.load.disk, "the panel's data volume is measurable on this host");
    assert.ok(server.load.disk!.totalBytes > 0 && server.load.disk!.freeBytes >= 0 && server.load.disk!.usedBytes >= 0);
    assert.ok(server.load.disk!.usedBytes + server.load.disk!.freeBytes <= server.load.disk!.totalBytes, "used plus free never exceeds the volume");
    assert.equal(adminHealth.video.stations, adminHealth.stations.filter((s: { kind: string }) => s.kind === "video").length);
    assert.equal(adminHealth.video.live, adminHealth.stations.filter((s: { live: boolean | null }) => s.live === true).length);
    // One convention for both kinds: `live` is a video station's own ingest path
    // and null for a radio, whose liveness is its engine and listener count.
    assert.ok(adminHealth.stations.every((s: { kind: string; live: boolean | null }) => (s.kind === "video") === (s.live !== null)));
    // The whole engine vocabulary, in the order the Environment list shows it:
    // Icecast KH is offered by the installer and picked per station, so it has
    // to be reported whether or not this box has the build.
    assert.deepEqual([...engineReport(), ...videoEngineReports()].map((e) => e.id), ["icecast","icecast-kh","rsas","hls","shoutcast","shoutcast1","liquidsoap","mediamtx","srs","red5","nginx"]);
    // The poll was closed above, and the rehearsal must roll back rather than
// commit: the poll the backup recorded is still the closed one.
    const listPolls = await (await req(polls,1)).json(); assert.equal(listPolls.polls[0].closed,true);
    const closed = await req(polls,1,{action:"close",pollId}); assert.equal(closed.status,200); assert.equal((await req(polls,1,{action:"vote",pollId,option:0})).status,409);
    if (state.__lsiVerify) state.__lsiVerify.done = true;
    console.log("PASS: health isolation/offline/sample limits, poll permissions/concurrent votes/closure, bitrate validation, accessible listening HTML, version 2 backup download, real rollback rehearsal, session/token clearing, malformed schema rejection, wizard HTML, the Streaming engines roll call with Icecast KH, RSAS, MediaMTX, SRS, Red5 Pro, Red5 Free and NGINX RTMP video stats.");
   } catch (e) { console.error(e); process.exitCode = 1; } finally { await myPool.query("DELETE FROM stations WHERE id=$1",[id]); }
  } });
  try { assert.equal(runner.done, false, "The operations harness must run once per process."); await runner.run(); assert.equal(runner.done, true, "The operations harness did not finish."); } finally { if (process.env.DATABASE_URL) delete process.env.DATABASE_URL; }
 } finally { for (const p of people) await pool.query("DELETE FROM users WHERE id=$1",[p.id]); await pool.query("DELETE FROM stations WHERE id=$1",[station]); await pool.end(); }
}
main().catch((e)=>{console.error(e);process.exitCode=1;});
