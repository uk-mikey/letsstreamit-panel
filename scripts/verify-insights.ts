#!/usr/bin/env tsx
/**
 * Checks for the insights pack's pure logic — the parts where a quiet mistake
 * would show up as a wrong number rather than a crash:
 *
 *   - tune-out payload validation and the session-length distribution
 *   - harmonic ordering (key/tempo reading and the walk itself)
 *   - the player's session clock
 *   - digest scheduling and the email it builds
 *   - listen-later and sponsor-link validation
 *   - rights period/CSV shape
 *   - the status badge SVG (including escaping and the accent whitelist)
 *   - show notes from a tracklist
 *
 *   npx tsx scripts/verify-insights.ts
 *
 * Database-backed parts are exercised by their own routes/UI; nothing here opens
 * a connection.
 */

import { earlyExitSentence, parseTuneOut, sessionBuckets, type TuneOutReport } from "../src/lib/tune-out";
import { bpmDistance, canFlow, harmonicOrder, keyDistance, parseKey, transitionCost } from "../src/lib/harmonic";
import { ListenerSession } from "../src/lib/player-session";
import { digestDue, digestText, rightsDue, upcomingShows, weekdayIndex, type DigestSettings } from "../src/lib/digest";
import { parseSave, safePath } from "../src/lib/listen-later";
import { parseCreate, parseSpotIds, portalRange } from "../src/lib/sponsor-portal";
import { monthRange, rightsCsv, rightsFileName, rightsSummary } from "../src/lib/rights";
import { safeAccent, statusBadgeSvg } from "../src/lib/station-status";
import { buildShowNotes } from "../src/lib/shownotes";
import { auditLabel } from "../src/lib/audit";
import { QC_ISSUES, issuesOf } from "../src/lib/library-qc";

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

// ------------------------------------------------------------ tune-out input
section("Tune-out · a public route must reject what a player cannot send");

const valid = {
  sessionKey: "abc123def456",
  seconds: 240,
  trackTitle: "One More Time",
  trackArtist: "Daft Punk",
  trackOffsetSecs: 42,
  reason: "closed",
};
const parsed = parseTuneOut(valid);
check("a real report is accepted", Boolean(parsed.value), parsed.error);
check("its fields survive", parsed.value?.sessionKey === "abc123def456" && parsed.value?.seconds === 240);
check("an unknown reason falls back to 'closed'", parseTuneOut({ ...valid, reason: "hacked" }).value?.reason === "closed");
check("a short session key is refused", !parseTuneOut({ ...valid, sessionKey: "abc" }).value);
check("a key with punctuation is refused", !parseTuneOut({ ...valid, sessionKey: "abc123!!" }).value);
check("negative seconds are refused", !parseTuneOut({ ...valid, seconds: -1 }).value);
check("a session longer than a day is refused", !parseTuneOut({ ...valid, seconds: 90_000 }).value);
check("a non-object body is refused", !parseTuneOut("hello").value && !parseTuneOut([]).value);
check("a missing body is refused", !parseTuneOut(null).value);
const future = new Date(Date.now() + 3_600_000).toISOString();
check("a start time in the future is dropped", parseTuneOut({ ...valid, startedAt: future }).value?.startedAt === null);
const old = new Date(Date.now() - 5 * 86_400_000).toISOString();
check("a start time older than a day is dropped", parseTuneOut({ ...valid, startedAt: old }).value?.startedAt === null);
const recent = new Date(Date.now() - 60_000).toISOString();
check("a plausible start time is kept", parseTuneOut({ ...valid, startedAt: recent }).value?.startedAt instanceof Date);
check("long titles are truncated, not rejected", (parseTuneOut({ ...valid, trackTitle: "x".repeat(500) }).value?.trackTitle.length ?? 0) === 200);

// -------------------------------------------------------- session buckets
section("Tune-out · the distribution adds up and means what it says");

const buckets = sessionBuckets({ sessions: 10, under1: 4, under5: 7, under15: 9, under30: 10 });
check("five buckets", buckets.length === 5);
check("they sum to the session count", buckets.reduce((n, b) => n + b.sessions, 0) === 10, buckets.map((b) => b.sessions));
check("the first bucket is the sub-minute ones", buckets[0].sessions === 4);
check("the middle bucket is a difference, not a total", buckets[1].sessions === 3, buckets[1]);
check("the last bucket catches the rest", buckets[4].sessions === 0);
const empty = sessionBuckets({ sessions: 0, under1: 0, under5: 0, under15: 0, under30: 0 });
check("no sessions means no percentages", empty.every((b) => b.share === 0));

