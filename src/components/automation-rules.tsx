"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";

/**
 * Automations tab card: list the station's time-based rules, add or edit one,
 * pause/enable or delete it, and show the newest runs with their outcome.
 *
 * All timing is shown as the station's own wall clock ("station time"): the
 * server matches rules in the station's IANA time zone, so the sentence here
 * says the same thing the scheduler will do.
 */

type Kind = "theme" | "playlist" | "liner";

type Rule = {
  id: string;
  name: string;
  kind: Kind;
  value: string;
  days: string; // csv of 0-6; '' = every day
  atMinute: number;
  everyHour: boolean;
  atHour: number | null;
  fromMonthDay: string | null;
  toMonthDay: string | null;
  enabled: boolean;
};

type Run = {
  id: string;
  automationId: string;
  name: string;
  slot: string;
  ranAt: string;
  ok: boolean;
  detail: string;
};

type Choice = { id: string; label: string };

type Payload = {
  rules: Rule[];
  runs: Run[];
  choices: {
    themes: { id: string; name: string }[];
    playlists: { id: string; name: string }[];
    liners: { id: string; title: string }[];
  };
};

const KIND_LABEL: Record<Kind, string> = {
  theme: "Theme",
  playlist: "Playlist",
  liner: "Liner",
};

const KIND_OPTION: Record<Kind, string> = {
  theme: "Change the public page theme",
  playlist: "Queue a playlist in the AutoDJ",
  liner: "Play a liner now",
};

const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_LONG = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

function two(n: number): string {
  return String(n).padStart(2, "0");
}

function optionsFor(choices: Payload["choices"], kind: Kind): Choice[] {
  if (kind === "theme") return choices.themes.map((t) => ({ id: t.id, label: t.name }));
  if (kind === "playlist") return choices.playlists.map((p) => ({ id: p.id, label: p.name }));
  return choices.liners.map((l) => ({ id: l.id, label: l.title }));
}

function valueLabel(choices: Payload["choices"], rule: { kind: Kind; value: string }): string {
  const found = optionsFor(choices, rule.kind).find((o) => o.id === rule.value);
  if (found) return found.label;
  return rule.kind === "theme" ? "Removed theme" : "Removed item";
}

function ruleDays(rule: Rule): number[] {
  return rule.days
    .split(",")
    .map((v) => Number(v.trim()))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
}

/** "Every day at 18:00 · station time" / "Every hour at :00 · station time". */
function scheduleText(rule: Rule): string {
  const list = ruleDays(rule);
  const dayText =
    list.length === 0 || list.length === 7
      ? "Every day"
      : list.map((n) => DAY_LONG[n]).join(", ");
  const timeText = rule.everyHour
    ? `every hour at :${two(rule.atMinute)}`
    : `at ${two(rule.atHour ?? 0)}:${two(rule.atMinute)}`;
  const rangeText =
    rule.fromMonthDay && rule.toMonthDay
      ? ` · ${rule.fromMonthDay} to ${rule.toMonthDay}`
      : "";
  return `${dayText} · ${timeText} · station time${rangeText}`;
}

