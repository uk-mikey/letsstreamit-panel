/**
 * Harmonic flow — ordering a rotation window by tempo and key.
 *
 * The rotation planner decides *which* tracks play (src/lib/rotation-shared.ts);
 * this decides what order to put them in when a rule asks for flow. Two tracks
 * are "close" when their tempos are near (a ratio, not a difference: 90→95 is a
 * bigger jump than 160→165) and their keys are compatible on the Camelot wheel
 * — same key, its relative major/minor, or a neighbour. Everything degrades
 * gracefully: a track with no analysed BPM is never excluded, it just stops
 * being a good neighbour, so an unanalysed library still plays.
 *
 * Pure and dependency-free, so the ordering can be checked without a database or
 * an engine (scripts/verify-insights.ts).
 */

export type HarmonicTrack = {
  id: string;
  bpm?: number | null;
  /** Free-form key tag: "8A", "Am", "A minor", "F#maj", "Db". */
  key?: string | null;
};

const NOTE_SEMITONES: Record<string, number> = {
  c: 0, "c#": 1, db: 1, d: 2, "d#": 3, eb: 3, e: 4, fb: 4, "e#": 5, f: 5,
  "f#": 6, gb: 6, g: 7, "g#": 8, ab: 8, a: 9, "a#": 10, bb: 10, b: 11, cb: 11, "b#": 0,
};

/** Camelot number for each pitch class, majors then minors (1–12). */
const CAMELOT_MAJOR = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
const CAMELOT_MINOR = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];

export type ParsedKey = { camelot: number; minor: boolean };

/**
 * Read a key tag into Camelot form. Accepts Camelot ("8A"), note names with a
 * mode ("Am", "A min", "A minor", "F#maj", "Db major") and a bare note, which is
 * assumed major — the reading a DJ would take from "F#".
 */
export function parseKey(raw: string | null | undefined): ParsedKey | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  const camelot = /^(\d{1,2})\s*([ab])$/i.exec(text);
  if (camelot) {
    const n = Number(camelot[1]);
    if (n < 1 || n > 12) return null;
    return { camelot: n, minor: camelot[2].toUpperCase() === "A" };
  }
  const match = /^([a-g](?:#|b)?)\s*(.*)$/i.exec(text);
  if (!match) return null;
  const semitone = NOTE_SEMITONES[match[1].toLowerCase()];
  if (semitone === undefined) return null;
  const rest = match[2].toLowerCase().replace(/[\s._-]/g, "");
  // "A", "Amaj", "A major", "A ionian" → major; "Am", "Amin", "A minor" → minor.
  const minor =
    rest === "m" ||
    rest.startsWith("min") ||
    rest.startsWith("aeol") ||
    rest === "−" ||
    rest === "-";
  const majorish =
    rest === "" ||
    rest.startsWith("maj") ||
    rest.startsWith("ion") ||
    rest === "maj7";
  if (!minor && !majorish) {
    // Modes other than major/minor are still usable: treat them by their third.
    if (rest === "dorian" || rest === "phrygian" || rest === "lydian") return { camelot: CAMELOT_MAJOR[semitone], minor: false };
    return null;
  }
  return minor
    ? { camelot: CAMELOT_MINOR[semitone], minor: true }
    : { camelot: CAMELOT_MAJOR[semitone], minor: false };
}

/**
 * How well two keys mix. 0 is the same key, 0.5 the relative major/minor pair,
 * 1 an adjacent key on the wheel, 2 everything else. Unknown keys are neutral
 * (0.75) so an untagged track is neither favoured nor blacklisted.
 */
export function keyDistance(a: ParsedKey | null, b: ParsedKey | null): number {
  if (!a || !b) return 0.75;
  if (a.camelot === b.camelot && a.minor === b.minor) return 0;
  if (a.camelot === b.camelot) return 0.5;
  const step = Math.min(
    (a.camelot - b.camelot + 12) % 12,
    (b.camelot - a.camelot + 12) % 12
  );
  return step === 1 ? 1 : 2;
}

/**
 * Tempo distance in octaves (log₂ of the ratio). 90→95 is a small step,
 * 90→140 is large, and a half/double-time jump scores as exactly one octave —
 * a real transition, but never a free match.
 */
export function bpmDistance(a: number | null | undefined, b: number | null | undefined): number {
  if (!a || !b || a <= 0 || b <= 0) return 0.35;
  return Math.abs(Math.log2(Math.max(a, b) / Math.min(a, b)));
}

/** Combined cost of moving from one track to another; lower is smoother. */
export function transitionCost(from: HarmonicTrack, to: HarmonicTrack): number {
  return bpmDistance(from.bpm, to.bpm) + keyDistance(parseKey(from.key), parseKey(to.key));
}

/**
 * Order the window as a greedy walk: start from the track closest to
 * `startBpm`/`startKey` (what is on air now, when known), then repeatedly take
 * the cheapest unplayed neighbour. Deterministic — equal costs fall back to the
 * input order — which is what makes it testable.
 *
 * The result is always a permutation of the input: no track is dropped, and a
 * track with no analysis is still placed somewhere sensible (it costs the same
 * as a mediocre transition).
 */
export function harmonicOrder(
  tracks: HarmonicTrack[],
  options: { startBpm?: number | null; startKey?: string | null } = {}
): HarmonicTrack[] {
  if (tracks.length <= 2) return [...tracks];
  const remaining = [...tracks];
  const startKey = parseKey(options.startKey);
  const hasStart = Boolean(options.startBpm) || Boolean(startKey);

  const onAir: HarmonicTrack = { id: "air", bpm: options.startBpm ?? null, key: options.startKey ?? null };
  const first = hasStart
    ? remaining.reduce((best, t) => (transitionCost(onAir, t) < transitionCost(onAir, best) ? t : best))
    : remaining[0];

  const ordered: HarmonicTrack[] = [first];
  remaining.splice(remaining.indexOf(first), 1);

  while (remaining.length > 0) {
    const last = ordered[ordered.length - 1];
    let bestIndex = 0;
    let bestCost = Number.POSITIVE_INFINITY;
    for (let i = 0; i < remaining.length; i += 1) {
      // A tiny index nudge keeps the walk stable when costs tie.
      const cost = transitionCost(last, remaining[i]) + i * 1e-6;
      if (cost < bestCost) {
        bestCost = cost;
        bestIndex = i;
      }
    }
    ordered.push(remaining[bestIndex]);
    remaining.splice(bestIndex, 1);
  }
  return ordered;
}

/** True when at least two tracks carry a tempo or a key — nothing to order otherwise. */
export function canFlow(tracks: HarmonicTrack[]): boolean {
  return tracks.filter((t) => t.bpm || t.key).length >= 2;
}
