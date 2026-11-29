#!/usr/bin/env tsx
/**
 * Spots during live shows: the wait/break/skip decision, its accounting, and
 * what the panel says about it.
 *
 *   npx tsx scripts/verify-spot-live.ts
 *
 * The rule the writer must obey: **no proof-of-play row, no `plays` increment,
 * no interval advance unless the AutoDJ is the source listeners hear.** The
 * decisions live in src/lib/spot-policy.ts; these checks exercise them as a
 * table of cases, then pin the wiring so the writes cannot drift into the held
 * path, and confirm the Liquidsoap source tree has not been touched (live
 * insertion does not exist, so `break` must not pretend it does).
 */
import fs from "node:fs";
import path from "node:path";
import { PgDialect } from "drizzle-orm/pg-core";
import { spotClaimSql, spotIsDue } from "../src/lib/spot-campaigns";
import { serialiseByStation } from "../src/lib/station-lock";
import {
  livePolicyChoice,
  livePolicyLabel,
  livePolicyOf,
  spotGate,
  spotPauseNotice,
} from "../src/lib/spot-policy";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean): void {
  checks += 1;
  if (ok) console.log(`  ok    ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL  ${name}`);
  }
}

function section(title: string): void {
  console.log(`\n${title}`);
}

const read = (file: string): string => fs.readFileSync(path.join(process.cwd(), file), "utf8");

section("The policy stored on a spot");

check("wait, break and skip are recognised", livePolicyOf("wait") === "wait" && livePolicyOf("break") === "break" && livePolicyOf("skip") === "skip");
check("anything else is the conservative wait", ["nuke", "", undefined, null, "SKIP"].every((v) => livePolicyOf(v) === "wait"));

section("The spots form stores only wait and skip");

check("wait and skip are storable", livePolicyChoice("wait") === "wait" && livePolicyChoice("skip") === "skip");
check("break is refused while it does nothing", livePolicyChoice("break") === "wait");
check("junk falls back to wait", livePolicyChoice("nuke") === "wait" && livePolicyChoice(undefined) === "wait");
check("the list labels each policy", livePolicyLabel("wait") === "holds for live shows" && livePolicyLabel("skip") === "skips live-show intervals" && livePolicyLabel("break").includes("pending"));

const formPage = read("src/app/dashboard/stations/[id]/rotation/page.tsx");
check("the spot form posts the choice", formPage.includes('name="livePolicy"'));
check("it offers wait and skip", formPage.includes('value="wait"') && formPage.includes('value="skip"'));
check("and not break", !/value="break"/.test(formPage));
check("the action stores the parsed choice", formPage.includes('livePolicy: livePolicyChoice(formData.get("livePolicy"))'));
check("the spot list shows the policy", formPage.includes("livePolicyLabel(livePolicyOf(s.livePolicy))"));

section("What a due spot may do");

check("an audible AutoDJ airs a spot whatever the policy", (["wait", "break", "skip"] as const).every((p) => spotGate(true, p) === "air"));
check("wait holds during a live show", spotGate(false, "wait") === "hold");
check("break holds until live insertion exists", spotGate(false, "break") === "hold");
check("skip gives the interval to the show", spotGate(false, "skip") === "skip");

section("What the panel says while spots are not airing");

const liveDue = (title: string, policy: "wait" | "break" | "skip", autoDjRunning = true) =>
  spotPauseNotice({ hasSpots: true, autoDjRunning, autoDjAudible: false, due: { title, policy } });
const liveIdle = (autoDjRunning = true) =>
  spotPauseNotice({ hasSpots: true, autoDjRunning, autoDjAudible: false, due: null });

check("nothing with no enabled spots", spotPauseNotice({ hasSpots: false, autoDjRunning: true, autoDjAudible: false, due: { title: "Acme", policy: "wait" } }) === null);
check("nothing while the AutoDJ is audible", spotPauseNotice({ hasSpots: true, autoDjRunning: true, autoDjAudible: true, due: { title: "Acme", policy: "wait" } }) === null);

