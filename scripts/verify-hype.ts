#!/usr/bin/env tsx
/**
 * Checks for the listener-hype chart helpers (`src/lib/hype.ts`), the rate-limit
 * decision the write path makes (`src/lib/hype-limit.ts`), plus the one pure
 * function in `src/lib/reactions.ts` that turns raw engine metadata into a chart
 * key.
 *
 *   npx tsx scripts/verify-hype.ts
 *
 * A chart is only trustworthy if its identity function is: if "Artist - Title"
 * and "artist — title" produce different keys, the same song splits across two
 * rows and every count is wrong. So the key normalisation gets the bulk of the
 * checks here, followed by the aggregation the boards are built from.
 */

import {
  DEFAULT_BOARD_LIMIT,
  DEFAULT_WINDOW_KEY,
  HYPE_WINDOWS,
  MAX_ARTIST,
  MAX_BOARD,
  MAX_TITLE,
  MAX_WINDOW_DAYS,
  aggregatePlays,
  clampDays,
  clampLimit,
  cleanText,
  hypeWindow,
  mergeBoards,
  normalizeTrackKey,
  rankBoard,
  type BoardRow,
} from "../src/lib/hype";
import { trackRef, trackRefFromRaw } from "../src/lib/reactions";
import type { HypeWindowReading } from "../src/lib/hype-limit";
import {
  HYPE_LEDGER_RETENTION_DAYS,
  HYPE_LIMITS,
  evaluateLimits,
  evaluateWindow,
  retryAfterSeconds,
} from "../src/lib/hype-limit";

let failures = 0;
let checks = 0;

function check(label: string, ok: boolean, detail?: unknown): void {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${label}`);
    return;
  }
  failures += 1;
  console.log(`  FAIL  ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}

function section(name: string): void {
  console.log(`\n${name}`);
}

// --------------------------------------------------------------- track keys
section("Track keys · the same song must be one row");

const daft = normalizeTrackKey("One More Time", "Daft Punk");
check("case is ignored", daft === normalizeTrackKey("one more time", "daft punk"), daft);
check("surrounding whitespace is ignored", daft === normalizeTrackKey("  One More Time  ", " Daft Punk "));
check("internal whitespace collapses", normalizeTrackKey("one   more\t time") === normalizeTrackKey("one more time"));
check("punctuation is dropped", normalizeTrackKey("Song!!") === "|song", normalizeTrackKey("Song!!"));
check("a curly apostrophe equals a straight one", normalizeTrackKey("Don’t Stop") === normalizeTrackKey("Don't Stop"));
check("accents are folded", normalizeTrackKey("Beyoncé") === normalizeTrackKey("Beyonce"));
check("non-latin letters survive", normalizeTrackKey("日本語") === "|日本語", normalizeTrackKey("日本語"));
check("artist and title are separate halves", normalizeTrackKey("Song", "Artist") === "artist|song");
check("a title-only row keeps the empty artist slot", normalizeTrackKey("Song") === "|song");
check("a different artist is a different key", normalizeTrackKey("Song", "A") !== normalizeTrackKey("Song", "B"));
check("a different title is a different key", normalizeTrackKey("A") !== normalizeTrackKey("B"));
check(
  "a very long title is capped",
  normalizeTrackKey("x".repeat(500)).length <= MAX_TITLE + 1,
  normalizeTrackKey("x".repeat(500)).length
);

// The real path: the public page posts the raw ICY string, the history recorder
// stores title/artist already split. Both have to agree.
const rawKey = trackRefFromRaw("Daft Punk - One More Time")?.trackKey;
check("a raw 'Artist - Title' string makes the artist|title key", rawKey === daft, rawKey);
check(
  "an em dash splits the same way an en dash does",
  trackRefFromRaw("Daft Punk — One More Time")?.trackKey === trackRefFromRaw("Daft Punk – One More Time")?.trackKey
);
check(
  "the split halves match a key built from them",
  trackRefFromRaw("Daft Punk - One More Time")?.trackKey ===
    trackRef("One More Time", "Daft Punk")?.trackKey
);
check("a title-only raw string still reads", trackRefFromRaw("Interlude")?.trackKey === "|interlude");
check("a raw title with no separator keeps it whole", trackRefFromRaw("Symphony No 9")?.artist === "");

