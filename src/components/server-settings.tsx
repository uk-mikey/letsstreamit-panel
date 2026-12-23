"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { Alert, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";
import { BackgroundPicker } from "@/components/background-picker";
import type { BackgroundConfig } from "@/lib/backgrounds";
// Which ports the panel answers on (src/lib/panel-ports.ts) — the choice the
// setup wizard sets, changeable here afterwards. The report type is imported
// type-only: the listener that acts on it is server-side.
import {
  DEFAULT_PANEL_PORT_CHOICE,
  PANEL_PORT_OPTIONS,
  type PanelPortChoice,
  needsPrivilegedPort,
  normalizePanelPortChoice,
  portsLabel,
} from "@/lib/panel-ports";
import type { PanelPortsReport } from "@/lib/panel-listener";
// The port check: the other half of "which ports does this install need" — what
// is listening, what the host firewall allows, and the probe the operator's own
// browser makes of the ports a provider's security group could be blocking.
import { SetupPortCheck } from "@/components/setup-port-check";
// The engine roll call below reads its names from here, so an id like
// `shoutcast1` is never what an operator sees.
import type { EngineReport } from "@/lib/engines";
import {
  ACCENT_PRESETS,
  DEFAULT_THEME_CONFIG,
  MAX_RADIUS,
  MIN_RADIUS,
  THEMES,
  applyThemeToDocument,
  themeById,
  type ThemeConfig,
} from "@/lib/themes";