const held = liveDue("Acme sponsor read", "wait");
check("a held spot is flagged and named", held?.badge === "held — live show on air" && !!held.text.includes("Acme sponsor read"));
check("and says it airs, counted, after the show", !!held?.text.includes("after the show") && !!held?.text.includes("counted"));
check("break is explained as not available yet", !!liveDue("Acme", "break")?.text.includes("not available yet"));
const skipped = liveDue("Acme", "skip");
check("skip is flagged as skipped, not held", skipped?.badge === "skipped — live show on air");
check("and says nothing is queued or counted", !!skipped?.text.includes("Nothing is queued or counted"));
check("with no spot due it still says spots are paused", liveIdle()?.badge === "paused — live show on air");

const engineDue = liveDue("Acme", "wait", false);
check("a stopped AutoDJ is not reported as a live show", engineDue?.badge === "paused — AutoDJ not running" && !engineDue.text.includes("live show"));
check("nor with nothing due", liveIdle(false)?.badge === "paused — AutoDJ not running");
check("and both say how to resume", !!engineDue?.text.includes("Start the AutoDJ") && !!liveIdle(false)?.text.includes("Start the AutoDJ"));

section("The writer counts only an airing");

const rotation = read("src/lib/rotation.ts");
const spotBlock = rotation.slice(rotation.indexOf("const dueSpot"), rotation.indexOf("Approved song requests"));
const skipAt = spotBlock.indexOf('gate === "skip"');
const airAt = spotBlock.indexOf('gate === "air"');
// The airing branch's claim (the skip branch has the other one, earlier).
const claimAt = spotBlock.indexOf("await claimDue(true)");
const wonAt = spotBlock.indexOf("if (won)");
const appendAt = spotBlock.indexOf("append(");
const insertAt = spotBlock.indexOf("insert(spotPlays)");