section("Track refs · unusable input is refused, not stored");
check("an empty title is refused", trackRef("") === null);
check("a whitespace-only title is refused", trackRef("   ") === null);
check("a null-ish title is refused", trackRef(null as unknown as string) === null);
const longRef = trackRef("t".repeat(400), "a".repeat(400));
check("display copy is capped at both ends", !!longRef && longRef.title.length === MAX_TITLE && longRef.artist.length === MAX_ARTIST);
check("the key of a capped ref uses the capped copy", !!longRef && longRef.trackKey === normalizeTrackKey(longRef.title, longRef.artist));

// ---------------------------------------------------------------- cleanText
section("cleanText");
check("strips newlines and tabs", cleanText("a\nb\tc") === "a b c");
check("trims", cleanText("  a  ") === "a");
check("caps at the requested length", cleanText("abcdef", 3) === "abc");
check("null and undefined read as empty", cleanText(null) === "" && cleanText(undefined) === "");

// ------------------------------------------------------------ windows/clamps
section("Windows and clamps");
check("the 24h window is one day", hypeWindow("24h").days === 1);
check("the 30d window is thirty days", hypeWindow("30d").days === 30);
check("an unknown window falls back to the default", hypeWindow("nonsense").key === DEFAULT_WINDOW_KEY);
check("an absent window falls back to the default", hypeWindow(null).key === DEFAULT_WINDOW_KEY);
check("the default window is one of the offered ones", HYPE_WINDOWS.some((w) => w.key === DEFAULT_WINDOW_KEY));
check("every window has a label", HYPE_WINDOWS.every((w) => w.label.length > 0));

check("clampDays passes a sane value through", clampDays(14) === 14);
check("clampDays rounds", clampDays(7.6) === 8);
check("clampDays floors at one day", clampDays(0) === 1);
check("clampDays caps at the maximum", clampDays(3650) === MAX_WINDOW_DAYS);
check("clampDays replaces NaN", clampDays(Number.NaN) === 7);

check("clampLimit passes a sane value through", clampLimit(3) === 3);
check("clampLimit floors at one row", clampLimit(0) === 1);
check("clampLimit caps the board size", clampLimit(9999) === MAX_BOARD);
check("clampLimit replaces NaN with the default", clampLimit(Number.NaN) === DEFAULT_BOARD_LIMIT);

// ------------------------------------------------------------ played boards
section("Played board · airings collapse into one row per song");

const airings = [
  { title: "One More Time", artist: "Daft Punk" },
  { title: "one more time", artist: "DAFT PUNK" },
  { title: "One More Time!!", artist: "Daft Punk" },
  { title: "Around the World", artist: "Daft Punk" },
];
const played = aggregatePlays(airings);
check("three spellings of one song are one row", played.length === 2, played.length);
check("the count is the number of airings", played[0].count === 3, played[0].count);
check("the most played track sorts first", played[0].title === "One More Time", played[0]);
check("display copy is the first spelling seen", played[0].title === "One More Time" && played[0].artist === "Daft Punk");
check("a less played track follows", played[1].title === "Around the World");

const ties = aggregatePlays([
  { title: "Zebra", artist: "X" },
  { title: "Apple", artist: "X" },
]);
check("ties are broken alphabetically so a chart never flickers", ties[0].title === "Apple", ties.map((t) => t.title));

const blank = aggregatePlays([{ title: "   ", artist: "X" }, { title: "Real", artist: null }]);
check("a blank title never becomes a row", blank.length === 1 && blank[0].title === "Real", blank);
check("a missing artist is stored as empty, not null", blank[0].artist === "");

const limited = aggregatePlays(
  Array.from({ length: 40 }, (_, i) => ({ title: `Song ${i}`, artist: "A" })),
  5
);
check("the board honours its limit", limited.length === 5, limited.length);

const sameTitle = aggregatePlays([
  { title: "Hold On", artist: "A" },
  { title: "Hold On", artist: "B" },
]);
check("the same title by two artists stays two rows", sameTitle.length === 2, sameTitle.length);

