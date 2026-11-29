import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { getPool } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";
import { BIN, engineAvailabilities, icecastConfigPath, isIcecast, isShoutcast, isVideoEngine, liquidsoapScript, mediaDir, stationDir } from "../src/lib/streams";
import {
  AUDIO_ENGINE_CHOICES,
  VIDEO_ENGINE_CHOICE,
  VIDEO_ENGINE_CHOICES,
  engineFromValue,
  engineLabel,
  transferEngineValue,
} from "../src/lib/engines";
import { engineCommand, queueSnapshot } from "../src/lib/radio-tools";
import { metadataVerdict, trackKey, automationSettings } from "../src/lib/radio-tools-shared";
import { HD_BITRATE, HD_SAMPLE_RATE, MAX_DISK_MB, MIN_DISK_MB, formatDiskMb, parseDiskQuotaMb } from "../src/lib/station-limits";
import { mediaQuotaBytes, stationQuotaBytes } from "../src/lib/media-guard";
import { recordTrack } from "../src/lib/history";
import { writeMp3Tags } from "../src/lib/mp3-tags";
import { monitorRadio } from "../src/lib/radio-monitor";
import { chromium, expect } from "@playwright/test";
async function main() {
 assert.equal(metadataVerdict("file", "Song", 20, 120).status, "fallback");
 assert.equal(metadataVerdict("engine", null, null, null).status, "missing");
 assert.equal(metadataVerdict("file", "Song", 250, 120).status, "stale");
 assert.equal(trackKey(" Song ", " DJ "), trackKey("song", "dj"));
 assert.equal(automationSettings({ recoverSilence: true }).recoverSilence, false);
 // New station offers six audio engines: both Shoutcast generations, both
 // Icecast builds, RSAS and HLS — KH is Karl Heyes' fork, with Icecast 2's XML
 // config and status pages but its own executable, RSAS has Icecast's mounts and
 // status endpoints but its own config vocabulary and binary, and HLS uses an
 // Icecast origin plus ffmpeg to publish Apple HLS segments. One "Icecast"
 // choice would start the wrong binary. The choices themselves live in
 // src/lib/engines.ts, which the form, the admin engine roll call and the
 // installer all read; the form is read as source for *how* they are offered and
 // what the POST sends.
 assert.ok(isShoutcast("shoutcast") && isShoutcast("shoutcast1") && !isShoutcast("icecast"));
 assert.ok(isIcecast("icecast") && isIcecast("icecast-kh") && isIcecast("rsas") && isIcecast("hls") && !isIcecast("shoutcast"));
 assert.ok(isVideoEngine("mediamtx") && isVideoEngine("srs") && isVideoEngine("red5") && isVideoEngine("red5free") && isVideoEngine("nginx") && !isVideoEngine("icecast"));
 assert.notEqual(BIN.shoutcast, BIN.shoutcast1, "DNAS 2 and 1.9.8 are different binaries");
 assert.notEqual(BIN.icecast, BIN["icecast-kh"], "Icecast 2 and Icecast KH are different binaries");
 assert.notEqual(BIN["icecast-kh"], BIN.rsas, "Icecast KH and RSAS are different binaries");
 assert.deepEqual(Object.keys(engineAvailabilities()).sort(), ["hls", "icecast", "icecast-kh", "liquidsoap", "rsas", "shoutcast", "shoutcast1"]);
 assert.deepEqual(AUDIO_ENGINE_CHOICES.map((c) => c.value), ["icecast", "icecast-kh", "rsas", "hls", "shoutcast", "shoutcast1"]);
 assert.equal(new Set(AUDIO_ENGINE_CHOICES.map((c) => c.label)).size, 6, "two engines must not share one name");
 assert.equal(VIDEO_ENGINE_CHOICE.value, "mediamtx", "the historical default video ingest is MediaMTX");
 assert.deepEqual(VIDEO_ENGINE_CHOICES.map((c) => c.value), ["mediamtx", "srs", "red5", "red5free", "nginx"], "video stations can choose MediaMTX, SRS, Red5 Pro, Red5 Free or NGINX RTMP");
 // The names the dashboard and the Environment list show, never the ids.
 assert.equal(engineLabel("icecast"), "Icecast 2");
 assert.equal(engineLabel("icecast-kh"), "Icecast KH");
 assert.equal(engineLabel("rsas"), "Rocket Streaming Audio Server (RSAS)");
 assert.equal(engineLabel("hls"), "HLS (HTTP Live Streaming)");
 assert.equal(engineLabel("mediamtx"), "MediaMTX (RTMP → HLS)");
 assert.equal(engineLabel("srs"), "SRS (RTMP → HLS)");
 assert.equal(engineLabel("red5"), "Red5 Pro (RTMP → HLS)");
 assert.equal(engineLabel("red5free"), "Red5 Free (RTMP → HLS via ffmpeg)");
 assert.equal(engineLabel("nginx"), "NGINX RTMP (RTMP → HLS)");
 assert.notEqual(engineLabel("shoutcast"), engineLabel("shoutcast1"));
 // The values the server stores: a billing API, the create form and a transfer
 // bundle all name an engine through this one normaliser, so an unknown value
 // lands on the right answer for the station's kind instead of being refused.
 assert.equal(engineFromValue("icecast-kh", "audio"), "icecast-kh");
 assert.equal(engineFromValue("ICECAST-KH", "audio"), "icecast-kh");
 assert.equal(engineFromValue("icecastkh", "audio"), "icecast-kh");
 assert.equal(engineFromValue("shoutcast1", "audio"), "shoutcast1");
 assert.equal(engineFromValue("rsas", "audio"), "rsas");
 assert.equal(engineFromValue("ROCKET", "audio"), "rsas");
 assert.equal(engineFromValue("hls", "audio"), "hls");
 assert.equal(engineFromValue("HTTP-LIVE-STREAMING", "audio"), "hls");
 assert.equal(engineFromValue(undefined, "audio"), "icecast");
 assert.equal(engineFromValue("nonsense", "audio"), "icecast");
 assert.equal(engineFromValue("icecast", "video"), "mediamtx", "an old video payload without an engine lands on MediaMTX");
 assert.equal(engineFromValue("srs", "video"), "srs", "a video station can name SRS");
 assert.equal(engineFromValue("red5", "video"), "red5", "a video station can name Red5 Pro");
 assert.equal(engineFromValue("red5free", "video"), "red5free", "a video station can name Red5 Free");
 assert.equal(engineFromValue("red5-free", "video"), "red5free", "the hyphenated Red5 Free id normalises");
 assert.equal(engineFromValue("nginx", "video"), "nginx", "a video station can name NGINX RTMP");
 assert.equal(engineFromValue("nonsense", "video"), "mediamtx", "an unknown video engine falls back to MediaMTX");
 assert.equal(transferEngineValue("icecast-kh", "audio"), "icecast", "a package names the engine family, not the binary");
 assert.equal(transferEngineValue("rsas", "audio"), "icecast", "RSAS travels as the Icecast family");
 assert.equal(transferEngineValue("hls", "audio"), "hls", "HLS keeps its own delivery engine in a transfer");
 assert.equal(transferEngineValue("shoutcast1", "audio"), "shoutcast");
 assert.equal(transferEngineValue("icecast", "video"), "mediamtx");
 assert.equal(transferEngineValue("srs", "video"), "srs", "a transfer keeps a video station's chosen engine");
 assert.equal(transferEngineValue("red5", "video"), "red5", "a transfer keeps a Red5 Pro station on Red5 Pro");
 assert.equal(transferEngineValue("red5free", "video"), "red5free", "a transfer keeps a Red5 Free station on Red5 Free");
 assert.equal(transferEngineValue("nginx", "video"), "nginx", "a transfer keeps an NGINX RTMP station on NGINX RTMP");
 const newStationForm = fs.readFileSync(path.join(process.cwd(), "src", "components", "station-controls.tsx"), "utf8");
 // Audio and video are two products, asked for before anything else is shown:
 // a radio picks a server, a video station names its ingest.
 assert.ok(
  newStationForm.includes('name="station-kind"'),
  "the New station form must ask for the station kind as a choice of its own"
 );
 assert.ok(
  newStationForm.includes("AUDIO_ENGINE_CHOICES") && newStationForm.includes("VIDEO_ENGINE_CHOICES"),
  "both kinds must offer their engines from the shared vocabulary"
 );
 assert.ok(
  newStationForm.includes('label="Audio engine"') && newStationForm.includes('label="Video engine"'),
  "each kind names its own engine field"
 );
 assert.ok(
  /engine: video \? videoEngine : engine/.test(newStationForm),
  "a video station must be created on the chosen video engine, not an audio default"
 );
 // The list itself is not copied into the form: it is read from the one module,
 // so an engine cannot be added in one place and missed in another.
 assert.ok(
  newStationForm.includes("ENGINES = AUDIO_ENGINE_CHOICES") && !newStationForm.includes('label: "Shoutcast DNAS 2"'),
  "the form must re-export the shared engine list rather than define its own"
 );
 assert.ok(
  /engine === "shoutcast" \|\| engine === "shoutcast1"/.test(newStationForm),
  "the mount is locked for both Shoutcast generations"
 );
 // Two more choices at creation: how much disk the station may use, and whether
 // the encode is the HD preset. Both are offered on the form (source is read
 // because the option list is what an operator picks from) and both have to mean
 // the same thing on the server, which the checks below pin down.
 assert.ok(
  newStationForm.includes('label="Disk allocation"') && newStationForm.includes("diskQuotaMb"),
  "the New station form must offer a disk allocation"
 );
 assert.ok(
  newStationForm.includes('label="HD sound"') && newStationForm.includes("HD_BITRATE"),
  "the New station form must offer HD sound, pinned to the shared constant"
 );
 assert.ok(
  newStationForm.includes('label="HD sound"') &&
   newStationForm.includes("HD_HINT") &&
   !newStationForm.includes("Audio stations only"),
  "HD sound belongs to the audio section — a video station no longer gets the field, not even disabled"
 );
 // The allocation parser: empty/0/junk mean "the server default" (null), a
 // number is clamped into the same band the server-wide quota uses, and the
 // value an operator reads back is the one the guard will enforce.
 assert.equal(parseDiskQuotaMb(undefined), null);
 assert.equal(parseDiskQuotaMb(null), null);
 assert.equal(parseDiskQuotaMb(""), null);
 assert.equal(parseDiskQuotaMb(0), null);
 assert.equal(parseDiskQuotaMb("default"), null);
 assert.equal(parseDiskQuotaMb("nonsense"), null);
 assert.equal(parseDiskQuotaMb(5120), 5120);
 assert.equal(parseDiskQuotaMb("5120"), 5120);
 assert.equal(parseDiskQuotaMb(5), MIN_DISK_MB, "a tiny allocation is clamped up, not accepted");
 assert.equal(parseDiskQuotaMb(99_999_999), MAX_DISK_MB, "an absurd allocation is clamped down");
 assert.equal(formatDiskMb(512), "512 MB");
 assert.equal(formatDiskMb(5120), "5 GB");
 assert.equal(formatDiskMb(1024 * 1024), "1 TB");
 await ensureMigrations();
  // A station with an allocation of its own ignores the server-wide quota; one
  // without it keeps following that setting. This is the whole point of the
  // create-form field, so it is checked against the real resolution path.
  assert.equal(await stationQuotaBytes(2048), 2048 * 1024 * 1024, "a station's own allocation wins");
  assert.equal(await stationQuotaBytes(null), await mediaQuotaBytes(), "no allocation follows the server quota");
  assert.equal(await stationQuotaBytes(undefined), await mediaQuotaBytes(), "a missing allocation follows the server quota");
  const pool = getPool(), station = randomUUID();
 const users = Array.from({ length: 3 }, () => ({ id: randomUUID(), token: randomBytes(32).toString("hex") }));
 let child: ReturnType<typeof spawn> | undefined;
 const root = mediaDir(station); const mp3 = path.join(root, "fixture.mp3");
 const origin = process.env.RADIO_TEST_ORIGIN || "http://127.0.0.1:3000";
 async function req(url: string, who: number | null, body?: unknown, method = "POST") { const headers: Record<string, string> = {}; if (who !== null) headers.Cookie = `lss_session=${users[who].token}`; if (body !== undefined) headers["Content-Type"] = "application/json"; return fetch(origin + url, { method: body === undefined ? "GET" : method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000), redirect: "manual" }); }
 try {
  for (const [i, u] of users.entries()) { await pool.query("INSERT INTO users(id,email,name,password_hash,email_verified) VALUES($1,$2,$3,'test-no-login',true)", [u.id, `radio-${u.id}@example.invalid`, `Radio test ${i}`]); await pool.query("INSERT INTO sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '15 minutes')", [u.id, createHash("sha256").update(u.token).digest("hex")]); }
  await pool.query("INSERT INTO stations(id,user_id,name,slug,port,source_password,status) SELECT $1,$2,'Radio tools fixture',$3,p,'fixture-secret','stopped' FROM generate_series(58000,60000) p WHERE NOT EXISTS(SELECT 1 FROM stations WHERE port=p) LIMIT 1", [station, users[0].id, `radio-${station}`]);
  await pool.query("INSERT INTO station_crew(station_id,user_id,email,accepted_at) VALUES($1,$2,$3,now())", [station, users[1].id, `radio-${users[1].id}@example.invalid`]);
  // What the New station form's two products store, through the real route: a
  // radio on Icecast KH keeps the KH fork as its engine (not silently Icecast 2,
  // whose config would then be the one written), a video station defaults to
  // MediaMTX when handed an audio engine, and a video station that names SRS
  // keeps SRS. Nothing here starts a process — no binary is installed in the
  // panel's own environment.
  {
   const kh = await req("/api/stations", 0, { name: `KH fixture ${station}`, engine: "icecast-kh", kind: "audio", mount: "/kh", bitrate: 128, maxListeners: 50 });
   const khBody = await kh.json(); assert.equal(kh.status, 201, JSON.stringify(khBody));
   const khRow = (await pool.query("SELECT engine, mount FROM stations WHERE id=$1", [khBody.station.id])).rows[0];
   assert.equal(khRow.engine, "icecast-kh", "the KH choice must be stored as KH");
   assert.equal(khRow.mount, "/kh");
   assert.ok(icecastConfigPath(khBody.station.id, "icecast-kh").endsWith("icecast-kh.xml"), "KH writes its own config file");
   assert.ok(icecastConfigPath(khBody.station.id, "icecast").endsWith("icecast.xml"), "Icecast 2 keeps the classic name");
   const video = await req("/api/stations", 0, { name: `Video fixture ${station}`, engine: "shoutcast", kind: "video", mount: "/" });
   const videoBody = await video.json(); assert.equal(video.status, 201, JSON.stringify(videoBody));
   const videoRow = (await pool.query("SELECT engine, kind, stream_key FROM stations WHERE id=$1", [videoBody.station.id])).rows[0];
   assert.equal(videoRow.engine, "mediamtx", "a video station is served by MediaMTX, not the audio engine it was handed");
   assert.equal(videoRow.kind, "video"); assert.ok(videoRow.stream_key, "a video station gets its publish key");
   const srsVideo = await req("/api/stations", 0, { name: `SRS video fixture ${station}`, engine: "srs", kind: "video", mount: "/" });
   const srsBody = await srsVideo.json(); assert.equal(srsVideo.status, 201, JSON.stringify(srsBody));
   const srsRow = (await pool.query("SELECT engine, kind, stream_key FROM stations WHERE id=$1", [srsBody.station.id])).rows[0];
   assert.equal(srsRow.engine, "srs", "a video station that names SRS keeps it");
   assert.equal(srsRow.kind, "video"); assert.ok(srsRow.stream_key, "an SRS video station gets its publish key");
   const red5Video = await req("/api/stations", 0, { name: `Red5 video fixture ${station}`, engine: "red5", kind: "video", mount: "/" });
   const red5Body = await red5Video.json(); assert.equal(red5Video.status, 201, JSON.stringify(red5Body));
   const red5Row = (await pool.query("SELECT engine, kind, stream_key FROM stations WHERE id=$1", [red5Body.station.id])).rows[0];
   assert.equal(red5Row.engine, "red5", "a video station that names Red5 Pro keeps it");
   assert.equal(red5Row.kind, "video"); assert.ok(red5Row.stream_key, "a Red5 video station gets its publish key");
   const red5FreeVideo = await req("/api/stations", 0, { name: `Red5 Free video fixture ${station}`, engine: "red5free", kind: "video", mount: "/" });
   const red5FreeBody = await red5FreeVideo.json(); assert.equal(red5FreeVideo.status, 201, JSON.stringify(red5FreeBody));
   const red5FreeRow = (await pool.query("SELECT engine, kind, stream_key FROM stations WHERE id=$1", [red5FreeBody.station.id])).rows[0];
   assert.equal(red5FreeRow.engine, "red5free", "a video station that names Red5 Free keeps it");
   assert.equal(red5FreeRow.kind, "video"); assert.ok(red5FreeRow.stream_key, "a Red5 Free video station gets its publish key");
   const nginxVideo = await req("/api/stations", 0, { name: `NGINX video fixture ${station}`, engine: "nginx", kind: "video", mount: "/" });
   const nginxBody = await nginxVideo.json(); assert.equal(nginxVideo.status, 201, JSON.stringify(nginxBody));
   const nginxRow = (await pool.query("SELECT engine, kind, stream_key FROM stations WHERE id=$1", [nginxBody.station.id])).rows[0];
   assert.equal(nginxRow.engine, "nginx", "a video station that names NGINX RTMP keeps it");
   assert.equal(nginxRow.kind, "video"); assert.ok(nginxRow.stream_key, "an NGINX video station gets its publish key");
   for (const id of [khBody.station.id, videoBody.station.id, srsBody.station.id, red5Body.station.id, red5FreeBody.station.id, nginxBody.station.id]) {
    await pool.query("DELETE FROM stations WHERE id=$1", [id]);
    fs.rmSync(stationDir(id), { recursive: true, force: true }); fs.rmSync(mediaDir(id), { recursive: true, force: true });
   }
   console.log("PASS: a radio created on Icecast KH stores KH (with its own config file); video stations store MediaMTX by default, SRS, Red5 Pro, Red5 Free, or NGINX RTMP when chosen, each with a fresh stream key.");
  }
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=60", "-metadata", "title=Original", "-metadata", "artist=Fixture DJ", "-y", mp3]);
  const originalAudio = execFileSync("ffmpeg", ["-v", "error", "-i", mp3, "-map", "0:a:0", "-c", "copy", "-f", "md5", "-"]).toString();
  await writeMp3Tags(root, mp3, { title: "New song", artist: "Updated DJ", album: "Test Album" });
  const { parseFile } = await import("music-metadata"); const tags = await parseFile(mp3);
  assert.equal(tags.common.title, "New song"); assert.equal(tags.common.album, "Test Album");
  assert.equal(execFileSync("ffmpeg", ["-v", "error", "-i", mp3, "-map", "0:a:0", "-c", "copy", "-f", "md5", "-"]).toString(), originalAudio, "Tag edits must not change compressed audio");
  await assert.rejects(() => writeMp3Tags(root, mp3, { title: "X", artist: "Y", artwork: "bad-image" }));
  const png = path.join(root, "cover.png");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=orange:s=64x64", "-frames:v", "1", "-threads", "1", "-y", png]);
  await writeMp3Tags(root, mp3, { title: "New song", artist: "Updated DJ", artwork: `data:image/png;base64,${fs.readFileSync(png).toString("base64")}` });
  assert.equal((await parseFile(mp3)).common.picture?.[0].format, "image/png");
  assert.equal((await parseFile(mp3)).common.album, "Test Album");
  const mediaId = randomUUID(); await pool.query("INSERT INTO media_files(id,station_id,path,title,artist) VALUES($1,$2,$3,'New song','Updated DJ')", [mediaId, station, mp3]);
  const tools = `/api/stations/${station}/tools`;
  assert.equal((await req(tools, null)).status, 401);  assert.equal((await req(tools, 2)).status, 404);
  assert.equal((await req(tools, 0)).status, 200);
  // The DJ connection assistant carries this station's FTP upload folder. The
  // folder is the one the FTP server itself resolves, which is slugified from
  // the station's slug, so it is asserted as a value rather than as "a field
  // exists": pointing an operator at the wrong folder is the failure that
  // matters, because their upload would land somewhere they cannot see.
  const ownerTools = (await (await req(tools, 0)).json()) as {
    ftp?: { folder?: string; port?: number | null; running?: boolean } | null;
  };
  assert.equal(ownerTools.ftp?.folder, `/radio-${station}`, "the owner's DJ assistant must show their FTP folder for this station");
  // A port is only worth showing once something is listening on it: with FTP
  // switched off (the shipped default) the assistant says "off" and prints no
  // port, rather than a number nothing answers on.
  assert.ok(
    ownerTools.ftp?.running === false ? ownerTools.ftp?.port === null : typeof ownerTools.ftp?.port === "number",
    "the FTP port must be reported only when the server is running"
  );
  // A DJ on the station who does not own it: their FTP root lists their own
  // stations only, so there is no folder to point at and the card must be left
  // out rather than filled with somebody else's path.
  const djTools = (await (await req(tools, 1)).json()) as { ftp?: unknown };
  assert.equal(djTools.ftp, null, "a station member who does not own it has no FTP folder to be shown");
  assert.equal((await req(tools, 1, { action: "automation", monitorSilence: true })).status, 403);
  // The Rotation tab must offer the two rule options that are not about time.
  const rotationPage = await req(`/dashboard/stations/${station}/rotation`, 0);
  const rotationHtml = await rotationPage.text();
  assert.equal(rotationPage.status, 200, "the Rotation tab renders");
  assert.ok(rotationHtml.includes("Always on"), "the rules form must offer an always-on rule (no daypart)");
  assert.ok(rotationHtml.includes("Queue the whole playlist"), "the rules form must offer queueing the whole playlist");
  // The names the browser actually submits are part of the interface, not a
  // detail of the markup: a checkbox renamed in the form but not in the server
  // action stores `false` for a rule the operator ticked, silently.
  // Read the rendered input itself: React renders `defaultChecked` as the HTML
  // `checked` attribute, and the attribute order is React's, not the JSX's.
  const alwaysOnInput = /<input[^>]*name="alwaysOn"[^>]*>/.exec(rotationHtml)?.[0] ?? "";
  assert.ok(
    alwaysOnInput.includes('type="checkbox"') && alwaysOnInput.includes("checked"),
    `the always-on box must be a checked \`alwaysOn\` checkbox (got ${alwaysOnInput || "nothing"})`
  );
  assert.ok(rotationHtml.includes('name="queueWhole"'), "the whole-playlist box must be a `queueWhole` input");
  assert.ok(/<th>Queue<\/th>/.test(rotationHtml), "the rules table must show which rules queue the whole playlist");
  assert.equal((await req(tools, 0, { action: "automation", backupUrl: "http://127.0.0.1:80/" })).status, 400);
  assert.equal((await req(tools, 0, { action: "automation", monitorSilence: true, recoverSilence: false, backupUrl: "" })).status, 200);
  const st = (await pool.query("SELECT * FROM stations WHERE id=$1", [station])).rows[0];
  await monitorRadio({ id: station, userId: users[0].id, kind: "audio", engine: "icecast", port: st.port, mount: "/stream", name: "Fixture" } as never);
  await monitorRadio({ id: station, userId: users[0].id, kind: "audio", engine: "icecast", port: st.port, mount: "/stream", name: "Fixture" } as never);
  await monitorRadio({ id: station, userId: users[0].id, kind: "audio", engine: "icecast", port: st.port, mount: "/stream", name: "Fixture" } as never);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM health_events WHERE station_id=$1 AND kind='silence'", [station])).rows[0].n, 1);
  const script = liquidsoapScript({ id: station, name: "Fixture", engine: "icecast", port: st.port, mount: "/stream", sourcePassword: "fixture", bitrate: 128 } as never);
  // HD sound: the encode is pinned to 320 kbps at 48 kHz stereo whatever the
  // bitrate column says, and a station without HD keeps exactly the encoder
  // line it had before (no samplerate, no stereo argument).
  const hdScript = liquidsoapScript({ id: station, name: "Fixture HD", engine: "icecast", port: st.port, mount: "/stream", sourcePassword: "fixture", bitrate: 96, hdAudio: true } as never);
  assert.ok(
    hdScript.includes(`%mp3(bitrate=${HD_BITRATE}, samplerate=${HD_SAMPLE_RATE}, stereo=true)`),
    "HD sound must encode 320 kbps at 48 kHz stereo"
  );
  assert.ok(!hdScript.includes("bitrate=96"), "HD sound must override a lower stored bitrate");
  assert.equal(hdScript.split("samplerate=").length - 1, 1, "HD applies to the main output exactly once");
  assert.ok(!script.includes("samplerate"), "a normal station's encoder is unchanged");
  // Test the actual generated controls/source tree with a dummy output, not a dev server.
  const file = path.join(stationDir(station), "test.liq");
  fs.writeFileSync(file, script.replace(/^output\.icecast.*$/gm, "output.dummy(src)"));
  execFileSync("liquidsoap", ["--check", file]);
  // And the HD variant is checked by the engine too: `samplerate=`/`stereo=` are
  // only real if Liquidsoap accepts them, and reading the string would not say.
  const hdFile = path.join(stationDir(station), "test-hd.liq");
  fs.writeFileSync(hdFile, hdScript.replace(/^output\.icecast.*$/gm, "output.dummy(src)"));
  execFileSync("liquidsoap", ["--check", hdFile]);

  // The AutoDJ must reach the library on its own. A track_sensitive fallback
  // that lists blank() as a child latches onto that endless silence track when
  // the playlist has not prepared its first file yet and never comes back: the
  // station then broadcasts digital silence while the engine reports it on air
  // and every player shows "nothing reported by the engine". So run the
  // generated source tree against a real output, and decode what came out.
  {
    const probeAudio = path.join(stationDir(station), "path-probe.mp3");
    const probeScript = path.join(stationDir(station), "path-probe.liq");
    fs.writeFileSync(
      probeScript,
      script.replace(/^output\.icecast.*$/gm, `output.file(%mp3(bitrate=128), "${probeAudio}", src)`)
    );
    fs.rmSync(probeAudio, { force: true });
    const probe = spawn("liquidsoap", [probeScript], { stdio: ["ignore", "ignore", "ignore"] });
    try {
      await new Promise((r) => setTimeout(r, 7000));
      assert.ok(fs.existsSync(probeAudio), "the AutoDJ path probe produced no audio at all");
      const decoded = spawnSync(
        "ffmpeg",
        ["-hide_banner", "-i", probeAudio, "-af", "volumedetect", "-f", "null", "-"],
        { encoding: "utf8" }
      );
      const mean = /mean_volume:\s*(-?[\d.]+) dB/.exec(decoded.stderr || "");
      assert.ok(mean !== null, `no volume reading from the probe: ${decoded.stderr?.slice(-300)}`);
      assert.ok(
        Number(mean[1]) > -60,
        `the AutoDJ streamed silence (mean ${mean[1]} dB) instead of the library: it latched onto blank()`
      );
      console.log(`PASS: the generated AutoDJ plays the library (probe mean ${mean[1]} dB); no blank() latch.`);
    } finally {
      if (probe.exitCode === null) {
        probe.kill("SIGTERM");
        await new Promise<void>((resolve) => { probe.once("exit", () => resolve()); setTimeout(resolve, 3000); });
      }
      fs.rmSync(probeAudio, { force: true });
      fs.rmSync(probeScript, { force: true });
    }
  }

  fs.rmSync(path.join(stationDir(station), "control.sock"), { force: true });
  child = spawn("liquidsoap", [file], { stdio: ["ignore", "pipe", "pipe"] });
  let log = ""; child.stdout?.on("data", (b) => { log += b; }); child.stderr?.on("data", (b) => { log += b; });
  for (let i = 0; i < 80; i++) { if (child.exitCode !== null) throw new Error(log); if (fs.existsSync(path.join(stationDir(station), "control.sock"))) break; await new Promise((r) => setTimeout(r, 150)); }
  if (!fs.existsSync(path.join(stationDir(station), "control.sock"))) throw new Error(`Liquidsoap socket did not become ready: ${log}`);
  await new Promise((r) => setTimeout(r, 1000));
  console.log("Engine ready; testing queue commands.");
  assert.ok((await engineCommand(station, "help")).includes("live.stop"));
  assert.ok((await engineCommand(station, "panel.recover")).includes("Done."));
  const first = await engineCommand(station, `panel.push ${mp3}`); assert.match(first, /^\d+$/);
  const second = await engineCommand(station, `panel.push ${mp3}`); assert.match(second, /^\d+$/);
  const queue = await queueSnapshot(station); assert.ok(queue.length >= 1); assert.equal(queue[0].title, "New song");
  assert.equal((await req(tools, 0, { action: "push", mediaId })).status, 200);
  const snap = await queueSnapshot(station);
  if (snap.length >= 2) { const reversed = snap.map((q) => q.id).reverse(); assert.equal((await req(tools, 0, { action: "order", ids: reversed })).status, 200); assert.deepEqual((await queueSnapshot(station)).map((q) => q.id), reversed); }
  const drop = (await queueSnapshot(station))[0]; if (drop) { assert.equal((await req(tools, 0, { action: "drop", requestId: drop.id })).status, 200); assert.ok(!(await queueSnapshot(station)).some((q) => q.id === drop.id)); }
  assert.equal((await req(tools, 0, { action: "order", ids: ["999999"] })).status, 409);
  assert.equal((await req(tools, 0, { action: "skip" })).status, 200);
  const favorite = { stationId: station, title: "New song", artist: "Updated DJ", on: true };
  assert.equal((await req("/api/favorites", null, favorite)).status, 401);
  assert.equal((await req("/api/favorites", 0, favorite)).status, 200); assert.equal((await req("/api/favorites", 0, favorite)).status, 200);
  assert.equal((await (await req("/api/favorites", 0)).json()).favorites.length, 1);
  assert.equal((await (await req("/api/favorites", 2)).json()).favorites.length, 0);
  assert.equal((await req("/api/favorites", 0, { ...favorite, on: false })).status, 200);
  const requestUrl = `/api/stations/${station}/requests`;
  assert.equal((await req(requestUrl, null, { track: "New song" })).status, 201);
  assert.equal((await req(requestUrl, null, { track: " new SONG " })).status, 409);
  assert.ok(await recordTrack({ id: station }, "Updated DJ - New song", "autodj"));
  assert.equal(await recordTrack({ id: station }, "Updated DJ - New song", "autodj"), null);
  const page = await req(`/dashboard/stations/${station}`, 0); assert.equal(page.status, 200);
  const pageHtml = await page.text();
  assert.ok(pageHtml.includes("Live up-next priority queue"));
  // The on-air badge is server-rendered with no status poll behind it yet, so
  // this HTML is the first thing an operator reads. It used to answer with the
  // engine's verdict anyway — every page load began by claiming "nothing
  // reported by the engine" about an engine nobody had asked (measured: about
  // three seconds, and longer whenever the status route's engine probe is
  // slow). Nothing is known before the poll answers, so it must say that.
  assert.ok(pageHtml.includes("Checking the engine…"), "the badge must not report a metadata verdict before the first poll");
  assert.ok(!pageHtml.includes("nothing reported by the engine"), "the pre-poll render must not claim the engine reported nothing");
  const history = await req(`/s/radio-${station}/history`, null); assert.equal(history.status, 200); assert.ok((await history.text()).includes("Find artwork"));
  const statsServer = createServer((_req, res) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ icestats: { source: { listenurl: "http://localhost/stream", title: "Updated DJ - New song", listeners: 1 } } })); });
  await new Promise<void>((resolve) => statsServer.listen(st.port, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  try {
   const browserOrigin = process.env.RADIO_BROWSER_ORIGIN || origin;
   const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
   await context.addCookies([{ name: "lss_session", value: users[0].token, url: browserOrigin }]);
   const tab = await context.newPage(); const runtimeErrors: string[] = []; tab.on("pageerror", (e) => runtimeErrors.push(e.message));
   await tab.goto(`${browserOrigin}/dashboard/stations/${station}`);
   await tab.getByRole("heading", { name: "Live up-next priority queue" }).waitFor();
   await tab.getByRole("heading", { name: /Metadata · (missing|healthy|fallback|stale)/ }).waitFor();
   await tab.getByRole("combobox", { name: "Choose a track" }).selectOption(mediaId);
   await tab.getByRole("button", { name: "Queue track", exact: true }).click();
   await tab.getByText("Applied. Live state refreshes within 15 seconds.").waitFor();
   await tab.goto(`${browserOrigin}/dashboard/stations/${station}/media`);
   await tab.getByRole("button", { name: "Edit tags", exact: true }).click();
   await tab.getByRole("checkbox", { name: "Write tags inside MP3" }).check();
   await tab.getByRole("textbox", { name: "Title", exact: true }).fill("Browser song");
   await tab.getByRole("button", { name: "Save metadata", exact: true }).click();
   await tab.getByRole("cell", { name: "Browser song", exact: true }).waitFor();
   assert.equal((await parseFile(mp3)).common.title, "Browser song");
   await tab.goto(`${browserOrigin}/s/radio-${station}/history`);
   await tab.getByRole("button", { name: "♡ Favorite", exact: true }).first().click();
   await tab.getByRole("button", { name: "♥ Saved · remove", exact: true }).first().waitFor();
   await tab.goto(`${browserOrigin}/dashboard/favorites`);
   await tab.getByRole("heading", { name: "New song", exact: true }).waitFor();
   await tab.goto(`${browserOrigin}/s/radio-${station}/now-playing`);
   const result = await Promise.all([tab.waitForEvent("download", { timeout: 45000 }), tab.getByRole("button", { name: "Download share card", exact: true }).click()]).catch(async (e) => { throw new Error(`${e.message}\nPage: ${await tab.locator("body").innerText()}\nRuntime errors: ${runtimeErrors.join("; ")}`); });
   const download = result[0]; assert.equal(download.suggestedFilename(), "now-playing.png");
   const downloaded = await download.path(); assert.ok(downloaded && fs.statSync(downloaded).size > 1000);
   // Real decoded fixture audio exercises the player's controls without needing a live broadcast.
   let failStream = false;
   await tab.route(`**/api/stations/${station}/stream*`, (route) => failStream ? route.abort() : route.fulfill({ status: 200, contentType: "audio/mpeg", body: fs.readFileSync(mp3) }));
   await tab.route(`**/api/stations/${station}/public`, async (route) => { const response = await route.fetch(); const data = await response.json(); await route.fulfill({ response, json: { ...data, lowBitrates: [64] } }); });
   await tab.goto(`${browserOrigin}/s/radio-${station}`);
   const player = tab.getByRole("region", { name: "Live radio player" });
   await player.getByRole("button", { name: "Player appearance and settings" }).click();
   for (const skin of ["Midnight", "Glass", "Paper", "Studio"]) {
    await player.getByRole("button", { name: skin, exact: true }).click();
    await expect(player).toHaveAttribute("data-skin", skin);
    await expect(player.getByRole("button", { name: skin, exact: true })).toHaveAttribute("aria-pressed", "true");
    assert.notEqual(await player.evaluate((el) => getComputedStyle(el).color), await player.evaluate((el) => getComputedStyle(el).backgroundColor));
   }
   await player.getByRole("button", { name: "Mint accent" }).click();
   await expect(player.getByRole("button", { name: "Mint accent" })).toHaveAttribute("aria-pressed", "true");
   await player.getByLabel("Custom player accent").fill("#39c5cf");
   await expect.poll(() => player.evaluate((el) => el.style.getPropertyValue("--player-accent"))).toBe("#39c5cf");
   await player.getByRole("slider", { name: "Radio volume" }).fill("0.35");
   await expect.poll(() => player.locator("audio").evaluate((el: HTMLAudioElement) => el.volume)).toBe(0.35);
   await player.getByRole("button", { name: "Mute radio", exact: true }).click();
   assert.equal(await player.locator("audio").evaluate((el: HTMLAudioElement) => el.muted), true);
   await player.getByRole("button", { name: "Unmute radio", exact: true }).click();
   await player.getByRole("button", { name: "Play radio", exact: true }).click();
   await expect(player.getByText("Playing live", { exact: true })).toBeVisible();
   await player.getByRole("button", { name: "Pause radio", exact: true }).click();
   assert.equal(await player.locator("audio").evaluate((el: HTMLAudioElement) => el.paused), true);
   await player.getByRole("button", { name: "Reconnect live stream" }).click();
   await expect(player.getByText("Playing live", { exact: true })).toBeVisible();
   await player.getByRole("combobox", { name: "Stream quality" }).selectOption("64");
   assert.equal(await player.locator("audio").evaluate((el: HTMLAudioElement) => el.paused), true);
   await expect(player.locator("audio")).toHaveAttribute("src", `/api/stations/${station}/stream?bitrate=64`);
   failStream = true;
   await player.getByRole("button", { name: "Reconnect live stream" }).click();
   await expect(player.getByRole("alert")).toBeVisible();
   failStream = false;
   await player.getByRole("button", { name: "Reconnect live stream" }).click();
   await expect(player.getByText("Playing live", { exact: true })).toBeVisible();
   await expect(player.getByRole("alert")).toHaveCount(0);
   await player.getByRole("combobox", { name: "Radio sleep timer" }).selectOption("15");
   await expect(player.getByText(/Sleep timer ·/)).toBeVisible();
   await tab.evaluate(() => { const now = Date.now; Date.now = () => now() + 16 * 60000; });
   await expect.poll(() => player.locator("audio").evaluate((el: HTMLAudioElement) => el.paused)).toBe(true);
   await expect(player.getByText(/Sleep timer ·/)).toHaveCount(0);
   // A hydrated player keeps a live stream request open, so the window `load`
   // event can take as long as the stream lives. Waits below are auto-retrying
   // assertions, so the DOM being parsed is all this navigation needs to wait
   // for.
   await tab.reload({ waitUntil: "domcontentloaded" });
   await expect(player).toHaveAttribute("data-skin", "Studio");
   await expect.poll(() => player.locator("audio").evaluate((el: HTMLAudioElement) => el.volume)).toBe(0.35);
   await expect.poll(() => player.evaluate((el) => el.style.getPropertyValue("--player-accent"))).toBe("#39c5cf");
   await tab.setViewportSize({ width: 390, height: 844 });
   await player.getByRole("button", { name: "Player appearance and settings" }).click();
   assert.ok(await player.evaluate((el) => el.scrollWidth <= el.clientWidth), "Mobile player must not overflow");
   await tab.goto(`${browserOrigin}/embed/${station}`, { waitUntil: "domcontentloaded" });
   await expect(player).toHaveAttribute("data-skin", "Studio");
   await player.getByRole("button", { name: "Player appearance and settings" }).click();
   assert.ok(await player.evaluate((el) => el.scrollWidth <= el.clientWidth), "Compact player must not overflow");
   console.log("PASS: four player skins, custom/preset colours, persisted volume/appearance, real audio play/pause/reconnect, mute, sleep expiry, mobile and embed layouts.");
   await tab.goto(`${browserOrigin}/dashboard/stations/${station}`, { waitUntil: "domcontentloaded" });
   await tab.getByRole("heading", { name: "DJ connection assistant" }).waitFor();
   assert.deepEqual(runtimeErrors, [], "Browser runtime errors");
   console.log("PASS: browser queue submission, embedded MP3 edit, favorites save/collection, share-card PNG download, mobile workspace render; no runtime errors.");
  } finally { await browser.close(); await new Promise<void>((resolve) => statsServer.close(() => resolve())); }
  console.log("PASS: real MP3 edits preserve audio; Liquidsoap queue push/read/reorder/drop/skip; protected tool APIs; owner-only automation; private backup rejection; favorites isolation; request duplicates; history deduplication; the New station form's six audio engines and the mount each one locks; dashboard and public HTML.");
 } finally {
  if (child && child.exitCode === null) { child.kill("SIGTERM"); await new Promise<void>((resolve) => { child!.once("exit", () => resolve()); setTimeout(resolve, 3000); }); }
  await pool.query("DELETE FROM notification_log WHERE recipient = ANY($1)", [users.map((u) => u.id)]);
  await pool.query("DELETE FROM settings WHERE key=$1", [`radio_automation:${station}`]);
  await pool.query("DELETE FROM stations WHERE id=$1", [station]); for (const u of users) await pool.query("DELETE FROM users WHERE id=$1", [u.id]);
  fs.rmSync(stationDir(station), { recursive: true, force: true }); fs.rmSync(root, { recursive: true, force: true }); await pool.end();
 }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