/** Byte sizes as an operator reads them (the server already sends raw numbers). */
function fmtBytes(bytes: number): string {
  if (bytes >= 1024 ** 4) return `${(bytes / 1024 ** 4).toFixed(2)} TB`;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(0, Math.round(bytes / 1024))} KB`;
}

/** The recognition providers, named as the operator knows them. */
type RecognitionProviderId = "soundhound" | "shazam" | "audd";

function recognitionProviderName(provider: RecognitionProviderId | null | undefined): string {
  if (provider === "soundhound") return "SoundHound";
  if (provider === "audd") return "AudD";
  return "Shazam";
}

/** The sections of the Server tab — one menu, one group of cards at a time. */
type SettingsSection = "general" | "storage" | "ftp" | "appearance" | "metadata" | "engines";

const SETTINGS_SECTIONS: { id: SettingsSection; label: string; icon: string }[] = [
  { id: "general", label: "General", icon: "🧭" },
  { id: "storage", label: "Storage", icon: "💾" },
  { id: "ftp", label: "FTP", icon: "📁" },
  { id: "appearance", label: "Appearance", icon: "🎨" },
  { id: "metadata", label: "Metadata", icon: "🏷️" },
  { id: "engines", label: "Engines", icon: "⚙️" },
];

export function ServerSettingsForm({ musicData }: { musicData?: ReactNode }) {
  const [section, setSection] = useState<SettingsSection>("general");
  // The cards used to share one page, so a link can still name the card it
  // wants (e.g. /admin/settings#metadata) — open the section that holds it.
  useEffect(() => {
    const wanted = SETTINGS_SECTIONS.find((one) => `#${one.id}` === window.location.hash);
    if (wanted) setSection(wanted.id);
  }, []);
  const [portMin, setPortMin] = useState("");
  const [portMax, setPortMax] = useState("");
  const [panelChoice, setPanelChoice] = useState<PanelPortChoice>(DEFAULT_PANEL_PORT_CHOICE);
  const [panelReport, setPanelReport] = useState<PanelPortsReport | null>(null);
  const [panelBusy, setPanelBusy] = useState(false);
  const [panelOk, setPanelOk] = useState(false);
  const [engines, setEngines] = useState<EngineReport[] | null>(null);
  const [smtp, setSmtp] = useState(false);
  const [ftpEnabled, setFtpEnabled] = useState(false);
  const [ftpPort, setFtpPort] = useState("2121");
  const [ftpPassiveMin, setFtpPassiveMin] = useState("21100");
  const [ftpPassiveMax, setFtpPassiveMax] = useState("21110");
  const [ftpRunning, setFtpRunning] = useState(false);
  const [ftpBind, setFtpBind] = useState("0.0.0.0");
  const [ftpAddress, setFtpAddress] = useState("0.0.0.0");
  const [ftpTlsRequired, setFtpTlsRequired] = useState(true);
  const [publicIp, setPublicIp] = useState("");
  const [publicIpBusy, setPublicIpBusy] = useState(false);
  const [publicIpOk, setPublicIpOk] = useState(false);
  const [mediaQuotaMb, setMediaQuotaMb] = useState("5120");
  const [mediaDefaultQuotaMb, setMediaDefaultQuotaMb] = useState(5120);
  const [mediaMaxUploadMb, setMediaMaxUploadMb] = useState(1024);
  const [mediaUsage, setMediaUsage] = useState<{ usedBytes: number; freeBytes: number | null } | null>(null);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [mediaOk, setMediaOk] = useState(false);
  const [cloudflare, setCloudflare] = useState<{ configured: boolean; zone: string | null; error: string | null }>({
    configured: false,
    zone: null,
    error: null,
  });
  const [tlsCert, setTlsCert] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const [ftpOk, setFtpOk] = useState(false);
  const [ftpNote, setFtpNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ftpBusy, setFtpBusy] = useState(false);
  const [lastfmConfigured, setLastfmConfigured] = useState(false);
  const [lastfmInput, setLastfmInput] = useState("");
  const [lastfmBusy, setLastfmBusy] = useState(false);
  const [lastfmOk, setLastfmOk] = useState(false);
  const [recognition, setRecognition] = useState<{
    configured: boolean;
    provider: RecognitionProviderId | null;
    preference: "auto" | RecognitionProviderId;
    providers: RecognitionProviderId[];
    soundhoundUrl: string;
  }>({ configured: false, provider: null, preference: "auto", providers: [], soundhoundUrl: "" });
  const [shazamInput, setShazamInput] = useState("");
  const [auddInput, setAuddInput] = useState("");
  const [soundhoundInput, setSoundhoundInput] = useState("");
  const [soundhoundUrlInput, setSoundhoundUrlInput] = useState("");
  const [providerPref, setProviderPref] = useState<"auto" | RecognitionProviderId>("auto");
  const [songIdBusy, setSongIdBusy] = useState(false);
  const [songIdOk, setSongIdOk] = useState(false);
  const [appBg, setAppBg] = useState<BackgroundConfig | null>(null);
  const [bgBusy, setBgBusy] = useState(false);
  const [bgOk, setBgOk] = useState(false);
  const [siteTheme, setSiteTheme] = useState<ThemeConfig>(DEFAULT_THEME_CONFIG);
  const [themeBusy, setThemeBusy] = useState(false);
  const [themeOk, setThemeOk] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/admin/settings");
        const data = await res.json();
        if (!alive) return;
        if (res.ok) {
          setPortMin(String(data.portMin));
          setPortMax(String(data.portMax));
          if (data.panelPorts) {
            setPanelChoice(normalizePanelPortChoice(data.panelPorts.choice));
            setPanelReport(data.panelPorts.report ?? null);
          }
          setEngines(data.engineReport ?? null);
          setSmtp(!!data.smtpConfigured);
          setPublicIp(String(data.publicIp ?? ""));
          if (data.ftp) {
            setFtpEnabled(!!data.ftp.enabled);
            setFtpPort(String(data.ftp.port));
            setFtpPassiveMin(String(data.ftp.passiveMin));
            setFtpPassiveMax(String(data.ftp.passiveMax));
            setFtpRunning(!!data.ftp.running);
            setFtpBind(String(data.ftp.bind ?? "0.0.0.0"));
            setFtpAddress(String(data.ftp.address ?? data.ftp.bind ?? "0.0.0.0"));
            setFtpTlsRequired(data.ftp.tlsRequired !== false);
          }
          if (data.media) {
            setMediaQuotaMb(String(data.media.quotaMb ?? 5120));
            setMediaDefaultQuotaMb(Number(data.media.defaultQuotaMb) || 5120);
            setMediaMaxUploadMb(Number(data.media.maxUploadMb) || 1024);
            setMediaUsage({
              usedBytes: Number(data.media.usedBytes) || 0,
              freeBytes: data.media.freeBytes == null ? null : Number(data.media.freeBytes),
            });
          }
          if (data.cloudflare) setCloudflare(data.cloudflare);
          if (data.tls) setTlsCert(!!data.tls.certAvailable);
          if (data.lastfm) setLastfmConfigured(!!data.lastfm.configured);
          if (data.recognition) {
            setRecognition({
              configured: !!data.recognition.configured,
              provider: data.recognition.provider ?? null,
              preference: data.recognition.preference ?? "auto",
              providers: data.recognition.providers ?? [],
              soundhoundUrl: data.recognition.soundhoundUrl ?? "",
            });
            setProviderPref(data.recognition.preference ?? "auto");
          }
          if (data.background) setAppBg(data.background);
          if (data.theme) setSiteTheme(data.theme);
        } else setError(data.error || "Failed to load settings.");
      } catch {
        if (alive) setError("Network error.");
      }
      if (alive) setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setOk(false);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ portMin: Number(portMin), portMax: Number(portMax) }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error || "Save failed.");
      else setOk(true);
    } catch {
      setError("Network error.");
    }
    setBusy(false);
  }

  /**
   * Save the port choice and apply it. The response carries the live report, so
   * a port that could not be bound (no privilege for port 80, or something else
   * holding it) is explained here rather than only in a server log.
   */
  async function savePanelPorts(next: PanelPortChoice) {
    setPanelBusy(true);
    setError(null);
    setPanelOk(false);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ panelPorts: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Could not change the panel ports.");
      } else {
        setPanelChoice(normalizePanelPortChoice(data.panelPorts?.choice ?? next));
        setPanelReport(data.panelPorts ?? null);
        setPanelOk(true);
      }
    } catch {
      setError("Network error.");
    }
    setPanelBusy(false);
  }

  /**
   * Save the address the panel advertises on its engine ports. Empty is a real
   * choice (detect this box's own address), so it is sent as an empty string
   * rather than omitted.
   */
  async function savePublicIp(e: React.FormEvent) {
    e.preventDefault();
    setPublicIpBusy(true);
    setError(null);
    setPublicIpOk(false);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publicIp }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setError(data.error || "Could not save the public IP.");
      else {
        setPublicIp(String(data.publicIp ?? ""));
        if (data.ftpAddress) setFtpAddress(String(data.ftpAddress));
        setPublicIpOk(true);
      }
    } catch {
      setError("Network error.");
    }
    setPublicIpBusy(false);
  }

  async function saveTheme(next: ThemeConfig) {
    setThemeBusy(true);
    setThemeOk(false);
    setError(null);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appTheme: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Could not save the theme.");
      } else {
        const saved: ThemeConfig = data.appTheme ?? next;
        setSiteTheme(saved);
        // Show the new default right away for the admin who set it.
        applyThemeToDocument(saved);
        setThemeOk(true);
      }
    } catch {
      setError("Network error.");
    }
    setThemeBusy(false);
  }

  async function resetTheme() {
    setThemeBusy(true);
    setThemeOk(false);
    setError(null);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resetAppTheme: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Could not reset the theme.");
      } else {
        const saved: ThemeConfig = data.appTheme ?? DEFAULT_THEME_CONFIG;
        setSiteTheme(saved);
        applyThemeToDocument(saved);
        setThemeOk(true);
      }
    } catch {
      setError("Network error.");
    }
    setThemeBusy(false);
  }

  async function saveFtp(e: React.FormEvent) {
    e.preventDefault();
    setFtpBusy(true);
    setError(null);
    setFtpOk(false);
    setFtpNote(null);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ftpEnabled,
          ftpPort: Number(ftpPort),
          ftpPassiveMin: Number(ftpPassiveMin),
          ftpPassiveMax: Number(ftpPassiveMax),
        }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error || "Save failed.");
      else {
        setFtpOk(true);
        setFtpRunning(!!data.ftpRunning);
        if (data.firewall?.detail) setFtpNote(String(data.firewall.detail));
      }
    } catch {
      setError("Network error.");
    }
    setFtpBusy(false);
  }

  async function saveMedia(e: React.FormEvent) {
    e.preventDefault();
    setMediaBusy(true);
    setError(null);
    setMediaOk(false);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mediaQuotaMb: Number(mediaQuotaMb) }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error || "Save failed.");
      else {
        setMediaOk(true);
        // The server clamps out-of-range values, so show what it actually kept.
        if (data.mediaQuotaMb) setMediaQuotaMb(String(data.mediaQuotaMb));
      }
    } catch {
      setError("Network error.");
    }
    setMediaBusy(false);
  }

  async function saveBackground() {
    if (!appBg) return;
    setBgBusy(true);
    setError(null);
    setBgOk(false);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ background: appBg }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error || "Save failed.");
      else {
        if (data.background) setAppBg(data.background);
        setBgOk(true);
      }
    } catch {
      setError("Network error.");
    }
    setBgBusy(false);
  }

  async function saveLastfm(key: string) {
    setLastfmBusy(true);
    setLastfmOk(false);
    setError(null);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lastfmApiKey: key }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error || "Save failed.");
      else {
        setLastfmConfigured(!!data.lastfm?.configured);
        setLastfmOk(true);
        setLastfmInput("");
      }
    } catch {
      setError("Network error.");
    }
    setLastfmBusy(false);
  }

  /**
   * Save the song-recognition settings. Every provider is optional and
   * independent — SoundHound needs its key *and* the endpoint from the
   * agreement, a Shazam (RapidAPI) key is enough on its own, an AudD token is
   * enough on its own — and the preference pins which one wins when several are
   * configured ("auto" = SoundHound, then Shazam, then AudD).
   */
  async function saveSongId(fields: {
    shazamApiKey?: string;
    auddToken?: string;
    soundhoundApiKey?: string;
    soundhoundUrl?: string;
    recognitionProvider?: string;
  }) {
    setSongIdBusy(true);
    setSongIdOk(false);
    setError(null);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fields),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error || "Save failed.");
      else {
        setRecognition({
          configured: !!data.recognition?.configured,
          provider: data.recognition?.provider ?? null,
          preference: data.recognition?.preference ?? "auto",
          providers: data.recognition?.providers ?? [],
          soundhoundUrl: data.recognition?.soundhoundUrl ?? "",
        });
        setSongIdOk(true);
        if (fields.shazamApiKey !== undefined) setShazamInput("");
        if (fields.auddToken !== undefined) setAuddInput("");
        if (fields.soundhoundApiKey !== undefined) setSoundhoundInput("");
        if (fields.soundhoundUrl !== undefined) setSoundhoundUrlInput("");
      }
    } catch {
      setError("Network error.");
    }
    setSongIdBusy(false);
  }

  if (loading) return <div className="card p-6 text-muted">Loading…</div>;

  return (
    <div className="space-y-6">
      {error ? <Alert>{error}</Alert> : null}
      {ok ? <Alert kind="ok">Settings saved.</Alert> : null}

      {/* The Server tab used to be one long page. This menu is its map; the
          groups stay mounted (hidden rather than removed) so switching away
          and back keeps an in-progress edit. */}
      <nav
        role="tablist"
        aria-label="Server tab sections"
        className="flex flex-wrap gap-1 rounded-xl border border-edge bg-raised p-1"
      >
        {SETTINGS_SECTIONS.map((one) => {
          const active = section === one.id;
          return (
            <button
              key={one.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSection(one.id)}
              className={`relative inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-semibold transition-colors ${
                active
                  ? "bg-panel text-foreground after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-ember"
                  : "text-muted hover:bg-panel/60 hover:text-foreground"
              }`}
            >
              <HeadingIcon icon={one.icon} className="text-sm" />
              {one.label}
            </button>
          );
        })}
      </nav>

      <div role="tabpanel" className={section === "general" ? "space-y-6" : "hidden"}>
      <div className="card p-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="🖼️" />
              App background
            </h2>
            <p className="mt-1 text-sm text-muted">
              Changeable background behind the whole app — dashboard, admin, auth and the
              public pages. The landing pages can override it from Admin → Landing page.
            </p>
          </div>
          <span className={`badge ${appBg && appBg.mode !== "default" ? "badge-ok" : "badge-stopped"}`}>
            {appBg && appBg.mode !== "default" ? "custom" : "default"}
          </span>
        </div>
        <div className="mt-4">
          {appBg ? (
            <BackgroundPicker value={appBg} onChange={setAppBg} idPrefix="app-bg" />
          ) : (
            <div className="text-sm text-muted">Loading…</div>
          )}
        </div>
        <div className="mt-4 flex items-center gap-3">
          <button
            type="button"
            className="btn btn-primary"
            disabled={bgBusy || !appBg}
            onClick={() => void saveBackground()}
          >
            {bgBusy ? "Saving…" : "Save app background"}
          </button>
          {bgOk ? <span className="text-sm text-[#57d98a]">Saved — live everywhere now.</span> : null}
        </div>
      </div>

      <div className="card p-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="🌐" />
              Public IP
            </h2>
            <p className="mt-1 text-sm text-muted">
              The address the panel advertises on its engine ports: status-page links and the FTP
              upload folder use it. Leave it empty to detect this server&apos;s own public interface;
              set it when the box is behind NAT, so listeners and DJs get the address that reaches it
              rather than a private one.
            </p>
          </div>
          <span className={`badge ${publicIp ? "badge-ok" : "badge-stopped"}`}>
            {publicIp ? "set" : "detected"}
          </span>
        </div>
        <form onSubmit={savePublicIp} className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Public IP" hint="IPv4 or IPv6. Leave empty to detect it automatically.">
            <input
              className="input"
              placeholder="203.0.113.10"
              value={publicIp}
              onChange={(e) => setPublicIp(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <div className="sm:col-span-2">
            <button className="btn btn-primary" disabled={publicIpBusy}>
              {publicIpBusy ? "Saving…" : "Save public IP"}
            </button>
            {publicIpOk ? <span className="ml-3 text-sm text-[#57d98a]">Public IP saved.</span> : null}
          </div>
        </form>
      </div>

      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="🔢" />
          Port allocation
        </h2>
        <p className="mt-1 text-sm text-muted">
          New stations get a free port from this range. Existing stations keep their port.
        </p>
        <form onSubmit={save} className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Range start">
            <input
              className="input"
              type="number"
              min={1024}
              max={65535}
              value={portMin}
              onChange={(e) => setPortMin(e.target.value)}
            />
          </Field>
          <Field label="Range end">
            <input
              className="input"
              type="number"
              min={1024}
              max={65535}
              value={portMax}
              onChange={(e) => setPortMax(e.target.value)}
            />
          </Field>
          <div className="sm:col-span-2">
            <button className="btn btn-primary" disabled={busy}>
              {busy ? "Saving…" : "Save port range"}
            </button>
          </div>
        </form>
      </div>

      {/* Anchored: the overview's Server card names a port that is not open and
          sends the operator here, where the sentence about *why* lives. */}
      <div id="panel-ports" className="card scroll-mt-20 p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="🔌" />
              Panel ports
            </h2>
            <p className="mt-1 text-sm text-muted">
              Which ports this panel answers on. Some hosting providers block port 3000, where the
              installer puts the panel; adding port 80 makes http://your-server/ reach the panel with
              nothing in front of it, and adding 443 makes https://your-domain/ answer from the panel
              itself, with the certificate from Admin → SSL — no reverse proxy involved. Nothing here
              closes a port.
            </p>
          </div>
          <span className={`badge ${panelReport?.ok ? "badge-ok" : "badge-ember"}`}>
            {panelReport ? `answering on ${portsLabel(panelReport.answering)}` : "…"}
          </span>
        </div>
        <div className="mt-4 grid gap-2">
          {PANEL_PORT_OPTIONS.map((option) => {
            const selected = panelChoice === option.id;
            return (
              <label
                key={option.id}
                className={`card cursor-pointer p-3 transition ${
                  selected ? "!border-ember bg-ember/5" : "hover:border-edge-strong"
                } ${panelBusy ? "pointer-events-none opacity-60" : ""}`}
              >
                <span className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="panel-ports"
                    className="h-4 w-4 accent-[#ff6a1a]"
                    checked={selected}
                    disabled={panelBusy}
                    onChange={() => void savePanelPorts(option.id)}
                  />
                  <span className="font-semibold">Ports {option.label}</span>
                  {option.id === DEFAULT_PANEL_PORT_CHOICE ? (
                    <span className="badge badge-stopped">default</span>
                  ) : null}
                </span>
                <span className="mt-1 block text-xs text-muted">{option.detail}</span>
              </label>
            );
          })}
        </div>
        {panelReport?.tls ? (
          <div
            className={`mt-3 flex flex-wrap items-start justify-between gap-2 rounded-lg border p-3 ${
              panelReport.tls.serving ? "border-[#57d98a]/40 bg-[#57d98a]/5" : "border-edge bg-surface/60"
            }`}
          >
            <p
              className={`text-xs leading-relaxed ${panelReport.tls.serving ? "text-[#57d98a]" : "text-muted"}`}
            >
              {panelReport.tls.sentence}
            </p>
            <Link className="text-xs text-ember underline decoration-dotted hover:text-foreground" href="/admin/ssl">
              Admin → SSL
            </Link>
          </div>
        ) : null}
        {/* Only where it is true: a privileged port was chosen *and* this process
            cannot bind one. On the installer's service (root) the old unconditional
            note told an operator about a limitation the panel did not have. */}
        {needsPrivilegedPort(panelChoice) && panelReport?.privileged === false ? (
          <p className="mt-3 text-xs leading-relaxed text-muted">
            This panel does not run as root and does not hold CAP_NET_BIND_SERVICE, so it cannot
            open the privilege-holding ports in this choice itself. The choice is saved: a proxy in
            front can still serve them, or start the panel as root (the installer&apos;s service does)
            and it binds them on its next check.
          </p>
        ) : null}
        {/* A port another service holds is reported in muted text, not as a
            failure: nginx (or another proxy) sitting on 80 while the panel
            serves on 3000 is a deployment, not an error, and the red block made
            it look like one on a panel that was working. */}
        {panelReport && panelReport.extra.some((one) => one.state === "elsewhere") ? (
          <p className="mt-3 text-xs leading-relaxed text-muted">
            {panelReport.extra
              .filter((one) => one.state === "elsewhere")
              .map((one) => one.detail)
              .join(" ")}
          </p>
        ) : null}
        {panelReport && !panelReport.ok ? (
          <div className="mt-3 space-y-1.5 rounded-lg border border-flame/40 bg-flame/10 p-3">
            {panelReport.extra
              .filter((one) => one.state === "failed")
              .map((one) => (
                <p key={one.port} className="text-xs leading-relaxed text-[#ff8a80]">
                  {one.detail}
                </p>
              ))}
            <p className="text-xs leading-relaxed text-muted">
              The choice is saved, so the panel tries the port again on every check — and picking it
              again here retries straight away.
            </p>
          </div>
        ) : null}
        <p className="mt-3 text-xs text-muted">
          Applies immediately: an extra listener is started (or stopped) the moment the choice is
          saved — no restart, and the port the panel is already serving on is never dropped.
          {panelOk ? <span className="text-[#57d98a]"> Saved.</span> : null}
        </p>
      </div>

      {/* Every port this install needs, not just the panel's own: the station
          range, FTP and both live-video ingests, plus the host firewall's verdict
          on each. */}
      <SetupPortCheck choice={panelChoice} allowOpen />
      </div>

      <div role="tabpanel" className={section === "storage" ? "space-y-6" : "hidden"}>
      <div className="card p-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="🎵" />
              Media library
            </h2>
            <p className="mt-1 text-sm text-muted">
              The disk budget for station uploads. Every upload — browser or FTP — is also checked
              against the free space left on the volume, and must be real audio for its extension.
            </p>
          </div>
          <span className="badge badge-ok">
            {mediaUsage ? `${fmtBytes(mediaUsage.usedBytes)} stored` : "…"}
          </span>
        </div>
        <form onSubmit={saveMedia} className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field
            label="Quota per station (MB)"
            hint={`${mediaDefaultQuotaMb} MB by default.`}
          >
            <input
              className="input"
              type="number"
              min={64}
              max={1048576}
              value={mediaQuotaMb}
              onChange={(e) => setMediaQuotaMb(e.target.value)}
            />
          </Field>
          <Field label="Free disk space">
            <input
              className="input"
              value={mediaUsage?.freeBytes == null ? "unknown" : fmtBytes(mediaUsage.freeBytes)}
              readOnly
            />
          </Field>
          <div className="sm:col-span-2">
            <button className="btn btn-primary" disabled={mediaBusy}>
              {mediaBusy ? "Saving…" : "Save quota"}
            </button>
            {mediaOk ? <span className="ml-3 text-sm text-[#57d98a]">Quota saved.</span> : null}
          </div>
        </form>
        <p className="mt-4 text-xs leading-relaxed text-muted">
          A single file is capped at {mediaMaxUploadMb >= 1024 && mediaMaxUploadMb % 1024 === 0 ? `${mediaMaxUploadMb / 1024} GB` : `${mediaMaxUploadMb} MB`}, and an upload that would not fit is
          refused with the numbers that stopped it. Lower the quota to reserve disk for recordings,
          streams and the database; raise it when DJs need more room.
        </p>
      </div>

      </div>

      <div role="tabpanel" className={section === "ftp" ? "space-y-6" : "hidden"}>
      <div className="card p-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="📁" />
              FTP uploads
            </h2>
            <p className="mt-1 text-sm text-muted">
              Connect with FileZilla using your panel email &amp; password over explicit FTPS. Your
              stations appear as folders; drop music inside a station folder and AutoDJ will play it.
            </p>
          </div>
          <span className={`badge ${ftpRunning ? "badge-ok" : "badge-ember"}`}>
            {ftpRunning ? `listening on ${ftpAddress}:${ftpPort}` : "stopped"}
          </span>
        </div>
        <form onSubmit={saveFtp} className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="FTP port">
            <input
              className="input"
              type="number"
              min={1024}
              max={65535}
              value={ftpPort}
              onChange={(e) => setFtpPort(e.target.value)}
            />
          </Field>
          <Field label="Enable FTP server">
            <label className="flex h-10 cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                className="h-5 w-5"
                checked={ftpEnabled}
                onChange={(e) => setFtpEnabled(e.target.checked)}
              />
              <span className="text-sm text-muted">Accept uploads (restarts on save)</span>
            </label>
          </Field>
          <Field label="Passive port range (start)">
            <input
              className="input"
              type="number"
              min={1024}
              max={65535}
              value={ftpPassiveMin}
              onChange={(e) => setFtpPassiveMin(e.target.value)}
            />
          </Field>
          <Field label="Passive port range (end)">
            <input
              className="input"
              type="number"
              min={1024}
              max={65535}
              value={ftpPassiveMax}
              onChange={(e) => setFtpPassiveMax(e.target.value)}
            />
          </Field>
          <div className="sm:col-span-2">
            <button className="btn btn-primary" disabled={ftpBusy}>
              {ftpBusy ? "Saving…" : "Save FTP settings"}
            </button>
            {ftpOk ? <span className="ml-3 text-sm text-[#57d98a]">FTP settings saved.</span> : null}
          </div>
        </form>
        {ftpNote ? <p className="mt-3 text-xs leading-relaxed text-muted">{ftpNote}</p> : null}
        <p className="mt-4 text-xs leading-relaxed text-muted">
          Off by default; when enabled the listeners bind <code className="code">{ftpBind}</code> (all
          interfaces unless <code className="code">FTP_BIND</code> pins one), and clients connect to{" "}
          <code className="code">{ftpAddress}</code>. Open the control port and the passive range. FileZilla:
          Encryption → <em>Require explicit FTP over TLS</em>
          {ftpTlsRequired ? "" : ", or plain FTP while FTP_ALLOW_PLAINTEXT=1 is set"} — the server
          refuses your password over an unencrypted channel otherwise, and throttles repeated failed
          logins per address. Passive ports must be reachable for remote clients (set
          <code className="code">FTP_PASV_HOST</code> behind NAT).
        </p>
      </div>

      </div>

      <div role="tabpanel" className={section === "appearance" ? "space-y-6" : "hidden"}>
      <div className="card p-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="🎨" />
              Theme
            </h2>
            <p className="mt-1 text-sm text-muted">
              Default palette for the whole panel — surfaces, accent ramp and corner radius.
              Everyone can override it for their own browser in the theme studio (bottom-right
              corner); this is what new visitors see.
            </p>
          </div>
          <span className="badge badge-ember">{themeById(siteTheme.id).name}</span>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void saveTheme(siteTheme);
          }}
          className="mt-4 grid gap-4 sm:grid-cols-2"
        >
          <Field label="Preset" hint={themeById(siteTheme.id).description}>
            <select
              className="input"
              value={siteTheme.id}
              onChange={(e) => setSiteTheme({ ...siteTheme, id: e.target.value })}
            >
              {THEMES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.mode})
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Accent"
            hint="ember-400/500/600, the gradient partner and the on-air dot are derived from this colour."
          >
            <div className="flex flex-wrap items-center gap-2">
              {ACCENT_PRESETS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  aria-label={`Accent ${hex}`}
                  onClick={() => setSiteTheme({ ...siteTheme, accent: hex })}
                  className={`h-6 w-6 rounded-full border transition ${
                    siteTheme.accent === hex
                      ? "border-[var(--foreground)]"
                      : "border-[var(--border-strong)]"
                  }`}
                  style={{ background: hex }}
                />
              ))}
              <input
                type="color"
                aria-label="Custom accent colour"
                className="h-7 w-9 cursor-pointer rounded border border-[var(--border-strong)] bg-transparent"
                value={siteTheme.accent ?? themeById(siteTheme.id).accent}
                onChange={(e) => setSiteTheme({ ...siteTheme, accent: e.target.value })}
              />
              <button
                type="button"
                className="btn btn-ghost !px-2 !py-1 !text-xs"
                onClick={() => setSiteTheme({ ...siteTheme, accent: null })}
              >
                Use preset accent
              </button>
            </div>
          </Field>
          <Field
            label={`Corner radius — ${siteTheme.radius.toFixed(1)} rem`}
            hint="0 keeps every corner square, 1.4 is very round."
          >
            <input
              type="range"
              min={MIN_RADIUS}
              max={MAX_RADIUS}
              step={0.1}
              className="w-full accent-[var(--ember-500)]"
              value={siteTheme.radius}
              onChange={(e) => setSiteTheme({ ...siteTheme, radius: Number(e.target.value) })}
            />
          </Field>
          <div className="flex flex-wrap items-end gap-2">
            <button className="btn btn-primary" disabled={themeBusy}>
              {themeBusy ? "Saving…" : "Save theme"}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={themeBusy}
              onClick={() => void resetTheme()}
            >
              Reset to Ember Dark
            </button>
            {themeOk ? <span className="text-sm text-[#57d98a]">Theme saved.</span> : null}
          </div>
        </form>
      </div>

      </div>

      <div role="tabpanel" className={section === "metadata" ? "space-y-6" : "hidden"}>
      <div className="card p-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="🎧" />
              Last.fm artist info
            </h2>
            <p className="mt-1 text-sm text-muted">
              Each station&apos;s public page and dashboard show the artist, bio, album art and
              popular tracks for the song that is on air. Create a free API key at
              last.fm/api/account.
            </p>
          </div>
          <span className={`badge ${lastfmConfigured ? "badge-ok" : "badge-ember"}`}>
            {lastfmConfigured ? "configured" : "not configured"}
          </span>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const key = lastfmInput.trim();
            if (key) void saveLastfm(key);
          }}
          className="mt-4 flex flex-wrap items-end gap-3"
        >
          <div className="min-w-[16rem] flex-1">
            <Field label="API key" hint="Free key from last.fm/api/account (1-64 characters).">
              <input
                className="input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder={lastfmConfigured ? "Saved — enter to replace" : "Paste your API key"}
                value={lastfmInput}
                onChange={(e) => setLastfmInput(e.target.value)}
              />
            </Field>
          </div>
          <button className="btn btn-primary" disabled={lastfmBusy || !lastfmInput.trim()}>
            {lastfmBusy ? "Saving…" : "Save key"}
          </button>
          {lastfmConfigured ? (
            <button
              type="button"
              className="btn btn-ghost"
              disabled={lastfmBusy}
              onClick={() => void saveLastfm("")}
            >
              Remove key
            </button>
          ) : null}
        </form>
        {lastfmOk ? (
          <p className="mt-2 text-sm text-[#57d98a]">Last.fm settings saved.</p>
        ) : null}
        <p className="mt-3 text-xs text-muted">
          Leave the field empty to keep the current key. LASTFM_API_KEY in the environment
          overrides the saved value.
        </p>
      </div>

      <div className="card p-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="🔍" />
              Song recognition (SoundHound / Shazam / AudD)
            </h2>
            <p className="mt-1 text-sm text-muted">
              Adds an “Identify this track” button to every station page: the server samples a few
              seconds of the station&apos;s own stream and asks who is playing, which is what a
              stream with no (or wrong) ICY metadata needs. Any one provider is enough — SoundHound
              (key + the endpoint from your agreement; its music-ID API is licensed per agreement
              and has no public URL), Shazam through your RapidAPI key, or an AudD token. Responses
              are cached for a minute per station and the sample never leaves the server.
            </p>
          </div>
          <span className={`badge ${recognition.configured ? "badge-ok" : "badge-ember"}`}>
            {recognition.configured
              ? `live · ${recognitionProviderName(recognition.provider)}`
              : "not configured"}
          </span>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            const fields: {
              shazamApiKey?: string;
              auddToken?: string;
              soundhoundApiKey?: string;
              soundhoundUrl?: string;
              recognitionProvider?: string;
            } = { recognitionProvider: providerPref };
            if (shazamInput.trim()) fields.shazamApiKey = shazamInput.trim();
            if (auddInput.trim()) fields.auddToken = auddInput.trim();
            if (soundhoundInput.trim()) fields.soundhoundApiKey = soundhoundInput.trim();
            if (soundhoundUrlInput.trim()) fields.soundhoundUrl = soundhoundUrlInput.trim();
            void saveSongId(fields);
          }}
          className="mt-4 space-y-3"
        >
          <Field
            label="SoundHound key"
            hint="From your SoundHound music-recognition agreement. Needs the endpoint below to switch on."
          >
            <input
              className="input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={
                soundhoundInput ? "" : recognition.providers.includes("soundhound") ? "Saved — enter to replace" : "Paste your SoundHound key"
              }
              value={soundhoundInput}
              onChange={(e) => setSoundhoundInput(e.target.value)}
            />
          </Field>
          <Field
            label="SoundHound endpoint URL"
            hint="The https URL your agreement gives you for music identification (there is no public one)."
          >
            <input
              className="input"
              type="url"
              autoComplete="off"
              spellCheck={false}
              placeholder={recognition.soundhoundUrl || "https://…/identify"}
              value={soundhoundUrlInput}
              onChange={(e) => setSoundhoundUrlInput(e.target.value)}
            />
          </Field>
          {soundhoundInput.trim() && !recognition.soundhoundUrl && !soundhoundUrlInput.trim() ? (
            <p className="text-xs text-[#e0a33c]">
              A SoundHound key alone does not switch the provider on — add the endpoint URL too.
            </p>
          ) : null}
          <Field
            label="Shazam (RapidAPI) key"
            hint="RapidAPI key subscribed to the “Shazam” API."
          >
            <input
              className="input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={
                recognition.providers.includes("shazam")
                  ? "Saved — enter to replace"
                  : "Paste your X-RapidAPI-Key"
              }
              value={shazamInput}
              onChange={(e) => setShazamInput(e.target.value)}
            />
          </Field>
          <Field
            label="AudD token"
            hint="Optional third provider — api.audd.io token, used when nothing else is configured."
          >
            <input
              className="input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={
                recognition.providers.includes("audd")
                  ? "Saved — enter to replace"
                  : "Paste your AudD API token"
              }
              value={auddInput}
              onChange={(e) => setAuddInput(e.target.value)}
            />
          </Field>
          <Field
            label="Provider preference"
            hint="Which configured provider is used when more than one is set."
          >
            <select
              className="input"
              value={providerPref}
              onChange={(e) => setProviderPref(e.target.value as "auto" | RecognitionProviderId)}
            >
              <option value="auto">Auto — SoundHound, then Shazam, then AudD</option>
              <option value="soundhound">SoundHound</option>
              <option value="shazam">Shazam</option>
              <option value="audd">AudD</option>
            </select>
          </Field>
          <div className="flex flex-wrap items-center gap-3">
            <button className="btn btn-primary" disabled={songIdBusy}>
              {songIdBusy ? "Saving…" : "Save settings"}
            </button>
            {recognition.providers.includes("soundhound") ? (
              <button
                type="button"
                className="btn btn-ghost"
                disabled={songIdBusy}
                onClick={() => void saveSongId({ soundhoundApiKey: "", soundhoundUrl: "" })}
              >
                Remove SoundHound
              </button>
            ) : null}
            {recognition.providers.includes("shazam") ? (
              <button
                type="button"
                className="btn btn-ghost"
                disabled={songIdBusy}
                onClick={() => void saveSongId({ shazamApiKey: "" })}
              >
                Remove Shazam key
              </button>
            ) : null}
            {recognition.providers.includes("audd") ? (
              <button
                type="button"
                className="btn btn-ghost"
                disabled={songIdBusy}
                onClick={() => void saveSongId({ auddToken: "" })}
              >
                Remove AudD token
              </button>
            ) : null}
          </div>
        </form>
        {songIdOk ? (
          <p className="mt-2 text-sm text-[#57d98a]">Song recognition settings saved.</p>
        ) : null}
        {recognition.providers.length > 0 ? (
          <p className="mt-3 text-xs text-muted">
            Configured: {recognition.providers.map((p) => recognitionProviderName(p)).join(" · ")}
            {recognition.preference === "auto"
              ? " — auto picks the first of those."
              : ` — pinned to ${recognitionProviderName(recognition.preference)}.`}
          </p>
        ) : null}
        <p className="mt-3 text-xs text-muted">
          Leave a field empty to keep the current value. SOUNDHOUND_API_KEY, SOUNDHOUND_API_URL,
          SOUNDHOUND_CLIENT_ID/KEY, SHAZAM_API_KEY, SHAZAM_API_HOST, AUDD_API_TOKEN and
          RECOGNITION_PROVIDER in the environment override the saved values.
        </p>
      </div>

      {musicData}
      </div>

      <div role="tabpanel" className={section === "engines" ? "space-y-6" : "hidden"}>
      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="🧪" />
          Environment
        </h2>
        <ul className="mt-3 space-y-2 text-sm">
          <li className="flex items-center justify-between">
            <span className="text-muted">Email (SMTP)</span>
            <span className={`badge ${smtp ? "badge-ok" : "badge-ember"}`}>
              {smtp ? "configured" : "not configured"}
            </span>
          </li>
          <li className="flex items-center justify-between">
            <span className="text-muted">Last.fm (artist info)</span>
            <span className={`badge ${lastfmConfigured ? "badge-ok" : "badge-ember"}`}>
              {lastfmConfigured ? "configured" : "not configured"}
            </span>
          </li>
          <li className="flex items-center justify-between">
            <span className="text-muted">Song recognition (SoundHound / Shazam / AudD)</span>
            <span className={`badge ${recognition.configured ? "badge-ok" : "badge-ember"}`}>
              {recognition.configured
                ? `${recognitionProviderName(recognition.provider)} configured`
                : "not configured"}
            </span>
          </li>
          <li className="flex items-center justify-between">
            {/* The proxy itself is managed in its own tab — link the label so
                the badge is a way in rather than a dead end. */}
            <Link
              href="/admin/settings/cloudflare"
              className="text-muted hover:text-ember hover:underline"
            >
              Cloudflare (edge SSL / CDN)
            </Link>
            <span
              className={`badge ${cloudflare.configured && !cloudflare.error ? "badge-ok" : cloudflare.configured ? "badge-error" : "badge-ember"}`}
            >
              {cloudflare.configured
                ? cloudflare.error
                  ? `error: ${cloudflare.error}`
                  : `zone ${cloudflare.zone ?? "ok"}`
                : "not configured"}
            </span>
          </li>
          <li className="flex items-center justify-between">
            <span className="text-muted">Stream TLS certificate</span>
            <span className={`badge ${tlsCert ? "badge-ok" : "badge-ember"}`}>
              {tlsCert ? "ready (Icecast HTTPS listeners)" : "will be generated on first start"}
            </span>
          </li>
          {/* Engine roll call. Each row names the server the way an operator
              knows it (not the database id), badges whether its binary is
              there, and — when it is not — says which binary was probed and
              what installs it, so "missing" is a fact with a fix rather than a
              dead end. */}
          {engines
            ? engines.map((engine) => (
                <li key={engine.id}>
                  <div className="flex items-center justify-between">
                    <span className="text-muted">{engine.label}</span>
                    {/* An engine that is installed but out of date is not
                        "fine": the AutoDJ's release decides whether the panel's
                        rotation file can be watched safely, so it gets its own
                        badge rather than a quiet version number. */}
                    <span
                      className={`badge ${
                        !engine.present ? "badge-error" : engine.note ? "badge-ember" : "badge-ok"
                      }`}
                    >
                      {!engine.present
                        ? engine.trouble === "missing-loader"
                          ? "needs 32-bit libc"
                          : engine.trouble === "not-executable"
                            ? "not runnable"
                            : "missing"
                        : engine.note
                          ? `${engine.version || "unknown"} · update`
                          : engine.version
                            ? `${engine.version} · current`
                            : "installed"}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted">
                    {engine.present ? (
                      engine.note ? (
                        <>
                          <code className="font-mono">{engine.binary}</code> — {engine.note}
                        </>
                      ) : (
                        <>
                          at <code className="font-mono">{engine.binary}</code>
                        </>
                      )
                    ) : engine.trouble === "missing-loader" ? (
                      // The file is executable, but the kernel cannot start it:
                      // its 32-bit ELF interpreter is not installed. This is the
                      // legacy 1.9.8 binary on a host that never got libc6-i386.
                      <>
                        the file is at <code className="font-mono">{engine.binary}</code> but cannot
                        run — its 32-bit loader{" "}
                        <code className="font-mono">{engine.interpreter || "/lib/ld-linux.so.2"}</code>{" "}
                        is missing. Install <code className="font-mono">libc6-i386</code> on
                        Debian/Ubuntu, <code className="font-mono">glibc.i686</code> on RHEL/Fedora or{" "}
                        <code className="font-mono">glibc-32bit</code> on openSUSE, then restart the
                        panel.
                      </>
                    ) : engine.trouble === "not-executable" ? (
                      // The file is there: saying "no binary at …" about it is the
                      // kind of line an operator chases for an hour. A copy, an
                      // archive or an uploaded tree drops the executable bit, and
                      // that is the whole fault.
                      <>
                        the file is at <code className="font-mono">{engine.binary}</code> but cannot be
                        run — it has no executable bit. Fix it with{" "}
                        <code className="font-mono">chmod +x {engine.binary}</code>; nothing needs
                        reinstalling.
                      </>
                    ) : (
                      <>
                        no binary at <code className="font-mono">{engine.binary}</code> —{" "}
                        {engine.needs}
                      </>
                    )}
                  </p>
                </li>
              ))
            : null}
        </ul>
        <p className="mt-4 text-xs text-muted">
          The mail transport is the server&apos;s own: set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and
          EMAIL_FROM and real emails go out; without them every message is written to the server
          console instead. Everything else in this list is configured in{" "}
          <Link href="/admin/integrations" className="underline">
            Integrations
          </Link>{" "}
          — the Cloudflare token and zone id, the GitHub token for the release feed and the song
          recognition keys all live on their own card there, and the proxy (orange cloud) and SSL
          mode are managed under the Cloudflare tab.
        </p>
      </div>
      </div>
    </div>
  );
}
