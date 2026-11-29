#!/usr/bin/env tsx
/**
 * Timed metadata in the HLS manifests.
 *
 *   npx tsx scripts/verify-hls-metadata.ts
 *
 * The panel puts the track on air into the manifest it serves as an
 * `#EXT-X-DATERANGE` marker, so a player that reads client attributes (Safari, car
 * head units) names the song rather than the station. Three ways that can go
 * wrong, and each is pinned here:
 *
 *   * a title with a quote or a newline must not produce a manifest nothing can
 *     parse — attribute values are quoted strings with escapes;
 *   * the tag must never land in a multivariant playlist (no timeline there) or
 *     be stacked twice into a manifest players are reading;
 *   * the per-station cache must be what keeps this from multiplying the panel's
 *     status polling by the size of the audience.
 */
import fs from "node:fs";
import path from "node:path";
import {
  createTrackCache,
  HLS_TRACK_CLASS,
  hlsAttribute,
  hlsTrackDaterange,
  hlsTrackId,
  injectHlsMetadata,
  isMasterPlaylist,
} from "../src/lib/hls-metadata";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: unknown): void {
  checks += 1;
  if (ok) console.log(`  ok    ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL  ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

function section(title: string): void {
  console.log(`\n${title}`);
}

const MEDIA = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6", "#EXTINF:6.016,", "segment_00000.ts", "#EXT-X-ENDLIST"].join("\n");
const MASTER = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-STREAM-INF:BANDWIDTH=140800,CODECS=\"mp4a.40.2\"", "128/index.m3u8"].join("\n");
const START = new Date("2026-11-25T12:00:00Z");

section("Attribute escaping");

check("a plain value is unchanged", hlsAttribute("Midnight Drive") === "Midnight Drive");
check("a quote is escaped rather than breaking the manifest", hlsAttribute('Say "hello"') === 'Say \\"hello\\"');
check("a backslash is escaped before the quote it precedes", hlsAttribute("a\\\"b") === "a\\\\\\\"b");
check("newlines become spaces, so the tag stays one line", hlsAttribute("line one\nline two\r\nthree") === "line one line two three");
check("edges are trimmed", hlsAttribute("  padded  ") === "padded");

section("The marker");

const tag = hlsTrackDaterange({ title: "Midnight Drive", artist: "Nova" }, START);
check("it is an EXT-X-DATERANGE line", tag.startsWith("#EXT-X-DATERANGE:"));
check("it carries this panel's class", tag.includes(`CLASS="${HLS_TRACK_CLASS}"`));
check("it starts at the track's own time, in ISO form", tag.includes(`START-DATE="${START.toISOString()}"`));
check("the title shown is artist and track, as a player prints it", tag.includes('X-TITLE="Nova – Midnight Drive"'));
check("the artist is offered separately too", tag.includes('X-ARTIST="Nova"'));
check("no artwork means no empty attribute", !tag.includes("X-ARTWORK"));
check(
  "artwork, when known, is carried",
  hlsTrackDaterange({ title: "T", artwork: "https://x/art.jpg" }, START).includes('X-ARTWORK="https://x/art.jpg"')
);
check(
  "a track with no artist shows just its title",
  hlsTrackDaterange({ title: "Station ID" }, START).includes('X-TITLE="Station ID"')
);
check(
  "an unparseable start falls back to now rather than an invalid date",
  !hlsTrackDaterange({ title: "T", start: "not a date" }, START).includes("Invalid")
);
check(
  "the id is stable for the same airing",
  hlsTrackId({ title: "T", artist: "A" }, START.toISOString()) === hlsTrackId({ title: "T", artist: "A" }, START.toISOString())
);
check(
  "and changes when the track does",
  hlsTrackId({ title: "T", artist: "A" }, START.toISOString()) !== hlsTrackId({ title: "U", artist: "A" }, START.toISOString())
);

section("Where it is allowed to go");

check("a media playlist is recognised", !isMasterPlaylist(MEDIA));
check("a multivariant playlist is recognised", isMasterPlaylist(MASTER));
check(
  "a master is left completely alone — a DATERANGE there is meaningless",
  injectHlsMetadata(MASTER, { title: "T" }, START) === MASTER
);
check(
  "a media playlist gets exactly one marker",
  injectHlsMetadata(MEDIA, { title: "T" }, START).split("CLASS=").length === 2
);
check(
  "the marker sits after every header tag and directly before the first segment",
  (() => {
    const lines = injectHlsMetadata(MEDIA, { title: "T" }, START).split("\n");
    const at = lines.findIndex((line) => line.startsWith("#EXT-X-DATERANGE:"));
    const first = lines.findIndex((line) => line.startsWith("#EXTINF"));
    const segment = lines.findIndex((line) => line === "segment_00000.ts");
    return at === first - 1 && at < segment;
  })(),
  injectHlsMetadata(MEDIA, { title: "T" }, START)
);
check("the header and segments are untouched", injectHlsMetadata(MEDIA, { title: "T" }, START).includes("segment_00000.ts") && injectHlsMetadata(MEDIA, { title: "T" }, START).startsWith("#EXTM3U"));
check(
  "it is idempotent: a second pass adds nothing",
  injectHlsMetadata(injectHlsMetadata(MEDIA, { title: "T" }, START), { title: "U" }, START) ===
    injectHlsMetadata(MEDIA, { title: "T" }, START)
);
check("nothing on air means no marker", injectHlsMetadata(MEDIA, null) === MEDIA);
check("a blank title is nothing on air", injectHlsMetadata(MEDIA, { title: "   " }) === MEDIA);
check(
  "something that is not a playlist is not touched",
  injectHlsMetadata("{\"error\":\"offline\"}", { title: "T" }) === "{\"error\":\"offline\"}"
);
check(
  "a playlist with no VERSION still gets the marker before its first segment",
  injectHlsMetadata("#EXTM3U\nsegment_0.ts", { title: "T" }, START).split("\n")[1].startsWith("#EXT-X-DATERANGE:")
);
check(
  "a playlist with no segments yet gets it after the header rather than losing it",
  injectHlsMetadata("#EXTM3U\n#EXT-X-VERSION:3\n", { title: "T" }, START).includes("#EXT-X-DATERANGE:")
);

async function main() {
  section("The cache that makes it affordable");

  check("the cache is a factory, so its window is not a global", typeof createTrackCache(5000) === "function");
  const calls: string[] = [];
  const trackFor = createTrackCache(5000);
  const loader = async () => {
    calls.push("load");
    return { title: "Cached" };
  };
  const firstHit = await trackFor("st-1", loader, 1000);
  const secondHit = await trackFor("st-1", loader, 2000);
  check("two lookups inside the window hit the engine once", calls.length === 1, calls.length);
  check("both callers get the same answer", firstHit?.title === "Cached" && secondHit?.title === "Cached");
  await trackFor("st-1", loader, 7000);
  check("the window expiring asks again", calls.length === 2, calls.length);
  await trackFor("st-2", loader, 7100);
  check("another station is its own entry", calls.length === 3, calls.length);
  const failing = createTrackCache(0);
  const failed = await failing("st-3", async () => {
    throw new Error("engine down");
  });
  check("a failed lookup is 'nothing on air', not an error page", failed === null);

  section("Both HLS routes serve it");

const audioRoute = fs.readFileSync(path.join(process.cwd(), "src/app/api/stations/[id]/hls/route.ts"), "utf8");
const videoRoute = fs.readFileSync(path.join(process.cwd(), "src/app/api/stations/[id]/video/route.ts"), "utf8");
check("the audio manifest is injected", audioRoute.includes("injectHlsMetadata(rewriteAudioPlaylist("));
check("and the video manifest is too, on both engine paths", (videoRoute.match(/injectHlsMetadata\(rewritePlaylist/g) ?? []).length === 2, videoRoute.split("\n").filter((l) => l.includes("injectHlsMetadata")));
check(
  "both go through the shared per-station cache rather than polling per request",
  audioRoute.includes("manifestTrack(") && videoRoute.includes("manifestTrack(")
);
check(
  "the cache is only asked when a manifest is served, never for a segment",
  /const track = isManifest/.test(videoRoute)
);

  console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
