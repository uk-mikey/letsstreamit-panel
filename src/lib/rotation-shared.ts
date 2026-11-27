/**
 * The rotation rule kinds, and the planner that turns a set of them into an
 * ordered window of tracks.
 *
 * A rule answers two questions: *when* it is in force (a daypart, minus an
 * optional "do not select from … until …" window) and *how* it picks from its
 * playlist:
 *
 *   weighted    — random, competing with every other active rule on weight.
 *                 This is what a rule was before the other three existed, so
 *                 every rule already in an install keeps its behaviour.
 *   randomized  — uniform random from this rule's playlist, so a big playlist
 *                 cannot crowd out a small one through sheer weight.
 *   sequential  — this playlist in order, then round again. The starting point
 *                 comes from what has already played today, so a restart does
 *                 not replay the top of the list over and over.
 *   shuffled    — this playlist shuffled once, played through in that order,
 *                 then reshuffled.
 *
 * Weight keeps its meaning in every mode: how many slots in the window this
 * rule gets relative to the other active rules. Only the *choice within* the
 * playlist changes.
 *
 * A playlist carries a play order of its own (the Playlists tab: In order,
 * Shuffle, Random). It applies to the rules that play that playlist, so an
 * operator can set the order once on the playlist instead of on every rule —
 * and `consumeQueue` below keeps the queue the engine reads pointing at the
 * track that is genuinely next.
 *
 * Pure (no fs, no database, no clock) so the ordering rules are asserted in
 * scripts/verify-rotation.ts rather than only being reasoned about.
 */

export const ROTATION_MODES = ["weighted", "randomized", "sequential", "shuffled"] as const;
export type RotationMode = (typeof ROTATION_MODES)[number];

/** Any value → a mode, defaulting to `weighted` for anything unrecognised. */
export function parseRotationMode(value: unknown): RotationMode {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (ROTATION_MODES as readonly string[]).includes(text) ? (text as RotationMode) : "weighted";
}

export function rotationModeLabel(mode: RotationMode): string {
  switch (mode) {
    case "weighted":
      return "Weighted";
    case "randomized":
      return "Randomized";
    case "sequential":
      return "Sequential";
    case "shuffled":
      return "Shuffled";
  }
}

export function rotationModeHint(mode: RotationMode): string {
  switch (mode) {
    case "weighted":
      return "Random pick, weighted against the other active rules.";
    case "randomized":
      return "Random pick from this playlist — every track equally likely.";
    case "sequential":
      return "Play this playlist in order, then start again.";
    case "shuffled":
      return "Shuffle this playlist, play it through, then reshuffle.";
  }
}

/* --------------------------------------------------------------------------- *
 * A playlist's own play order (the Playlists tab)
 * ------------------------------------------------------------------------ */

/**
 * How a playlist plays its own tracks.
 *
 * `""` — the default, and what every playlist was before the setting existed —
 * means "let the rotation rule decide": the Pick mode of each rule that plays
 * this playlist governs, exactly as it did before. The other three pin the order
 * for every rule that plays the playlist, *unless* that rule picked a mode of its
 * own (anything other than the default Weighted) — see `effectiveRuleMode`.
 *
 * The distinction matters because a rule's mode also decides how much airplay
 * the playlist gets relative to other rules, while a playlist's Play order only
 * answers "in what order do its own tracks come out".
 */
export const PLAYLIST_MODES = ["", "sequential", "shuffled", "randomized"] as const;
export type PlaylistMode = (typeof PLAYLIST_MODES)[number];

/** Any value → a play order, defaulting to "rotation decides" (""). */
export function parsePlaylistMode(value: unknown): PlaylistMode {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (PLAYLIST_MODES as readonly string[]).includes(text) ? (text as PlaylistMode) : "";
}

export function playlistModeLabel(mode: PlaylistMode): string {
  switch (mode) {
    case "sequential":
      return "In order";
    case "shuffled":
      return "Shuffle";
    case "randomized":
      return "Random";
    default:
      return "Rotation decides";
  }
}

export function playlistModeHint(mode: PlaylistMode): string {
  switch (mode) {
    case "sequential":
      return "Play this playlist top to bottom, then start again from the top.";
    case "shuffled":
      return "Shuffle once, play the whole playlist in that order, then reshuffle — no track twice until it has been through the list.";
    case "randomized":
      return "Pick a random track every time; a track can come up again straight away.";
    default:
      return "Use the Pick mode of each rotation rule that plays this playlist.";
  }
}

/**
 * The mode a rule actually draws with, once its playlist's play order is taken
 * into account. A playlist only speaks for a rule that did not choose a mode
 * itself: Weighted is the default (and what every rule was before the modes
 * existed), the other three are deliberate choices that win.
 */
export function effectiveRuleMode(ruleMode: RotationMode, playlistMode: PlaylistMode): RotationMode {
  if (playlistMode && ruleMode === "weighted") return playlistMode;
  return ruleMode;
}