const noRows = aggregatePlays([]);
check("no plays is an empty board, not an error", Array.isArray(noRows) && noRows.length === 0);

// ------------------------------------------------------------ ranked boards
section("Ranked board · database output folded once more");

const duped: BoardRow[] = [
  { trackKey: "a|one", title: "One", artist: "A", count: 2 },
  { trackKey: "a|one", title: "", artist: "", count: 3 },
  { trackKey: "b|two", title: "Two", artist: "B", count: 4 },
];
const ranked = rankBoard(duped);
check("a repeated key is summed", ranked.find((r) => r.trackKey === "a|one")?.count === 5, ranked);
check(
  "the summed row outranks the row that arrived whole",
  ranked[0].trackKey === "a|one" && ranked[1].trackKey === "b|two",
  ranked.map((r) => `${r.trackKey}=${r.count}`)
);
check("missing display copy is filled from the other row", ranked.find((r) => r.trackKey === "a|one")?.title === "One");
check("a row with no key is keyed from its title", rankBoard([{ trackKey: "", title: "Solo", artist: "A", count: 1 }])[0].trackKey === "a|solo");
check("rankBoard honours its limit", rankBoard(duped, 1).length === 1);

// ----------------------------------------------------------- merged boards
section("Merged board · played and hyped joined on the key");

const playedBoardRows: BoardRow[] = [
  { trackKey: "a|one", title: "One", artist: "A", count: 9 },
  { trackKey: "b|two", title: "Two", artist: "B", count: 2 },
];
const hypedBoardRows: BoardRow[] = [
  { trackKey: "b|two", title: "Two", artist: "B", count: 4 },
  { trackKey: "c|three", title: "Three", artist: "C", count: 7 },
];
const merged = mergeBoards(playedBoardRows, hypedBoardRows);

check("a track on both boards carries both numbers", merged.find((r) => r.trackKey === "b|two")?.plays === 2 && merged.find((r) => r.trackKey === "b|two")?.hypes === 4);
check("a played-only track keeps its plays and reads zero hypes", merged.find((r) => r.trackKey === "a|one")?.hypes === 0);
check("a hyped-only track still appears (hype needs no play)", merged.some((r) => r.trackKey === "c|three") && merged.find((r) => r.trackKey === "c|three")?.plays === 0);
check("every input track survives the join", merged.length === 3, merged.length);
check("hype outranks plays in the ordering", merged[0].trackKey === "c|three", merged.map((r) => r.trackKey));
check("then plays break the tie", merged[1].trackKey === "b|two", merged.map((r) => r.trackKey));
check("a track nobody hyped sorts last", merged[2].trackKey === "a|one");
check("the merged board honours its limit", mergeBoards(playedBoardRows, hypedBoardRows, 2).length === 2);
check("empty boards merge to an empty chart", mergeBoards([], []).length === 0);
check(
  "hypes and plays on the same key are never summed together",
  merged.find((r) => r.trackKey === "b|two")?.plays === 2 && merged.find((r) => r.trackKey === "b|two")?.hypes === 4
);

// ------------------------------------------------------- rate limit (writes)
section("Rate limit · the per-listener hype ceiling");

check("there are three windows", HYPE_LIMITS.length === 3, HYPE_LIMITS.map((w) => w.key));
check(
  "the windows get longer and looser",
  HYPE_LIMITS.every((w, i) => i === 0 || (w.windowSeconds > HYPE_LIMITS[i - 1].windowSeconds && w.limit > HYPE_LIMITS[i - 1].limit))
);
check("every window has a positive limit", HYPE_LIMITS.every((w) => w.limit > 0));
check("every window is at least a second long", HYPE_LIMITS.every((w) => w.windowSeconds >= 1));
check("window keys are unique", new Set(HYPE_LIMITS.map((w) => w.key)).size === HYPE_LIMITS.length);
check("every window is labelled for the refusal message", HYPE_LIMITS.every((w) => w.label.length > 0));
check(
  "the tightest window is the shortest one",
  HYPE_LIMITS[0].key === "minute" && HYPE_LIMITS[0].windowSeconds === 60,
  HYPE_LIMITS[0]
);
check(
  "the ledger is kept for a sane number of days",
  Number.isFinite(HYPE_LEDGER_RETENTION_DAYS) && HYPE_LEDGER_RETENTION_DAYS >= 1 && HYPE_LEDGER_RETENTION_DAYS <= 30,
  HYPE_LEDGER_RETENTION_DAYS
);

