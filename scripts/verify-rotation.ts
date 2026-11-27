#!/usr/bin/env tsx
/**
 * Checks for the rotation rule kinds — `src/lib/rotation-shared.ts`.
 *
 *   npx tsx scripts/verify-rotation.ts
 *
 * Pure: no database, no filesystem, no clock. A rotation is a decision about
 * *which* track plays next and *when a rule may not select at all*, and both
 * halves of that are easy to get subtly wrong in a way nobody notices for a
 * week (a window that never matches overnight, a sequential rule that restarts
 * from the top after a scheduler restart, an exclusion that silences a station).
 * So every one of those is asserted here.
 */
import {
  PLAYLIST_MODES,
  ROTATION_MODES,
  clampMinute,
  consumeQueue,
  drawFromRule,
  effectiveRuleMode,
  inExclusion,
  inMinuteWindow,
  parsePlaylistMode,
  parseRotationMode,
  planRotation,
  playlistModeHint,
  playlistModeLabel,
  rotationModeHint,
  rotationModeLabel,
  ruleActive,
  type PlanInput,
  type RotationRule,
} from "../src/lib/rotation-shared";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: unknown) {
  checks += 1;
  if (ok) console.log(`  ok    ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL  ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

function section(title: string) {
  console.log(`\n${title}`);
}

/** A deterministic stand-in for Math.random: a fixed, repeating sequence. */
function seeded(values: number[]): () => number {
  let i = 0;
  return () => values[i++ % values.length];
}

function rule(over: Partial<RotationRule> & { mediaIds: string[] }): RotationRule {
  return {
    id: over.id ?? "r1",
    playlistId: over.playlistId ?? null,
    weight: over.weight ?? 1,
    startMinute: over.startMinute ?? 0,
    endMinute: over.endMinute ?? 1440,
    mode: over.mode ?? "weighted",
    // Left out means false — how a rule built before the options existed reads.
    alwaysOn: over.alwaysOn ?? false,
    queueWhole: over.queueWhole ?? false,
    excludeStartMinute: over.excludeStartMinute ?? null,
    excludeEndMinute: over.excludeEndMinute ?? null,
    mediaIds: over.mediaIds,
  };
}

/* --------------------------------------------------------------------------- *
 * Modes and windows
 * ------------------------------------------------------------------------ */

section("Rule kinds");

check("four kinds are offered", ROTATION_MODES.join(",") === "weighted,randomized,sequential,shuffled", ROTATION_MODES);
check("an unknown kind falls back to weighted", parseRotationMode("nonsense") === "weighted");
check("a stored value in any case is read", parseRotationMode("SEQUENTIAL") === "sequential");
check("null, undefined and numbers are weighted", parseRotationMode(null) === "weighted" && parseRotationMode(3) === "weighted");
check("every kind has a label", ROTATION_MODES.every((m) => rotationModeLabel(m).length > 0));
check("every kind explains itself", ROTATION_MODES.every((m) => rotationModeHint(m).length > 20));
check(
  "sequential is described as in-order, shuffled as reshuffled",
  /in order/.test(rotationModeHint("sequential")) && /reshuffle/.test(rotationModeHint("shuffled"))
);

section("Dayparts and the do-not-select window");

check("a window includes its start and excludes its end", inMinuteWindow(600, 600, 700) && !inMinuteWindow(700, 600, 700));
check("an overnight window wraps past midnight", inMinuteWindow(1380, 1320, 120) && inMinuteWindow(60, 1320, 120));
check("and the middle of the day is outside it", !inMinuteWindow(600, 1320, 120));
check("a zero-width window matches nothing", !inMinuteWindow(600, 600, 600));
check("minutes are clamped into a day", clampMinute(-5) === 0 && clampMinute(9999) === 1440 && clampMinute("600") === 600);

{
  const r = rule({ mediaIds: ["a"], excludeStartMinute: 600, excludeEndMinute: 660 });
  check("a rule is in force inside its daypart", ruleActive(r, 599));
  check("and out of force inside its exclusion window", !ruleActive(r, 620));
  check("which reports as an exclusion", inExclusion(r, 620) && !inExclusion(r, 700));
  const overnight = rule({
    mediaIds: ["a"],
    startMinute: 1320,
    endMinute: 120,
    excludeStartMinute: 30,
    excludeEndMinute: 60,
  });
  check("an overnight daypart is in force after midnight", ruleActive(overnight, 60));
  check("and its exclusion still applies there", !ruleActive(overnight, 45));
  check("a rule with no exclusion never excludes", !inExclusion(rule({ mediaIds: ["a"] }), 620));
  check("a rule with an empty playlist is never active", !ruleActive(rule({ mediaIds: [] }), 600));
  check("a half-set exclusion window is ignored", inExclusion(rule({ mediaIds: ["a"], excludeStartMinute: 600 }), 620) === false);
}

/* --------------------------------------------------------------------------- *
 * Drawing
 * ------------------------------------------------------------------------ */

section("Each kind draws the way it says");

{
  // Weighted: a roll of 0 lands on the first candidate, and the pool is walked.
  const weighted = rule({ mediaIds: ["a", "b", "c"], weight: 2 });
  check("weighted returns a candidate from the pool", ["a", "b", "c"].includes(drawFromRule(weighted, 0, seeded([0.1]))));
  check("a roll at the top of the range lands on the last candidate", drawFromRule(weighted, 0, seeded([0.999])) === "c");

  const randomized = rule({ mediaIds: ["a", "b", "c"], mode: "randomized" });
  check("randomized walks the whole pool", ["a", "b", "c"].includes(drawFromRule(randomized, 0, seeded([0.5]))));
  check("randomized ignores weight for the choice", drawFromRule(rule({ mediaIds: ["a", "b"], mode: "randomized", weight: 9 }), 0, seeded([0.1])) === "a");

  const sequential = rule({ mediaIds: ["a", "b", "c"], mode: "sequential" });
  check(
    "sequential plays the playlist in order",
    [0, 1, 2, 3].map((i) => drawFromRule(sequential, i, seeded([0.5]))).join(",") === "a,b,c,a",
    [0, 1, 2, 3].map((i) => drawFromRule(sequential, i, seeded([0.5])))
  );
  check(
    "and resumes from what has played today rather than the top",
    drawFromRule(sequential, 0, seeded([0.5]), undefined, 2) === "c"
  );

  const shuffled = rule({ mediaIds: ["a", "b", "c"], mode: "shuffled" });
  const order = ["b", "a", "c"];
  check(
    "shuffled walks the shuffled order and then repeats it",
    [0, 1, 2, 3].map((i) => drawFromRule(shuffled, i, seeded([0.5]), order)).join(",") === "b,a,c,b"
  );
  check(
    "the shuffle covers every track exactly once",
    [...new Set([0, 1, 2].map((i) => drawFromRule(shuffled, i, seeded([0.3, 0.9, 0.4]), ["c", "a", "b"])))].sort().join(",") === "a,b,c"
  );
}

/* --------------------------------------------------------------------------- *
 * Planning a window
 * ------------------------------------------------------------------------ */

section("The planner");

{
  const media = ["a", "b", "c", "d"];
  const plan = planRotation({
    mediaIds: media,
    rules: [],
    minute: 600,
    window: 4,
    random: seeded([0.1, 0.4, 0.7, 0.2, 0.9]),
  });
  check("with no rules the whole library rotates", plan.length === 4, plan);
  check("and nothing is repeated inside the window", new Set(plan).size === plan.length, plan);
  check("every track is named", [...plan].sort().join(",") === "a,b,c,d", plan);
}

{
  // Two rules: one for the whole library, one for a playlist that must not be
  // selected during drive time.
  const rules = [
    rule({ id: "all", mediaIds: ["a", "b", "c", "d"] }),
    rule({
      id: "night",
      mediaIds: ["x", "y"],
      startMinute: 0,
      endMinute: 1440,
      excludeStartMinute: 600,
      excludeEndMinute: 720,
    }),
  ];
  const during = planRotation({ mediaIds: ["a", "b", "c", "d", "x", "y"], rules, minute: 660, window: 6, random: seeded([0.2, 0.5, 0.8]) });
  check("a rule inside its do-not-select window contributes nothing", !during.some((id) => id === "x" || id === "y"), during);

  const outside = planRotation({ mediaIds: ["a", "b", "c", "d", "x", "y"], rules, minute: 480, window: 6, random: seeded([0.2, 0.5, 0.8]) });
  check("and outside it, it plays again", outside.some((id) => id === "x" || id === "y"), outside);
}

{
  // Weight is the share of the window: 3:1 must be visible.
  const rules = [
    rule({ id: "heavy", mediaIds: ["a"], weight: 3 }),
    rule({ id: "light", mediaIds: ["b"], weight: 1 }),
  ];
  const plan = planRotation({ mediaIds: ["a", "b", "c"], rules, minute: 600, window: 8, random: seeded([0.5]) });
  const a = plan.filter((id) => id === "a").length;
  const b = plan.filter((id) => id === "b").length;
  check("a weight-3 rule gets about three times the airplay", a === 6 && b === 2, { plan, a, b });
}

{
  // A rule constrained to a playlist does not pull from outside it.
  const rules = [rule({ id: "only", playlistId: "p1", mediaIds: ["b", "c"] })];
  const plan = planRotation({ mediaIds: ["a", "b", "c", "d"], rules, minute: 600, window: 6, random: seeded([0.5]) });
  check("a playlist rule stays inside its playlist", plan.every((id) => id === "b" || id === "c"), plan);
}

{
  // Everything already queued: the planner must not hand back a short window,
  // because a short queue is what stalls the engine.
  const plan = planRotation({
    mediaIds: ["a", "b"],
    rules: [],
    minute: 600,
    window: 4,
    random: seeded([0.5]),
    queued: ["a", "b"],
  });
  check("a fully-queued library still fills the window", plan.length === 4, plan);
  check("by repeating what is there rather than stalling", plan.every((id) => id === "a" || id === "b"), plan);
}

{
  // Sequential ordering survives the plan: playlist order, in order.
  const rules = [rule({ id: "seq", mode: "sequential", mediaIds: ["c", "b", "a"] })];
  const plan = planRotation({ mediaIds: ["a", "b", "c"], rules, minute: 600, window: 3, random: seeded([0.5]) });
  check("a sequential rule plans the playlist in order", plan.join(",") === "c,b,a", plan);
}

{
  // The no-repeat window is the caller's business, but an empty eligible set
  // must not produce an empty plan.
  const plan = planRotation({ mediaIds: [], rules: [], minute: 600, window: 5, random: seeded([0.5]) });
  check("an empty library plans nothing rather than throwing", plan.length === 0);
  check("a zero window plans nothing", planRotation({ mediaIds: ["a"], rules: [], minute: 600, window: 0, random: seeded([0.5]) }).length === 0);
}

{
  // Determinism: the same random source produces the same plan, which is what
  // makes any of the above a meaningful assertion.
  const args: Omit<PlanInput, "random"> = { mediaIds: ["a", "b", "c", "d", "e"], rules: [], minute: 600, window: 5 };
  const first = planRotation({ ...args, random: seeded([0.1, 0.6, 0.3, 0.8, 0.2]) });
  const second = planRotation({ ...args, random: seeded([0.1, 0.6, 0.3, 0.8, 0.2]) });
  check("the same rolls give the same plan", first.join(",") === second.join(","), { first, second });
}

/* --------------------------------------------------------------------------- *
 * A playlist's own play order
 * ------------------------------------------------------------------------ */

section("Playlist play order");

check(
  "the four orders are offered, the first being 'the rotation decides'",
  PLAYLIST_MODES.join("|") === "|sequential|shuffled|randomized",
  PLAYLIST_MODES
);
check(
  "nothing means the rotation rules decide",
  parsePlaylistMode("") === "" && parsePlaylistMode(null) === "" && parsePlaylistMode(undefined) === ""
);
check("a value nobody offers is not stored as an order", parsePlaylistMode("sideways") === "");
check("a stored value in any case is read", parsePlaylistMode(" SHUFFLED ") === "shuffled");
check("every order has a label", PLAYLIST_MODES.every((m) => playlistModeLabel(m).length > 0));
check("every order explains itself", PLAYLIST_MODES.every((m) => playlistModeHint(m).length > 20));
check(
  "the orders are named the way an operator would say them",
  playlistModeLabel("sequential") === "In order" &&
    playlistModeLabel("shuffled") === "Shuffle" &&
    playlistModeLabel("randomized") === "Random"
);

check(
  "a rule that chose a mode of its own keeps it",
  effectiveRuleMode("randomized", "shuffled") === "randomized" &&
    effectiveRuleMode("sequential", "randomized") === "sequential" &&
    effectiveRuleMode("shuffled", "sequential") === "shuffled"
);
check(
  "a rule left on the default follows the playlist's play order",
  effectiveRuleMode("weighted", "shuffled") === "shuffled" &&
    effectiveRuleMode("weighted", "sequential") === "sequential"
);
check(
  "and with no play order set it stays weighted",
  effectiveRuleMode("weighted", "") === "weighted" && effectiveRuleMode("randomized", "") === "randomized"
);

{
  // The setting has to reach the planner, not just be stored: 'In order' must
  // produce the playlist in order, and Shuffle must not leak the rest of the
  // library into a playlist's window.
  const media = ["t1", "t2", "t3"];
  const ordered = planRotation({
    mediaIds: [...media, "x", "y"],
    rules: [rule({ id: "pl", playlistId: "p1", mediaIds: media, mode: effectiveRuleMode("weighted", parsePlaylistMode("sequential")) })],
    minute: 600,
    window: 3,
    random: seeded([0.5]),
  });
  check("a playlist set to 'In order' plans its tracks in order", ordered.join(",") === "t1,t2,t3", ordered);

  const shuffledPlan = planRotation({
    mediaIds: [...media, "x", "y"],
    rules: [rule({ id: "pl", playlistId: "p1", mediaIds: media, mode: effectiveRuleMode("weighted", parsePlaylistMode("shuffled")) })],
    minute: 600,
    window: 3,
    random: seeded([0.4, 0.8, 0.2, 0.6]),
  });
  check(
    "a playlist set to Shuffle still draws nothing from outside itself",
    shuffledPlan.every((id) => media.includes(id)) && new Set(shuffledPlan).size === 3,
    shuffledPlan
  );
}

/* --------------------------------------------------------------------------- *
 * The two options that are not about the clock
 * ------------------------------------------------------------------------ */

section("Always on, and queueing the whole playlist");

{
  // "Always on" is stored, not inferred from 0–1440, so a rule can carry times
  // that are switched off. The times below are deliberately a narrow daypart:
  // if the flag is honoured they must have no effect at all.
  const allDay = rule({ alwaysOn: true, startMinute: 600, endMinute: 615, mediaIds: ["a"] });
  check("an always-on rule is in force outside its stale daypart", ruleActive(allDay, 60) && ruleActive(allDay, 1380));
  check("and inside it", ruleActive(allDay, 610));
  const timed = () => rule({ startMinute: 600, endMinute: 615, mediaIds: ["a"] });
  check(
    "while the same times on a timed rule are still a daypart",
    ruleActive(timed(), 610) && !ruleActive(timed(), 60)
  );
  check(
    "an always-on rule still honours its do-not-select window",
    !ruleActive(rule({ alwaysOn: true, excludeStartMinute: 600, excludeEndMinute: 700, mediaIds: ["a"] }), 620)
  );
  check(
    "and is still inactive when it has nothing to play",
    !ruleActive(rule({ alwaysOn: true, mediaIds: [] }), 0)
  );
  check(
    "leaving the flag out means off, so every existing rule keeps its daypart",
    !ruleActive(timed(), 60)
  );
  check(
    "an always-on rule plans like any other",
    planRotation({
      mediaIds: ["t1", "t2"],
      rules: [rule({ alwaysOn: true, startMinute: 600, endMinute: 615, mediaIds: ["t1", "t2"] })],
      minute: 60,
      window: 2,
      random: seeded([0.5]),
    }).length === 2
  );
}

/* --------------------------------------------------------------------------- *
 * The queue the engine reads
 * ------------------------------------------------------------------------ */

section("Consuming the queue");

{
  const q = ["/m/a.mp3", "/m/b.mp3", "/m/c.mp3", "/m/d.mp3"];
  check(
    "the file on air and everything before it is consumed",
    consumeQueue(q, { playing: "/m/b.mp3" }).join(",") === "/m/c.mp3,/m/d.mp3"
  );
  check(
    "so the head is the next track, never the one already playing",
    consumeQueue(q, { playing: "/m/b.mp3" })[0] === "/m/c.mp3"
  );
  check(
    "a file consumed on an earlier tick cuts nothing more",
    consumeQueue(["/m/c.mp3", "/m/d.mp3"], { playing: "/m/a.mp3" }).join(",") === "/m/c.mp3,/m/d.mp3"
  );
  check("nothing on air leaves the queue alone", consumeQueue(q, { playing: "" }).length === 4);
  check(
    "a queue of one, playing, is emptied for the planner to refill",
    consumeQueue(["/m/a.mp3"], { playing: "/m/a.mp3" }).length === 0
  );
  check(
    "tracks the history has heard are dropped wherever they sit",
    consumeQueue(q, { played: ["/m/a.mp3", "/m/c.mp3"] }).join(",") === "/m/b.mp3,/m/d.mp3"
  );
  check(
    "the file on air is dropped even when the history disagrees",
    consumeQueue(q, { playing: "/m/a.mp3", played: ["/m/a.mp3"] })[0] === "/m/b.mp3"
  );
  check("an empty queue stays empty", consumeQueue([], { playing: "/m/a.mp3" }).length === 0);
  check("an entry cannot be dropped twice", consumeQueue(q, { playing: "/m/c.mp3" }).length === 1);
  check(
    "whitespace around the engine's report is not a different file",
    consumeQueue(q, { playing: " /m/b.mp3\n" }).join(",") === "/m/c.mp3,/m/d.mp3"
  );
}

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
