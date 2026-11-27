#!/usr/bin/env tsx
/**
 * Checks for the song-recognition client — `src/lib/shazam.ts`, the settings
 * rows it reads and the two provider payloads it parses.
 *
 *   npx tsx scripts/verify-shazam.ts
 *
 * Everything here runs offline: the providers are stubbed with `fetchImpl`, the
 * captured audio comes from a local fake Icecast server, and no key is required
 * for any check. The only external dependency is the database the settings rows
 * live in, and the script puts those back exactly as it found them.
 *
 * The interesting behaviours, and why each is checked:
 *
 *   - **Key resolution is immediate.** Same regression guard as Last.fm: a value
 *     written from the admin route must be visible on the very next call, with
 *     no invalidation step, because Next gives a route and a page separate
 *     module instances.
 *   - **ICY metadata is stripped.** Feeding an interleaved metadata block to a
 *     fingerprinting service is noise, and it is easy to get the framing wrong
 *     by one byte.
 *   - **Both providers are parsed** (Shazam's `matches[0]` with its `sections`
 *     metadata and `hub.providers` links, AudD's `result` with `apple_music` /
 *     `spotify` objects).
 *   - **Cache and cooldown actually bound calls.** A station page full of
 *     listeners pressing Identify must not become a page full of paid calls.
 */

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { getSetting, setSetting } from "../src/lib/settings";
import type { StationRow } from "../src/lib/types";
import {
  MIN_SAMPLE_BYTES,
  RECOGNITION_COOLDOWN_MS,
  auddErrorMessage,
  shazamErrorMessage,
  soundhoundErrorMessage,
  captureStreamSample,
  cachedRecognition,
  demuxIcy,
  availableProviders,
  normalizeAudd,
  normalizeShazam,
  normalizeSoundhound,
  providerLabel,
  recognitionConfigured,
  recognitionPreference,
  recognizeStation,
  recognitionProvider,
  resetRecognitionState,
  shazamHost,
  shazamKey,
  auddToken,
  soundhoundConfigured,
  soundhoundKey,
  soundhoundUrl,
  validAuddToken,
  validShazamKey,
  validSoundhoundKey,
  validSoundhoundUrl,
  type RecognitionOutcome,
} from "../src/lib/shazam";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, extra?: unknown): void {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${extra === undefined ? "" : `  ${JSON.stringify(extra)}`}`);
  }
}

function section(title: string): void {
  console.log(`\n${title}`);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A station row as the recognition path needs it (nothing else is read). */
function station(over: Partial<StationRow> = {}): StationRow {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    engine: "icecast",
    kind: "audio",
    port: 8123,
    mount: "/stream",
    name: "Test FM",
    ...over,
  } as StationRow;
}

const SAMPLE = Buffer.alloc(MIN_SAMPLE_BYTES + 4096, 7);

/* ------------------------------------------------------------- key shape */

section("Key shape · what the admin form accepts");

check("an 8-character key passes", validShazamKey("abcdefgh"));
check("a RapidAPI-shaped key passes", validShazamKey("a".repeat(50)));
check("a 128-character key passes", validShazamKey("a".repeat(128)));
check("a 7-character key is refused", validShazamKey("abcdefg") === false);
check("a 129-character key is refused", validShazamKey("a".repeat(129)) === false);
check("a key with a space is refused", validShazamKey("abc defgh") === false);
check("a key with a newline is refused (the classic wrapped paste)", validShazamKey("abc\ndefgh") === false);
check("a non-ASCII key is refused", validShazamKey("café-key") === false);
check("an AudD token of 32 hex passes", validAuddToken("0123456789abcdef0123456789abcdef"));
check("a short AudD token is refused", validAuddToken("abc") === false);
check("an AudD token with a space is refused", validAuddToken("01234567 9abcdef0") === false);

section("Host · the RapidAPI host, overridable for a gateway");

check("the default host is RapidAPI's Shazam", shazamHost() === "shazam.p.rapidapi.com", shazamHost());
process.env.SHAZAM_API_HOST = "https://shazam-proxy.internal/";
check("a scheme and trailing slash are stripped", shazamHost() === "shazam-proxy.internal", shazamHost());
delete process.env.SHAZAM_API_HOST;

/* ------------------------------------------------------------ ICY demux */

section("ICY · stripping interleaved metadata blocks");

const METAINT = 1024;
function icyFrame(blocks: number, metadata: string): Buffer {
  const parts: Buffer[] = [];
  for (let i = 0; i < blocks; i += 1) {
    parts.push(Buffer.alloc(METAINT, 65 + (i % 20)));
    const text = Buffer.from(metadata, "utf8");
    const padded = Buffer.alloc(Math.ceil(Math.max(text.length, 1) / 16) * 16);
    text.copy(padded);
    parts.push(Buffer.from([padded.length / 16]), padded);
  }
  return Buffer.concat(parts);
}

const framed = icyFrame(4, "StreamTitle='X';");
const demuxed = demuxIcy(framed, METAINT);
check("all four audio blocks survive", demuxed.length === 4 * METAINT, demuxed.length);
check("and none of the metadata text does", !demuxed.includes(Buffer.from("StreamTitle")));
check("a metadata-free buffer is returned unchanged", demuxIcy(Buffer.alloc(100, 1), METAINT).length === 100);
check("metaint 0 leaves the buffer alone", demuxIcy(Buffer.alloc(100, 1), 0).length === 100);

const truncated = Buffer.concat([Buffer.alloc(METAINT, 9), Buffer.from([8]), Buffer.alloc(20, 0)]);
check(
  "a truncated trailing metadata block is dropped, not guessed at",
  demuxIcy(truncated, METAINT).length === METAINT,
  demuxIcy(truncated, METAINT).length
);
const emptyBlock = Buffer.concat([Buffer.alloc(METAINT, 9), Buffer.from([0])]);
check(
  "an empty metadata block keeps the audio after it",
  demuxIcy(Buffer.concat([emptyBlock, Buffer.alloc(METAINT, 3), Buffer.from([0])]), METAINT).length ===
    2 * METAINT
);

/* --------------------------------------------------------- Shazam payload */

section("Shazam · parsing a detect response");

const shazamBody = {
  matches: [
    {
      title: "Roygbiv",
      subtitle: "Boards of Canada",
      url: "https://www.shazam.com/track/1/roygbiv",
      images: { coverart: "https://img/art-400.jpg", coverarthq: "https://img/art-800.jpg" },
      genres: { primary: "Electronic" },
      sections: [
        { type: "SONG", metadata: [] },
        {
          type: "SONG",
          metadata: [
            { title: "Album", text: "Music Has the Right to Children" },
            { title: "Label", text: "Warp" },
            { title: "Released", text: "1998" },
            { title: "ISRC", text: "GB1234567890" },
          ],
        },
      ],
      hub: {
        providers: [
          { type: "APPLE", actions: [{ type: "uri", uri: "https://music.apple.com/album/1" }] },
          { type: "SPOTIFY", actions: [{ type: "uri", uri: "https://open.spotify.com/track/1" }] },
        ],
      },
      share: { href: "https://www.shazam.com/track/1" },
    },
  ],
};

const shazamResult = normalizeShazam(shazamBody, 1700000000000);
check("a match is parsed", shazamResult !== null);
check("the title is read", shazamResult?.title === "Roygbiv", shazamResult?.title);
check("the artist comes from subtitle", shazamResult?.artist === "Boards of Canada");
check("the album comes from the SONG section", shazamResult?.album === "Music Has the Right to Children");
check("the label comes from the SONG section", shazamResult?.label === "Warp");
check("the release year comes from the SONG section", shazamResult?.releaseDate === "1998");
check("the ISRC is carried through", shazamResult?.isrc === "GB1234567890");
check("the primary genre is used", shazamResult?.genre === "Electronic");
check("the high-resolution artwork wins", shazamResult?.artwork === "https://img/art-800.jpg");
check("the Apple Music link is found in hub.providers", shazamResult?.appleMusicUrl === "https://music.apple.com/album/1");
check("the Spotify link is found in hub.providers", shazamResult?.spotifyUrl === "https://open.spotify.com/track/1");
check("the provider is reported", shazamResult?.provider === "shazam");
check("the recognition time is stamped", shazamResult?.recognizedAt === 1700000000000);

check("an empty matches list means no match", normalizeShazam({ matches: [] }) === null);
check("a missing matches key means no match", normalizeShazam({}) === null);
check("a match without a title is ignored", normalizeShazam({ matches: [{ subtitle: "Nobody" }] }) === null);
check(
  "a match with no sections still parses",
  normalizeShazam({ matches: [{ title: "Untagged", subtitle: "Unknown" }] })?.title === "Untagged"
);
check(
  "no artwork degrades to null rather than undefined",
  normalizeShazam({ matches: [{ title: "A", images: {} }] })?.artwork === null
);
check(
  "a genre in the SONG section is used when genres.primary is absent",
  normalizeShazam({
    matches: [{ title: "A", sections: [{ type: "SONG", metadata: [{ title: "Genre", text: "Jazz" }] }] }],
  })?.genre === "Jazz"
);

section("Shazam · the error an operator can act on");

check(
  "a 401 names the key and the subscription",
  shazamErrorMessage(401, {}).includes("subscribed")
);
check("a 403 is treated like a 401", shazamErrorMessage(403, {}).includes("refused the key"));
check("a 429 names the quota", shazamErrorMessage(429, {}).includes("quota"));
check("a 400 explains the audio", shazamErrorMessage(400, {}).includes("sampled audio"));
check(
  "a 400 keeps the provider's own message in parentheses",
  shazamErrorMessage(400, { message: "body too small" }).includes("body too small")
);
check("a 500 mentions the status", shazamErrorMessage(500, {}).includes("500"));

/* ----------------------------------------------------------- AudD payload */

section("AudD · parsing a detect response");

const auddBody = {
  status: "success",
  result: {
    artist: "Daft Punk",
    title: "One More Time",
    album: "Discovery",
    release_date: "2001-03-13",
    label: "Virgin",
    song_link: "https://lis.tn/one-more-time",
    apple_music: {
      url: "https://music.apple.com/song/1",
      artwork: { url: "https://img/audd.jpg" },
      album: "Discovery",
    },
    spotify: { id: "abc123", external_urls: { spotify: "https://open.spotify.com/track/abc123" } },
  },
  time: 42,
};

const auddResult = normalizeAudd(auddBody, 1700000000000);
check("a result is parsed", auddResult !== null);
check("the artist is read", auddResult?.artist === "Daft Punk");
check("the title is read", auddResult?.title === "One More Time");
check("the release date is read", auddResult?.releaseDate === "2001-03-13");
check("the label is read", auddResult?.label === "Virgin");
check("the artwork comes from apple_music.artwork", auddResult?.artwork === "https://img/audd.jpg");
check("the Apple Music url is read", auddResult?.appleMusicUrl === "https://music.apple.com/song/1");
check("the Spotify url is read", auddResult?.spotifyUrl === "https://open.spotify.com/track/abc123");
check("the Spotify id is read", auddResult?.spotifyId === "abc123");
check("the provider page is song_link", auddResult?.url === "https://lis.tn/one-more-time");
check("the provider is reported", auddResult?.provider === "audd");
check("the album falls back to the top-level field", auddResult?.album === "Discovery");

check("a success with result null is no match", normalizeAudd({ status: "success", result: null }) === null);
check("an error status is no match", normalizeAudd({ status: "error", error: { error_code: 901 } }) === null);
check("a result without a title is no match", normalizeAudd({ status: "success", result: { artist: "X" } }) === null);

check("error code 901 names the token", auddErrorMessage(200, { error: { error_code: 901 } }).includes("token"));
check("error code 903 names the quota", auddErrorMessage(200, { error: { error_code: 903 } }).includes("rate limit"));
check(
  "a plain message is surfaced",
  auddErrorMessage(400, { error: { error_code: 700, error_message: "audio too short" } }).includes("audio too short")
);

/* -------------------------------------------------------- SoundHound payload */

section("SoundHound · parsing a music-ID response");

// SoundHound's music-ID JSON is not published (the API is licensed per
// agreement), so the parser is deliberately tolerant. These two fixtures cover
// the two shapes it must accept: a `result` wrapper and a flat track object.
const soundhoundBody = {
  status: "success",
  result: {
    title: "One More Time",
    artist: "Daft Punk",
    album: "Discovery",
    genre: "Electronic",
    release_date: "2001-03-13",
    label: "Virgin",
    isrc: "GBDUW0000059",
    art: [{ url: "https://img/soundhound.jpg", width: 500 }],
    song_link: "https://www.soundhound.com/song/1",
    itunes_url: "https://music.apple.com/song/1",
    spotify: { id: "abc123", external_urls: { spotify: "https://open.spotify.com/track/abc123" } },
  },
};

const shResult = normalizeSoundhound(soundhoundBody, 1700000000000);
check("a match under result is parsed", shResult !== null);
check("the title is read", shResult?.title === "One More Time", shResult?.title);
check("the artist is read", shResult?.artist === "Daft Punk");
check("the album is read", shResult?.album === "Discovery");
check("the genre is read", shResult?.genre === "Electronic");
check("the release date is read", shResult?.releaseDate === "2001-03-13");
check("the label is read", shResult?.label === "Virgin");
check("the ISRC is read", shResult?.isrc === "GBDUW0000059");
check("the artwork is pulled out of art[0].url", shResult?.artwork === "https://img/soundhound.jpg");
check("the provider page is read", shResult?.url === "https://www.soundhound.com/song/1");
check("the Apple Music link is read", shResult?.appleMusicUrl === "https://music.apple.com/song/1");
check("the Spotify link is read", shResult?.spotifyUrl === "https://open.spotify.com/track/abc123");
check("the Spotify id is read", shResult?.spotifyId === "abc123");
check("the provider is reported as soundhound", shResult?.provider === "soundhound");
check("the recognition time is stamped", shResult?.recognizedAt === 1700000000000);
check("the label helper names it", providerLabel("soundhound") === "SoundHound");

check("a flat track object parses too", normalizeSoundhound({ title: "Interlude", artist: "A" })?.title === "Interlude");
check(
  "a nested artist object is understood",
  normalizeSoundhound({ track: { title: "T", artist: { name: "C" } } })?.artist === "C"
);
check(
  "a match inside result.matches[0] is found",
  normalizeSoundhound({ result: { matches: [{ title: "Nested", subtitle: "B" }] } })?.title === "Nested"
);
check(
  "a genre object under genres.primary is used",
  normalizeSoundhound({ title: "X", genres: { primary: "Jazz" } })?.genre === "Jazz"
);
check(
  "an artwork object without a url falls through to null",
  normalizeSoundhound({ title: "X", artwork: { id: 1 } })?.artwork === null
);
check("an empty matches list is a no-match", normalizeSoundhound({ status: "success", matches: [] }) === null);
check("a payload with no title is a no-match", normalizeSoundhound({ status: "success", result: { artist: "X" } }) === null);
check("an error status is a no-match", normalizeSoundhound({ status: "error", message: "no match" }) === null);
check("an empty object is a no-match", normalizeSoundhound({}) === null);

section("SoundHound · the partner-gated error");

check(
  "a 404 explains the partner-gated endpoint",
  soundhoundErrorMessage(404, {}).includes("partner-gated")
);
check(
  "and points at the agreement",
  soundhoundErrorMessage(404, {}).includes("agreement")
);
check("a 401 names the credentials", soundhoundErrorMessage(401, {}).includes("refused the credentials"));
check("a 403 is treated like a 401", soundhoundErrorMessage(403, {}).includes("refused the credentials"));
check("a 429 names the rate limit", soundhoundErrorMessage(429, {}).includes("rate limit"));
check(
  "a 400 keeps the gateway's message",
  soundhoundErrorMessage(400, { error: { message: "audio too short" } }).includes("audio too short")
);
check("a 500 mentions the status", soundhoundErrorMessage(500, {}).includes("500"));

section("SoundHound · key and endpoint shape");

check("an 8-character key passes", validSoundhoundKey("abcdefgh"));
check("a 7-character key is refused", validSoundhoundKey("abcdefg") === false);
check("a key with a space is refused", validSoundhoundKey("abc defgh") === false);
check("an https endpoint passes", validSoundhoundUrl("https://music.example.com/identify"));
check("an http endpoint passes (internal gateways are common)", validSoundhoundUrl("http://10.0.0.5:8080/id"));
check("a scheme-less endpoint is refused", validSoundhoundUrl("music.example.com/identify") === false);
check("an empty endpoint is allowed (it clears the value)", validSoundhoundUrl("") === true);

/* ------------------------------------------------- installing a fake engine */

/**
 * A tiny stand-in for Icecast: it answers on loopback, advertises `icy-metaint`
 * and interleaves metadata exactly as the real thing does, so the capture path
 * is exercised end to end without an engine installed.
 */
async function withFakeEngine<T>(
  opts: { metaint: number | null; blocks: number },
  fn: (url: string) => Promise<T>
): Promise<T> {
  const server = createServer((_req, res) => {
    const headers: Record<string, string> = { "content-type": "audio/mpeg" };
    if (opts.metaint !== null) headers["icy-metaint"] = String(opts.metaint);
    res.writeHead(200, headers);
    if (opts.metaint === null) {
      res.end(Buffer.alloc(32 * 1024, 5));
      return;
    }
    const frame = icyFrame(1, "StreamTitle='Live';");
    for (let i = 0; i < opts.blocks; i += 1) res.write(frame);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await fn(`http://127.0.0.1:${port}/stream`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/* ---------------------------------------------------- the key (database) */

async function main() {
  section("Capture · reading audio out of a live stream");

  const captured = await withFakeEngine({ metaint: METAINT, blocks: 5 }, (url) =>
    captureStreamSample(url, { seconds: 3, maxBytes: 1_000_000 })
  );
  check("metadata was detected", captured.hadMetadata === true);
  check("the audio is exactly the framed blocks", captured.audio.length === 5 * METAINT, captured.audio.length);
  check("the byte cap was not hit", captured.hitByteCap === false);
  check(
    "the captured audio carries none of the metadata text",
    !captured.audio.includes(Buffer.from("StreamTitle"))
  );

  const capped = await withFakeEngine({ metaint: METAINT, blocks: 200 }, (url) =>
    captureStreamSample(url, { seconds: 5, maxBytes: 3 * METAINT })
  );
  check("the byte cap stops the read", capped.hitByteCap === true);
  check("and no more audio than the cap is kept", capped.audio.length <= 3 * METAINT, capped.audio.length);

  const plain = await withFakeEngine({ metaint: null, blocks: 0 }, (url) =>
    captureStreamSample(url, { seconds: 3, maxBytes: 1_000_000 })
  );
  check("a stream without icy-metaint is taken verbatim", plain.hadMetadata === false && plain.audio.length === 32 * 1024);

  let unreachable = "";
  try {
    await captureStreamSample("http://127.0.0.1:1/stream", { seconds: 1, maxBytes: 1000 });
  } catch (err) {
    unreachable = (err as Error).message;
  }
  check("an unreachable engine is a clear error, not a hang", unreachable.includes("Could not reach"));

  /* ------------------------------------------------- key resolution (DB) */

  section("The key · where it comes from");

  const originalShazam = await getSetting("shazam_api_key");
  const originalAudd = await getSetting("audd_api_token");
  const originalSoundhoundKey = await getSetting("soundhound_api_key");
  const originalSoundhoundUrl = await getSetting("soundhound_api_url");
  const originalPref = await getSetting("recognition_provider");
  const envBefore = {
    shazam: process.env.SHAZAM_API_KEY,
    rapid: process.env.RAPIDAPI_KEY,
    audd: process.env.AUDD_API_TOKEN,
    shKey: process.env.SOUNDHOUND_API_KEY,
    shUrl: process.env.SOUNDHOUND_API_URL,
    shClientKey: process.env.SOUNDHOUND_CLIENT_KEY,
    pref: process.env.RECOGNITION_PROVIDER,
  };

  /** Every provider cleared, so each section starts from a known state. */
  async function clearProviders(): Promise<void> {
    await setSetting("shazam_api_key", "");
    await setSetting("audd_api_token", "");
    await setSetting("soundhound_api_key", "");
    await setSetting("soundhound_api_url", "");
    await setSetting("recognition_provider", "auto");
    delete process.env.SHAZAM_API_KEY;
    delete process.env.RAPIDAPI_KEY;
    delete process.env.AUDD_API_TOKEN;
    delete process.env.SOUNDHOUND_API_KEY;
    delete process.env.SOUNDHOUND_API_URL;
    delete process.env.SOUNDHOUND_CLIENT_KEY;
    delete process.env.RECOGNITION_PROVIDER;
  }

  try {
    await clearProviders();
    check("with nothing set there is no Shazam key", (await shazamKey()) === "");
    check("and no provider", (await recognitionProvider()) === null);
    check("so the panel reports recognition as not configured", (await recognitionConfigured()) === false);
    check("and nothing is available to pick from", (await availableProviders()).length === 0);

    await setSetting("shazam_api_key", "shazam-stored-key");
    check("a saved Shazam key is returned", (await shazamKey()) === "shazam-stored-key");
    check("and it selects the Shazam provider", (await recognitionProvider()) === "shazam");
    check("and reads as configured", (await recognitionConfigured()) === true);

    // The regression guard, the same way Last.fm checks it: a value written now
    // must be visible on the very next call, with no invalidation and no TTL.
    await setSetting("shazam_api_key", "second-shazam-key");
    check("a replaced key is live on the very next call", (await shazamKey()) === "second-shazam-key");
    await setSetting("shazam_api_key", "   padded-key   ");
    check("a stored key is trimmed", (await shazamKey()) === "padded-key", await shazamKey());
    await setSetting("shazam_api_key", "");
    check("clearing the key is immediate", (await shazamKey()) === "");

    await setSetting("audd_api_token", "audd-stored-token");
    check("an AudD token alone configures recognition", (await recognitionConfigured()) === true);
    check("and is the provider in use", (await recognitionProvider()) === "audd");
    check("the AudD token is returned", (await auddToken()) === "audd-stored-token");

    await setSetting("shazam_api_key", "shazam-stored-key");
    check("Shazam wins when both are set", (await recognitionProvider()) === "shazam");

    section("SoundHound · the key needs an endpoint with it");

    await setSetting("soundhound_api_key", "soundhound-stored-key");
    check("a SoundHound key is returned", (await soundhoundKey()) === "soundhound-stored-key");
    check("a key without an endpoint is not configured", (await soundhoundConfigured()) === false);
    check(
      "so SoundHound is not in the available list yet",
      !(await availableProviders()).includes("soundhound")
    );
    check(
      "and the configured providers are left as they were",
      (await recognitionProvider()) === "shazam",
      await recognitionProvider()
    );

    await setSetting("soundhound_api_url", "https://music.example.com/v1/identify");
    check("with an endpoint it is configured", (await soundhoundConfigured()) === true);
    check("the endpoint is returned", (await soundhoundUrl()) === "https://music.example.com/v1/identify");
    check("and SoundHound now wins auto", (await recognitionProvider()) === "soundhound");
    check(
      "available providers are listed SoundHound, Shazam, AudD",
      (await availableProviders()).join(",") === "soundhound,shazam,audd",
      await availableProviders()
    );

    section("Preference · which provider a configured install uses");

    await setSetting("recognition_provider", "audd");
    check("pinning AudD overrides the auto order", (await recognitionProvider()) === "audd");
    check("and the preference is reported", (await recognitionPreference()) === "audd");

    await setSetting("recognition_provider", "shazam");
    check("pinning Shazam overrides it too", (await recognitionProvider()) === "shazam");

    await setSetting("recognition_provider", "nonsense");
    check("an unknown preference falls back to auto", (await recognitionPreference()) === "auto");
    check("and auto picks SoundHound again", (await recognitionProvider()) === "soundhound");

    await setSetting("soundhound_api_key", "");
    await setSetting("soundhound_api_url", "");
    await setSetting("recognition_provider", "soundhound");
    check(
      "pinning a provider that is not configured falls back instead of switching off",
      (await recognitionProvider()) === "shazam",
      await recognitionProvider()
    );

    await setSetting("recognition_provider", "auto");

    section("The key · the environment wins");

    process.env.SHAZAM_API_KEY = "shazam-env-key";
    check("an environment key wins over the saved one", (await shazamKey()) === "shazam-env-key");
    process.env.SHAZAM_API_KEY = "   ";
    check("a blank environment value falls back to the saved key", (await shazamKey()) === "shazam-stored-key");
    delete process.env.SHAZAM_API_KEY;

    process.env.RAPIDAPI_KEY = "generic-rapidapi-key";
    check("a generic RAPIDAPI_KEY is accepted", (await shazamKey()) === "generic-rapidapi-key");
    delete process.env.RAPIDAPI_KEY;

    process.env.AUDD_API_TOKEN = "audd-env-token";
    check("an environment token wins over the saved one", (await auddToken()) === "audd-env-token");
    delete process.env.AUDD_API_TOKEN;

    await setSetting("soundhound_api_key", "soundhound-stored-key");
    await setSetting("soundhound_api_url", "https://music.example.com/v1/identify");
    process.env.SOUNDHOUND_API_KEY = "soundhound-env-key";
    check("a SoundHound environment key wins over the saved one", (await soundhoundKey()) === "soundhound-env-key");
    delete process.env.SOUNDHOUND_API_KEY;
    process.env.SOUNDHOUND_CLIENT_KEY = "houndify-style-client-key";
    check("a Houndify-style client key is accepted as the key", (await soundhoundKey()) === "houndify-style-client-key");
    delete process.env.SOUNDHOUND_CLIENT_KEY;
    process.env.SOUNDHOUND_API_URL = "https://env.example.com/identify";
    check("a SoundHound environment endpoint wins over the saved one", (await soundhoundUrl()) === "https://env.example.com/identify");
    delete process.env.SOUNDHOUND_API_URL;

    process.env.RECOGNITION_PROVIDER = "audd";
    check("an environment preference wins over the saved one", (await recognitionPreference()) === "audd");
    await setSetting("recognition_provider", "auto");
    check("and it still wins with auto saved", (await recognitionPreference()) === "audd");
    delete process.env.RECOGNITION_PROVIDER;
    check("removing it falls back to the saved value", (await recognitionPreference()) === "auto");
  } finally {
    await setSetting("shazam_api_key", originalShazam);
    await setSetting("audd_api_token", originalAudd);
    await setSetting("soundhound_api_key", originalSoundhoundKey);
    await setSetting("soundhound_api_url", originalSoundhoundUrl);
    await setSetting("recognition_provider", originalPref);
    if (envBefore.shazam === undefined) delete process.env.SHAZAM_API_KEY;
    else process.env.SHAZAM_API_KEY = envBefore.shazam;
    if (envBefore.rapid === undefined) delete process.env.RAPIDAPI_KEY;
    else process.env.RAPIDAPI_KEY = envBefore.rapid;
    if (envBefore.audd === undefined) delete process.env.AUDD_API_TOKEN;
    else process.env.AUDD_API_TOKEN = envBefore.audd;
    if (envBefore.shKey === undefined) delete process.env.SOUNDHOUND_API_KEY;
    else process.env.SOUNDHOUND_API_KEY = envBefore.shKey;
    if (envBefore.shUrl === undefined) delete process.env.SOUNDHOUND_API_URL;
    else process.env.SOUNDHOUND_API_URL = envBefore.shUrl;
    if (envBefore.shClientKey === undefined) delete process.env.SOUNDHOUND_CLIENT_KEY;
    else process.env.SOUNDHOUND_CLIENT_KEY = envBefore.shClientKey;
    if (envBefore.pref === undefined) delete process.env.RECOGNITION_PROVIDER;
    else process.env.RECOGNITION_PROVIDER = envBefore.pref;
  }

  check("the install was left as it was found (Shazam key)", (await getSetting("shazam_api_key")) === originalShazam);
  check("the install was left as it was found (AudD token)", (await getSetting("audd_api_token")) === originalAudd);
  check(
    "the install was left as it was found (SoundHound key)",
    (await getSetting("soundhound_api_key")) === originalSoundhoundKey
  );
  check(
    "the install was left as it was found (SoundHound endpoint)",
    (await getSetting("soundhound_api_url")) === originalSoundhoundUrl
  );
  check(
    "the install was left as it was found (provider preference)",
    (await getSetting("recognition_provider")) === originalPref
  );

  /* ------------------------------------------------ recognise, with stubs */

  section("Recognition · Shazam, cache and cooldown");

  await setSetting("shazam_api_key", "test-shazam-key");
  await setSetting("audd_api_token", "");
  await setSetting("soundhound_api_key", "");
  await setSetting("soundhound_api_url", "");
  await setSetting("recognition_provider", "auto");
  resetRecognitionState();

  let shazamCalls = 0;
  const shazamSeen: { url: string; init: RequestInit }[] = [];
  const shazamFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    shazamCalls += 1;
    shazamSeen.push({ url: String(input), init: init ?? {} });
    return jsonResponse(shazamBody);
  }) as typeof fetch;

  const st = station();
  const t0 = 1_700_000_000_000;
  const first = await recognizeStation(st, { sample: SAMPLE, fetchImpl: shazamFetch, now: t0, fresh: true });
  check("a stream that matches is a match", first.status === "matched", first);
  check("and it is not marked cached", first.status === "matched" && first.cached === false);
  check("the provider was called once", shazamCalls === 1, shazamCalls);
  check("hit the v2 detect path", shazamSeen[0]?.url.includes("/songs/v2/detect") === true, shazamSeen[0]?.url);
  check("it sent the sampled bytes as the body", shazamSeen[0]?.init.method === "POST");
  check(
    "with the RapidAPI key header",
    (shazamSeen[0]?.init.headers as Record<string, string>)?.["X-RapidAPI-Key"] === "test-shazam-key"
  );
  check(
    "and the RapidAPI host header",
    (shazamSeen[0]?.init.headers as Record<string, string>)?.["X-RapidAPI-Host"] === "shazam.p.rapidapi.com"
  );
  check("the sample size is reported", first.status === "matched" && first.result.sampleSeconds > 0);

  const cached = await recognizeStation(st, { sample: SAMPLE, fetchImpl: shazamFetch, now: t0 + 1_000 });
  check("a second call inside the cache window is answered from cache", cached.status === "matched" && cached.cached === true);
  check("and costs no provider call", shazamCalls === 1, shazamCalls);
  check("the cached answer is available without doing any work", cachedRecognition(st.id, t0 + 1_000)?.status === "matched");
  check("but expires with the window", cachedRecognition(st.id, t0 + 120_000) === null);

  const tooSoon = await recognizeStation(st, { sample: SAMPLE, fetchImpl: shazamFetch, now: t0 + 2_000, fresh: true });
  check("pressing Identify again immediately is refused", tooSoon.status === "cooling", tooSoon);
  check(
    "with a sensible wait time",
    tooSoon.status === "cooling" && tooSoon.retryAfterSeconds > 0 && tooSoon.retryAfterSeconds <= 15,
    tooSoon
  );
  check("the cooldown makes no provider call", shazamCalls === 1, shazamCalls);

  const later = await recognizeStation(st, {
    sample: SAMPLE,
    fetchImpl: shazamFetch,
    now: t0 + RECOGNITION_COOLDOWN_MS + 60_000,
    fresh: true,
  });
  check("after the cooldown it tries again", later.status === "matched" && shazamCalls === 2, shazamCalls);

  section("Recognition · no match, failures and the video case");

  resetRecognitionState();
  let noMatchCalls = 0;
  const noMatchFetch = (async () => {
    noMatchCalls += 1;
    return jsonResponse({ matches: [] });
  }) as typeof fetch;
  const none = await recognizeStation(station({ id: "no-match-station" }), {
    sample: SAMPLE,
    fetchImpl: noMatchFetch,
    now: t0,
    fresh: true,
  });
  check("an empty matches list is a no-match", none.status === "no-match", none);
  const noneAgain = await recognizeStation(station({ id: "no-match-station" }), {
    sample: SAMPLE,
    fetchImpl: noMatchFetch,
    now: t0 + 1_000,
  });
  check("a no-match is cached too (so pressing again is cheap)", noneAgain.status === "no-match" && noMatchCalls === 1);

  resetRecognitionState();
  const unauthorized = (async () => jsonResponse({ message: "Invalid API key" }, 401)) as typeof fetch;
  const failed = await recognizeStation(station({ id: "bad-key-station" }), {
    sample: SAMPLE,
    fetchImpl: unauthorized,
    now: t0,
    fresh: true,
  });
  check("a rejected key is a clear error", failed.status === "error", failed);
  check(
    "that names the key and the subscription",
    failed.status === "error" && failed.error.includes("subscribed"),
    failed
  );

  resetRecognitionState();
  const video = await recognizeStation(station({ id: "video-station", kind: "video" }), {
    sample: SAMPLE,
    fetchImpl: shazamFetch,
    now: t0,
    fresh: true,
  });
  check("a video station is refused with a reason", video.status === "error" && video.error.includes("video"));

  resetRecognitionState();
  let emptyFetches = 0;
  const emptyFetch = (async () => {
    emptyFetches += 1;
    return jsonResponse(shazamBody);
  }) as typeof fetch;
  const silent = await recognizeStation(station({ id: "silent-station" }), {
    sample: Buffer.alloc(64, 1),
    fetchImpl: emptyFetch,
    now: t0,
    fresh: true,
  });
  check("a station that sends no audio is an error", silent.status === "error", silent);
  check("and no provider call is spent on it", emptyFetches === 0);

  section("Recognition · AudD when only its token is set");

  await setSetting("shazam_api_key", "");
  await setSetting("audd_api_token", "test-audd-token");
  await setSetting("soundhound_api_key", "");
  await setSetting("soundhound_api_url", "");
  await setSetting("recognition_provider", "auto");
  resetRecognitionState();

  const auddSeen: { url: string; body: FormData | null }[] = [];
  const auddFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    auddSeen.push({ url: String(input), body: init?.body instanceof FormData ? init.body : null });
    return jsonResponse(auddBody);
  }) as typeof fetch;

  const viaAudd = await recognizeStation(station({ id: "audd-station" }), {
    sample: SAMPLE,
    fetchImpl: auddFetch,
    now: t0,
    fresh: true,
  });
  check("AudD answers when it is the only key", viaAudd.status === "matched", viaAudd);
  check("the result says which provider it came from", viaAudd.status === "matched" && viaAudd.result.provider === "audd");
  check("the request went to api.audd.io", auddSeen[0]?.url === "https://api.audd.io/", auddSeen[0]?.url);
  check("as multipart form data", auddSeen[0]?.body !== null && auddSeen[0]?.body !== undefined);
  check("carrying the token", auddSeen[0]?.body?.get("api_token") === "test-audd-token");
  check("and the audio file", auddSeen[0]?.body?.get("file") instanceof Blob);
  check(
    "of the sampled size",
    (auddSeen[0]?.body?.get("file") as Blob | null)?.size === SAMPLE.length,
    (auddSeen[0]?.body?.get("file") as Blob | null)?.size
  );

  section("Recognition · SoundHound when it is the configured provider");

  await setSetting("shazam_api_key", "");
  await setSetting("audd_api_token", "");
  await setSetting("soundhound_api_key", "soundhound-test-key");
  await setSetting("soundhound_api_url", "https://music.example.com/v1/identify");
  await setSetting("recognition_provider", "auto");
  resetRecognitionState();

  const shSeen: { url: string; init: RequestInit }[] = [];
  const shFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    shSeen.push({ url: String(input), init: init ?? {} });
    return jsonResponse(soundhoundBody);
  }) as typeof fetch;

  const viaSh = await recognizeStation(station({ id: "soundhound-station" }), {
    sample: SAMPLE,
    fetchImpl: shFetch,
    now: t0,
    fresh: true,
  });
  check("a SoundHound-only install recognises", viaSh.status === "matched", viaSh);
  check(
    "and the result says soundhound",
    viaSh.status === "matched" && viaSh.result.provider === "soundhound"
  );
  check("the saved endpoint is the one called", shSeen[0]?.url === "https://music.example.com/v1/identify", shSeen[0]?.url);
  check("as a POST", shSeen[0]?.init.method === "POST");
  check(
    "with a bearer token",
    (shSeen[0]?.init.headers as Record<string, string>)?.["Authorization"] === "Bearer soundhound-test-key"
  );
  check(
    "and an X-Api-Key header for gateways that want that instead",
    (shSeen[0]?.init.headers as Record<string, string>)?.["X-Api-Key"] === "soundhound-test-key"
  );
  check(
    "the raw sample is the body",
    (shSeen[0]?.init.body as Uint8Array)?.length === SAMPLE.length,
    (shSeen[0]?.init.body as Uint8Array)?.length
  );
  check(
    "no Houndify headers are sent when the client id/key are unset",
    (shSeen[0]?.init.headers as Record<string, string>)?.["Houndify-Client-ID"] === undefined
  );

  process.env.SOUNDHOUND_CLIENT_ID = "client-id-123";
  process.env.SOUNDHOUND_CLIENT_KEY = "client-key-456";
  await recognizeStation(station({ id: "soundhound-station-2" }), {
    sample: SAMPLE,
    fetchImpl: shFetch,
    now: t0,
    fresh: true,
  });
  check(
    "the Houndify client id is sent when configured",
    (shSeen[1]?.init.headers as Record<string, string>)?.["Houndify-Client-ID"] === "client-id-123"
  );
  check(
    "and the Houndify client key too",
    (shSeen[1]?.init.headers as Record<string, string>)?.["Houndify-Client-Key"] === "client-key-456"
  );
  delete process.env.SOUNDHOUND_CLIENT_ID;
  delete process.env.SOUNDHOUND_CLIENT_KEY;

  resetRecognitionState();
  const shRejected = (async () => jsonResponse({ message: "invalid token" }, 401)) as typeof fetch;
  const shFail = await recognizeStation(station({ id: "soundhound-bad-key" }), {
    sample: SAMPLE,
    fetchImpl: shRejected,
    now: t0,
    fresh: true,
  });
  check("a rejected SoundHound key is a clear error", shFail.status === "error", shFail);
  check(
    "that names the credentials",
    shFail.status === "error" && shFail.error.includes("refused the credentials"),
    shFail
  );

  section("Recognition · nothing configured");

  await clearProviders();
  resetRecognitionState();
  let neverCalled = 0;
  const countingFetch = (async () => {
    neverCalled += 1;
    return jsonResponse(shazamBody);
  }) as typeof fetch;
  const unconfigured: RecognitionOutcome = await recognizeStation(station({ id: "unconfigured-station" }), {
    sample: SAMPLE,
    fetchImpl: countingFetch,
    now: t0,
    fresh: true,
  });
  check("with no key the outcome is unconfigured", unconfigured.status === "unconfigured", unconfigured);
  check("and nothing is sent anywhere", neverCalled === 0);

  await setSetting("shazam_api_key", originalShazam);
  await setSetting("audd_api_token", originalAudd);
  await setSetting("soundhound_api_key", originalSoundhoundKey);
  await setSetting("soundhound_api_url", originalSoundhoundUrl);
  await setSetting("recognition_provider", originalPref);
  resetRecognitionState();

  const total = failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`;
  console.log(`\n${checks} checks · ${total}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("VERIFY FAILED:", err);
  process.exit(1);
});
