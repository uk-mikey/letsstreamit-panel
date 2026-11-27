"use client";
import { useEffect, useState } from "react";
import { trackKey } from "@/lib/radio-tools-shared";
export function ListenerTrackTools({ stationId, title, artist = "", stationName = "", share = false }: { stationId: string; title: string; artist?: string; stationName?: string; share?: boolean }) {
 const [saved, setSaved] = useState(false), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
 useEffect(() => { const c = new AbortController(); fetch("/api/favorites", { signal: c.signal }).then(async (r) => r.ok ? r.json() : null).then((d) => { if (d && !c.signal.aborted) setSaved(d.favorites.some((f: { stationId: string; key: string }) => f.stationId === stationId && f.key === trackKey(title, artist))); }).catch(() => {}); return () => c.abort(); }, [stationId, title, artist]);
 async function favorite() { setBusy(true); setMessage(""); try { const r = await fetch("/api/favorites", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ stationId, title, artist, on: !saved }) }); const d = await r.json(); if (!r.ok) throw new Error(r.status === 401 ? "Sign in to save favorite tracks." : d.error); setSaved(!saved); } catch (e) { setMessage((e as Error).message); } finally { setBusy(false); } }
 async function card() {
  setBusy(true); setMessage("");
  try {
   const canvas = document.createElement("canvas"); canvas.width = 1200; canvas.height = 630; const ctx = canvas.getContext("2d"); if (!ctx) throw new Error("Canvas unavailable.");
   ctx.fillStyle = "#101716"; ctx.fillRect(0, 0, 1200, 630); ctx.fillStyle = "#f59e0b"; ctx.fillRect(60, 70, 8, 480);
   // Artwork stays on our origin to avoid tainting the downloadable canvas.
   const cover = new Image(); cover.src = `/api/stations/${stationId}/share-art?${new URLSearchParams({ title, artist })}`;
   await new Promise<void>((resolve) => { const timer = setTimeout(resolve, 6000); cover.onload = cover.onerror = () => { clearTimeout(timer); resolve(); }; });
   if (cover.naturalWidth) { ctx.drawImage(cover, 930, 70, 200, 200); }
   ctx.font = "bold 24px sans-serif"; ctx.fillText("LIVE ON AIR", 100, 110); ctx.fillStyle = "#fff"; ctx.font = "bold 48px sans-serif"; ctx.fillText(title.slice(0, 42), 100, 260, 1020); ctx.font = "32px sans-serif"; ctx.fillText(artist.slice(0, 60), 100, 330, 1020); ctx.font = "24px sans-serif"; ctx.fillText(stationName.slice(0, 65), 100, 450, 1020); ctx.fillStyle = "#a6b5af"; ctx.font = "20px sans-serif"; ctx.fillText(window.location.origin + `/api/stations/${stationId}/tune-in`, 100, 520, 1020);
   const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => b ? resolve(b) : reject(new Error("Could not create card.")), "image/png"));
   const url = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = url; a.download = "now-playing.png"; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) { setMessage((e as Error).message); } finally { setBusy(false); }
 }
 return <div className="mt-2 flex flex-wrap items-center gap-2"><button className="btn btn-ghost !py-1 !text-xs" disabled={busy || !title} onClick={() => void favorite()}>{saved ? "♥ Saved · remove" : "♡ Favorite"}</button>{share ? <><button className="btn btn-ghost !py-1 !text-xs" disabled={busy || !title} onClick={() => void card()}>Download share card</button><button className="btn btn-ghost !py-1 !text-xs" onClick={() => { void navigator.clipboard.writeText(window.location.href).then(() => setMessage("Link copied."), () => setMessage("Copy the address from your browser.")); }}>Copy listening link</button></> : null}{message ? <p role="status" className="text-xs text-muted">{message}</p> : null}</div>;
}
