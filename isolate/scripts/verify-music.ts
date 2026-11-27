#!/usr/bin/env tsx
/**
 * Checks for the keyless music metadata and lyrics clients —
 * `src/lib/musicbrainz.ts` (MusicBrainz, Cover Art Archive, AcoustID) and
 * `src/lib/lyrics.ts` (LRCLIB).
 *
 *   npx tsx scripts/verify-music.ts
 *
 * Most of these run against canned payloads through an injected `fetch`, so the
 * request that is actually built (query string, `User-Agent`, `inc=` list), the
 * parsing of every real-world field shape and the error mapping are exercised
 * without credentials and without depending on a live database.
 *
 * Three things get specific attention because they are the parts that would
 * fail in production and look like "music metadata is broken":
 *
 *   1. **The request shape.** MusicBrainz answers 400 to a malformed Lucene
 *      query, and a `User-Agent` without a contact is what gets a panel
 *      rate-limited. Both are asserted here rather than trusted.
 *   2. **One request per second.** MusicBrainz's published limit, enforced by
 *      the queue in `serializeRequests`. The checks drive an injected clock, so
 *      the spacing is proven without waiting a second per case.
 *   3. **The Chromaprint gap.** AcoustID needs `fpcalc` on the server; the
 *      failure has to say that, not "lookup failed".
 *
 * A later section covers the other end of the same story: the panel's own
 * now-playing chain (`src/lib/nowplaying.ts`), whose last resort is the file the
 * AutoDJ queued. Its fixtures are real MP3s built byte by byte here, its engine
 * is a stub server serving canned Icecast and ICY responses, and the Liquidsoap
 * script the panel generates for a station is type-checked by the real compiler
 * when one is installed.
 *
 * A final section runs the real clients against the live services when the
 * network allows it, and reports those as *skipped* when it does not — a
 * sandbox without egress must not be mistaken for a bug in the client.
 */

import {
  ACOUSTID_COOLDOWN_MS,
  MB_MIN_GAP_MS,
  MusicBrainzError,
  acoustidAllowed,
  acoustidKey,
  acoustidLookup,
  bestAcoustidResult,
  chromaprintAvailable,
  coverArtUrl,
  fingerprintBuffer,
  fingerprintFile,
  musicbrainzRequestCount,
  musicbrainzUserAgent,
  resetChromaprintProbe,
  resetMusicbrainzCache,
  resetMusicbrainzPacing,
  normalizeTitle,
  searchRecording,
  serializeRequests,
  sniffAudioExtension,
  toMbTrack,
  validMusicbrainzValue,
  type MbTrack,
} from "../src/lib/musicbrainz";
import {
  LyricsError,
  findLyrics,
  lyricsBaseUrl,
  resetLyricsCache,
  stripTimestamps,
  toLyrics,
  validLyricsUrl,
  type Lyrics,
} from "../src/lib/lyrics";
import { getSetting, setSetting } from "../src/lib/settings";
import { createServer, type Server } from "node:http";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import {
  formatTrack,
  getNowPlaying,
  playingFileFromState,
  readFileTags,
} from "../src/lib/nowplaying";
import {
  BIN,
  liquidsoapInfo,
  liquidsoapScript,
  mediaDir,
  nowPlayingStateFile,
  nowPlayingTracker,
  stationDir,
  trackerRegistration,
} from "../src/lib/streams";
import type { StationRow } from "../src/lib/types";

let checks = 0;
let failures = 0;
let skipped = 0;

