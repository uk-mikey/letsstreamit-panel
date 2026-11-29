"use client";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import Hls from "hls.js";
import { ListenerTrackTools } from "./listener-track-tools";
import { ListenerSession, newSessionKey, postTuneOut } from "@/lib/player-session";
import { postTelemetry } from "@/lib/player-telemetry";

type Props = { stationId: string; accent: string; initialTitle: string | null; initialListeners: number | null; initialOnline: boolean; compact?: boolean; hls?: boolean };
const SKINS = ["Midnight", "Glass", "Paper", "Studio"] as const;
type Skin = typeof SKINS[number];
const COLOURS = [{ name: "Amber", value: "#ffb454" }, { name: "Mint", value: "#64e2b1" }, { name: "Ocean", value: "#75bfff" }, { name: "Coral", value: "#ff8e95" }, { name: "Lavender", value: "#c4adff" }];
export function RadioPlayer(props: Props) {
 return <Player key={props.stationId} {...props} />;
}
function Player({ stationId, accent, initialTitle, initialListeners, initialOnline, compact = false, hls = false }: Props) {
 const audioRef = useRef<HTMLAudioElement | null>(null);
 const hlsRef = useRef<Hls | null>(null);
 // HLS recovery is deliberately stateful: a fatal network error must not turn
 // into an immediate reload loop while the station is offline. The delay grows
 // to 30s, and the public status gate tears the loader down once the station is
 // known to be offline; the next online transition starts a clean instance.
 const hlsRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
 const hlsRetryDelay = useRef(1000);
 const playbackWanted = useRef(false);
 const [hlsOffline, setHlsOffline] = useState(false);
 const [title, setTitle] = useState(initialTitle), [listeners, setListeners] = useState(initialListeners), [online, setOnline] = useState(initialOnline), [sourceConnected, setSourceConnected] = useState<boolean | null>(null), [error, setError] = useState("");
 const hlsSourceOffline = sourceConnected === false;
 // Listener-limit state from the station API: the proxy refuses a full station,
 // and the player says why instead of "the stream is unavailable".
 const [capacityFull, setCapacityFull] = useState(false);
 // Adaptive quality: repeated stalls step the listener down to the next lower
 // bitrate the station has configured, once per two stalls, and say so.
 const [qualityNote, setQualityNote] = useState("");
 const stalledRef = useRef(0);
 // The engine answering is not the same as being on air: with nothing connected
 // to the mount it is silence, and the player says so instead of "LIVE".
 const live = online && !hlsSourceOffline && !hlsOffline;
 const [bitrates, setBitrates] = useState<number[]>([]), [quality, setQuality] = useState("");
 const [skin, setSkin] = useState<Skin>("Midnight"), [colour, setColour] = useState(""), [volume, setVolume] = useState(0.8), [muted, setMuted] = useState(false);
 const [playing, setPlaying] = useState(false), [loading, setLoading] = useState(false), [settingsOpen, setSettingsOpen] = useState(false), [loadedPreferences, setLoadedPreferences] = useState(false);
 const [sleepUntil, setSleepUntil] = useState<number | null>(null), [sleepRemaining, setSleepRemaining] = useState(0);
 const playAttempt = useRef(0);
 // Tune-out analytics (src/lib/player-session.ts): one session per continuous
 // listen, reported when it ends. Nothing about the listener is collected — just
 // how long they played and what was on air when they stopped.
 const sessionRef = useRef<ListenerSession | null>(null);
 const trackRef = useRef("");
 const artistRef = useRef("");
 const storageKey = `radio-player:${stationId}`;
 useEffect(() => {
  // Defer browser-only preferences until hydration; station changes remount the player.
  const timer = setTimeout(() => {
  try {
   const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
   if (saved && typeof saved === "object") {
    if (SKINS.includes(saved.skin)) setSkin(saved.skin);
    if (typeof saved.colour === "string" && /^#[0-9a-f]{6}$/i.test(saved.colour)) setColour(saved.colour);
    if (typeof saved.volume === "number" && Number.isFinite(saved.volume)) setVolume(Math.max(0, Math.min(1, saved.volume)));
   }
  } catch { /* Storage can be unavailable in embedded/private browsers. */ }
  setLoadedPreferences(true);
  }, 0);
  return () => clearTimeout(timer);
 }, [storageKey]);
 useEffect(() => {
  if (!loadedPreferences) return;
  try { localStorage.setItem(storageKey, JSON.stringify({ skin, colour, volume })); } catch { /* Playback never depends on storage. */ }
 }, [storageKey, skin, colour, volume, loadedPreferences]);
 useEffect(() => { if (audioRef.current) { audioRef.current.volume = volume; audioRef.current.muted = muted; } }, [volume, muted]);
 // HLS audio: Safari plays the manifest natively; every other browser attaches
 // hls.js to the same <audio> element. The manifest is same-origin HTTPS through
 // the panel's route, like the video player, so no extra port or mixed content.
 // The public status is the gate: while the station is offline (or its origin
 // has no source) no loader exists to poll the manifest. A network failure while
 // the station still looks online backs off before the next attempt; a later
 // offline→online transition destroys the old loader and starts a clean one.
 useEffect(() => {
  const audio = audioRef.current;
  if (!audio || !hls) return;
  const src = `/api/stations/${stationId}/hls?file=index.m3u8`;
  if (!online || hlsSourceOffline) return;
  hlsRetryDelay.current = 1000;
  let alive = true;
  const clearRetry = () => {
   if (hlsRetryTimer.current) { clearTimeout(hlsRetryTimer.current); hlsRetryTimer.current = null; }
  };
  const scheduleRetry = (retry: () => void) => {
   if (!alive || hlsRetryTimer.current) return;
   const delay = hlsRetryDelay.current;
   hlsRetryDelay.current = Math.min(delay * 2, 30000);
   hlsRetryTimer.current = setTimeout(() => {
    hlsRetryTimer.current = null;
    if (alive) retry();
   }, delay);
  };
  if (audio.canPlayType("application/vnd.apple.mpegurl")) {
   const onReady = () => {
    if (!alive) return;
    clearRetry();
    hlsRetryDelay.current = 1000;
    setHlsOffline(false);
    setError("");
    if (playbackWanted.current && audio.paused) void audio.play().catch(() => {});
   };
   const onError = () => {
    if (!alive) return;
    setPlaying(false);
    setLoading(false);
    setHlsOffline(true);
    setError("The HLS stream is offline. Waiting for the station to come back.");
    scheduleRetry(() => {
     if (!alive) return;
     audio.pause();
     audio.removeAttribute("src");
     audio.load();
     audio.src = src;
     if (playbackWanted.current) void audio.play().catch(() => {});
    });
   };
   audio.addEventListener("loadedmetadata", onReady);
   audio.addEventListener("playing", onReady);
   audio.addEventListener("error", onError);
   audio.src = src;
   if (playbackWanted.current) void audio.play().catch(() => {});
   return () => {
    alive = false;
    clearRetry();
    audio.removeEventListener("loadedmetadata", onReady);
    audio.removeEventListener("playing", onReady);
    audio.removeEventListener("error", onError);
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
   };
  }
  if (!Hls.isSupported()) {
   queueMicrotask(() => {
    if (!alive) return;
    setHlsOffline(true);
    setError("This browser cannot play HLS audio.");
   });
   return () => { alive = false; };
  }
  const instance = new Hls({ lowLatencyMode: false, liveSyncDurationCount: 3 });
  hlsRef.current = instance;
  instance.on(Hls.Events.MANIFEST_PARSED, () => {
   if (!alive) return;
   clearRetry();
   hlsRetryDelay.current = 1000;
   setHlsOffline(false);
   setError("");
   if (playbackWanted.current && audio.paused) void audio.play().catch(() => {});
  });
  instance.on(Hls.Events.ERROR, (_event, data) => {
   if (!alive || !data.fatal) return;
   if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
    setPlaying(false);
    setLoading(false);
    setHlsOffline(true);
    setError("The HLS stream is offline. Waiting for the station to come back.");
    scheduleRetry(() => instance.startLoad());
    return;
   }
   if (data.type === Hls.ErrorTypes.MEDIA_ERROR) { instance.recoverMediaError(); return; }
   setHlsOffline(true);
   setError("The HLS stream dropped. Try reconnecting.");
  });
  instance.loadSource(src);
  instance.attachMedia(audio);
  return () => {
   alive = false;
   clearRetry();
   instance.destroy();
   hlsRef.current = null;
   audio.pause();
   audio.removeAttribute("src");
   audio.load();
  };
 }, [hls, stationId, online, hlsSourceOffline]);
 useEffect(() => {
  const parts = title?.includes(" - ") ? [title.split(" - ")[0], title.split(" - ").slice(1).join(" - ")] : ["", title ?? ""];
  artistRef.current = parts[0]; trackRef.current = parts[1];
  sessionRef.current?.track(trackRef.current, artistRef.current);
 }, [title]);
 useEffect(() => {
  const flush = (reason: string) => {
   const session = sessionRef.current;
   if (!session) return;
   sessionRef.current = null;
   const end = session.end(reason);
   if (end) postTuneOut(stationId, end);
  };
  const onHide = () => { if (document.visibilityState === "hidden") flush("hidden"); };
  const onPageHide = () => flush("closed");
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", onPageHide);
  return () => {
   document.removeEventListener("visibilitychange", onHide);
   window.removeEventListener("pagehide", onPageHide);
   flush("closed");
  };
 }, [stationId]);
 useEffect(() => {
  if (!sleepUntil) return;
  const tick = () => {
   const remaining = Math.max(0, Math.ceil((sleepUntil - Date.now()) / 1000));
   setSleepRemaining(remaining);
   if (!remaining) { playAttempt.current++; audioRef.current?.pause(); setSleepUntil(null); }
  };
  tick(); const timer = setInterval(tick, 1000); return () => clearInterval(timer);
 }, [sleepUntil]);
 useEffect(() => {
  const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
  async function tick() { try { const res = await fetch(`/api/stations/${stationId}/public`, { cache: "no-store", signal: controller.signal }); if (!res.ok) return; const data = await res.json(); if (!controller.signal.aborted) { setTitle(data.nowPlaying?.title ?? null); setListeners(data.nowPlaying?.listeners ?? null); setOnline(!!data.nowPlaying?.online); setSourceConnected(typeof data.nowPlaying?.sourceConnected === "boolean" ? data.nowPlaying.sourceConnected : null); setBitrates(Array.isArray(data.lowBitrates) ? data.lowBitrates.filter((b: unknown) => typeof b === "number" && b >= 32 && b <= 320) : []); setCapacityFull(Boolean(data.capacity?.full)); } } catch { /* Metadata failures do not stop native playback. */ } finally { if (!controller.signal.aborted) timer = setTimeout(tick, 15000); } }
  void tick(); return () => { controller.abort(); clearTimeout(timer); };
 }, [stationId]);
 async function start(reconnect = false) {
  const audio = audioRef.current; if (!audio) return;
  const attempt = ++playAttempt.current;
  playbackWanted.current = true;
  setError(""); setLoading(true);
  if (hls && (!online || hlsSourceOffline)) {
   setLoading(false);
   setError("The station is offline. It will reconnect when it comes back.");
   return;
  }
  if (reconnect) {
   audio.pause();
   if (hlsRetryTimer.current) { clearTimeout(hlsRetryTimer.current); hlsRetryTimer.current = null; }
   hlsRetryDelay.current = 1000;
   // hls.js owns the MediaSource; `audio.load()` would detach it. Ask the
   // loader for a fresh manifest instead, which is the HLS equivalent.
   if (hlsRef.current) hlsRef.current.startLoad();
   else audio.load();
  }
  try { await audio.play(); } catch {
   if (attempt === playAttempt.current) { setLoading(false); setError("Playback could not start. Check your connection or try standard quality."); }
  }
 }
 function pause() { playAttempt.current++; playbackWanted.current = false; audioRef.current?.pause(); setLoading(false); }
 // A stall is the only signal a browser gives that the chosen rendition is too
 // much for this connection. Two of them in a row step down to the next lower
 // configured bitrate and reconnect; the station's ladder already serves those
 // mounts, so this is the adaptive half that was missing, not a new transcode.
 function handleWaiting() {
  setLoading(true);
  postTelemetry(stationId, "stall", { bitrate: quality ? Number(quality) : undefined });
  // The bitrate ladder is an Icecast/Shoutcast feature; HLS playback has one
  // rendition today, so there is no lower configured stream to step down to.
  if (hls) return;
  const options = [...bitrates].sort((a, b) => a - b);
  if (options.length === 0 || capacityFull) return;
  const current = quality ? Number(quality) : Number.POSITIVE_INFINITY;
  const lower = options.find((b) => b < current);
  if (lower === undefined) return;
  stalledRef.current += 1;
  if (stalledRef.current < 2) return;
  stalledRef.current = 0;
  setQuality(String(lower));
  setQualityNote(`Switched to ${lower} kbps — this connection was buffering at the higher quality.`);
  const audio = audioRef.current;
  if (audio) {
   audio.src = `/api/stations/${stationId}/stream?bitrate=${lower}`;
   void start(true);
  }
 }
 const artist = title?.includes(" - ") ? title.split(" - ")[0] : "";
 const track = title?.includes(" - ") ? title.split(" - ").slice(1).join(" - ") : title;
 const activeColour = colour || (/^#[0-9a-f]{6}$/i.test(accent) ? accent : "#ffb454");
 const style = { "--player-accent": activeColour } as CSSProperties;
 return <section className={`radio-player radio-skin-${skin.toLowerCase()} ${compact ? "radio-compact" : ""}`} style={style} aria-label="Live radio player" data-skin={skin}>
  <div className="radio-topline"><span className="radio-label"><span className={`radio-status-dot ${live ? "is-online" : ""}`} />{live ? "LIVE BROADCAST" : "OFF AIR"}</span><span className="radio-secondary">{typeof listeners === "number" ? `${listeners.toLocaleString()} listening` : "Live radio"}</span></div>
  <div className="radio-track-row"><div className={`radio-record ${playing ? "is-playing" : ""}`} aria-hidden="true"><div className="radio-record-label">FM</div></div><div className="min-w-0 flex-1"><p className="radio-secondary radio-eyebrow">{playing ? "You're tuned in" : "Your soundtrack starts here"}</p><h2 className="radio-track">{track || (live ? "Live radio" : online ? "Silent right now" : "Station offline")}</h2><p className="radio-artist">{artist || (live ? "Independent sounds. Live around the clock." : "Try reconnecting when the broadcast returns.")}</p></div></div>
  <audio ref={audioRef} preload="none" aria-label="Live radio audio" src={hls ? undefined : `/api/stations/${stationId}/stream${quality ? `?bitrate=${quality}` : ""}`} onPlay={() => { playbackWanted.current = true; setPlaying(true); sessionRef.current ??= new ListenerSession(newSessionKey()); sessionRef.current.play(); sessionRef.current.track(trackRef.current, artistRef.current); }} onPlaying={() => { setPlaying(true); setLoading(false); setHlsOffline(false); setError(""); postTelemetry(stationId, "start", { bitrate: quality ? Number(quality) : undefined }); sessionRef.current ??= new ListenerSession(newSessionKey()); sessionRef.current.play(); }} onPause={() => { setPlaying(false); setLoading(false); sessionRef.current?.pause(); }} onWaiting={handleWaiting} onEnded={() => { playbackWanted.current = false; setPlaying(false); setLoading(false); }} onError={() => { setPlaying(false); setLoading(false); postTelemetry(stationId, "error", { bitrate: quality ? Number(quality) : undefined }); if (!hls) setError("The stream is unavailable. Reconnect or try standard quality."); }} />
  <div className="radio-controls"><button type="button" className="radio-play" aria-label={playing || loading ? "Pause radio" : "Play radio"} onClick={() => playing || loading ? pause() : void start()}>{playing || loading ? <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><path d="M6 4h4v16H6zm8 0h4v16h-4z" /></svg> : <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><path d="m7 3 15 9-15 9z" /></svg>}</button><div className="radio-playback-label" role="status"><strong>{loading ? "Connecting…" : playing ? "Playing live" : "Ready to listen"}</strong><span className="radio-secondary">{quality ? `${quality} kbps` : "Standard quality"} · {loading ? "Buffering stream" : "Live, not a replay"}</span></div><button type="button" className="radio-icon-button" aria-label="Reconnect live stream" title="Reconnect live stream" onClick={() => void start(true)}>↻</button><button type="button" className="radio-icon-button" aria-label="Player appearance and settings" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(!settingsOpen)}>⚙</button></div>
  <div className="radio-volume-row"><button type="button" className="radio-small-button" aria-label={muted ? "Unmute radio" : "Mute radio"} onClick={() => setMuted(!muted)}>{muted ? "Unmute" : "Mute"}</button><input type="range" aria-label="Radio volume" min="0" max="1" step="0.01" value={volume} onChange={(e) => setVolume(Number(e.target.value))} /><span className="radio-secondary radio-volume-value">{muted ? "Muted" : `${Math.round(volume * 100)}%`}</span></div>
  {sleepUntil ? <div className="radio-sleep-status"><span>Sleep timer · {Math.floor(sleepRemaining / 60)}:{String(sleepRemaining % 60).padStart(2, "0")} remaining</span><button type="button" className="radio-small-button" onClick={() => setSleepUntil(null)}>Cancel timer</button></div> : null}
  {settingsOpen ? <div className="radio-settings"><div className="radio-section-title">MAKE IT YOURS <span className="radio-secondary">Saved on this device</span></div><div className="radio-skins">{SKINS.map((name) => <button type="button" key={name} className="radio-skin-button" aria-pressed={skin === name} onClick={() => setSkin(name)}>{name}</button>)}</div><div className="radio-colours"><button type="button" className="radio-small-button" aria-pressed={!colour} onClick={() => setColour("")}>Station colour</button>{COLOURS.map((c) => <button type="button" key={c.name} className="radio-swatch" style={{ background: c.value }} title={c.name} aria-label={`${c.name} accent`} aria-pressed={colour === c.value} onClick={() => setColour(c.value)} />)}<label className="radio-custom-colour">Custom<input type="color" aria-label="Custom player accent" value={activeColour} onChange={(e) => setColour(e.target.value)} /></label></div><div className="radio-setting-fields"><label>Stream quality<select value={quality} onChange={(e) => { pause(); setQuality(e.target.value); setError(""); }}><option value="">Standard quality</option>{bitrates.map((b) => <option key={b} value={b}>{b} kbps · data saver</option>)}</select></label><label>Sleep timer<select aria-label="Radio sleep timer" value="" onChange={(e) => { const minutes = Number(e.target.value); if (minutes) { setSleepRemaining(minutes * 60); setSleepUntil(Date.now() + minutes * 60000); } }}><option value="">Choose duration</option>{[15, 30, 60, 90].map((m) => <option value={m} key={m}>{m} minutes</option>)}</select></label></div><p className="radio-secondary radio-settings-note">Changing quality pauses playback. Press play to tune in again. Sleep timer works while this page remains open.</p></div> : null}
  {title ? <div className="radio-listener-tools"><ListenerTrackTools stationId={stationId} title={track || title} artist={artist} share /></div> : null}
  {qualityNote ? <p role="status" className="radio-secondary">{qualityNote}</p> : null}
  {capacityFull ? <p role="status" className="radio-secondary">This station is at its listener limit right now — try again in a moment.</p> : null}
  {error ? <p role="alert" className="radio-error">{error}</p> : null}
 </section>;
}
