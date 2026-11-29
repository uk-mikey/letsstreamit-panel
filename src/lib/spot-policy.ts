/**
 * What a due spot does when the AutoDJ is not the source listeners hear.
 *
 * This is deliberately a small, pure decision rather than behaviour buried in
 * the rotation writer: the difference between "the spot aired" and "the spot was
 * queued behind a live DJ's show" is the difference between a billable play and
 * a refund, and it is worth being able to check in a table of cases.
 *
 * A spot can only be *heard* while the AutoDJ owns the output. During a live
 * show (or while no engine is running) a queued spot would sit in the
 * rotation file and play later, when the show ends — so counting it now would
 * count an airing that has not happened, and refusing to count it later would
 * under-count the one that does. The only honest answers are therefore:
 *
 *   - `hold` — leave the spot alone. No queue entry, no proof-of-play, no
 *     interval advance; the next tick reconsiders it. If the show ends, the spot
 *     airs through the normal path and is counted then.
 *   - `skip` — the same, except the interval is given up to the show, so the
 *     spot does not fire the moment the DJ leaves.
 *
 * `break` means "cut the spot in during the show". That needs the auto-DJ source
 * to be able to pre-empt the live harbour input (the Liquidsoap source tree),
 * which does not exist yet. Until it does, `break` holds like `wait` — queuing
 * it instead would put a spot on air later without a proof-of-play row, which is
 * the same accounting hole in the other direction.
 *
 * The gate is checked when a spot is **queued**, which is also when its play is
 * counted. A show that starts between that moment and the spot reaching the
 * front of the queue (a spot is planned roughly twenty tracks ahead) is not seen
 * here: the spot still airs after the show, so the count matches the play, but
 * its timestamp belongs to the queue entry, not the airing. Only an
 * engine-reported play could settle that — the same source-tree change `break`
 * needs — so the panel does not pretend otherwise.
 */

/** The owner's choice for a due spot during a live show. */
export type LivePolicy = "wait" | "break" | "skip";

/** The decision a due spot gets. `air` is the normal, counted path. */
export type SpotGate = "air" | "hold" | "skip";

/** Anything unrecognised is the conservative value: wait. */
export function livePolicyOf(value: unknown): LivePolicy {
  return value === "break" || value === "skip" ? value : "wait";
}

/**
 * What the spots form may store. Only `wait` and `skip` are offered while
 * `break` has nothing behind it: posting it anyway (a stale form, a hand-made
 * request) stores `wait`, so a spot can never be saved as a mode the engine
 * does not implement.
 */
export function livePolicyChoice(value: unknown): LivePolicy {
  return value === "skip" ? "skip" : "wait";
}

/** One-line description for the spot list. */
export function livePolicyLabel(policy: LivePolicy): string {
  if (policy === "skip") return "skips live-show intervals";
  if (policy === "break") return "break pending — holds";
  return "holds for live shows";
}

/**
 * Decide whether a due spot may air now.
 *
 * `autoDjAudible` is whether the AutoDJ — not a live DJ, not a stopped engine —
 * is what listeners are hearing. The caller has that answer from the engine's
 * own track callback (`nowplaying.txt` holds the file it is playing, and is
 * empty while a live source is selected).
 */
export function spotGate(autoDjAudible: boolean, policy: LivePolicy): SpotGate {
  if (autoDjAudible) return "air";
  return policy === "skip" ? "skip" : "hold";
}

/** A line the panel shows while spots are not being scheduled. */
export type SpotPause = {
  /** Short state for the badge: "held" / "skipped" / "paused" plus its cause. */
  badge: string;
  /** Why, and what happens next, in a sentence an owner can act on. */
  text: string;
};

/**
 * What the Rotation tab should say when spots are not airing, or `null` when
 * there is nothing to explain (no enabled spots, or the AutoDJ is on air).
 *
 * This is pure on purpose: the page should not have to re-derive the decision in
 * JSX, and the wording is worth checking case by case — an owner reading "a live
 * show has the output" while the AutoDJ is simply not running would learn the
 * wrong thing.
 */
export function spotPauseNotice(input: {
  hasSpots: boolean;
  autoDjRunning: boolean;
  autoDjAudible: boolean;
  due: { title: string; policy: LivePolicy } | null;
}): SpotPause | null {
  if (!input.hasSpots || input.autoDjAudible) return null;

  const live = input.autoDjRunning;
  const cause = live ? "live show on air" : "AutoDJ not running";
  const due = input.due;

  if (!due) {
    return {
      badge: `paused — ${cause}`,
      text: live
        ? "A live show has the output, so spots are paused. Nothing is queued or counted until it ends."
        : "The AutoDJ is not running, so spots are not being scheduled or counted. Start the AutoDJ to resume them.",
    };
  }

  if (spotGate(false, due.policy) === "skip") {
    return {
      badge: `skipped — ${cause}`,
      text: `“${due.title}” is due, but this station gives live-show intervals to the show. Nothing is queued or counted; the spot's next interval starts after the show.`,
    };
  }

  if (!live) {
    return {
      badge: `paused — ${cause}`,
      text: `“${due.title}” is due, but the AutoDJ is not running, so nothing is queued or counted. Start the AutoDJ to resume spots.`,
    };
  }

  return {
    badge: `held — ${cause}`,
    text:
      due.policy === "break"
        ? `“${due.title}” is due, but breaking in during a live show is not available yet, so the spot is held. It airs — and is counted — after the show.`
        : `“${due.title}” is due, but a live show has the output. Nothing is queued or counted while it runs: the spot airs — and is counted — after the show.`,
  };
}