export function AutomationRules({ stationId }: { stationId: string }) {
  const endpoint = `/api/stations/${stationId}/automations`;
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [kind, setKind] = useState<Kind>("theme");
  const [value, setValue] = useState("");
  const [everyHour, setEveryHour] = useState(false);
  const [atHour, setAtHour] = useState("18");
  const [atMinute, setAtMinute] = useState("0");
  const [days, setDays] = useState<number[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const formRef = useRef<HTMLFormElement | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch(endpoint, { cache: "no-store" });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || "Could not load the automation rules.");
        if (alive) setData(body as Payload);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : "Could not load the automation rules.");
      }
    })();
    return () => {
      alive = false;
    };
  }, [endpoint]);

  const options = useMemo(
    () => (data ? optionsFor(data.choices, kind) : []),
    [data, kind]
  );

  // Keep the chosen target valid when the kind changes or the list reloads
  // (a deleted playlist must not stay selected invisibly).
  useEffect(() => {
    if (!data) return;
    if (!options.some((o) => o.id === value)) setValue(options[0]?.id ?? "");
  }, [data, options, value]);

  async function send(body: Record<string, unknown>): Promise<boolean> {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || "The request failed.");
      setData(result as Payload);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "The request failed.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  function resetForm() {
    setEditingId(null);
    setName("");
    setEveryHour(false);
    setAtHour("18");
    setAtMinute("0");
    setDays([]);
    setFrom("");
    setTo("");
  }

  function toggleDay(day: number) {
    setDays((prev) => (prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort()));
  }

  function startEdit(rule: Rule) {
    setEditingId(rule.id);
    setName(rule.name);
    setKind(rule.kind);
    setValue(rule.value);
    setEveryHour(rule.everyHour);
    setAtHour(two(rule.atHour ?? 18));
    setAtMinute(String(rule.atMinute));
    setDays(ruleDays(rule));
    setFrom(rule.fromMonthDay ?? "");
    setTo(rule.toMonthDay ?? "");
    setError("");
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const rule = {
      name,
      kind,
      value,
      days,
      atMinute: Number(atMinute),
      everyHour,
      atHour: everyHour ? null : Number(atHour),
      fromMonthDay: from.trim() || null,
      toMonthDay: to.trim() || null,
    };
    const ok = await send(
      editingId ? { action: "update", id: editingId, rule } : { action: "create", rule }
    );
    if (ok) resetForm();
  }

  const canSave = !busy && name.trim().length > 0 && value !== "" && options.length > 0;

  return (
    <div className="space-y-6">
      <section className="card p-6" aria-label="Automation rules">
        <h2 className="flex items-center gap-2 text-xl font-bold">
          <HeadingIcon icon="⏰" />
          Automations
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          Rules run on their own at a set minute in the station&apos;s time zone
          (set on the Schedule tab). For example, play a liner at the top of every hour,
          queue a morning playlist, or use a holiday theme from 12-01 to 01-01. Times are
          station time. Each rule runs at most once per minute.
        </p>

        {error ? (
          <div className="mt-4">
            <Alert>{error}</Alert>
          </div>
        ) : null}

        {!data && !error ? (
          <p className="mt-4 text-sm text-muted">Loading the automation rules…</p>
        ) : null}

        {data ? (
          <>
            <div className="mt-5">
              {data.rules.length === 0 ? (
                <p className="rounded-xl border border-edge bg-raised p-4 text-sm text-muted">
                  No rules yet. Add one below — for example &quot;News liner&quot;: play
                  a liner, every hour at :00.
                </p>
              ) : (
                <ul className="space-y-3">
                  {data.rules.map((rule) => (
                    <li key={rule.id} className="rounded-xl border border-edge bg-raised p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="break-words font-semibold">{rule.name}</span>
                            <span className="badge badge-ember">{KIND_LABEL[rule.kind]}</span>
                            {!rule.enabled ? <span className="badge">Paused</span> : null}
                          </div>
                          <p className="mt-1 text-sm text-muted">
                            {KIND_OPTION[rule.kind]}: <span className="text-foreground">{valueLabel(data.choices, rule)}</span>
                          </p>
                          <p className="mt-0.5 text-sm text-muted">{scheduleText(rule)}</p>
                        </div>
                        <div className="flex shrink-0 flex-wrap gap-2">
                          <button
                            type="button"
                            className="btn btn-ghost !py-1.5 !text-sm"
                            disabled={busy}
                            onClick={() =>
                              void send({ action: "toggle", id: rule.id, enabled: !rule.enabled })
                            }
                          >
                            {rule.enabled ? "Pause" : "Enable"}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost !py-1.5 !text-sm"
                            disabled={busy}
                            onClick={() => startEdit(rule)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost !py-1.5 !text-sm"
                            disabled={busy}
                            onClick={() => {
                              if (window.confirm(`Delete the rule "${rule.name}"?`)) {
                                void send({ action: "delete", id: rule.id });
                              }
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <form
              ref={formRef}
              className="mt-6 space-y-4 rounded-xl border border-edge bg-raised p-4"
              onSubmit={(e) => void submit(e)}
            >
              <h3 className="font-bold">{editingId ? "Edit rule" : "Add a rule"}</h3>

              <Field label="Name">
                <input
                  className="input w-full"
                  required
                  maxLength={80}
                  placeholder="News liner at the top of the hour"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>

              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Action">
                  <select
                    className="input w-full"
                    value={kind}
                    onChange={(e) => setKind(e.target.value as Kind)}
                  >
                    {(Object.keys(KIND_OPTION) as Kind[]).map((k) => (
                      <option key={k} value={k}>
                        {KIND_OPTION[k]}
                      </option>
                    ))}
                  </select>
                </Field>

                <Field
                  label={kind === "theme" ? "Theme" : kind === "playlist" ? "Playlist" : "Liner"}
                  hint={
                    options.length === 0
                      ? kind === "liner"
                        ? "This station has no liners yet. Create one in Rotation → Voice tracks."
                        : kind === "playlist"
                          ? "This station has no playlists yet. Create one on the Playlists tab."
                          : undefined
                      : undefined
                  }
                >
                  <select
                    className="input w-full"
                    value={value}
                    disabled={options.length === 0}
                    onChange={(e) => setValue(e.target.value)}
                  >
                    {options.length === 0 ? (
                      <option value="">Nothing to choose yet</option>
                    ) : (
                      options.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.label}
                        </option>
                      ))
                    )}
                  </select>
                </Field>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="When">
                  <select
                    className="input w-full"
                    value={everyHour ? "hour" : "day"}
                    onChange={(e) => setEveryHour(e.target.value === "hour")}
                  >
                    <option value="day">Once a day</option>
                    <option value="hour">Every hour</option>
                  </select>
                </Field>

                {everyHour ? (
                  <Field label="Minute of every hour" hint="0 = the top of the hour.">
                    <select
                      className="input w-full"
                      value={atMinute}
                      onChange={(e) => setAtMinute(e.target.value)}
                    >
                      {Array.from({ length: 60 }, (_, m) => (
                        <option key={m} value={m}>
                          :{two(m)}
                        </option>
                      ))}
                    </select>
                  </Field>
                ) : (
                  <Field label="Time (station time)">
                    <input
                      type="time"
                      className="input w-full"
                      required
                      value={`${two(Number(atHour))}:${two(Number(atMinute))}`}
                      onChange={(e) => {
                        const m = /^(\d{2}):(\d{2})$/.exec(e.target.value);
                        if (m) {
                          setAtHour(m[1]);
                          setAtMinute(String(Number(m[2])));
                        }
                      }}
                    />
                  </Field>
                )}
              </div>

              <fieldset>
                <legend className="text-sm font-medium text-muted">
                  Days <span className="font-normal">(leave all unticked for every day)</span>
                </legend>
                <div className="mt-2 flex flex-wrap gap-3">
                  {DAY_SHORT.map((label, day) => (
                    <label key={day} className="inline-flex items-center gap-1.5 text-sm">
                      <input
                        type="checkbox"
                        checked={days.includes(day)}
                        onChange={() => toggleDay(day)}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Date range start (optional)">
                  <input
                    className="input w-full"
                    maxLength={5}
                    placeholder="MM-DD, e.g. 12-01"
                    value={from}
                    onChange={(e) => setFrom(e.target.value)}
                  />
                </Field>
                <Field
                  label="Date range end (optional)"
                  hint="Leave both empty for the whole year. Holiday example: 12-01 to 01-01."
                >
                  <input
                    className="input w-full"
                    maxLength={5}
                    placeholder="MM-DD, e.g. 01-01"
                    value={to}
                    onChange={(e) => setTo(e.target.value)}
                  />
                </Field>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button className="btn btn-primary" disabled={!canSave}>
                  {busy ? "Saving…" : editingId ? "Save changes" : "Add rule"}
                </button>
                {editingId ? (
                  <button type="button" className="btn btn-ghost" disabled={busy} onClick={resetForm}>
                    Cancel
                  </button>
                ) : null}
              </div>
            </form>

            <div className="mt-6">
              <h3 className="font-bold">Recent runs</h3>
              <p className="mt-1 text-sm text-muted">
                The newest 20 runs. Queue and liner rules need the AutoDJ to be running;
                a theme rule works on a stopped station too.
              </p>
              {data.runs.length === 0 ? (
                <p className="mt-3 text-sm text-muted">No runs yet.</p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {data.runs.map((run) => (
                    <li
                      key={run.id}
                      className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-lg border border-edge bg-raised px-3 py-2 text-sm"
                    >
                      <span className={run.ok ? "badge badge-ok" : "badge badge-error"}>
                        {run.ok ? "Done" : "Failed"}
                      </span>
                      <span className="font-mono text-xs text-muted">
                        {run.slot.replace("T", " ")}
                      </span>
                      <span className="font-medium">{run.name}</span>
                      <span className="break-words text-muted">{run.detail}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        ) : null}
      </section>
    </div>
  );
}