const sampleReport: TuneOutReport = {
  sessions: 0,
  averageSeconds: 0,
  buckets: empty,
  earlyShare: 0,
  leakers: [],
  keepers: [],
};
check("an empty report says so instead of dividing by zero", earlyExitSentence(sampleReport).includes("No ended sessions"));
check(
  "a non-empty report names the share",
  earlyExitSentence({ ...sampleReport, sessions: 20, earlyShare: 35 }).includes("35%")
);

// -------------------------------------------------------------- harmonic
section("Harmonic · reading the key tag");

check("Camelot 8A is A minor", parseKey("8A")?.camelot === 8 && parseKey("8A")?.minor === true);
check("Camelot 8B is C major", parseKey("8B")?.camelot === 8 && parseKey("8B")?.minor === false);
check("'Am' reads as A minor", parseKey("Am")?.camelot === 8 && parseKey("Am")?.minor === true);
check("'A minor' reads the same", parseKey("A minor")?.camelot === 8);
check("'C' reads as C major", parseKey("C")?.camelot === 8 && parseKey("C")?.minor === false);
check("'F#maj' reads as F# major (2B)", parseKey("F#maj")?.camelot === 2);
check("'Db' is the same key as C# (3B)", parseKey("Db")?.camelot === 3);
check("out-of-range Camelot is refused", parseKey("13A") === null);
check("nonsense is refused", parseKey("banana") === null);
check("an empty tag is unknown", parseKey("") === null && parseKey(null) === null);

check("same key costs nothing", keyDistance(parseKey("8A"), parseKey("8A")) === 0);
check("relative major/minor costs half", keyDistance(parseKey("8A"), parseKey("8B")) === 0.5);
check("a neighbour on the wheel costs one", keyDistance(parseKey("8A"), parseKey("9A")) === 1);
check("far keys cost more", keyDistance(parseKey("8A"), parseKey("3A")) === 2);
check("an unknown key is neutral", keyDistance(null, parseKey("8A")) === 0.75);

check("the same tempo costs nothing", bpmDistance(120, 120) === 0);
check("a small tempo step is small", bpmDistance(120, 124) < 0.06, bpmDistance(120, 124));
check("a large tempo step is large", bpmDistance(90, 150) > 0.6, bpmDistance(90, 150));
check("half/double time is one octave, not a match", Math.abs(bpmDistance(90, 180) - 1) < 1e-9);
check("missing tempo falls back to neutral", bpmDistance(null, 120) === 0.35);

const smooth = harmonicOrder(
  [
    { id: "fast-minor", bpm: 128, key: "8A" },
    { id: "same", bpm: 127, key: "8A" },
    { id: "slow-major", bpm: 90, key: "3B" },
    { id: "near", bpm: 126, key: "9A" },
  ],
  { startBpm: 127, startKey: "8A" }
);
check("the walk starts on the track closest to what is on air", smooth[0].id === "same", smooth.map((t) => t.id));
check("it keeps every track", smooth.length === 4 && new Set(smooth.map((t) => t.id)).size === 4);
check("then takes the one that matches it exactly", smooth[1].id === "fast-minor", smooth.map((t) => t.id));
check("the odd one out is last", smooth[3].id === "slow-major", smooth.map((t) => t.id));

const rawOrder = [
  { id: "a", bpm: 120, key: "8A" },
  { id: "b", bpm: 175, key: "3B" },
  { id: "c", bpm: 122, key: "8A" },
];
const costOf = (order: { id: string; bpm?: number | null; key?: string | null }[]) =>
  order.slice(1).reduce((sum, track, i) => sum + transitionCost(order[i], track), 0);
check("ordering never makes the set jumpier", costOf(harmonicOrder(rawOrder)) <= costOf(rawOrder) + 1e-9);
check("two tracks are left alone", harmonicOrder([rawOrder[0], rawOrder[1]]).map((t) => t.id).join() === "a,b");
check("nothing analysed means nothing to flow", !canFlow([{ id: "a", bpm: null, key: null }, { id: "b" }]));
check("one analysed track is still not a flow", !canFlow([{ id: "a", bpm: 120 }, { id: "b" }]));
check("two are", canFlow([{ id: "a", bpm: 120 }, { id: "b", bpm: 121 }]));

