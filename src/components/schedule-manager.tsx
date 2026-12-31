"use client";
import { useCallback, useEffect, useState } from "react";
import { Alert, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";
import { DAY_NAMES, fmtMinute, currentShow, nextShow, isOpenShift, type ShowLike } from "@/lib/schedule-shared";
import { slotsOverlap } from "@/lib/programming-shared";

type Show = ShowLike & { userId: string | null; openToCrew?: boolean; claimedAt?: string | null };
type OpenShift = Show & { startsIn?: string };
type Data = {
  timezone: string;
  shows: Show[];
  openShifts?: OpenShift[];
  crew: { id: string; name: string }[];
  covers: { id: string; title: string; replacementName: string; reason: string; status: string }[];
  audit: { id: string; actorName: string; action: string; detail: string; createdAt: string }[];
};
export function ScheduleManager({ stationId, userId, canManage }: { stationId: string; userId: string; canManage: boolean }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [zone, setZone] = useState("");
  const [day, setDay] = useState(0);
  const [start, setStart] = useState("08:00");
  const [end, setEnd] = useState("10:00");
  const endpoint = `/api/stations/${stationId}/schedule`;
  const load = useCallback(async () => {
    const res = await fetch(endpoint, { cache: "no-store" });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || "Could not load schedule.");
    setData(body); setZone(body.timezone);
  }, [endpoint]);
  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { cache: "no-store", signal: controller.signal })
      .then(async (res) => { const body = await res.json(); if (!res.ok) throw new Error(body.error || "Could not load schedule."); return body; })
      .then((body: Data) => { if (!controller.signal.aborted) { setData(body); setZone(body.timezone); } })
      .catch((e: Error) => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [endpoint]);
  async function act(body: Record<string, unknown>) {
    setBusy(true); setError("");
    try {
      const res = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const result = await res.json();
      if (!res.ok) { await load().catch(() => {}); throw new Error(result.error || "Could not save."); }
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Network error."); }
    finally { setBusy(false); }
  }
  const minute = (value: string) => { const [h, m] = value.split(":").map(Number); return h * 60 + m; };
  const clashes = data?.shows.filter((s) => slotsOverlap(s, { dayOfWeek: day, startMinute: minute(start), endMinute: minute(end) })) || [];
  const onAir = data ? currentShow(data.shows) : null;
  const next = data ? nextShow(data.shows) : null;
  const board = (data?.openShifts || []).filter((s) => isOpenShift(s));
  return <div className="space-y-6">
    <section className="rounded-2xl border border-ember/40 bg-gradient-to-br from-ember/10 to-panel p-6"><span className="badge badge-ember">Station programming</span><h2 className="mt-3 flex items-center gap-2 text-3xl font-bold"><HeadingIcon icon="🗓️" className="text-2xl" />A lineup that runs on your time.</h2><p className="mt-3 text-sm text-muted">Weekly shows use {data?.timezone || "your station’s timezone"}, not the server clock. Overlaps are rejected. Spring-forward missing times are skipped; repeated fall-back times follow the same wall-clock slot.</p></section>
    {error ? <Alert>{error}</Alert> : null}
    {!data ? <p className="text-muted">Loading schedule…</p> : <>
      <div className="grid gap-4 sm:grid-cols-3">{[["Scheduled now", onAir?.title || "Rotation / AutoDJ"], ["Up next", next?.title || "No shows scheduled"], ["Station timezone", data.timezone]].map(([label, value]) => <div key={label} className="card p-5"><p className="text-xs uppercase tracking-wide text-muted">{label}</p><p className="mt-2 font-bold">{value}</p></div>)}</div>
      {canManage ? <form className="card flex flex-wrap items-end gap-3 p-5" onSubmit={(e) => { e.preventDefault(); void act({ action: "timezone", timezone: zone }); }}><Field label="IANA timezone" hint="Changing this keeps show times unchanged and moves their real-world airtime."><input className="input" required maxLength={80} value={zone} onChange={(e) => setZone(e.target.value)} placeholder="Europe/London" /></Field><button className="btn btn-ghost" disabled={busy}>Save timezone</button></form> : null}

      {/* Open shift board: slots the owner offered and nobody has taken yet. */}
      <section className="card p-6" aria-label="Open shifts">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-lg font-bold"><HeadingIcon icon="📣" />Open shifts</h3>
            <p className="mt-1 text-sm text-muted">Slots opened to the crew. Any accepted crew member can claim one — the first to claim it presents that show every week.</p>
          </div>
          <span className="badge badge-ember">{board.length} open</span>
        </div>
        {board.length ? <ul className="mt-4 space-y-3">{board.map((s) => <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-edge bg-raised p-4">
          <div>
            <h4 className="font-bold">{s.title} <span className="badge badge-ember ml-2">Open shift</span></h4>
            <p className="mt-1 text-sm text-muted">{DAY_NAMES[s.dayOfWeek]} {fmtMinute(s.startMinute)}–{fmtMinute(s.endMinute)} · {data.timezone}{s.startsIn ? ` · starts ${s.startsIn}` : ""}</p>
            {s.description ? <p className="mt-1 text-sm text-muted">{s.description}</p> : null}
          </div>
          <button className="btn btn-primary !text-xs" disabled={busy} onClick={() => void act({ action: "claim", showId: s.id })}>Claim shift</button>
        </li>)}</ul> : <p className="mt-4 text-sm text-muted">{canManage ? "No open shifts. Tick “Open to crew” when adding a show, or use “Release to crew” on a slot below." : "No open shifts right now."}</p>}
      </section>

      <section className="card p-6"><div className="flex flex-wrap justify-between gap-3"><h3 className="flex items-center gap-2 text-lg font-bold"><HeadingIcon icon="🗓️" />Weekly lineup</h3><a className="btn btn-ghost !text-xs" href={`/api/stations/${stationId}/schedule.ics`}>Subscribe / download .ics</a></div>
        {canManage ? <form className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); const open = f.get("dj") === "__open__"; void act({ action: "create", title: f.get("title"), description: f.get("description"), userId: open ? null : f.get("dj"), openToCrew: open, dayOfWeek: day, startMinute: minute(start), endMinute: minute(end) }); }}>
          <Field label="Show title"><input className="input w-full" name="title" required maxLength={80} /></Field>
          <Field label="Day"><select className="input w-full" value={day} onChange={(e) => setDay(Number(e.target.value))}>{DAY_NAMES.map((d, i) => <option key={d} value={i}>{d}</option>)}</select></Field>
          <Field label="Presenter"><select className="input w-full" name="dj"><option value="__open__">No presenter — open to crew</option>{data.crew.map((dj) => <option key={dj.id} value={dj.id}>{dj.name || "Crew"}</option>)}</select></Field>
          <Field label="Starts"><input className="input w-full" type="time" required value={start} onChange={(e) => setStart(e.target.value)} /></Field><Field label="Ends (same day)"><input className="input w-full" type="time" required value={end} onChange={(e) => setEnd(e.target.value)} /></Field><Field label="Description"><input className="input w-full" name="description" maxLength={500} /></Field>
          {clashes.length ? <p role="alert" className="text-sm text-flame sm:col-span-2 lg:col-span-3">Overlaps: {clashes.map((s) => s.title).join(", ")}</p> : null}
          <button className="btn btn-primary" disabled={busy || clashes.length > 0 || minute(end) <= minute(start)}>Add weekly show</button>
        </form> : <p className="mt-3 text-sm text-muted">Owners manage the lineup. Open shifts can be claimed from the board above, and you can give up a shift assigned to you below.</p>}
        <ul className="mt-6 space-y-4">{data.shows.map((s) => <li key={s.id} className="rounded-xl border border-edge bg-raised p-4"><div className="flex flex-wrap justify-between gap-3"><div><h4 className="font-bold">{s.title} {isOpenShift(s) ? <span className="badge badge-ember ml-2">Open shift</span> : null}</h4><p className="mt-1 text-sm text-muted">{DAY_NAMES[s.dayOfWeek]} {fmtMinute(s.startMinute)}–{fmtMinute(s.endMinute)} · {s.djName || (isOpenShift(s) ? "Open to crew" : "Unassigned")}{s.claimedAt && s.userId ? " · claimed from the open board" : ""} · {data.timezone}</p></div><div className="flex flex-wrap items-start gap-2">
          {canManage && isOpenShift(s) ? <button className="btn btn-ghost !text-xs" disabled={busy} onClick={() => void act({ action: "close-shift", showId: s.id })}>Close to crew</button> : null}
          {canManage && !isOpenShift(s) ? <button className="btn btn-ghost !text-xs" disabled={busy} onClick={() => { if (window.confirm(s.userId ? `Release “${s.title}” to the crew? This removes its presenter and lets any crew member claim it.` : `Open “${s.title}” to the crew?`)) void act({ action: "open-shift", showId: s.id }); }}>Release to crew</button> : null}
          {!canManage && s.userId === userId && !isOpenShift(s) ? <button className="btn btn-ghost !text-xs" disabled={busy} onClick={() => { if (window.confirm(`Give up “${s.title}”? It goes back on the open shift board for another crew member.`)) void act({ action: "release", showId: s.id }); }}>Give up shift</button> : null}
          {canManage ? <button className="btn btn-danger !text-xs" disabled={busy} onClick={() => { if (window.confirm(`Delete ${s.title}?`)) void act({ action: "delete", showId: s.id }); }}>Delete</button> : null}
        </div></div>
          {(canManage || s.userId === userId) && s.userId ? <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void act({ action: "cover", showId: s.id, replacementId: f.get("replacement"), reason: f.get("reason") }); }}><Field label="Request weekly replacement"><select name="replacement" className="input" required><option value="">Choose a crew DJ</option>{data.crew.filter((d) => d.id !== s.userId).map((d) => <option key={d.id} value={d.id}>{d.name || "Crew"}</option>)}</select></Field><Field label="Reason"><input name="reason" className="input" maxLength={300} /></Field><button className="btn btn-ghost !text-xs" disabled={busy}>Request approval</button><p className="w-full text-xs text-muted">Approval changes every weekly occurrence, not a one-off date.</p></form> : null}
        </li>)}</ul>{!data.shows.length ? <p className="mt-5 text-muted">No scheduled shows yet.</p> : null}
      </section>
      <section className="card p-6"><h3 className="flex items-center gap-2 text-lg font-bold"><HeadingIcon icon="✅" />Cover approvals</h3><ul className="mt-4 space-y-3">{data.covers.map((c) => <li key={c.id} className="rounded-xl border border-edge p-4"><p className="font-semibold">{c.title} → {c.replacementName || "Crew"} <span className="badge ml-2">{c.status}</span></p><p className="mt-1 text-sm text-muted">{c.reason || "No reason provided"}</p>{canManage && c.status === "pending" ? <div className="mt-3 flex gap-2"><button className="btn btn-primary !text-xs" disabled={busy} onClick={() => void act({ action: "review", coverId: c.id, status: "approved" })}>Approve weekly reassignment</button><button className="btn btn-ghost !text-xs" disabled={busy} onClick={() => void act({ action: "review", coverId: c.id, status: "rejected" })}>Reject</button></div> : null}</li>)}</ul>{!data.covers.length ? <p className="mt-4 text-sm text-muted">No requests yet.</p> : null}</section>
      <section className="card p-6"><h3 className="flex items-center gap-2 text-lg font-bold"><HeadingIcon icon="📋" />Programming audit trail</h3><p className="mt-1 text-xs text-muted">Latest 50 schedule, open-shift and chapter changes. Other station operations are not yet audited.</p><ul className="mt-4 space-y-3">{data.audit.map((a) => <li key={a.id} className="border-t border-edge pt-3 text-sm"><p><strong>{a.actorName}</strong> · {a.action}</p><p className="mt-1 text-muted">{a.detail}</p><time className="text-xs text-muted" dateTime={a.createdAt}>{new Date(a.createdAt).toLocaleString()}</time></li>)}</ul></section>
    </>}
  </div>;
}