check("the gate reads the engine's own track file", rotation.includes('spotGate(playing !== "", livePolicyOf(dueSpot.spot.livePolicy))'));
check("the skip branch comes first and exists", skipAt >= 0 && skipAt < airAt);
check("skip claims the interval without counting", (() => {
  const branch = spotBlock.slice(skipAt, airAt);
  return branch.includes("claimDue(false)") && !branch.includes("append(") && !branch.includes("spotPlays");
})());
check("an airing claims with a counted play", spotBlock.slice(airAt).includes("claimDue(true)"));
check("the claim is taken before anything is queued", claimAt > airAt && appendAt > claimAt);
check("the file and the play row are written only by the winner", wonAt > claimAt && appendAt > wonAt && insertAt > appendAt);
check("there is one play row per airing", (spotBlock.match(/insert\(spotPlays\)/g) ?? []).length === 1);
check("the block does not write the row itself", !/\.update\(spots\)|\.delete\(/.test(spotBlock));
check("two claims exist: skip and air", (spotBlock.match(/await claimDue\(/g) ?? []).length === 2);
check("both use the instant the due test used", rotation.includes("nextDueSpot(st.id, dueAt)") && rotation.includes("now: dueAt"));

section("The claim is atomic");

const at = new Date("2026-01-01T12:00:00.000Z");
const minutesAgo = (n: number) => new Date(at.getTime() - n * 60_000);
check("a spot is due at its cutoff and not one millisecond inside it", spotIsDue(minutesAgo(30), 30, at) && !spotIsDue(new Date(minutesAgo(30).getTime() + 1), 30, at));
check("a spot that never aired is due", spotIsDue(null, 30, at));
check("a row with no interval means 30 minutes", spotIsDue(minutesAgo(30), 0, at) && !spotIsDue(minutesAgo(29), 0, at));

const dialect = new PgDialect();
const airing = dialect.sqlToQuery(
  spotClaimSql({ stationId: "st-1", spotId: "sp-1", intervalMinutes: 30, count: true, now: at })
);
check("one conditional UPDATE, returning only the winner", /^UPDATE spots/.test(airing.sql) && airing.sql.includes("RETURNING id"));
check("it matches only a due spot of that station", /last_played_at IS NULL OR last_played_at <= \$\d/.test(airing.sql) && /station_id = \$\d/.test(airing.sql));
check("an airing counts the play in the same statement", /plays = plays \+ \$\d/.test(airing.sql) && airing.params[1] === 1);
check("five parameters, ids not interpolated, cutoff one interval back", (() => {
  const p = airing.params;
  return (
    p.length === 5 &&
    p[2] === "sp-1" &&
    p[3] === "st-1" &&
    p[4] instanceof Date &&
    (p[4] as Date).getTime() === at.getTime() - 30 * 60_000
  );
})());
const skipClaim = dialect.sqlToQuery(
  spotClaimSql({ stationId: "st-1", spotId: "sp-1", intervalMinutes: 30, count: false, now: at })
);
check("a skip is the same claim with no play counted", skipClaim.sql === airing.sql && skipClaim.params[1] === 0);
check("the due test asks the shared rule", read("src/lib/spot-campaigns.ts").includes("spotIsDue(spot.lastPlayedAt, spot.intervalMinutes, now)"));

async function verifySerialisation(): Promise<void> {
  section("Overlapping rotations are serialised per station");
  check("the rotation entry point is the serialised one", rotation.includes("serialiseByStation(st.id"));
  check(
    "the builder itself is private",
    rotation.includes("async function refreshRotationNow(") && !rotation.includes("export async function refreshRotationNow(")
  );
  check(
    "a rebuild and a tick reach it the same way",
    read("src/app/api/stations/[id]/playlists/route.ts").includes("refreshRotationFor(st.id, { rebuild: true })") &&
      read("src/lib/scheduler.ts").includes("refreshRotation(st as unknown as StationRow)")
  );

  // One station, two runs: the second must not start while the first is in
  // flight, and both must still get their own result.
  const order: string[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const firstRun = serialiseByStation("lock-a", async () => {
    order.push("first:start");
    await held;
    return "first";
  });
  const secondRun = serialiseByStation("lock-a", async () => {
    order.push("second:start");
    return "second";
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  check("a run in flight keeps the next one waiting", order.join(",") === "first:start");
  release();
  check("both callers get their own result", (await firstRun) === "first" && (await secondRun) === "second");
  check("the second started only after the first finished", order.join(",") === "first:start,second:start");

  // Different stations are independent: one in flight must not block another.
  let otherStationRan = false;
  let releaseHeld: () => void = () => {};
  const heldB = new Promise<void>((resolve) => {
    releaseHeld = resolve;
  });
  const blocked = serialiseByStation("lock-b", async () => {
    await heldB;
  });
  const free = serialiseByStation("lock-c", async () => {
    otherStationRan = true;
  });
  await free;
  check("another station is not blocked", otherStationRan);
  releaseHeld();
  await blocked;

  // A failed run must not wedge the station's queue.
  let recovered = false;
  await serialiseByStation("lock-d", async () => {
    throw new Error("boom");
  }).catch(() => {});
  await serialiseByStation("lock-d", async () => {
    recovered = true;
  });
  check("a failed run does not block the station", recovered);
}

section("The panel shows it without side effects");

const status = read("src/lib/spot-live-status.ts");
check("the Rotation tab asks for the status", formPage.includes("spotLiveStatus(st,"));
check("and renders the badge and the sentence", formPage.includes("spotStatus.pause.badge") && formPage.includes("spotStatus.pause.text"));
check("the status reads the writer's audible signal", status.includes("playingFile(st) !=="));
check("its due spot", status.includes("nextDueSpot(st.id)"));
check("and the spot's own policy", status.includes("livePolicyOf(due.spot.livePolicy)"));
check("the status module never writes", !/db\(\)\.(update|insert|delete)/.test(status));

section("The source tree is untouched");

const streams = read("src/lib/streams.ts");
check("no spot source was added", !streams.includes('request.queue(id="spots"'));
check("no spot command was added", !streams.includes("panel.spot") && !rotation.includes("panel.spot"));

section("The column and the one writer");

check("the migration adds live_policy with the safe default", /ADD COLUMN IF NOT EXISTS live_policy text NOT NULL DEFAULT 'wait'/.test(read("drizzle/0046_spot_live_policy.sql")));
check("the schema declares it", read("src/lib/schema.ts").includes('livePolicy: text("live_policy").notNull().default("wait")'));
check("campaign caps count the same rows", read("src/lib/spot-campaigns.ts").includes("spotPlays"));
check("spot_plays has exactly one writer", (() => {
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(path.join(process.cwd(), dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(rel);
      else if (/\.(ts|tsx)$/.test(entry.name) && /insert\(spotPlays\)/.test(read(rel))) hits.push(rel);
    }
  };
  walk("src");
  return hits.length === 1 && hits[0] === "src/lib/rotation.ts";
})());

void verifySerialisation().then(
  () => {
    console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    process.exit(failures === 0 ? 0 : 1);
  },
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