// -------------------------------------------------------- player session
section("Player · one session reports its own length");

const s = new ListenerSession("key-1", 1_000);
check("nothing listened yet", s.listened(1_000) === 0);
s.play(1_000);
s.track("Song A", "Artist", 1_000);
check("a minute of audio is a minute", s.listened(61_000) === 60);
s.pause(61_000);
check("paused time is not listening time", s.listened(121_000) === 60);
s.play(121_000);
check("resuming continues the clock", s.listened(151_000) === 90);
const ended = s.end("closed", 151_000);
check("ending reports the listened seconds", ended?.seconds === 90, ended?.seconds);
check("it carries what was on air", ended?.trackTitle === "Song A" && ended?.trackArtist === "Artist");
check("the track offset is clamped to the session", (ended?.trackOffsetSecs ?? 0) <= (ended?.seconds ?? 0));
check("the start time is an ISO stamp", typeof ended?.startedAt === "string" && ended.startedAt.endsWith("Z"));
const blip = new ListenerSession("key-2", 0);
blip.track("Song", "", 0);
check("a two-second listen is not recorded", blip.end("closed", 2_000) === null);
const changer = new ListenerSession("key-3", 0);
changer.track("Song A", "", 0);
changer.track("Song B", "", 100_000);
check("a track change restarts the offset", (changer.end("stop", 130_000)?.trackOffsetSecs ?? 999) === 30);

// ---------------------------------------------------------------- digest
section("Digest · noon Monday, once a week");

check("weekday index is Monday-based", weekdayIndex(new Date("2026-11-02T09:00:00Z")) === 0);
check("Sunday is 6", weekdayIndex(new Date("2026-11-08T09:00:00Z")) === 6);

const settings: DigestSettings = {
  digestEnabled: true,
  digestDay: 0,
  digestHour: 9,
  digestLastSentAt: null,
  aiSummary: false,
  rightsEnabled: false,
  rightsLastSentAt: null,
};
const monday10 = new Date("2026-11-02T10:00:00Z");
check("it fires on its day after its hour", digestDue(settings, monday10));
check("not before its hour", !digestDue(settings, new Date("2026-11-02T08:00:00Z")));
check("not on another day", !digestDue(settings, new Date("2026-11-03T10:00:00Z")));
check("switched off means never", !digestDue({ ...settings, digestEnabled: false }, monday10));
check(
  "six days later it is not due again",
  !digestDue({ ...settings, digestLastSentAt: new Date("2026-10-28T10:00:00Z") }, monday10)
);
check(
  "a week later it is",
  digestDue({ ...settings, digestLastSentAt: new Date("2026-10-26T10:00:00Z") }, monday10)
);

const rights: DigestSettings = { ...settings, digestEnabled: false, rightsEnabled: true };
check("the rights report fires on the 1st after 06:00", rightsDue(rights, new Date("2026-12-01T07:00:00Z")));
check("not on another day", !rightsDue(rights, new Date("2026-12-02T07:00:00Z")));
check("not before 06:00", !rightsDue(rights, new Date("2026-12-01T05:00:00Z")));
check("not twice in a month", !rightsDue({ ...rights, rightsLastSentAt: new Date("2026-11-20T07:00:00Z") }, new Date("2026-12-01T07:00:00Z")));

const shows = upcomingShows(
  [
    { title: "Morning", dayOfWeek: 0, startMinute: 540, endMinute: 660, djName: "Ada" },
    { title: "Late", dayOfWeek: 3, startMinute: 1320, endMinute: 1440 },
  ],
  monday10
);
check("today's show is labelled today", shows[0]?.day === "Today", shows[0]);
check("the times are printed", shows[0]?.start === "09:00" && shows[0]?.end === "11:00", shows[0]);
check("a later show keeps its weekday", shows[1]?.day === "Thursday", shows[1]);
check("its DJ is carried when known", shows[0]?.dj === "Ada");
const nextWeek = upcomingShows([{ title: "X", dayOfWeek: 0, startMinute: 0, endMinute: 60 }], new Date("2026-11-03T10:00:00Z"));
check("a show later in the seven days still appears, once", nextWeek.length === 1 && nextWeek[0].day === "Monday", nextWeek);

