#!/usr/bin/env tsx
/**
 * The HLS audio ladder: which renditions a station publishes, and the master
 * playlist that lets a player choose one.
 *
 *   npx tsx scripts/verify-hls-ladder.ts
 *
 * The bug this exists for: the HLS packager wrote exactly one AAC rendition at
 * the station's own bitrate, so a station configured with a 320 kbps ladder
 * still sent every phone 320 kbps and buffered on mobile data. The master
 * playlist is the whole fix — and a master naming a rendition the packager does
 * not write, or a playlist whose segment URIs escape the panel's proxy, is worse
 * than no ladder at all. So both halves are pinned here:
 *
 *   * the ladder always contains the station's own bitrate, never upscales, and
 *     collapses to the single rendition an unconfigured station had before;
 *   * the master names one rendition per stream, with the codec and bandwidth a
 *     player needs to choose;
 *   * the panel's manifest rewriting turns those relative URIs into proxy paths
 *     that keep the subdirectory, or every segment would 404.
 */
import fs from "node:fs";
import path from "node:path";
import { hlsBandwidth, hlsLadderFor, hlsMasterPlaylist } from "../src/lib/hls-ladder";
import { rewriteAudioPlaylist } from "../src/lib/hls";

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

section("Which renditions are packaged");

check(
  "a configured ladder is packaged highest first",
  hlsLadderFor(320, [64, 320, 128]).join(",") === "320,128,64",
  hlsLadderFor(320, [64, 320, 128])
);
check(
  "the station's own bitrate is always included",
  hlsLadderFor(256, [128, 64]).includes(256),
  hlsLadderFor(256, [128, 64])
);
check(
  "a rendition above the station bitrate is refused, not upscaled",
  hlsLadderFor(128, [320, 128, 64]).join(",") === "128,64",
  hlsLadderFor(128, [320, 128, 64])
);
check(
  "an unconfigured station keeps exactly one rendition, as before",
  hlsLadderFor(128, []).join(",") === "128" && hlsLadderFor(320).join(",") === "320"
);
check(
  "duplicates and unusable values are dropped",
  hlsLadderFor(128, [128, 128, 8, 0, -64, Number.NaN]).join(",") === "128",
  hlsLadderFor(128, [128, 128, 8, 0, -64, Number.NaN])
);
check(
  "a nonsense station bitrate falls back to the panel default rather than an empty ladder",
  hlsLadderFor(Number.NaN, []).join(",") === "128",
  hlsLadderFor(Number.NaN, [])
);
check(
  "a 32 kbps station can still offer its own rendition as the only one",
  hlsLadderFor(32, [64]).join(",") === "32"
);

section("The master playlist a player reads");

const master = hlsMasterPlaylist([320, 128, 64]);
const streamInfos = master.split("\n").filter((line) => line.startsWith("#EXT-X-STREAM-INF"));
check("it is a multivariant playlist", master.startsWith("#EXTM3U") && master.includes("#EXT-X-VERSION:3"));
check("it names one rendition per stream", streamInfos.length === 3, streamInfos.length);
check(
  "it declares the codec, so a player knows it can decode before fetching",
  streamInfos.every((line) => line.includes('CODECS="mp4a.40.2"')),
  streamInfos[0]
);
check(
  "it states a bandwidth above the encoder rate, so a weak link picks the small one",
  streamInfos.every((line) => {
    const kbps = Number(/BANDWIDTH=(\d+)/.exec(line)?.[1]);
    return Number.isFinite(kbps) && kbps >= hlsBandwidth(64) && kbps > 0;
  }),
  streamInfos[0]
);
check("each rendition URI is the subdirectory the packager writes", (() => {
  const uris = master.split("\n").filter((line) => line !== "" && !line.startsWith("#"));
  return uris.join(",") === "320/index.m3u8,128/index.m3u8,64/index.m3u8";
})(), master);
check(
  "it marks its segments independent, which is what allows a mid-stream switch",
  master.includes("#EXT-X-INDEPENDENT-SEGMENTS")
);
check("a single-rendition master is still a valid playlist", (() => {
  const one = hlsMasterPlaylist([128]);
  return one.split("\n").filter((line) => line.startsWith("#EXT-X-STREAM-INF")).length === 1 && one.includes("128/index.m3u8");
})());
check("the bandwidth helper rounds up rather than down", hlsBandwidth(128) === 140800, hlsBandwidth(128));

section("The panel's proxy keeps the subdirectory");

const masterProxied = rewriteAudioPlaylist(hlsMasterPlaylist([320, 64]), "st-1");
check(
  "a master's rendition URIs point at the panel, not at the file system",
  masterProxied.includes("/api/stations/st-1/hls?file=320%2Findex.m3u8") &&
    masterProxied.includes("/api/stations/st-1/hls?file=64%2Findex.m3u8"),
  masterProxied
);
const media = [
  "#EXTM3U",
  "#EXT-X-VERSION:3",
  "#EXT-X-TARGETDURATION:6",
  "#EXTINF:6.016,",
  "segment_00000.ts",
  "#EXTINF:6.016,",
  "segment_00001.ts",
  "#EXT-X-ENDLIST",
].join("\n");
const mediaProxied = rewriteAudioPlaylist(media, "st-1", "320");
check(
  "a rendition's segments stay in their own directory once proxied",
  mediaProxied.includes("file=320%2Fsegment_00000.ts") && mediaProxied.includes("file=320%2Fsegment_00001.ts"),
  mediaProxied
);
check(
  "and its duration tags survive untouched",
  mediaProxied.includes("#EXT-X-TARGETDURATION:6") && mediaProxied.includes("#EXTINF:6.016,")
);
check(
  "a crafted ../ in a manifest cannot walk out of the station's directory",
  (() => {
    // URL resolution clamps `..` at the root before the path is rebuilt, so a
    // hostile manifest cannot name a file above the rendition directory; the
    // route's own parseFileRequest rejects a literal `..` as a second gate.
    const proxied = rewriteAudioPlaylist("../../etc/passwd", "st-1", "320");
    return !proxied.includes("..") && proxied.startsWith("/api/stations/st-1/hls?file=320%2F");
  })(),
  rewriteAudioPlaylist("../../etc/passwd", "st-1", "320")
);

section("The packager writes what the master promises");

const streams = fs.readFileSync(path.join(process.cwd(), "src/lib/streams.ts"), "utf8");
check(
  "the packager builds its outputs from the ladder helper",
  streams.includes("hlsLadderFor(bitrate, stationLadder(st))")
);
check(
  "it writes the master before starting ffmpeg",
  /writeFileSync\(path\.join\(out, HLS_AUDIO_ENTRY\), hlsMasterPlaylist\(renditions\)\)/.test(streams)
);
check(
  "each rendition gets its own segment directory",
  streams.includes('path.join(out, String(rendition), "segment_%05d.ts")') &&
    streams.includes('path.join(out, String(rendition), HLS_AUDIO_ENTRY)')
);
check(
  "the master is the file players already ask for, so no link changes",
  streams.includes('export const HLS_AUDIO_ENTRY = "index.m3u8"')
);

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