/* --------------------------------------------------------------------------- *
 * Consuming the queue
 * ------------------------------------------------------------------------ */

/**
 * Drop the entries of the queue that have already been heard, so its **head is
 * the next track to play**.
 *
 * That invariant is the whole contract with the engine: the AutoDJ's rotation
 * playlist is `mode="normal", reload_mode="watch"`, so whatever stands at the
 * head is what plays when the current track ends. A queue whose head is the
 * track that is already playing therefore replays it — the "same song forever"
 * a station reports when nothing tells the panel the track ended.
 *
 * `playing` is the file the engine itself reports on air (`nowplaying.txt`,
 * written by Liquidsoap's `source.on_track`), which is exact: that entry and
 * everything before it have played. It is the primary signal, because it does
 * not depend on a title surviving the trip through tags and metadata. `played`
 * — the paths the history says have been heard — is the fallback for a queue
 * left over from a previous run, when nothing is on air to point at.
 *
 * Pure, so the invariant is asserted in scripts/verify-rotation.ts.
 */
export function consumeQueue(
  entries: string[],
  input: { playing?: string; played?: Iterable<string> } = {}
): string[] {
  const playing = (input.playing ?? "").trim();
  let rest = entries;
  if (playing) {
    const at = entries.indexOf(playing);
    // Not found means the entry was already dropped last time round (or the
    // engine is playing something that is not in the queue at all — a backup
    // relay, a live DJ): then there is no head to cut and the queue is kept.
    if (at >= 0) rest = entries.slice(at + 1);
  }
  const played = new Set(input.played ?? []);
  return played.size === 0 ? rest : rest.filter((entry) => !played.has(entry));
}

/** Minutes since local midnight, clamped into a day. */
export function clampMinute(value: unknown): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return 0;
  return Math.min(1440, Math.max(0, n));
}

/**
 * Is `minute` inside `[start, end)`?
 *
 * A window whose end is at or before its start wraps past midnight (22:00–02:00
 * is 1320 → 120), which is how the schedule's overnight windows are read too.
 * A zero-width window matches nothing — that is what makes "no exclusion from
 * X to X" behave like "no exclusion".
 */
export function inMinuteWindow(minute: number, start: number, end: number): boolean {
  const m = clampMinute(minute);
  const s = clampMinute(start);
  const e = clampMinute(end);
  if (s === e) return false;
  if (s < e) return m >= s && m < e;
  return m >= s || m < e;
}

export type RotationRule = {
  id: string;
  /** The playlist this rule draws from, or null for the whole library. */
  playlistId: string | null;
  weight: number;
  startMinute: number;
  endMinute: number;
  /**
   * No daypart: the rule is in force every minute and the two fields above are
   * ignored. Optional so a rule built in a test can leave it out, meaning the
   * same thing as false.
   */
  alwaysOn?: boolean;
  /**
   * Queue this rule's whole playlist rather than the rolling window. The planner
   * below does not care — it is how much of the file to write, which
   * `refreshRotation` in src/lib/rotation.ts decides.
   */
  queueWhole?: boolean;
  mode: RotationMode;
  /** Optional exclusion window inside the daypart (both null = none). */
  excludeStartMinute: number | null;
  excludeEndMinute: number | null;
  /** Resolved candidate media ids, already in the order this rule wants. */
  mediaIds: string[];
};

/** Is the exclusion window of this rule in force right now? */
export function inExclusion(rule: RotationRule, minute: number): boolean {
  if (rule.excludeStartMinute === null || rule.excludeEndMinute === null) return false;
  return inMinuteWindow(minute, rule.excludeStartMinute, rule.excludeEndMinute);
}

/**
 * Is this rule in force at `minute`? Daypart in, exclusion out. A rule with an
 * empty pool is never active — it has nothing to give.
 *
 * An "always on" rule skips the daypart test entirely: it was created with no
 * timing, so its start/end columns carry no meaning. The do-not-select window is
 * still honoured, because that is a separate control an operator can set on a
 * rule that otherwise has no times.
 */
export function ruleActive(rule: RotationRule, minute: number): boolean {
  if (rule.mediaIds.length === 0) return false;
  if (!rule.alwaysOn && !inMinuteWindow(minute, rule.startMinute, rule.endMinute)) return false;
  return !inExclusion(rule, minute);
}

export type PlanInput = {
  /** Every media id in the library. */
  mediaIds: string[];
  rules: RotationRule[];
  /** Minutes since local midnight. */
  minute: number;
  /** How many tracks to queue. */
  window: number;
  /** Injectable so a test can be deterministic. */
  random: () => number;
  /** Media ids already queued, in play order — never repeated in the new tail. */
  queued?: string[];
  /** Plays today per media id, used to resume a sequential rule where it left off. */
  plays?: Record<string, number>;
};