const email = digestText({
  stationName: "Kiosk FM",
  tagline: "All night, all right",
  url: "https://radio.example/s/kiosk",
  isLive: true,
  shows,
  episodes: [{ title: "Episode 12", when: "2026-10-30", url: "https://radio.example/s/kiosk/episodes" }],
  tracks: [{ title: "One More Time", artist: "Daft Punk", plays: 7 }],
});
check("the subject names the station", email.subject.startsWith("Kiosk FM"));
check("the body says it is on air", email.text.includes("On air now"));
check("it lists the shows", email.text.includes("SHOWS THIS WEEK") && email.text.includes("Morning"));
check("it lists episodes and their links", email.text.includes("FRESH EPISODES") && email.text.includes("Episode 12"));
check("it lists the most played", email.text.includes("MOST PLAYED") && email.text.includes("Daft Punk"));
check("it has a way off the list", email.text.toLowerCase().includes("unsubscribe"));
check("no triple blank lines", !email.text.includes("\n\n\n"));

// --------------------------------------------------------- listen later
section("Listen later · no off-site links in a dashboard");

check("an app path is fine", safePath("/s/kiosk/episodes#abc") === "/s/kiosk/episodes#abc");
check("a scheme is refused", safePath("javascript:alert(1)") === null);
check("a protocol-relative host is refused", safePath("//evil.example/x") === null);
check("a full URL is refused", safePath("https://evil.example/x") === null);
check("whitespace is refused", safePath("/s/kiosk episodes") === null);

const save = parseSave({
  stationId: null,
  kind: "recording",
  refId: "0b1e4b6e-1111-2222-3333-444455556666",
  title: "Show 12",
  subtitle: "Kiosk FM",
  href: "/s/kiosk/episodes#12",
  offlineUrl: "/api/stations/abc/audio/recording/12",
});
check("a valid save is accepted", Boolean(save.value), save.error);
check("an unknown kind is refused", !parseSave({ kind: "video", refId: "abc", title: "x", href: "/x" }).value);
check("a missing title is refused", !parseSave({ kind: "episode", refId: "abc", title: " ", href: "/x" }).value);
check("a bad offline URL is refused", !parseSave({ kind: "episode", refId: "abc", title: "x", href: "/x", offlineUrl: "http://e/x" }).value);

// ---------------------------------------------------------- sponsor links
section("Sponsor links · scoped to real spots");

check("valid ids survive", parseSpotIds("0b1e4b6e-1111-2222-3333-444455556666, junk").length === 1);
check("an empty list is empty", parseSpotIds("").length === 0);
check("null is empty", parseSpotIds(null).length === 0);

const link = parseCreate({ sponsor: "Acme", contactNote: "Hi", days: 30, spotIds: [] });
check("a link needs a sponsor", !parseCreate({}).value);
check("a valid one is built", link.value?.sponsor === "Acme" && link.value.days === 30, link.value);
check("an absurd expiry is refused", !parseCreate({ sponsor: "Acme", days: 5000 }).value);
check("days are clamped to a number", parseCreate({ sponsor: "Acme", days: "30" }).value?.days === 30);
check("jingles are on unless turned off", link.value?.includeJingles === true);
check("turned off stays off", parseCreate({ sponsor: "A", includeJingles: false }).value?.includeJingles === false);
check("the report window ends now", Math.abs(portalRange(7).to.getTime() - Date.now()) < 5_000);
check("and starts seven days back", Math.abs(portalRange(7).from.getTime() - (Date.now() - 7 * 86_400_000)) < 5_000);

// ---------------------------------------------------------------- rights
section("Rights · a calendar month, with ISRCs where known");

const march = monthRange(new Date("2026-03-17T12:00:00Z"));
check("the month starts on the 1st", march.from.toISOString().startsWith("2026-03-01T00:00"));
check("and ends on the last day", march.to.toISOString().startsWith("2026-03-31T23:59"));
const february = monthRange(new Date("2024-02-10T00:00:00Z"));
check("leap February ends on the 29th", february.to.toISOString().startsWith("2024-02-29"));

