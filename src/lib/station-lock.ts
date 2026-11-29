/**
 * One job at a time per station.
 *
 * Rotation is built in memory and written to `rotation.m3u` in a single save, so
 * two overlapping runs are a last-writer-wins race on the file: a playlist
 * rebuild that planned its queue before a tick can save after it and drop what
 * the tick had just queued. That is separate from the accounting race the spot
 * claim fixes (`claimSpot` in src/lib/spot-campaigns.ts): the claim keeps the
 * *count* single, this keeps the *file* single.
 *
 * In-process is enough for the panel as it ships — the scheduler, the playlist
 * and media routes, and an upload all run in the one Node process. The claim
 * stays as the database-level guarantee if that ever stops being true.
 */
const tails = new Map<string, Promise<unknown>>();

/**
 * Queue `work` behind any run already in flight for `stationId`, and return its
 * result to this caller. A different station is never blocked.
 *
 * A failed run does not poison the queue: each caller still sees its own error,
 * but the next run starts from a settled tail rather than a rejected one.
 */
export function serialiseByStation<T>(stationId: string, work: () => Promise<T>): Promise<T> {
  const previous = tails.get(stationId) ?? Promise.resolve();
  const run = previous.then(work, () => work());
  // The tail swallows the result *for the queue only*; `run` still carries the
  // outcome to the caller that asked for this work.
  const tail = run.catch(() => {});
  tails.set(stationId, tail);
  void tail.then(() => {
    // Delete only if this is still the last entry, so a run queued while this
    // one settled is not forgotten.
    if (tails.get(stationId) === tail) tails.delete(stationId);
  });
  return run;
}
