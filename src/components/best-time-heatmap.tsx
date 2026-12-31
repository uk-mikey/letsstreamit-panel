import Link from "next/link";
import { HeadingIcon } from "@/components/heading-icon";
import {
  DAYS,
  HEAT_COLORS,
  HOURS,
  MIN_SLOT_SAMPLES,
  bestSlots,
  cellIndex,
  formatAvg,
  heatColor,
  heatLevel,
  hourRange,
  weekdayName,
  type Heatmap,
} from "@/lib/best-time";

/**
 * Best time to go live — the weekday × hour listener heatmap and the slots it
 * points at (src/lib/best-time.ts holds the arithmetic).
 *
 * Server-rendered: the data is already on the page, so there is no fetch loop
 * and no client JavaScript. The grid is a real table for the eye and for hover
 * tooltips; assistive technology gets the card's summary and the "Best slots"
 * list, which say the same thing in words — colour is never the only signal.
 */
export function BestTimeHeatmap({
  heatmap,
  hrefBase,
  weekChoices,
}: {
  heatmap: Heatmap;
  /** Station Analytics URL; the range links append `?weeks=N`. */
  hrefBase: string;
  weekChoices: readonly number[];
}) {
  const slots = bestSlots(heatmap, { count: 3, minSamples: MIN_SLOT_SAMPLES });
  const empty = heatmap.totalSamples === 0;
  const summary = empty
    ? "Listener heatmap: no listener samples recorded yet."
    : `Listener heatmap of average listeners by weekday and hour, in ${heatmap.timeZone} time. The best three slots are listed under the grid.`;

  return (
    <section className="card p-6" id="best-time" aria-labelledby="best-time-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="best-time-title" className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="🕒" />
            Best time to go live
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Listeners by weekday and hour, in station time. Built from the listener count the
            scheduler records every minute while the station runs. Use it to pick a show slot —
            it is a picture of past samples, not a promise.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Time range">
          {weekChoices.map((w) => {
            const active = w === heatmap.weeks;
            return (
              <Link
                key={w}
                href={`${hrefBase}?weeks=${w}#best-time`}
                aria-current={active ? "true" : undefined}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors ${
                  active
                    ? "bg-ember/15 text-ember"
                    : "text-muted hover:bg-raised hover:text-foreground"
                }`}
              >
                {w} weeks
              </Link>
            );
          })}
        </div>
      </div>

      {empty ? (
        <p className="mt-5 text-sm text-muted">
          No listener samples yet. The scheduler records the listener count every minute while
          the station is on — come back after a few shows have aired.
        </p>
      ) : (
        <>
          <div className="mt-5 overflow-x-auto" role="img" aria-label={summary}>
            <table
              aria-hidden="true"
              className="w-full min-w-[560px] border-separate border-spacing-[3px] table-fixed"
            >
              <thead>
                <tr>
                  <th className="w-9" />
                  {Array.from({ length: HOURS }, (_, hour) => (
                    <th
                      key={hour}
                      scope="col"
                      title={hourRange(hour)}
                      className="pb-1 text-center text-[10px] font-normal leading-none text-muted"
                    >
                      {hour % 3 === 0 ? String(hour).padStart(2, "0") : ""}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: DAYS }, (_, weekday) => (
                  <tr key={weekday}>
                    <th
                      scope="row"
                      className="whitespace-nowrap pr-1 text-right text-[11px] font-medium leading-none text-muted"
                    >
                      {weekdayName(weekday, true)}
                    </th>
                    {Array.from({ length: HOURS }, (_, hour) => {
                      const cell = heatmap.cells[cellIndex(weekday, hour)];
                      const hasData = cell.samples > 0;
                      const tooltip = hasData
                        ? `${weekdayName(weekday)} ${hourRange(hour)} — average ${formatAvg(
                            cell.avgListeners
                          )} listeners, peak ${cell.peakListeners} (${cell.samples} ${
                            cell.samples === 1 ? "sample" : "samples"
                          })`
                        : `${weekdayName(weekday)} ${hourRange(hour)} — no samples`;
                      return (
                        <td key={hour} title={tooltip} className="p-0">
                          {hasData ? (
                            <span
                              className="block h-4 w-full rounded-[3px]"
                              style={{
                                backgroundColor: heatColor(
                                  heatLevel(cell.avgListeners, heatmap.maxAvg)
                                ),
                              }}
                            />
                          ) : (
                            <span className="block h-4 w-full rounded-[3px] border border-edge bg-raised" />
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted">
            <span className="inline-flex items-center gap-2">
              <span>Fewer</span>
              <span className="inline-flex gap-[2px]">
                {HEAT_COLORS.map((color, level) => (
                  <span
                    key={level}
                    className="inline-block h-3 w-3 rounded-[3px]"
                    style={{ backgroundColor: color }}
                  />
                ))}
              </span>
              <span>More listeners</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-3 w-3 rounded-[3px] border border-edge bg-raised" />
              <span>No samples</span>
            </span>
          </div>

          <div className="mt-6">
            <h3 className="text-sm font-bold">Best slots</h3>
            {slots.length > 0 ? (
              <ol className="mt-3 space-y-2">
                {slots.map((slot, i) => (
                  <li
                    key={`${slot.weekday}-${slot.hour}`}
                    className="flex items-start gap-3 rounded-lg border border-edge bg-raised px-3.5 py-2.5"
                  >
                    <span className="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ember text-[11px] font-bold text-white">
                      {i + 1}
                    </span>
                    <span className="text-sm">{slot.sentence}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-2 text-sm text-muted">
                Not enough samples yet: a slot needs at least {MIN_SLOT_SAMPLES} samples (one
                per minute the station runs) before it can be called the best time to go live.
              </p>
            )}
          </div>
        </>
      )}

      <p className="mt-5 text-xs text-muted">
        All times are station time ({heatmap.timeZone}) · Last {heatmap.weeks} weeks ·{" "}
        {heatmap.totalSamples.toLocaleString("en-GB")}{" "}
        {heatmap.totalSamples === 1 ? "sample" : "samples"}
      </p>
    </section>
  );
}