const csv = rightsCsv(
  { name: "Kiosk FM", slug: "kiosk-fm" },
  march,
  [
    { artist: "Daft Punk", title: "One More Time", isrc: "USUM71607763", plays: 4, firstPlayed: new Date("2026-03-02T08:00:00Z"), lastPlayed: new Date("2026-03-09T08:00:00Z") },
    { artist: "", title: "Untagged", isrc: "", plays: 1, firstPlayed: new Date("2026-03-03T08:00:00Z"), lastPlayed: new Date("2026-03-03T08:00:00Z") },
  ]
);
check("the header names the identifiers", csv.split("\r\n")[0].includes("ISRC"));
check("a known ISRC is printed", csv.includes("USUM71607763"));
check("one row per title", csv.trim().split("\r\n").length === 3);
check("a missing ISRC is blank, not invented", csv.includes("Untagged,,,1") || csv.split("\r\n")[2].split(",")[5] === "");
check("the filename carries the month", rightsFileName({ slug: "kiosk-fm", name: "Kiosk" }, march) === "kiosk-fm-rights-2026-03.csv");
check("the summary counts missing ISRCs", rightsSummary([{ artist: "", title: "Untagged", isrc: "", plays: 1, firstPlayed: new Date(), lastPlayed: new Date() }]).includes("no ISRC"));
check("an empty month says so", rightsSummary([]).includes("No plays"));

// ---------------------------------------------------------- status badge
section("Status badge · an SVG safe enough to embed");

check("only #rrggbb accents survive", safeAccent("#ff6a1a") === "#ff6a1a" && safeAccent('"><script>') === "#ff6a1a");
check("a null accent falls back", safeAccent(null).length === 7);
const liveBadge = statusBadgeSvg({ name: "Kiosk FM", live: true, listeners: 1240, accent: "#ff6a1a" });
check("it says live and how many", liveBadge.includes("LIVE") && liveBadge.includes("1,240"));
check("it uses the station accent", liveBadge.includes("#ff6a1a"));
check("it declares a size", liveBadge.includes('height="36"') && /width="\d+"/.test(liveBadge));
const offBadge = statusBadgeSvg({ live: false });
check("off air is grey, not accent", offBadge.includes("OFF AIR") && !offBadge.includes("#ff6a1a"));
const hostile = statusBadgeSvg({ name: '<script>alert("x")</script>', live: false });
check("a station name cannot break out of the XML", !hostile.includes("<script>") && hostile.includes("&lt;script&gt;"));

// ------------------------------------------------------------ show notes
section("Show notes · deterministic, ordered, honest about repeats");

const notes = buildShowNotes({
  title: "Morning Show",
  airedAt: new Date("2026-11-01T09:00:00Z"),
  durationSecs: 3725,
  tracks: [
    { artist: "A", title: "First", offsetSecs: 0 },
    { artist: "B", title: "Second", offsetSecs: 215 },
    { artist: "A", title: "First", offsetSecs: 4000 },
  ],
});
check("the show title and date are the heading", notes.startsWith("Morning Show — 2026-11-01"));
check("the running time is formatted", notes.includes("1:02:05"));
check("the set list is in time order", notes.indexOf("0:00") < notes.indexOf("3:35"), notes);
check("a repeated track is called out", notes.includes("PLAYED MORE THAN ONCE") && notes.includes("×2"));
check("the artist count is right", notes.includes("2 artists"), notes);
check("running it twice gives the same text", notes === buildShowNotes({ title: "Morning Show", airedAt: new Date("2026-11-01T09:00:00Z"), durationSecs: 3725, tracks: [{ artist: "A", title: "First", offsetSecs: 0 }, { artist: "B", title: "Second", offsetSecs: 215 }, { artist: "A", title: "First", offsetSecs: 4000 }] }));
check(
  "no history means no invented notes",
  buildShowNotes({ title: "X", airedAt: new Date("2026-11-01T00:00:00Z"), durationSecs: null, tracks: [] }).includes("No track history")
);
check(
  "long shows are capped but counted",
  buildShowNotes({
    title: "Long",
    airedAt: new Date("2026-11-01T00:00:00Z"),
    durationSecs: null,
    tracks: Array.from({ length: 130 }, (_, i) => ({ artist: "A", title: `T${i}`, offsetSecs: i * 60 })),
  }).includes("and 10 more")
);

// --------------------------------------------------------------- labels
section("Labels · the trail and the QC vocabulary");

check("an audit action reads as words", auditLabel("station.settings") === "Station settings");
check("media reads plainly", auditLabel("media.delete") === "Media delete");
check("an empty action still reads", auditLabel("").length > 0);
check("the QC vocabulary is fixed", QC_ISSUES.includes("duplicate") && QC_ISSUES.includes("quiet"));
check("known issues parse", issuesOf("quiet,clipped").join() === "quiet,clipped");
check("unknown issues are dropped", issuesOf("quiet,hacked").join() === "quiet");
check("an empty string has no issues", issuesOf("").length === 0 && issuesOf(null).length === 0);

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