/** Fisher–Yates over a copy, using the injected random source. */
function shuffled<T>(items: T[], random: () => number): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

function pickWeighted(pool: string[], weight: number, random: () => number): string {
  // Every candidate in the pool carries the rule's weight, which is exactly how
  // the old engine weighted a playlist against the rest of the library.
  const total = pool.length * Math.max(1, weight);
  let roll = random() * total;
  for (const id of pool) {
    roll -= Math.max(1, weight);
    if (roll <= 0) return id;
  }
  return pool[pool.length - 1];
}

/**
 * One draw from a rule's playlist, by mode.
 *
 * `cursor` is the number of tracks this planner has already taken from the rule
 * in this window, so sequential/shuffled can walk their order rather than
 * restarting on every draw.
 */
export function drawFromRule(
  rule: RotationRule,
  cursor: number,
  random: () => number,
  shuffledOrder?: string[],
  playsToday = 0
): string {
  const pool = rule.mediaIds;
  switch (rule.mode) {
    case "sequential": {
      // Resume where today's plays left off, so a restart at 14:00 does not
      // begin again at track 1 of a 40-track playlist.
      const start = playsToday + cursor;
      return pool[start % pool.length];
    }
    case "shuffled": {
      const order = shuffledOrder ?? shuffled(pool, random);
      return order[cursor % order.length];
    }
    case "randomized":
      return pool[Math.floor(random() * pool.length)] ?? pool[0];
    case "weighted":
    default:
      return pickWeighted(pool, rule.weight, random);
  }
}

/**
 * The next batch of tracks, in the order they should play.
 *
 * Active rules are interleaved round-robin, each contributing `weight` draws per
 * round, so a weight-3 rule gets three times the airplay of a weight-1 rule
 * regardless of which mode either uses. A track already queued (or drawn in this
 * window) is skipped unless every candidate is spoken for — a rotation must not
 * stall because the library is smaller than the queue.
 *
 * No active rule means the whole library rotates on weight 1, which is the
 * documented "no rules — everything rotates evenly".
 */
export function planRotation(input: PlanInput): string[] {
  const { mediaIds, minute, window: size, random } = input;
  const queued = new Set(input.queued ?? []);
  const plays = input.plays ?? {};

  if (mediaIds.length === 0 || size <= 0) return [];

  const active = input.rules
    .filter((r) => ruleActive(r, minute))
    .map((rule) => ({
      rule,
      // Resume point for a sequential rule: how many of its own tracks have
      // played today already.
      playsToday: rule.mediaIds.reduce((sum, id) => sum + (plays[id] ?? 0), 0),
      taken: 0,
      order: rule.mode === "shuffled" ? shuffled(rule.mediaIds, random) : undefined,
    }));

  if (active.length === 0) {
    active.push({
      rule: {
        id: "__all__",
        playlistId: null,
        weight: 1,
        startMinute: 0,
        endMinute: 1440,
        mode: "weighted",
        excludeStartMinute: null,
        excludeEndMinute: null,
        mediaIds,
      },
      playsToday: 0,
      taken: 0,
      order: undefined,
    });
  }

  const out: string[] = [];
  const usedInWindow = new Set<string>();
  let guard = 0;
  const guardMax = Math.max(200, size * active.length * 20);

  /**
   * One draw, preferring a track that is not already spoken for.
   *
   * The retries matter: a rule whose playlist is smaller than its share of the
   * window (a one-track playlist with weight 3) has nothing fresh to offer, and
   * the honest answer there is to repeat it rather than to hand back a short
   * queue — a short queue is what stalls the engine. A rule with alternatives
   * gets them, so a large library is never repeated inside one window.
   */
  function drawPreferringFresh(entry: (typeof active)[number]): string | null {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidate = drawFromRule(entry.rule, entry.taken, random, entry.order, entry.playsToday);
      entry.taken += 1;
      if (!candidate) return null;
      if (!queued.has(candidate) && !usedInWindow.has(candidate)) return candidate;
    }
    return drawFromRule(entry.rule, entry.taken, random, entry.order, entry.playsToday) || null;
  }

  while (out.length < size && guard < guardMax) {
    guard += 1;
    let drew = false;
    for (const entry of active) {
      for (let slot = 0; slot < Math.max(1, entry.rule.weight) && out.length < size; slot += 1) {
        const candidate = drawPreferringFresh(entry);
        drew = true;
        if (!candidate) continue;
        out.push(candidate);
        usedInWindow.add(candidate);
      }
      if (out.length >= size) break;
    }
    if (!drew) break;
  }

  // Everything is already queued or drawn: the library is smaller than the
  // window, so let tracks repeat rather than hand back a short queue the engine
  // would then stall on.
  if (out.length === 0) {
    const pool = active[0].rule.mediaIds;
    for (let i = 0; i < size; i += 1) out.push(pool[i % pool.length]);
  }
  return out;
}
