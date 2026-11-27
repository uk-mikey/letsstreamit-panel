"use client";
import { useState } from "react";
import Image from "next/image";
export function HistoryArt({ stationId, title, artist }: { stationId: string; title: string; artist: string }) {
 const [art, setArt] = useState(""), [url, setUrl] = useState(""), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
 async function load() { setBusy(true); try { const r = await fetch(`/api/stations/${stationId}/history-art?${new URLSearchParams({ title, artist })}`); const d = await r.json(); if (!r.ok) throw new Error("Artwork lookup unavailable; try again."); setArt(d.artwork || ""); setUrl(d.url || ""); if (!d.artwork) setMessage("No matching artwork."); } catch (e) { setMessage((e as Error).message); } finally { setBusy(false); } }
 return <div className="mt-2 flex items-center gap-2">{art ? <a href={url || "https://musicbrainz.org"} target="_blank" rel="noreferrer"><Image unoptimized src={art} width={64} height={64} alt={`Cover for ${title}`} className="rounded-lg" onError={() => { setArt(""); setMessage("This release has no available cover image."); }} /></a> : <button className="btn btn-ghost !py-1 !text-xs" disabled={busy} onClick={() => void load()}>{busy ? "Finding cover…" : "Find artwork & release"}</button>}{message ? <span className="text-xs text-muted">{message}</span> : null}</div>;
}