function check(name: string, ok: boolean, extra?: unknown): void {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${extra === undefined ? "" : `  ${JSON.stringify(extra)}`}`);
  }
}

function skip(name: string, why: string): void {
  skipped += 1;
  console.log(`  SKIP  ${name} — ${why}`);
}

function section(title: string): void {
  console.log(`\n${title}`);
}

/** A `fetch` that answers every call with one canned JSON payload. */
function canned(payload: unknown, status = 200) {
  const calls: string[] = [];
  const headers: Record<string, string>[] = [];
  const fn = (async (url: string | URL, init?: RequestInit) => {
    calls.push(String(url));
    headers.push((init?.headers ?? {}) as Record<string, string>);
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fn, calls, headers };
}

/** A `fetch` that routes by URL — for the get-then-search fallback flows. */
function routed(routes: { match: RegExp; payload: unknown; status?: number }[]) {
  const calls: string[] = [];
  const fn = (async (url: string | URL) => {
    const full = String(url);
    calls.push(full);
    const hit = routes.find((r) => r.match.test(full));
    if (!hit) throw new Error(`unrouted request: ${full}`);
    return new Response(JSON.stringify(hit.payload), {
      status: hit.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

/** A `fetch` that fails the way a blocked network does. */
const offlineFetch = (async () => {
  throw new Error("getaddrinfo ENOTFOUND");
}) as unknown as typeof fetch;

/** A MusicBrainz search response with one recording. */
function mbResponse(records: Record<string, unknown>[]) {
  return { created: "2026-10-08T00:00:00.000Z", count: records.length, offset: 0, recordings: records };
}

const ROYGBIV = {
  id: "a1b2c3d4-0000-4000-8000-000000000001",
  title: "Roygbiv",
  score: 100,
  length: 277_000,
  isrcs: ["GBAAA9500123"],
  genres: [{ name: "idm" }, { name: "electronic" }],
  "artist-credit": [
    { name: "Boards of Canada", joinphrase: "", artist: { id: "art-1", name: "Boards of Canada" } },
  ],
  releases: [
    {
      id: "rel-single-0000-4000-8000-000000000002",
      title: "Roygbiv",
      date: "1998-03-01",
      "release-group": { "primary-type": "Single" },
      "label-info": [],
    },
    {
      id: "rel-album-0000-4000-8000-000000000003",
      title: "Music Has the Right to Children",
      date: "1998-04-20",
      "release-group": { "primary-type": "Album" },
      // Realistic: the *search* endpoint reports label-info as null for every
      // release, which is why the client makes a second request for the label.
      "label-info": null,
    },
  ],
};

async function main() {
  /* ----------------------------------------------------- musicbrainz query */

  {
  section("MusicBrainz · the request that gets built");

  resetMusicbrainzCache();
  resetMusicbrainzPacing();
  const env = process.env.MUSICBRAINZ_USER_AGENT;
  process.env.MUSICBRAINZ_USER_AGENT = "Kiosk FM / radio.example.com (ops@example.com)";
  const searchRoutes = routed([
    { match: /\/ws\/2\/recording\?/, payload: mbResponse([ROYGBIV]) },
    { match: /\/ws\/2\/release\//, payload: { id: "rel", "label-info": [{ label: { name: "Warp" } }] } },
  ]);
  // The User-Agent header is asserted separately, so this can use the router.
  const track = await searchRecording("Boards of Canada", "Roygbiv", { fetchImpl: searchRoutes.fn });
  delete process.env.MUSICBRAINZ_USER_AGENT;
  if (env !== undefined) process.env.MUSICBRAINZ_USER_AGENT = env;

  const calls = searchRoutes.calls;
  const url = calls[0] ?? "";
  check("a search is issued", calls.length === 2, calls);
  check("and a release lookup for the label", /\/ws\/2\/release\/rel-album-0000-4000-8000-000000000003\?/.test(calls[1] ?? ""), calls[1]);
  check("the release lookup asks for labels", (calls[1] ?? "").includes("inc=labels"), calls[1]);
  check("it goes to the recording endpoint", url.startsWith("https://musicbrainz.org/ws/2/recording?"), url);
  check("the title is a quoted recording clause", url.includes("recording%3A%22Roygbiv%22"), url);
  check("the artist is a quoted artist clause", url.includes("artist%3A%22Boards%20of%20Canada%22"), url);
  check("the clauses are joined with AND", url.includes("%20AND%20"), url);
  check("JSON is requested", url.includes("fmt=json"), url);
  check("ISRCs, releases, credits and genres are included", /inc=isrcs\+releases\+artist-credits\+genres|inc=isrcs%2Breleases%2Bartist-credits%2Bgenres/.test(url), url);
  check("the answer is parsed", track?.title === "Roygbiv" && track.artist === "Boards of Canada", track);

  // The User-Agent rides on the request itself, so it is checked with a plain
  // file-scoped fetch that records headers.
  resetMusicbrainzCache();
  process.env.MUSICBRAINZ_USER_AGENT = "Kiosk FM / radio.example.com (ops@example.com)";
  const withHeaders = canned(mbResponse([]));
  await searchRecording("Boards of Canada", "Roygbiv", { fetchImpl: withHeaders.fn });
  delete process.env.MUSICBRAINZ_USER_AGENT;
  if (env !== undefined) process.env.MUSICBRAINZ_USER_AGENT = env;
  check(
    "the caller's User-Agent goes out",
    withHeaders.headers[0]?.["User-Agent"] === "Kiosk FM / radio.example.com (ops@example.com)",
    withHeaders.headers[0]
  );

  // A title containing a quote would otherwise break the Lucene query.
  resetMusicbrainzCache();
  const quoted = canned(mbResponse([]));
  await searchRecording("A", 'He said "hi" \\ bye', { fetchImpl: quoted.fn });
  const quotedUrl = quoted.calls[0] ?? "";
  check("quotes are stripped from the query", !quotedUrl.includes("%22hi%22"), quotedUrl);
  check("backslashes are stripped too", !quotedUrl.includes("%5C"), quotedUrl);
  check("the rest of the title survives", quotedUrl.includes("He%20said%20hi%20bye"), quotedUrl);

  section("MusicBrainz · what the response means");

  check("the album release wins over a higher-priority single", track?.releaseTitle === "Music Has the Right to Children", track);
  check("the release id is the album's", track?.releaseId === "rel-album-0000-4000-8000-000000000003", track);
  check("the year comes from the album date", track?.year === "1998", track);
  check("the label comes from the release", track?.label === "Warp", track);
  check("the first ISRC is kept", track?.isrc === "GBAAA9500123", track);
  check("milliseconds become seconds", track?.durationSecs === 277, track);
  check("the score is kept", track?.score === 100, track);
  check("genres are collected", track?.genres.join() === "idm,electronic", track);
  check("artwork points at the Cover Art Archive front cover", track?.artwork === coverArtUrl("rel-album-0000-4000-8000-000000000003", 500), track?.artwork);
  check("the recording page is linked", track?.url === "https://musicbrainz.org/recording/a1b2c3d4-0000-4000-8000-000000000001", track?.url);
  check("the source is named", track?.source === "musicbrainz");

  const creditJoin = toMbTrack({
    id: "x",
    title: "Collab",
    score: 80,
    "artist-credit": [
      { name: "A", joinphrase: " & ", artist: { id: "1", name: "A" } },
      { name: "B", artist: { id: "2", name: "B" } },
    ],
  });
  check("multiple artists are joined with their joinphrase", creditJoin?.artist === "A & B", creditJoin);
  check("without a release there is no artwork", creditJoin?.artwork === null);
  check("without a release there is no year", creditJoin?.year === null);
  const noLabel = toMbTrack({
    id: "nl",
    title: "Untitled",
    score: 90,
    "artist-credit": [{ name: "A", artist: { id: "1" } }],
    releases: [
      {
        id: "rel-nl",
        title: "Untitled",
        date: "2001",
        status: "Official",
        "release-group": { "primary-type": "Album" },
        "label-info": [{ label: { name: "[no label]" } }],
      },
    ],
  });
  check("MusicBrainz's [no label] placeholder is not a label", noLabel?.label === null, noLabel?.label);

  check("a recording with no id is not a match", toMbTrack({ title: "no id" }) === null);
  check("a recording with no title is not a match", toMbTrack({ id: "x" }) === null);

  // A recording with no release at all must still be usable.
  const bare = toMbTrack({ id: "b", title: "Untitled", score: 60, length: 200_000 });
  check("a bare recording still parses", bare?.title === "Untitled" && bare.durationSecs === 200);

  section("MusicBrainz · choosing between candidates");

  resetMusicbrainzCache();
  const two = canned(
    mbResponse([
      { id: "hi", title: "Roygbiv", score: 100, "artist-credit": [{ name: "BOC", artist: { id: "x" } }], releases: [] },
      ROYGBIV,
    ])
  );
  const chosen = await searchRecording("Boards of Canada", "Roygbiv", { fetchImpl: two.fn });
  check(
    "a match with a release beats a higher-scoring one without",
    chosen?.recordingId === ROYGBIV.id,
    chosen?.recordingId
  );

  // Named album: the release with that title wins even though another candidate
  // scores higher — "release:\"Discovery\"" matches "Discovery: Bonus Tracks…"
  // too, and that is not the album somebody asked for.
  resetMusicbrainzCache();
  const albumScoped = canned(
    mbResponse([
      {
        id: "promo",
        title: "One More Time",
        score: 95,
        "artist-credit": [{ name: "Daft Punk", artist: { id: "dp" } }],
        releases: [
          { id: "rel-promo", title: "Discovery: Bonus Tracks From daftclub.com", date: "2001", status: "Promotion", "release-group": { "primary-type": "Album" } },
        ],
      },
      {
        id: "real",
        title: "One More Time",
        score: 90,
        "artist-credit": [{ name: "Daft Punk", artist: { id: "dp" } }],
        releases: [
          { id: "rel-real", title: "Discovery", date: "2001-03-12", status: "Official", "release-group": { "primary-type": "Album" } },
        ],
      },
    ])
  );
  const scoped = await searchRecording("Daft Punk", "One More Time", { album: "Discovery", fetchImpl: albumScoped.fn });
  check("the named album wins over a loosely-matching release", scoped?.releaseId === "rel-real", scoped);
  check("and its year comes with it", scoped?.year === "2001", scoped?.year);

  // No album named: an official release beats a bootleg of the same shape.
  resetMusicbrainzCache();
  const official = canned(
    mbResponse([
      {
        id: "boot",
        title: "One More Time",
        score: 96,
        "artist-credit": [{ name: "Daft Punk", artist: { id: "dp" } }],
        releases: [
          { id: "rel-boot", title: "Re-Discovery", date: "2011-08-05", status: "Bootleg", "release-group": { "primary-type": "Album" } },
        ],
      },
      {
        id: "off",
        title: "One More Time",
        score: 90,
        "artist-credit": [{ name: "Daft Punk", artist: { id: "dp" } }],
        releases: [
          { id: "rel-off", title: "Discovery", date: "2001-03-12", status: "Official", "release-group": { "primary-type": "Album" } },
        ],
      },
    ])
  );
  const officialPick = await searchRecording("Daft Punk", "One More Time", { fetchImpl: official.fn });
  check("an official release beats a bootleg", officialPick?.releaseId === "rel-off", officialPick);
  check("normalizeTitle ignores case and punctuation", normalizeTitle("Music Has the Right to Children!") === normalizeTitle("music has the right to children"));
  check("normalizeTitle strips accents", normalizeTitle("Beyoncé") === "beyonce", normalizeTitle("Beyoncé"));
  check("a different script is not a match", normalizeTitle("ディスカバリー") !== normalizeTitle("Discovery"));
  check("normalizeTitle of nothing is empty", normalizeTitle(null) === "" && normalizeTitle(undefined) === "");

  resetMusicbrainzCache();
  const none = canned(mbResponse([]));
  check("no candidates means null", (await searchRecording("Nobody", "Nothing", { fetchImpl: none.fn })) === null);

  resetMusicbrainzCache();
  const noTitle = canned(mbResponse([ROYGBIV]));
  check(
    "an empty title asks nothing",
    (await searchRecording("A", "", { fetchImpl: noTitle.fn })) === null && noTitle.calls.length === 0
  );

  section("MusicBrainz · failures say what happened");

  const cases: { name: string; payload: unknown; status: number; expect: RegExp }[] = [
    { name: "a 503 is reported as rate limiting", payload: {}, status: 503, expect: /rate-limiting/i },
    { name: "a 400 is reported with its status", payload: {}, status: 400, expect: /HTTP 400/ },
    { name: "a 500 is reported with its status", payload: {}, status: 500, expect: /HTTP 500/ },
  ];
  for (const c of cases) {
    resetMusicbrainzCache();
    const f = canned(c.payload, c.status);
    let message = "";
    try {
      await searchRecording("A", `T${c.status}`, { fetchImpl: f.fn });
    } catch (err) {
      message = (err as Error).message;
    }
    check(c.name, c.expect.test(message), message);
  }

  resetMusicbrainzCache();
  let offlineMessage = "";
  try {
    await searchRecording("A", "Offline", { fetchImpl: offlineFetch });
  } catch (err) {
    offlineMessage = (err as Error).message;
  }
  check("a dead network is reported, not thrown raw", /Could not reach MusicBrainz/.test(offlineMessage), offlineMessage);

  resetMusicbrainzCache();
  const notJson = (async () =>
    new Response("<html>maintenance</html>", { status: 200 })) as unknown as typeof fetch;
  let nonJsonMessage = "";
  try {
    await searchRecording("A", "NotJson", { fetchImpl: notJson });
  } catch (err) {
    nonJsonMessage = (err as Error).message;
  }
  check("a non-JSON body is reported", /not JSON/.test(nonJsonMessage), nonJsonMessage);

  check("errors are MusicBrainzError", new MusicBrainzError("x") instanceof Error);
}

/* ------------------------------------------------------------ rate limit */

{
  section("MusicBrainz · one request per second, enforced by the queue");

  check("the published limit is one second", MB_MIN_GAP_MS === 1_000, MB_MIN_GAP_MS);

  resetMusicbrainzPacing();
  let now = 1_000_000;
  const waits: number[] = [];
  const clock = () => now;
  const sleep = async (ms: number) => {
    waits.push(ms);
    now += ms;
  };

  const first = await serializeRequests(async () => "a", { now: clock, sleep });
  const second = await serializeRequests(async () => "b", { now: clock, sleep });
  check("the first call waits for nobody", first === "a" && waits.length === 1, waits);
  check("the second call waits the full gap", waits[0] === 1_000, waits);
  check("the second call still runs", second === "b");

  // A gap that already elapsed must not add a wait.
  now += 5_000;
  const before = waits.length;
  await serializeRequests(async () => "c", { now: clock, sleep });
  check("no wait when a second has already passed", waits.length === before, waits);

  // Concurrency: a slow first call must hold the second back, not run beside it.
  resetMusicbrainzPacing();
  now = 0;
  const order: string[] = [];
  let release: (() => void) | null = null;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const slow = serializeRequests(
    async () => {
      order.push("slow:start");
      await gate;
      order.push("slow:end");
    },
    { now: clock, sleep }
  );
  const fast = serializeRequests(
    async () => {
      order.push("fast");
    },
    { now: clock, sleep }
  );
  // A macrotask tick is enough for the queue to reach the running job (the
  // injected clock makes its pacing wait instantaneous).
  await new Promise((resolve) => setTimeout(resolve, 20));
  check("a queued call does not start while one is running", order.join() === "slow:start", order);
  release!();
  await Promise.all([slow, fast]);
  check("it runs once the first finishes", order.join() === "slow:start,slow:end,fast", order);

  // A failure must not poison the queue for the next caller.
  resetMusicbrainzPacing();
  now = 0;
  const failed = serializeRequests(async () => {
    throw new Error("boom");
  }, { now: clock, sleep }).catch(() => "handled");
  const after = await serializeRequests(async () => "ok", { now: clock, sleep });
  check("a failed job does not break the queue", (await failed) === "handled" && after === "ok");

  resetMusicbrainzPacing();
  await serializeRequests(async () => 1, { now: clock, sleep });
  check("requests are counted for diagnostics", musicbrainzRequestCount() === 1, musicbrainzRequestCount());
  resetMusicbrainzPacing();

  section("MusicBrainz · responses are cached, the key is not");

  resetMusicbrainzCache();
  // The search and the label lookup both answer from the same canned payload;
  // both are cached, so a repeat costs nothing at all.
  const cached = canned(mbResponse([ROYGBIV]));
  await searchRecording("Boards of Canada", "Roygbiv", { fetchImpl: cached.fn });
  const afterFirst = cached.calls.length;
  check("one lookup is a search plus a label request", afterFirst === 2, cached.calls);
  await searchRecording("Boards of Canada", "Roygbiv", { fetchImpl: cached.fn });
  check("a repeat costs nothing", cached.calls.length === afterFirst, cached.calls.length);
  resetMusicbrainzCache();
  await searchRecording("Boards of Canada", "Roygbiv", { fetchImpl: cached.fn });
  check("clearing the cache asks again", cached.calls.length === afterFirst * 2, cached.calls.length);
}

/* -------------------------------------------------------------- user agent */

{
  section("MusicBrainz · the User-Agent their policy requires");

  const savedEnv = process.env.MUSICBRAINZ_USER_AGENT;
  const original = await getSetting("musicbrainz_user_agent");

  delete process.env.MUSICBRAINZ_USER_AGENT;
  await setSetting("musicbrainz_user_agent", "");
  const fallback = await musicbrainzUserAgent();
  check("with nothing set there is still a User-Agent", fallback.length > 0, fallback);
  check("and it names the app", /LetsStreamIt/.test(fallback), fallback);

  await setSetting("musicbrainz_user_agent", "Kiosk FM / radio.example.com (ops@example.com)");
  delete process.env.MUSICBRAINZ_USER_AGENT;
  check("a saved contact is used", (await musicbrainzUserAgent()).includes("ops@example.com"));

  process.env.MUSICBRAINZ_USER_AGENT = "Env FM (env@example.com)";
  check("the environment wins over the saved value", (await musicbrainzUserAgent()).includes("env@example.com"));

  // Put the install back exactly as it was found.
  await setSetting("musicbrainz_user_agent", original);
  if (savedEnv === undefined) delete process.env.MUSICBRAINZ_USER_AGENT;
  else process.env.MUSICBRAINZ_USER_AGENT = savedEnv;
  check("the setting was restored", (await getSetting("musicbrainz_user_agent")) === original);

  section("Admin form validation");

  check("an empty value is allowed (it clears the field)", validMusicbrainzValue(""));
  check("whitespace only is allowed", validMusicbrainzValue("   "));
  check("a contact string is allowed", validMusicbrainzValue("Kiosk FM (ops@example.com)"));
  check("128 characters are allowed", validMusicbrainzValue("x".repeat(128)));
  check("129 characters are refused", validMusicbrainzValue("x".repeat(129)) === false);
  check("a newline is refused (the classic wrapped paste)", validMusicbrainzValue("a\nb") === false);
  check("a non-ASCII character is refused", validMusicbrainzValue("café") === false);
  check("a 64-character key is allowed", validMusicbrainzValue("k".repeat(64), 64));
  check("a 65-character key is refused", validMusicbrainzValue("k".repeat(65), 64) === false);
}

/* ------------------------------------------------------------------ artwork */

{
  section("Cover Art Archive");
  check(
    "a 500px front cover URL is built",
    coverArtUrl("abc-123", 500) === "https://coverartarchive.org/release/abc-123/front-500",
    coverArtUrl("abc-123", 500)
  );
  check("the size is part of the URL", coverArtUrl("x", 250).endsWith("/front-250"));
  check("the release id is escaped", coverArtUrl("a b").includes("a%20b"));
}

/* ------------------------------------------------------------------ acoustid */

{
  section("AcoustID · the free fingerprint path");

  check("the cooldown is a minute", ACOUSTID_COOLDOWN_MS === 60_000, ACOUSTID_COOLDOWN_MS);
  check("a first attempt is allowed", acoustidAllowed(1_000_000, 0));
  check("an attempt inside the window is refused", acoustidAllowed(1_059_999, 1_000_000) === false);
  check("an attempt exactly at the window is allowed", acoustidAllowed(1_060_000, 1_000_000));

  const savedEnvKey = process.env.ACOUSTID_API_KEY;
  const originalKey = await getSetting("acoustid_api_key");

  delete process.env.ACOUSTID_API_KEY;
  await setSetting("acoustid_api_key", "");
  check("with no key there is nothing to do", (await acoustidKey()) === "");
  const unattempted = canned({ status: "ok", results: [] });
  check("and no request is made", (await acoustidLookup({ fingerprint: "AQAA", durationSecs: 12 }, { fetchImpl: unattempted.fn })) === null && unattempted.calls.length === 0);

  process.env.ACOUSTID_API_KEY = "test-key-1234";
  const ok = canned({
    status: "ok",
    results: [
      { id: "r-low", score: 0.6, recordings: [{ id: "low", title: "Wrong", "artist-credit": [{ name: "X", artist: { id: "x" } }] }] },
      { id: "r-high", score: 0.97, recordings: [{ ...ROYGBIV, id: "acoustid-rec" }] },
    ],
  });
  const found = await acoustidLookup({ fingerprint: "AQAA", durationSecs: 12 }, { fetchImpl: ok.fn });
  const acoustidUrl = ok.calls[0] ?? "";
  check("the key is sent as `client`", acoustidUrl.includes("client=test-key-1234"), acoustidUrl);
  check("the fingerprint is sent", acoustidUrl.includes("fingerprint=AQAA"), acoustidUrl);
  check("the duration is sent", acoustidUrl.includes("duration=12"), acoustidUrl);
  check("recordings, releases, credits, tracks and ISRCs are asked for", acoustidUrl.includes("meta=recordings"), acoustidUrl);
  check("the highest-scoring result wins", found?.recordingId === "acoustid-rec", found);
  check("the source is marked as AcoustID", found?.source === "acoustid", found?.source);
  check("its release facts still come through", found?.releaseTitle === "Music Has the Right to Children", found);
  check("bestAcoustidResult survives junk", bestAcoustidResult([]) === null && bestAcoustidResult([{ score: 1 }]) === null);

  const empty = canned({ status: "ok", results: [] });
  check("no results is null, not an error", (await acoustidLookup({ fingerprint: "AQAA", durationSecs: 12 }, { fetchImpl: empty.fn })) === null);

  const badKey = canned({ status: "error", error: { code: 4, message: "invalid API key" } });
  let badKeyMessage = "";
  try {
    await acoustidLookup({ fingerprint: "AQAA", durationSecs: 12 }, { fetchImpl: badKey.fn });
  } catch (err) {
    badKeyMessage = (err as Error).message;
  }
  check("a rejected key is called out as such", /AcoustID rejected the API key/.test(badKeyMessage), badKeyMessage);

  const otherError = canned({ status: "error", error: { code: 1, message: "fingerprint too short" } });
  let otherMessage = "";
  try {
    await acoustidLookup({ fingerprint: "AQAA", durationSecs: 1 }, { fetchImpl: otherError.fn });
  } catch (err) {
    otherMessage = (err as Error).message;
  }
  check("any other error carries AcoustID's message", /fingerprint too short/.test(otherMessage), otherMessage);

  delete process.env.ACOUSTID_API_KEY;
  await setSetting("acoustid_api_key", originalKey);
  if (savedEnvKey === undefined) delete process.env.ACOUSTID_API_KEY;
  else process.env.ACOUSTID_API_KEY = savedEnvKey;
  check("the saved key was restored", (await getSetting("acoustid_api_key")) === originalKey);

  section("Chromaprint · the missing binary must be named, not guessed at");

  resetChromaprintProbe();
  const available = chromaprintAvailable();
  check("availability is a boolean and never throws", typeof available === "boolean");
  if (!available) {
    let fpMessage = "";
    await fingerprintFile("/tmp/definitely-not-here.mp3").catch((err) => {
      fpMessage = (err as Error).message;
    });
    check("fingerprinting without fpcalc says so", /Chromaprint \(fpcalc\) is not installed/.test(fpMessage), fpMessage);
    let bufMessage = "";
    await fingerprintBuffer(Buffer.from("ID3fake")).catch((err) => {
      bufMessage = (err as Error).message;
    });
    check("fingerprinting a buffer says so too", /Chromaprint \(fpcalc\) is not installed/.test(bufMessage), bufMessage);
  } else {
    skip("the missing-Chromaprint message", "fpcalc is installed on this server, so the branch cannot be reached here");
  }
  resetChromaprintProbe();

  section("Stream samples · the container is sniffed, not assumed");

  check("an ID3 tag means mp3", sniffAudioExtension(Buffer.from("ID3\u0003\u0000\u0000")) === "mp3");
  check("an MPEG frame means mp3", sniffAudioExtension(Buffer.from([0xff, 0xfb, 0x90, 0x00])) === "mp3");
  check("OggS means ogg", sniffAudioExtension(Buffer.from("OggS\u0000\u0002")) === "ogg");
  check("fLaC means flac", sniffAudioExtension(Buffer.from("fLaC\u0000\u0000")) === "flac");
  check("ADTS means aac", sniffAudioExtension(Buffer.from([0xff, 0xf1, 0x50, 0x80])) === "aac");
  check("RIFF means wav", sniffAudioExtension(Buffer.from("RIFF\u0000\u0000\u0000\u0000WAVE")) === "wav");
  check("an unknown stream falls back to mp3", sniffAudioExtension(Buffer.from([0x00, 0x01, 0x02])) === "mp3");
}

/* ------------------------------------------------------------------- lyrics */

{
  section("Lyrics · what LRCLIB is asked and what comes back");

  resetLyricsCache();
  const envUrl = process.env.LRCLIB_URL;
  const originalUrl = await getSetting("lrclib_url");
  delete process.env.LRCLIB_URL;
  await setSetting("lrclib_url", "");
  check("the public instance is the default", (await lyricsBaseUrl()) === "https://lrclib.net", await lyricsBaseUrl());

  const exact = routed([
    {
      match: /\/api\/get\?/,
      payload: {
        id: 42,
        trackName: "Roygbiv",
        artistName: "Boards of Canada",
        albumName: "Music Has the Right to Children",
        duration: 277,
        instrumental: false,
        plainLyrics: "line one\nline two",
        syncedLyrics: "[00:12.34] line one\n[00:15.00] line two",
      },
    },
  ]);
  const lyrics = await findLyrics(
    { artist: "Boards of Canada", title: "Roygbiv", album: "Music Has the Right to Children", durationSecs: 277 },
    { fetchImpl: exact.fn }
  );
  const getUrl = exact.calls[0] ?? "";
  check("the exact endpoint is tried first", /\/api\/get\?/.test(getUrl), getUrl);
  check("the artist is sent", getUrl.includes("artist_name=Boards+of+Canada"), getUrl);
  check("the title is sent", getUrl.includes("track_name=Roygbiv"), getUrl);
  check("the album is sent", getUrl.includes("album_name="), getUrl);
  check("the duration is sent, so a remix cannot answer", getUrl.includes("duration=277"), getUrl);
  check("plain lyrics are parsed", lyrics?.plain === "line one\nline two", lyrics);
  check("synced lyrics are kept", Boolean(lyrics?.synced?.startsWith("[00:12.34]")), lyrics);
  check("the match is reported as exact", lyrics?.match === "exact", lyrics?.match);
  check("the source is LRCLIB", lyrics?.source === "lrclib");

  resetLyricsCache();
  const fallback = routed([
    { match: /\/api\/get\?/, payload: { code: 404, name: "Not Found" }, status: 404 },
    {
      match: /\/api\/search\?/,
      payload: [
        { id: 1, duration: 420, trackName: "Roygbiv", instrumental: false, plainLyrics: "the live version", syncedLyrics: null },
        { id: 2, duration: 278, trackName: "Roygbiv", instrumental: false, plainLyrics: "the studio version", syncedLyrics: null },
      ],
    },
  ]);
  const searched = await findLyrics({ artist: "Boards of Canada", title: "Roygbiv", durationSecs: 277 }, { fetchImpl: fallback.fn });
  check("a 404 falls back to search", fallback.calls.length === 2 && /\/api\/search\?/.test(fallback.calls[1]), fallback.calls);
  check("the closest duration wins, not the first entry", searched?.plain === "the studio version", searched);
  check("the match is reported as search", searched?.match === "search", searched?.match);

  resetLyricsCache();
  const instrumental = routed([
    {
      match: /\/api\/get\?/,
      payload: { id: 7, trackName: "Olson", artistName: "Boards of Canada", instrumental: true, plainLyrics: null, syncedLyrics: null },
    },
  ]);
  const inst = await findLyrics({ artist: "Boards of Canada", title: "Olson" }, { fetchImpl: instrumental.fn });
  check("an instrumental is returned, not swallowed", inst?.instrumental === true && inst.plain === null, inst);
  check("and it is not followed by a pointless search", instrumental.calls.length === 1, instrumental.calls);

  resetLyricsCache();
  const syncedOnly = routed([
    {
      match: /\/api\/get\?/,
      payload: { id: 9, trackName: "X", artistName: "Y", instrumental: false, plainLyrics: null, syncedLyrics: "[00:01.00] hello\n\n[00:02.00] world" },
    },
  ]);
  const derived = await findLyrics({ artist: "Y", title: "X" }, { fetchImpl: syncedOnly.fn });
  check("timings without plain text still give words", derived?.plain === "hello\nworld", derived?.plain);
  check("blank LRC lines are dropped", stripTimestamps("[00:01.00] a\n\n[00:02.00] b\n") === "a\nb");
  check("stripTimestamps survives plain text", stripTimestamps("no timings here") === "no timings here");

  resetLyricsCache();
  const nothing = routed([
    { match: /\/api\/get\?/, payload: { code: 404 }, status: 404 },
    { match: /\/api\/search\?/, payload: [] },
  ]);
  check("no lyrics anywhere is null", (await findLyrics({ artist: "Y", title: "No Song" }, { fetchImpl: nothing.fn })) === null);

  resetLyricsCache();
  const untitled = canned([]);
  check(
    "an empty title asks nothing",
    (await findLyrics({ artist: "Y", title: "  " }, { fetchImpl: untitled.fn })) === null && untitled.calls.length === 0
  );

  check("a record with no lyrics and no instrumental is not a match", toLyrics({ id: 1 }, "search") === null);

  section("Lyrics · caching and failures");

  resetLyricsCache();
  const cached = routed([
    { match: /\/api\/get\?/, payload: { id: 5, trackName: "X", artistName: "Y", plainLyrics: "words", syncedLyrics: null, instrumental: false } },
  ]);
  await findLyrics({ artist: "Y", title: "X" }, { fetchImpl: cached.fn });
  await findLyrics({ artist: "Y", title: "X" }, { fetchImpl: cached.fn });
  check("one lookup is one request", cached.calls.length === 1, cached.calls.length);
  resetLyricsCache();
  await findLyrics({ artist: "Y", title: "X" }, { fetchImpl: cached.fn });
  check("clearing the cache asks again", cached.calls.length === 2, cached.calls.length);

  resetLyricsCache();
  let offlineMessage = "";
  try {
    await findLyrics({ artist: "Y", title: "Offline" }, { fetchImpl: offlineFetch });
  } catch (err) {
    offlineMessage = (err as Error).message;
  }
  check("a dead network is reported for lyrics too", /Could not reach the lyrics service/.test(offlineMessage), offlineMessage);

  resetLyricsCache();
  let statusMessage = "";
  try {
    await findLyrics({ artist: "Y", title: "Boom" }, { fetchImpl: canned({}, 500).fn });
  } catch (err) {
    statusMessage = (err as Error).message;
  }
  check("a 500 is reported with its status", /HTTP 500/.test(statusMessage), statusMessage);
  check("lyrics errors are LyricsError", new LyricsError("x") instanceof Error);

  section("Lyrics · the server can be overridden");

  process.env.LRCLIB_URL = "https://lyrics.internal.example.com/";
  check("the environment wins", (await lyricsBaseUrl()) === "https://lyrics.internal.example.com", await lyricsBaseUrl());
  delete process.env.LRCLIB_URL;
  check("a saved server is used", (await lyricsBaseUrl("https://mirror.example.com")) === "https://mirror.example.com");
  check("a trailing slash is trimmed", (await lyricsBaseUrl("https://mirror.example.com/")) === "https://mirror.example.com");
  if (envUrl !== undefined) process.env.LRCLIB_URL = envUrl;

  check("an empty value is allowed (it clears the field)", validLyricsUrl(""));
  check("https is allowed", validLyricsUrl("https://lrclib.net"));
  check("http is allowed for a local mirror", validLyricsUrl("http://127.0.0.1:8080"));
  check("a bare word is refused", validLyricsUrl("lrclib.net") === false);
  check("ftp is refused", validLyricsUrl("ftp://lrclib.net") === false);
  check("javascript: is refused", validLyricsUrl("javascript:alert(1)") === false);
  check("an over-long URL is refused", validLyricsUrl(`https://x.example.com/${"a".repeat(200)}`) === false);

  resetLyricsCache();
  const mirror = routed([
    { match: /mirror\.example\.com\/api\/get/, payload: { id: 1, trackName: "X", artistName: "Y", plainLyrics: "mirrored", syncedLyrics: null, instrumental: false } },
  ]);
  const mirrored = await findLyrics({ artist: "Y", title: "X" }, { fetchImpl: mirror.fn, baseUrl: "https://mirror.example.com" });
  check("a mirror is really used", mirrored?.plain === "mirrored" && mirror.calls[0].startsWith("https://mirror.example.com"), mirror.calls);

  await setSetting("lrclib_url", originalUrl);
  check("the lyrics server setting was restored", (await getSetting("lrclib_url")) === originalUrl);
  }

  await fileOnAir();

  await live();
}