section("Retry-After · when the listener may hype again");
const t0 = 1_700_000_000_000;
check("a write made 30s ago frees up in 30s", retryAfterSeconds(t0 - 30_000, 60, t0) === 30);
check("a write about to expire frees up in 1s", retryAfterSeconds(t0 - 59_000, 60, t0) === 1);
check("a write made now frees up in a full window", retryAfterSeconds(t0, 60, t0) === 60);
check("a write older than the window never reports zero or negative", retryAfterSeconds(t0 - 120_000, 60, t0) === 1);
check("a sub-second remainder rounds up", retryAfterSeconds(t0 - 59_400, 60, t0) === 1);

section("Window evaluation · budget left, or refused");
const minute = HYPE_LIMITS[0];
check("under the limit is allowed", evaluateWindow(minute, { key: "minute", used: 9, oldestMs: t0 - 30_000 }, t0) === null);
const hit = evaluateWindow(minute, { key: "minute", used: 10, oldestMs: t0 - 30_000 }, t0);
check("exactly at the limit is refused", hit !== null && hit.key === "minute", hit);
check("the refusal says how long to wait", hit?.retryAfterSeconds === 30, hit);
check("the refusal quotes the window it broke", hit?.limit === minute.limit && hit?.used === 10, hit);
check("over the limit is refused too", evaluateWindow(minute, { key: "minute", used: 99, oldestMs: t0 - 1_000 }, t0)?.used === 99);
check("an absent reading is treated as no hypes", evaluateWindow(minute, undefined, t0) === null);
check(
  "a full window with no timestamp cannot produce a refusal",
  evaluateWindow(minute, { key: "minute", used: 50, oldestMs: null }, t0) === null
);

section("Whole-listener decision · the window that actually blocks");
const under: HypeWindowReading[] = HYPE_LIMITS.map((w) => ({ key: w.key, used: 1, oldestMs: t0 - 1_000 }));
check("inside every window is allowed", evaluateLimits(under, t0) === null);
check("no readings at all is allowed (fail open)", evaluateLimits([], t0) === null);

const minuteOnly = evaluateLimits([{ key: "minute", used: 10, oldestMs: t0 - 30_000 }], t0);
check("one exhausted window is enough to refuse", minuteOnly?.key === "minute", minuteOnly);
check("a missing reading for another window does not invent a refusal", minuteOnly?.limit === minute.limit);

const twoWindows = evaluateLimits(
  [
    { key: "minute", used: 10, oldestMs: t0 - 30_000 },
    { key: "hour", used: 60, oldestMs: t0 - 300_000 },
    { key: "day", used: 3, oldestMs: t0 - 3_600_000 },
  ],
  t0
);
check("the listener waits for the last window to clear, not the first", twoWindows?.key === "hour", twoWindows);
check("the reported wait is the longest one", twoWindows?.retryAfterSeconds === 3300, twoWindows);

const allThree = evaluateLimits(
  [
    { key: "minute", used: 10, oldestMs: t0 - 30_000 },
    { key: "hour", used: 60, oldestMs: t0 - 300_000 },
    { key: "day", used: 200, oldestMs: t0 - 3_600_000 },
  ],
  t0
);
check("a daily cap outranks the hourly one", allThree?.key === "day", allThree);
check("the daily wait is computed from the oldest daily hype", allThree?.retryAfterSeconds === 82_800, allThree);
check(
  "an exhausted window is never reported as ready now",
  HYPE_LIMITS.every((w) => {
    const one = evaluateLimits([{ key: w.key, used: w.limit, oldestMs: t0 - 1_000 }], t0);
    return one === null || one.retryAfterSeconds >= 1;
  })
);

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
