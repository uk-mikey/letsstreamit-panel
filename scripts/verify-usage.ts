#!/usr/bin/env tsx
/**
 * Listener-hours and estimated transfer (src/lib/usage.ts).
 *
 *   npx tsx scripts/verify-usage.ts
 *
 * The panel already kept a snapshot of listeners per minute. The thing this
 * checks is the arithmetic that turns those snapshots into something an operator
 * can plan with and a host can bill: seconds of listening, bytes pushed, and a
 * CSV that adds up. A unit error here is invisible on screen and wrong by a
 * factor of 8 or 1000 on an invoice, so each conversion is pinned:
 *
 *   * listener-seconds are people × seconds, and nothing is claimed for a
 *     negative or non-finite sample;
 *   * bytes are kbit/s → bytes/s (×1000/8), and a station with no bitrate claims
 *     no bytes rather than guessing;
 *   * a day is UTC, so two panels in different timezones agree on the bucket;
 *   * the CSV is decimal GB (what bandwidth is sold in) with the raw byte count
 *     beside it, and stays valid with no rows at all.
 */
import fs from "node:fs";
import path from "node:path";
import {
  formatBytes,
  formatListenerHours,
  USAGE_WINDOW_DAYS,
  usageCsv,
  usageDay,
  usageSample,
  usageSince,
  usageTotals,
} from "../src/lib/usage";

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

section("One sample");

const one = usageSample(3, 60, 128);
check("listener-seconds are people × seconds", one.listenerSeconds === 180, one);
check(
  "bytes are kbit/s → bytes/s, not kbit/s kept as bytes",
  one.bytes === Math.round((180 * 128 * 1000) / 8),
  one.bytes
);
check("the day's peak starts at the sample", one.peak === 3);
check(
  "nobody listening is zero, not an empty sample",
  (() => {
    const idle = usageSample(0, 60, 128);
    return idle.listenerSeconds === 0 && idle.bytes === 0 && idle.peak === 0;
  })(),
  usageSample(0, 60, 128)
);
check(
  "a station with no bitrate counts its time and claims no bytes",
  (() => {
    const video = usageSample(10, 60, 0);
    return video.listenerSeconds === 600 && video.bytes === 0;
  })(),
  usageSample(10, 60, 0)
);
check(
  "negative and non-finite input cannot subtract from a day",
  (() => {
    const junk = usageSample(-5, Number.NaN, Number.POSITIVE_INFINITY);
    return junk.listenerSeconds === 0 && junk.bytes === 0 && junk.peak === 0;
  })(),
  usageSample(-5, Number.NaN, Number.POSITIVE_INFINITY)
);
check(
  "a sample can never claim more than an hour, however long the tick was",
  usageSample(1, 86_400, 128).listenerSeconds === 3600
);

section("Days and windows");

check("a day is the UTC date, so every panel agrees on the bucket", usageDay(new Date("2026-11-25T23:30:00Z")) === "2026-11-25");
check(
  "the window ends today and starts 29 days earlier",
  (() => {
    const now = new Date("2026-11-25T12:00:00Z");
    return usageSince(now, 30) === "2026-10-27" && usageSince(now, 1) === "2026-11-25";
  })(),
  usageSince(new Date("2026-11-25T12:00:00Z"), 30)
);
check("the default window is the month the card shows", USAGE_WINDOW_DAYS === 30);

section("Totals and formatting");

const rows = [
  { day: "2026-11-25", listenerSeconds: 3600, bytes: 1_000_000_000, peak: 40 },
  { day: "2026-11-24", listenerSeconds: 1800, bytes: 500_000_000, peak: 65 },
  { day: "2026-11-23", listenerSeconds: 0, bytes: 0, peak: 0 },
];
const totals = usageTotals(rows);
check("seconds and bytes are summed", totals.listenerSeconds === 5400 && totals.bytes === 1_500_000_000, totals);
check("the peak is the best day, not the sum", totals.peak === 65, totals.peak);
check("an empty window totals to zero", usageTotals([]).peak === 0);
check("hours read as a decimal", formatListenerHours(5400) === "1.5 h", formatListenerHours(5400));
check("almost nothing reads as zero, not as a rounding error", formatListenerHours(60) === "0 h");
check("GB is decimal, as bandwidth is sold", formatBytes(1_500_000_000) === "1.5 GB", formatBytes(1_500_000_000));
check("a small month reads in MB instead of 0.0 GB", formatBytes(5_000_000) === "5.0 MB", formatBytes(5_000_000));
check("no transfer is a dash, not a zero", formatBytes(0) === "—");

section("The CSV an operator exports");

const csv = usageCsv(rows);
const lines = csv.trimEnd().split("\n");
check(
  "it starts with the column names a spreadsheet expects",
  lines[0] === "day,listener_hours,peak_listeners,estimated_transfer_gb,estimated_bytes",
  lines[0]
);
check("it has one line per day", lines.length === 4, lines.length);
check("hours carry two decimals", lines[1] === "2026-11-25,1.00,40,1.000,1000000000", lines[1]);
check("every line has the same five columns", lines.every((line) => line.split(",").length === 5));
check("an empty window still produces a valid file", usageCsv([]) === `${lines[0]}\n`);
check("the file ends with a newline", csv.endsWith("\n"));

section("The panel actually records and serves it");

const scheduler = fs.readFileSync(path.join(process.cwd(), "src/lib/scheduler.ts"), "utf8");
check(
  "the scheduler records each tick's sample",
  scheduler.includes("recordUsage(") && scheduler.includes("usageSample(")
);
check(
  "and the sample's span is the scheduler's own interval",
  /const TICK_MS = 60_000;/.test(scheduler) &&
    scheduler.includes("const TICK_SECONDS = TICK_MS / 1000;") &&
    scheduler.includes("setInterval(tick, TICK_MS)")
);
check(
  "a video station's sample carries no invented bitrate",
  /st\.kind === "video" \? 0 : stationBitrate\(/.test(scheduler)
);
const route = fs.readFileSync(
  path.join(process.cwd(), "src/app/api/stations/[id]/usage/route.ts"),
  "utf8"
);
check(
  "only the station's owner can read the numbers",
  route.includes("requireStationApi(id, { owner: true })")
);
check("the CSV is served as a download with a no-store cache", route.includes("text/csv") && route.includes("no-store"));
check(
  "the schema and its migration exist, so a fresh install has the table",
  fs.existsSync(path.join(process.cwd(), "drizzle/0044_station_usage.sql")) &&
    fs.readFileSync(path.join(process.cwd(), "src/lib/schema.ts"), "utf8").includes('pgTable(\n  "station_usage"')
);
check(
  "the analytics tab shows the totals and links the export",
  fs
    .readFileSync(path.join(process.cwd(), "src/app/dashboard/stations/[id]/analytics/page.tsx"), "utf8")
    .includes("usage?format=csv")
);

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