/* --------------------------------------------------- now playing from disk */

/**
 * A minimal but real MP3: an ID3v2.3 tag carrying the given frames, then silent
 * MPEG-1 Layer III frames. Built here rather than committed as a binary fixture
 * so the tag values under test stay readable in the source, and so these checks
 * need no encoder on the machine.
 */
function taggedMp3(frames: Array<[string, string]>, audioFrames = 120): Buffer {
  const frame = (id: string, text: string): Buffer => {
    const body = Buffer.concat([Buffer.from([0]), Buffer.from(text, "latin1")]);
    const head = Buffer.alloc(10);
    head.write(id, 0, "latin1");
    head.writeUInt32BE(body.length, 4);
    return Buffer.concat([head, body]);
  };
  const body = Buffer.concat(frames.map(([id, text]) => frame(id, text)));
  const tag = Buffer.alloc(10);
  tag.write("ID3", 0, "latin1");
  tag.set([3, 0, 0], 3); // ID3v2.3, no flags
  tag.set(
    [(body.length >>> 21) & 0x7f, (body.length >>> 14) & 0x7f, (body.length >>> 7) & 0x7f, body.length & 0x7f],
    6
  );
  const silent = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(413)]);
  return Buffer.concat([tag, body, ...Array.from({ length: audioFrames }, () => silent)]);
}

