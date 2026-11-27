/**
 * The two readouts shared by the panels that report capacity: a labelled
 * **meter** (usage against a limit, with the numbers spelled out beside it) and
 * a **fact** (one labelled value in a definition list).
 *
 * No hooks and no data fetching, so the same components are used by the admin
 * overview (a client component that polls `/api/admin/health`) and by a
 * station's AutoDJ storage panel (drawn on the server). They are presentation
 * only: every number, band and percentage is computed by
 * `src/lib/server-load.ts`, so the badge and the bar can never disagree about
 * how full something is.
 */

export type Tone = "ok" | "busy" | "critical";

/** The fill colour a tone means, in the panel's own theme tokens. */
const FILL: Record<Tone, string> = {
  ok: "bg-ok",
  busy: "bg-ember",
  critical: "bg-flame",
};

const BADGE: Record<Tone, string> = {
  ok: "badge-ok",
  busy: "badge-ember",
  critical: "badge-error",
};

export function toneBadge(tone: Tone): string {
  return BADGE[tone];
}

export function Meter({
  label,
  usedBytes,
  totalBytes,
  percent,
  tone,
  format,
  note,
}: {
  label: string;
  usedBytes: number;
  totalBytes: number;
  /** 0–100, already clamped by the caller. */
  percent: number;
  tone: Tone;
  /** How a byte count is written; the server and the station page agree. */
  format: (bytes: number) => string;
  note?: string;
}) {
  const width = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs">
        <span className="font-semibold text-muted">{label}</span>
        <span className="text-muted">
          {format(usedBytes)} of {format(totalBytes)} · {percent}%
        </span>
      </div>
      <div
        className="mt-1.5 h-2 overflow-hidden rounded-full border border-edge bg-raised"
        role="progressbar"
        aria-label={label}
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className={`h-full rounded-full ${FILL[tone]}`} style={{ width: `${width}%` }} />
      </div>
      {note ? <p className="mt-1 text-[11px] leading-relaxed text-muted">{note}</p> : null}
    </div>
  );
}

/** One labelled value in a definition list — a fact about the server. */
export function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-semibold uppercase tracking-wider text-muted">{label}</dt>
      <dd className="mt-0.5 truncate text-sm font-medium" title={value}>
        {value}
      </dd>
    </div>
  );
}
