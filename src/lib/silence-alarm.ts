/**
 * The silence alarm's state machine, as a pure function.
 *
 * `radio-monitor.ts` samples a station's decoded level once a minute (an ffmpeg
 * read of the mount, see `stationHealth`). One bad sample is a pause, a network
 * hiccup or a DJ changing a cable; two in a row is dead air. This module owns
 * that decision so it can be checked without an engine, a database or a minute
 * of waiting — the monitor keeps the per-station map and does the writing.
 *
 * Thresholds are deliberately conservative in one direction only: the alarm
 * latches (it stays up until a good sample clears it), so a station that is
 * silent for an hour produces one event rather than sixty, and the recovery is
 * reported exactly once when real audio comes back.
 */

/** Consecutive bad samples before dead air is declared. */
export const SILENCE_SAMPLE_LIMIT = 2;

export type SilenceState = {
  /** Consecutive bad samples so far. */
  misses: number;
  /** Whether an alarm is currently latched. */
  alarm: boolean;
};

/** A state change worth writing down; null when nothing about the alarm moved. */
export type SilenceEvent = "alarm" | "recovered" | null;

export const EMPTY_SILENCE_STATE: SilenceState = { misses: 0, alarm: false };

/**
 * Fold one sample into the state.
 *
 * `bad` is what the sampler said: silence, or an audio path it could not read at
 * all (both mean "no audio is reaching listeners", and both should recover the
 * same way). A good sample always clears the latch and the counter, so the next
 * outage is measured from scratch.
 */
export function nextSilenceState(
  prev: SilenceState,
  bad: boolean,
  limit: number = SILENCE_SAMPLE_LIMIT
): { state: SilenceState; event: SilenceEvent } {
  const misses = bad ? prev.misses + 1 : 0;
  const alarm = bad ? prev.alarm || misses >= Math.max(1, limit) : false;
  const event: SilenceEvent = alarm && !prev.alarm ? "alarm" : !alarm && prev.alarm ? "recovered" : null;
  return { state: { misses, alarm }, event };
}

/** The health-event sentence for a new alarm — includes what the sampler saw. */
export function silenceAlarmDetail(audioDetail: string, limit: number = SILENCE_SAMPLE_LIMIT): string {
  const samples = limit === 1 ? "One audio sample" : `${limit === 2 ? "Two" : limit} consecutive audio samples`;
  const detail = (audioDetail || "").trim();
  return detail ? `${samples} failed: ${detail}` : `${samples} failed.`;
}

/** The health-event sentence when real audio comes back. */
export const SILENCE_RECOVERED_DETAIL = "Decoded audio signal has recovered.";

/**
 * Why a requested handover could not be attempted.
 *
 * Recovery is an AutoDJ control command (`panel.recover`), which skips the silent
 * live source so the library can take over. That command reaches the running
 * Liquidsoap over its control socket — so with no AutoDJ process there is no
 * socket, nothing to skip, and no handover. Saying that in the event log is the
 * difference between "the panel is broken" and "turn the AutoDJ on".
 */
export function silenceRecoveryFailedDetail(reason: string): string {
  const why = (reason || "").trim();
  return why
    ? `Silence recovery could not run: ${why} Start AutoDJ before relying on automatic recovery.`
    : "Silence recovery could not run, so the silent source was left connected. Start AutoDJ before relying on automatic recovery.";
}
