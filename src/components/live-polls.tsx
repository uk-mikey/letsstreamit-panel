"use client";
import { useEffect, useState } from "react";
import { Alert, Field } from "@/components/ui";
type Poll = { id: string; question: string; options: string[]; counts: number[]; voted: number | null; closed: boolean };
export function LivePolls({ stationId, manage = false }: { stationId: string; manage?: boolean }) {
 const [polls, setPolls] = useState<Poll[]>([]), [signedIn, setSignedIn] = useState(false), [error, setError] = useState(""), [busy, setBusy] = useState(false);
 const [question, setQuestion] = useState(""), [options, setOptions] = useState("");
 const endpoint = `/api/stations/${stationId}/polls`;
 useEffect(() => {
  const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
  async function tick() { try { const res = await fetch(endpoint, { cache: "no-store", signal: controller.signal }); const body = await res.json(); if (!res.ok) throw new Error(body.error); if (!controller.signal.aborted) { setPolls(body.polls); setSignedIn(body.signedIn); } } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Unable to load polls."); } finally { if (!controller.signal.aborted) timer = setTimeout(tick, 5000); } }
  void tick(); return () => { controller.abort(); clearTimeout(timer); };
 }, [endpoint]);
 async function act(body: Record<string, unknown>) {
  setBusy(true); setError("");
  try { const res = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); const result = await res.json(); if (!res.ok) throw new Error(result.error); const updated = await fetch(endpoint, { cache: "no-store" }); if (!updated.ok) throw new Error("Saved, but results could not refresh."); const data = await updated.json(); setPolls(data.polls); setSignedIn(data.signedIn); if (body.action === "create") { setQuestion(""); setOptions(""); } } catch (e) { setError(e instanceof Error ? e.message : "Network error."); } finally { setBusy(false); }
 }
 return <section className="card mt-6 w-full p-6 text-left" aria-label="Live station polls"><span className="badge badge-ember">Audience voice</span><h2 className="mt-3 text-xl font-bold">Live polls</h2><p className="mt-2 text-sm text-muted">Results refresh every five seconds. One vote per signed-in account; votes cannot be changed.</p>
 {error ? <div className="mt-4"><Alert>{error}</Alert></div> : null}
 {manage ? <form className="mt-5 space-y-3" onSubmit={(e) => { e.preventDefault(); void act({ action: "create", question, options: options.split("\n").filter((v) => v.trim()) }); }}><Field label="Question"><input className="input w-full" required maxLength={200} value={question} onChange={(e) => setQuestion(e.target.value)} /></Field><Field label="Options (2–6, one per line)"><textarea className="input w-full" required rows={4} maxLength={486} value={options} onChange={(e) => setOptions(e.target.value)} /></Field><button className="btn btn-primary" disabled={busy || polls.some((p) => !p.closed)}>Open poll</button></form> : null}
 <div className="mt-5 space-y-5">{polls.map((p) => { const total = p.counts.reduce((a, b) => a + b, 0); return <form key={p.id} className="rounded-xl border border-edge bg-raised p-4" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); const value = f.get("option"); if (value !== null) void act({ action: "vote", pollId: p.id, option: Number(value) }); }}><fieldset disabled={busy || p.closed || p.voted !== null || !signedIn}><legend className="font-bold">{p.question} <span className="badge">{p.closed ? "Closed" : "Open"}</span></legend><div className="mt-3 space-y-3">{p.options.map((label, i) => <label key={i} className="block cursor-pointer rounded-lg border border-edge p-3"><span className="flex items-center gap-3"><input type="radio" name="option" value={i} required defaultChecked={p.voted === i} /><span className="flex-1 text-sm">{label}</span><span className="text-xs text-muted">{p.counts[i]} · {total ? Math.round(p.counts[i] / total * 100) : 0}%</span></span></label>)}</div></fieldset><p className="mt-3 text-xs text-muted">{total} votes{p.voted !== null ? " · Your vote is recorded" : ""}</p>{!p.closed && p.voted === null ? signedIn ? <button className="btn btn-primary mt-3" disabled={busy}>Vote</button> : <a className="btn btn-ghost mt-3" href={`/auth/sign-in?next=${encodeURIComponent(`/s/${stationId}`)}`}>Sign in to vote</a> : null}{manage && !p.closed ? <button type="button" className="btn btn-ghost ml-2 mt-3" disabled={busy} onClick={() => void act({ action: "close", pollId: p.id })}>Close poll</button> : null}</form>; })}</div>
 {!polls.length ? <p className="mt-5 text-sm text-muted">No polls published yet.</p> : null}
 </section>;
}