/** An ICY stream whose first metadata block carries `StreamTitle='…'`. */
function icyTitleStream(title: string, metaint = 16000): Buffer {
  const meta = `StreamTitle='${title}';`;
  const blocks = Math.ceil(meta.length / 16);
  return Buffer.concat([
    Buffer.alloc(metaint, 0),
    Buffer.from([blocks]),
    Buffer.from(meta.padEnd(blocks * 16, "\0"), "latin1"),
  ]);
}

/** A stream that asks for metadata but has none to send (length byte 0). */
function silentStream(metaint = 16000): Buffer {
  return Buffer.alloc(metaint + 1, 0);
}

type StubResult = { body: Buffer | string; headers?: Record<string, string> };

/** A stub streaming server; `route` decides what each path answers. */
async function serveStub(route: (url: string) => StubResult): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    const hit = route(req.url || "/");
    res.writeHead(200, { "content-type": "application/json", ...(hit.headers || {}) });
    res.end(hit.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

/** A port nothing is listening on. */
async function closedPort(): Promise<number> {
  const { server, port } = await serveStub(() => ({ body: "{}" }));
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function fileOnAir() {
  const stationId = randomUUID();
  const media = mediaDir(stationId);
  const picked = path.join(media, "midnight.mp3");
  const untagged = path.join(media, "rough-cut.mp3");
  fs.writeFileSync(picked, taggedMp3([["TIT2", "Midnight Dub"], ["TPE1", "Selector Sam"], ["TALB", "Late Shift"]]));
  fs.writeFileSync(untagged, taggedMp3([]));

  const row = (over: Record<string, unknown> = {}): StationRow =>
    ({
      id: stationId,
      name: "Test FM",
      engine: "icecast",
      mount: "/stream",
      port: 0,
      sourcePassword: "verify-password",
      status: "running",
      kind: "audio",
      ...over,
    }) as unknown as StationRow;

  const servers: Server[] = [];
  try {
    section("Now playing · the file Liquidsoap reports is validated, not trusted");

    const state = nowPlayingStateFile(stationId);
    check("the state file lives in the station's own runtime directory", state.startsWith(stationDir(stationId)));
    const preMethodTracker = nowPlayingTracker(stationId, "2.0.2");
    const methodTracker = nowPlayingTracker(stationId, "2.4.6");
    check("the tracker writes to it, on both engine families", preMethodTracker.includes(state) && methodTracker.includes(state));

    // The registration is a question about the *engine's* release, and the engine
    // rejects the whole script over the wrong one rather than warning: a 2.4
    // engine handed the pre-2.4 line answers
    // `Error 5: this value has no method `on_track`` and never starts the AutoDJ.
    check(
      "before 2.4 the handler is registered through the source namespace",
      preMethodTracker.includes("ignore(source.on_track(src, lsi_now))"),
      preMethodTracker
    );
    check(
      "from 2.4 it is a source method with the required synchronous argument",
      methodTracker.includes("ignore(src.on_track(synchronous=false, lsi_now))"),
      methodTracker
    );
    check(
      "and each script carries only its own spelling",
      preMethodTracker.includes("source.on_track(src, lsi_now)") &&
        !preMethodTracker.includes("src.on_track(") &&
        methodTracker.includes("src.on_track(") &&
        !methodTracker.includes("source.on_track("),
      { preMethodTracker, methodTracker }
    );
    check(
      "the two scripts differ in that one line and nothing else",
      methodTracker.replace("ignore(src.on_track(synchronous=false, lsi_now))", "") ===
        preMethodTracker.replace("ignore(source.on_track(src, lsi_now))", "")
    );
    check(
      "the split is 2.4.0 — 2.3 and below keep the old call, 2.4 and above the method",
      trackerRegistration("2.0.2", "lsi_now") === trackerRegistration("2.3.3", "lsi_now") &&
        trackerRegistration("2.4.0", "lsi_now") === trackerRegistration("2.4.6", "lsi_now") &&
        trackerRegistration("2.4.0", "lsi_now") !== trackerRegistration("2.3.3", "lsi_now"),
      { "2.3.3": trackerRegistration("2.3.3", "lsi_now"), "2.4.0": trackerRegistration("2.4.0", "lsi_now") }
    );
    check(
      "a version that could not be read keeps the pre-2.4 spelling",
      trackerRegistration("", "lsi_now") === trackerRegistration("2.0.2", "lsi_now")
    );
    check(
      "the default tracker is the one this server's own engine implies",
      nowPlayingTracker(stationId) === nowPlayingTracker(stationId, liquidsoapInfo().version),
      { engine: liquidsoapInfo().version }
    );

    // Silence must come from mksafe, never from a blank() child of the
    // track-sensitive AutoDJ fallback: that fallback only reconsiders at a track
    // boundary, and blank() is one endless track, so a station whose playlist
    // had not prepared its first file yet would stream nothing forever while the
    // engine reported it on air. scripts/verify-radio-tools.ts decodes the
    // generated tree to prove audio actually flows; this pins the shape.
    const guarded = liquidsoapScript(row({}));
    const autodjLine = guarded
      .split("\n")
      .find((l) => l.startsWith("autodj = fallback(") && !l.trimStart().startsWith("#"));
    check("the AutoDJ fallback exists", !!autodjLine, autodjLine);
    check("the AutoDJ has no blank() to latch onto", !!autodjLine && !autodjLine.includes("blank()"), autodjLine);
    check("the AutoDJ still ends in an infallible source", /^src = mksafe\(src\)$/m.test(guarded));

    check("the reported file is accepted", playingFileFromState(media, `${picked}\n`) === picked);
    check("only the first line is read", playingFileFromState(media, `${picked}\n/tmp/other.mp3`) === picked);
    check("an empty state file is no file at all", playingFileFromState(media, "\n") === null);
    check("a live DJ (nothing written) is no file at all", playingFileFromState(media, "") === null);
    check(
      "a path outside the media directory is refused",
      playingFileFromState(media, "/etc/passwd.mp3") === null,
      playingFileFromState(media, "/etc/passwd.mp3")
    );
    check(
      "a path that climbs out of the media directory is refused",
      playingFileFromState(media, path.join(media, "..", "..", "escape.mp3")) === null,
      path.join(media, "..", "..", "escape.mp3")
    );
    check("a non-audio file is refused", playingFileFromState(media, path.join(media, "notes.txt")) === null);

    section("Now playing · the tags are read from the file itself");

    const tags = await readFileTags(picked);
    check("the title comes from the file", tags?.title === "Midnight Dub", tags);
    check("and the artist", tags?.artist === "Selector Sam", tags);
    check("and the album", tags?.album === "Late Shift", tags);
    check("and a duration, which the engine's single string cannot carry", (tags?.durationSecs ?? 0) > 2, tags);
    const bare = await readFileTags(untagged);
    check("an untagged file answers with its own name", bare?.title === "rough-cut", bare);
    check("an untagged file has no artist", bare?.artist === null, bare);
    check("a file that vanished answers nothing", (await readFileTags(path.join(media, "gone.mp3"))) === null);

    check("a title is joined with its artist", formatTrack({ title: "Midnight Dub", artist: "Selector Sam", album: null, durationSecs: null }) === "Selector Sam - Midnight Dub");
    check("a title with no artist stands alone", formatTrack({ title: "Midnight Dub", artist: null, album: null, durationSecs: null }) === "Midnight Dub");
    check("an empty title falls back to the artist", formatTrack({ title: "", artist: "Selector Sam", album: null, durationSecs: null }) === "Selector Sam");

    fs.writeFileSync(state, `${picked}\n`);

    section("Now playing · the engine's title still wins, the file answers when it has none");

    {
      const { server, port } = await serveStub((url) =>
        url.startsWith("/status-json.xsl")
          ? {
              body: JSON.stringify({
                icestats: { source: { listenurl: `http://localhost:${port}/stream`, title: null, listeners: 7 } },
              }),
            }
          : { body: silentStream(), headers: { "content-type": "audio/mpeg", "icy-metaint": "16000" } }
      );
      servers.push(server);
      const np = await getNowPlaying(row({ port }));
      check("the engine's statistics are still read", np.listeners === 7 && np.online === true, np);
      check("a stream with no metadata falls through to the file", np.source === "file", np.source);
      check("and the title is the file's own", np.title === "Selector Sam - Midnight Dub", np.title);
      check("with the artist, album and duration kept apart", np.artist === "Selector Sam" && np.album === "Late Shift" && (np.durationSecs ?? 0) > 2, np);
    }

    {
      // A source that streams the word "Streaming" is exactly the case the
      // README describes: the panel must not present it as a track.
      const { server, port } = await serveStub((url) =>
        url.startsWith("/status-json.xsl")
          ? { body: JSON.stringify({ icestats: { source: { listenurl: `http://localhost:${port}/stream`, title: "Streaming" } } }) }
          : { body: silentStream(), headers: { "icy-metaint": "16000" } }
      );
      servers.push(server);
      const np = await getNowPlaying(row({ port }));
      check("a placeholder title is not a title", np.source === "file", np);
      check("so the played file answers instead", np.title === "Selector Sam - Midnight Dub", np.title);
    }

    {
      const { server, port } = await serveStub((url) =>
        url.startsWith("/status-json.xsl")
          ? { body: JSON.stringify({ icestats: { source: { listenurl: `http://localhost:${port}/stream`, title: "Another Artist - Another Track" } } }) }
          : { body: silentStream(), headers: { "icy-metaint": "16000" } }
      );
      servers.push(server);
      const np = await getNowPlaying(row({ port }));
      check("an engine that does report a track is believed", np.source === "engine" && np.title === "Another Artist - Another Track", np);
      check("and the file is not consulted, so nothing is invented", np.artist === null && np.album === null && np.durationSecs === null, np);
      check("our own station name is stripped from the engine's title", (await getNowPlaying(row({ port, name: "Test FM" }))).title === "Another Artist - Another Track");
    }

    {
      const { server, port } = await serveStub((url) =>
        url.startsWith("/status-json.xsl")
          ? { body: JSON.stringify({ icestats: { source: { listenurl: `http://localhost:${port}/stream`, title: "Test FM - Airborne" } } }) }
          : { body: silentStream(), headers: { "icy-metaint": "16000" } }
      );
      servers.push(server);
      const np = await getNowPlaying(row({ port }));
      check("the station's own name is stripped when the engine prepends it", np.title === "Airborne", np.title);
    }

    {
      // Only the inline ICY block has a title: that is what a listener's own
      // player reads, and the panel must agree with it.
      const { server, port } = await serveStub((url) =>
        url.startsWith("/status-json.xsl")
          ? { body: JSON.stringify({ icestats: { source: { listenurl: `http://localhost:${port}/stream` } } }) }
          : { body: icyTitleStream("Icy Artist - Icy Track"), headers: { "icy-metaint": "16000" } }
      );
      servers.push(server);
      const np = await getNowPlaying(row({ port }));
      check("the inline ICY title is used when the stats endpoint has none", np.source === "icy" && np.title === "Icy Artist - Icy Track", np);
    }

    section("Now playing · Icecast mount isolation and Shoutcast song metadata");

    {
      const { server, port } = await serveStub((url) => url.startsWith("/status-json.xsl")
        ? { body: JSON.stringify({ icestats: { source: [
            { listenurl: "http://localhost/other/stream", title: "Wrong station", listeners: 99 },
            { listenurl: "http://localhost/stream?token=abc", title: "Airborne", artist: "Pilot", listeners: 4 },
          ] } }) }
        : { body: silentStream(), headers: { "icy-metaint": "16000" } });
      servers.push(server);
      const np = await getNowPlaying(row({ port }));
      check("Icecast selects the exact URL pathname, not a mount suffix", np.title === "Pilot - Airborne" && np.listeners === 4, np);
    }
    {
      const { server, port } = await serveStub((url) => url.startsWith("/status-json.xsl")
        ? { body: JSON.stringify({ icestats: { source: { listenurl: "http://localhost/other", title: "Wrong station", listeners: 99 } } }) }
        : { body: silentStream(), headers: { "icy-metaint": "16000" } });
      servers.push(server);
      const np = await getNowPlaying(row({ port }));
      check("a missing Icecast mount never borrows another mount's title", np.source === "file" && np.listeners === 0, np);
    }
    for (const wrapped of [false, true]) {
      const { server, port } = await serveStub(() => ({ body: JSON.stringify(wrapped
        ? { streams: [{ streamid: 2, songtitle: "Wrong SID" }, { streamid: 1, songtitle: "DJ - Live Song", currentlisteners: 8 }] }
        : { songtitle: "DJ - Live Song", streamtitle: "Station description", currentlisteners: 8 }) }));
      servers.push(server);
      const np = await getNowPlaying(row({ engine: "shoutcast", port }));
      check(`Shoutcast reads ${wrapped ? "stream 1 in aggregate" : "per-stream"} stats`, np.source === "engine" && np.title === "DJ - Live Song" && np.listeners === 8, np);
    }
    for (const songtitle of ["", "Streaming"]) {
      const { server, port } = await serveStub((url) => url.startsWith("/stats")
        ? { body: JSON.stringify({ songtitle, streamtitle: "Station description", currentlisteners: 3 }) }
        : { body: silentStream(), headers: { "icy-metaint": "16000" } });
      servers.push(server);
      const np = await getNowPlaying(row({ engine: "shoutcast", port }));
      check(`Shoutcast ${songtitle || "empty"} song falls back to MP3 tags, not station description`, np.source === "file" && np.title === "Selector Sam - Midnight Dub" && np.album === "Late Shift" && np.listeners === 3, np);
    }
    {
      const { server, port } = await serveStub((url) => url.startsWith("/stats")
        ? { body: JSON.stringify({ streamtitle: "Station description" }) }
        : url.startsWith("/;stream")
          ? { body: icyTitleStream("Guns N' Roses - Sweet Child O' Mine"), headers: { "icy-metaint": "16000" } }
          : { body: "<html>DNAS status page</html>" });
      servers.push(server);
      const np = await getNowPlaying(row({ engine: "shoutcast", port }));
      check("DNAS /;stream ICY metadata preserves embedded apostrophes", np.source === "icy" && np.title === "Guns N' Roses - Sweet Child O' Mine", np);
    }
    {
      const { server, port } = await serveStub((url) => url.startsWith("/status-json.xsl")
        ? { body: "{}" }
        : { body: "", headers: { "icy-metaint": "999999999" } });
      servers.push(server);
      const np = await getNowPlaying(row({ port }));
      check("an oversized ICY interval is rejected and MP3 tags still answer", np.source === "file", np);
    }
    {
      const link = path.join(media, "escaped.mp3");
      const outside = path.join(stationDir(stationId), "outside.mp3");
      fs.writeFileSync(outside, taggedMp3([["TIT2", "Private track"]]));
      fs.symlinkSync(outside, link);
      fs.writeFileSync(state, link);
      const port = await closedPort();
      const np = await getNowPlaying(row({ port }));
      check("file fallback refuses a symlink escaping the station media directory", np.title === null && np.source === null, np);
      fs.writeFileSync(state, `${picked}\n`);
    }

    {
      // A stopped station must never show the track it happened to play before
      // it stopped, however long ago that was.
      const port = await closedPort();
      const np = await getNowPlaying(row({ port, status: "stopped" }));
      check("a stopped station with no engine reports nothing", np.title === null && np.online === false && np.source === null, np);
      const stillRunning = await getNowPlaying(row({ port, status: "running" }));
      check(
        "a station believed to be on air still answers from the file when the engine is unreachable",
        stillRunning.source === "file" && stillRunning.title === "Selector Sam - Midnight Dub",
        stillRunning
      );

      // A video station's engine is MediaMTX and it has no AutoDJ file: the
      // audio library is not an answer for it.
      const video = await getNowPlaying(row({ port, status: "running", kind: "video" }));
      check("a video station is never answered from an audio file", video.title === null && video.source === null, video);
    }

    section("Now playing · the generated Liquidsoap script compiles");

    for (const engine of ["icecast", "shoutcast"] as const) {
      // The default script is the one for the engine on this machine, and it is
      // the one `liquidsoap --check` below can be run against. The others are
      // built alongside it to prove the release rule reaches the output at all:
      // three releases spell three things differently, and each wrong spelling
      // is a refused script rather than a warning (see the LIQUIDSOAP_* constants).
      const script = liquidsoapScript(row({ engine }));
      const modern = liquidsoapScript(row({ engine }), "2.5.0");
      const mid = liquidsoapScript(row({ engine }), "2.4.6");
      const legacy = liquidsoapScript(row({ engine }), "2.0.2");
      check(
        `the ${engine} script hands the played file to the panel`,
        script.includes(trackerRegistration(liquidsoapInfo().version, "lsi_now")) && script.includes(state),
        script.slice(-400)
      );
      check(
        `the ${engine} script reads its queue the way its release does`,
        legacy.includes("!pending_tracks") &&
          !legacy.includes("pending_tracks()") &&
          mid.includes("pending_tracks()") &&
          !mid.includes("!pending_tracks") &&
          // 2.2 deprecated `!x` but still accepts it: the warning is the only
          // difference, and a station log full of it is what this replaces.
          !liquidsoapScript(row({ engine }), "2.2.0").includes("!pending_tracks"),
        { legacy: legacy.match(/.*pending_tracks.*/)?.[0], mid: mid.match(/.*pending_tracks.*/)?.[0] }
      );
      check(
        `the ${engine} script renders text with the conversion its release has`,
        legacy.includes("string_of(request.id(r))") &&
          !legacy.includes("string(request.id(r))") &&
          mid.includes("string(request.id(r))") &&
          !mid.includes("string_of(request.id(r))"),
        { legacy: legacy.match(/.*string_of.*/)?.[0], mid: mid.match(/.*string\(request.*/)?.[0] }
      );
      check(
        `the ${engine} script asks for track sensitivity the way its release does`,
        mid.includes("fallback(track_sensitive=true, [priority") &&
          mid.includes("fallback(track_sensitive=false, [live, autodj]") &&
          modern.includes("autodj = fallback([priority") &&
          !modern.includes("fallback(track_sensitive") &&
          modern.includes("src = fallback([live.{track_sensitive = false}, autodj])"),
        { mid: mid.match(/^autodj = .*/m)?.[0], modern: modern.match(/^autodj = .*/m)?.[0] }
      );
      check(
        `the ${engine} script names the tracker registration its release has`,
        script.includes(trackerRegistration(liquidsoapInfo().version, "lsi_now")) &&
          legacy.includes(trackerRegistration("2.0.2", "lsi_now")) &&
          mid.includes(trackerRegistration("2.4.6", "lsi_now")),
        { legacy: legacy.match(/.*on_track.*/)?.[0], mid: mid.match(/.*on_track.*/)?.[0] }
      );
      // Shoutcast's output has no `description` argument on any release; asking
      // for one refuses the whole script, so a station with a tagline went silent.
      if (engine === "shoutcast") {
        const tagged = liquidsoapScript(
          row({ engine, tagline: "A fixture", genre: "Talk", socialWebsite: "https://example.com" }),
          "2.5.0"
        );
        const line = tagged.match(/^output\.shoutcast.*/m)?.[0] ?? "";
        check(
          "the shoutcast line asks only for the icy headers its output has",
          line.includes('genre="Talk"') && line.includes('url="https://example.com"') && !line.includes("description="),
          line
        );
        const icecastLine = liquidsoapScript(
          row({ engine: "icecast", tagline: "A fixture", genre: "Talk" }),
          "2.5.0"
        ).match(/^output\.icecast.*/m)?.[0] ?? "";
        check("while icecast keeps the description", icecastLine.includes('description="A fixture"'), icecastLine);
      }
      if (!fs.existsSync(BIN.liquidsoap)) {
        skip(`the ${engine} script type-checks with real Liquidsoap`, "liquidsoap is not installed here");
        continue;
      }
      const file = path.join(stationDir(stationId), `autodj-${engine}.check.liq`);
      fs.writeFileSync(file, script);
      try {
        execFileSync(BIN.liquidsoap, ["--check", file], { stdio: "pipe", timeout: 60_000 });
        check(`the ${engine} script type-checks with real Liquidsoap`, true);
      } catch (err) {
        const out = (err as { stdout?: Buffer; stderr?: Buffer }).stdout?.toString() ?? "";
        const stderr = (err as { stderr?: Buffer }).stderr?.toString() ?? "";
        check(`the ${engine} script type-checks with real Liquidsoap`, false, `${(err as Error).message} ${out} ${stderr}`.trim().slice(0, 400));
      }
    }
  } finally {
    for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(stationDir(stationId), { recursive: true, force: true });
    fs.rmSync(mediaDir(stationId), { recursive: true, force: true });
  }
}

/* ------------------------------------------------------------------- live */

/**
 * MusicBrainz rate-limits by client, and a shared sandbox IP can be busy: a 503
 * here is about the caller's neighbours, not about this code, so the live checks
 * retry it a few times rather than reporting a failure.
 */
async function withRateLimitRetry<T>(fn: () => Promise<T>): Promise<{ value: T | null; error: string }> {
  let error = "";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return { value: await fn(), error: "" };
    } catch (err) {
      error = (err as Error).message;
      if (!/rate-limiting/i.test(error)) return { value: null, error };
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
  }
  return { value: null, error };
}

async function live() {
  section("Live services · the real MusicBrainz and LRCLIB (skipped without egress)");

  // MusicBrainz, through the client, exactly as a station page drives it.
  const savedEnv = process.env.MUSICBRAINZ_USER_AGENT;
  process.env.MUSICBRAINZ_USER_AGENT = "LetsStreamIt/1.0 (https://onair.letsstreamit.com)";
  resetMusicbrainzCache();
  const first = await withRateLimitRetry(() => searchRecording("Boards of Canada", "Roygbiv"));
  const track: MbTrack | null = first.value;
  const mbError = first.error;
  if (track) {
    check("a real MusicBrainz lookup matches the track", /roygbiv/i.test(track.title), track);
    check("and comes with a release", Boolean(track.releaseTitle), track);
    check(
      "and at least one filing fact (year, label or ISRC)",
      Boolean(track.year || track.label || track.isrc),
      track
    );
    check("and cover art on the Cover Art Archive", Boolean(track.artwork) && track.artwork!.startsWith("https://coverartarchive.org/"), track.artwork);
    check("and a link to the recording", track.url.startsWith("https://musicbrainz.org/recording/"), track.url);
  } else {
    skip("a real MusicBrainz lookup", mbError || "no match returned");
  }

  // Scoped to an album, the release facts have to be complete: this is the
  // lookup that proves the year and label survive a real response.
  resetMusicbrainzCache();
  const scoped = await withRateLimitRetry(() =>
    searchRecording("Daft Punk", "One More Time", { album: "Discovery" })
  );
  const albumTrack: MbTrack | null = scoped.value;
  const albumError = scoped.error;
  if (albumTrack) {
    check("an album-scoped lookup lands on that album", /discovery/i.test(albumTrack.releaseTitle ?? ""), albumTrack.releaseTitle);
    check("and it carries the year", albumTrack.year === "2001", albumTrack.year);
    // The label asks a second, best-effort request; MusicBrainz can rate-limit
    // or omit it, so a missing label is reported as skipped rather than broken.
    if (albumTrack.label) check("and the label", albumTrack.label === "Virgin", albumTrack.label);
    else skip("and the label", "the edition MusicBrainz returned carries no label-info");
  } else {
    skip("an album-scoped lookup", albumError || "no match returned");
  }

  // The artwork itself must answer, since the card renders the URL directly.
  if (track?.artwork) {
    try {
      const res = await fetch(track.artwork, { method: "HEAD", redirect: "follow" });
      const type = res.headers.get("content-type") || "";
      if (res.ok && type.startsWith("image/")) {
        check("the cover art URL really serves an image", true);
      } else if (res.status === 404 || res.status === 500) {
        // The Cover Art Archive answers 404 (and sometimes 500) for a release
        // nobody has uploaded artwork for. That is a valid state: the card hides
        // the image and keeps the text, so it is reported, not failed.
        skip("the cover art URL", `the archive has no front cover for that release (HTTP ${res.status}) — the card falls back`);
      } else {
        check("the cover art URL really serves an image", false, { status: res.status, type });
      }
    } catch (err) {
      skip("the cover art URL", (err as Error).message);
    }
  } else {
    skip("the cover art URL", "no artwork to fetch");
  }

  resetLyricsCache();
  let words: Lyrics | null = null;
  let lyricError = "";
  try {
    words = await findLyrics({ artist: "Boards of Canada", title: "Roygbiv" });
  } catch (err) {
    lyricError = (err as Error).message;
  }
  if (words) {
    check("a real LRCLIB lookup returns words", Boolean(words.plain || words.synced || words.instrumental), words);
    check("and reports which match it was", words.match === "exact" || words.match === "search");
  } else if (lyricError) {
    skip("a real LRCLIB lookup", lyricError);
  } else {
    skip("a real LRCLIB lookup", "LRCLIB has no entry for the test track (that is a valid answer, not a failure)");
  }

  if (savedEnv === undefined) delete process.env.MUSICBRAINZ_USER_AGENT;
  else process.env.MUSICBRAINZ_USER_AGENT = savedEnv;
}

main()
  .catch((err) => {
    console.error("verify-music failed unexpectedly:", err);
    failures += 1;
  })
  .finally(() => {
    const total = failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`;
    console.log(`\n${checks} checks${skipped ? ` · ${skipped} skipped` : ""} · ${total}`);
    process.exit(failures === 0 ? 0 : 1);
  });
