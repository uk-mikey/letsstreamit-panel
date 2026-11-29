/**
 * The renditions an HLS audio station offers, and the multivariant playlist
 * that names them.
 *
 * A station's `ladder` column already asks the Icecast side for extra mounts at
 * lower bitrates, so a listener on a weak connection can pick one. HLS had no
 * such thing: the packager wrote exactly one AAC rendition at the station's
 * bitrate, so every phone downloaded 320 kbps over mobile data or buffered.
 * The master playlist is what lets a player choose — hls.js and Safari both read
 * `#EXT-X-STREAM-INF` and switch on their own, with no UI and no extra request.
 *
 * Deliberately pure (no fs, no ffmpeg, no db) so the rules can be exercised
 * without a streaming server, and so the packager and its verifier cannot drift
 * apart. `streams.ts` builds the ffmpeg outputs from `hlsLadderFor()` and writes
 * `hlsMasterPlaylist()` as the file every player asks for.
 */

/** The narrowest and widest AAC rendition this panel will publish. */
export const HLS_MIN_BITRATE = 32;
export const HLS_MAX_BITRATE = 320;

function usable(kbps: number): number {
  if (!Number.isFinite(kbps)) return 0;
  const rounded = Math.floor(kbps);
  return rounded >= HLS_MIN_BITRATE && rounded <= HLS_MAX_BITRATE ? rounded : 0;
}

/**
 * The renditions to package, highest first.
 *
 * The station's own bitrate is always one of them — dropping the top rendition
 * would make a station sound worse over HLS than over its direct mount. A
 * rendition above that bitrate is refused rather than upscaled: re-encoding 128
 * kbps source at 320 wastes disk and cannot add detail. With no ladder
 * configured this returns the single rendition the packager used before, so an
 * existing station behaves exactly as it did.
 */
export function hlsLadderFor(bitrate: number, ladder: number[] = []): number[] {
  const cap = usable(bitrate) || 128;
  const wanted = [cap, ...ladder.map(usable)].filter((kbps) => kbps > 0 && kbps <= cap);
  const unique = [...new Set(wanted)].sort((a, b) => b - a);
  return unique.length > 0 ? unique : [cap];
}

/** The bandwidth a player should budget for one rendition, in bits per second. */
export function hlsBandwidth(kbps: number): number {
  // AAC in MPEG-TS carries container overhead above the encoder's own rate;
  // 10% keeps a player from picking a rendition its link cannot sustain.
  return Math.round(kbps * 1000 * 1.1);
}

/**
 * The multivariant playlist: one `#EXT-X-STREAM-INF` per rendition, each
 * pointing at `<kbps>/index.m3u8` beside it.
 *
 * `#EXT-X-INDEPENDENT-SEGMENTS` is true here (ffmpeg cuts on audio frames with
 * no cross-segment dependency), and saying so is what lets a player switch
 * rendition at a segment boundary instead of restarting.
 */
export function hlsMasterPlaylist(renditions: number[]): string {
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-INDEPENDENT-SEGMENTS"];
  for (const kbps of renditions) {
    const bandwidth = hlsBandwidth(kbps);
    lines.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},AVERAGE-BANDWIDTH=${bandwidth},CODECS="mp4a.40.2"`
    );
    lines.push(`${kbps}/index.m3u8`);
  }
  return `${lines.join("\n")}\n`;
}
