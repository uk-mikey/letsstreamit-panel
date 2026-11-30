"use client";

import { useEffect, useState } from "react";
import { Alert, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";

/**
 * Admin → Server settings → **Music data & lyrics**.
 *
 * Two services that need no account, plus one optional key:
 *
 *   - **MusicBrainz + Cover Art Archive** — release facts and artwork for the
 *     on-air track. Their policy asks for a contact string in the `User-Agent`,
 *     which is the only thing to fill in here; leaving it blank uses a sane
 *     default that names this panel.
 *   - **AcoustID** — free fingerprint identification. It needs a lookup key
 *     *and* the Chromaprint `fpcalc` tool on the server, so the card reports
 *     each half separately: a key with no Chromaprint is a real state worth
 *     naming rather than a silent failure.
 *   - **Lyrics** — LRCLIB, keyless. The URL exists for self-hosters who run
 *     their own mirror.
 *
 * Every value is read by the server on each call, so a save here is live on the
 * next station page load — no restart. The AcoustID key is never sent back to
 * the browser; the card only learns whether one is set.
 */

type State = {
  userAgent: string;
  envUserAgent: boolean;
  acoustidConfigured: boolean;
  acoustidKeySet: boolean;
  acoustidEnvKey: boolean;
  chromaprint: boolean;
  lyricsUrl: string;
  lyricsEnvUrl: boolean;
};

const EMPTY: State = {
  userAgent: "",
  envUserAgent: false,
  acoustidConfigured: false,
  acoustidKeySet: false,
  acoustidEnvKey: false,
  chromaprint: false,
  lyricsUrl: "",
  lyricsEnvUrl: false,
};

export function MusicDataSettings() {
  const [state, setState] = useState<State>(EMPTY);
  const [userAgentInput, setUserAgentInput] = useState("");
  const [acoustidInput, setAcoustidInput] = useState("");
  const [lyricsUrlInput, setLyricsUrlInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/admin/settings");
        const data = await res.json();
        if (!alive) return;
        if (res.ok) {
          const next: State = {
            userAgent: data.musicbrainz?.userAgent ?? "",
            envUserAgent: !!data.musicbrainz?.envUserAgent,
            acoustidConfigured: !!data.musicbrainz?.acoustidConfigured,
            acoustidKeySet: !!data.musicbrainz?.acoustidKeySet,
            acoustidEnvKey: !!data.musicbrainz?.acoustidEnvKey,
            chromaprint: !!data.musicbrainz?.chromaprint,
            lyricsUrl: data.lyrics?.url ?? "",
            lyricsEnvUrl: !!data.lyrics?.envUrl,
          };
          setState(next);
          setUserAgentInput(next.envUserAgent ? "" : next.userAgent);
          setLyricsUrlInput(next.lyricsEnvUrl ? "" : next.lyricsUrl);
        } else setError(data.error || "Failed to load settings.");
      } catch {
        if (alive) setError("Network error.");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  async function save(body: Record<string, string>) {
    setBusy(true);
    setError(null);
    setOk(false);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not save.");
      } else {
        if (data.musicbrainz) {
          setState((s) => ({
            ...s,
            userAgent: data.musicbrainz.userAgent ?? s.userAgent,
            envUserAgent: !!data.musicbrainz.envUserAgent,
            acoustidConfigured: !!data.musicbrainz.acoustidConfigured,
            acoustidKeySet: !!data.musicbrainz.acoustidKeySet,
            acoustidEnvKey: !!data.musicbrainz.acoustidEnvKey,
            chromaprint: !!data.musicbrainz.chromaprint,
          }));
        }
        if (data.lyrics) {
          setState((s) => ({
            ...s,
            lyricsUrl: data.lyrics.url ?? s.lyricsUrl,
            lyricsEnvUrl: !!data.lyrics.envUrl,
          }));
        }
        setAcoustidInput("");
        setOk(true);
        setTimeout(() => setOk(false), 2000);
      }
    } catch {
      setError("Network error — nothing was saved.");
    }
    setBusy(false);
  }

  if (loading) return null;

  return (
    <div className="card space-y-5 p-6">
      <div>
        <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🎼" />Music data &amp; lyrics</h2>
        <p className="mt-1 text-sm text-muted">
          Album, year, label, ISRC and cover art from <strong>MusicBrainz</strong> and the{" "}
          <strong>Cover Art Archive</strong>, plus <strong>LRCLIB</strong> lyrics — all shown on every
          station page and in the dashboard for the on-air track. Neither needs an account, so they
          work out of the box; the fields below exist to add a contact and to switch on the optional
          free fingerprint lookup.
        </p>
      </div>

      {error ? <Alert>{error}</Alert> : null}
      {ok ? <Alert kind="ok">Saved — live on the next station page load.</Alert> : null}

      <div className="rounded-lg border border-edge bg-raised px-3.5 py-3 text-xs text-muted">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span>
            Fingerprint lookup (AcoustID):{" "}
            <strong className={state.acoustidConfigured ? "text-ok" : undefined}>
              {state.acoustidConfigured ? "available" : "off"}
            </strong>
          </span>
          <span>
            Chromaprint (fpcalc):{" "}
            <strong className={state.chromaprint ? "text-ok" : undefined}>
              {state.chromaprint ? "installed" : "not installed"}
            </strong>
          </span>
          <span>
            Lyrics: <strong className="text-ok">ready</strong>
          </span>
        </div>
        {!state.chromaprint ? (
          <p className="mt-1.5">
            AcoustID needs the <code className="code">fpcalc</code> binary from Chromaprint on this
            server (Debian/Ubuntu: <code className="code">apt install libchromaprint-tools</code>).
            Without it the panel still gets metadata by artist and title from MusicBrainz — this only
            covers streams that report no title at all, which is what the paid recognisers are for.
          </p>
        ) : null}
      </div>

      <Field
        label="MusicBrainz contact (User-Agent)"
        hint={
          state.envUserAgent
            ? "Set by MUSICBRAINZ_USER_AGENT, which overrides anything saved here."
            : "Their policy asks for an app name plus a contact URL or e-mail, e.g. “Kiosk FM / radio.example.com (ops@example.com)”. Blank uses this panel’s own default."
        }
      >
        <input
          className="input"
          value={userAgentInput}
          onChange={(e) => setUserAgentInput(e.target.value)}
          placeholder={state.userAgent}
          maxLength={128}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-primary !py-1.5 !text-sm"
          disabled={busy}
          onClick={() => void save({ musicbrainzUserAgent: userAgentInput })}
        >
          Save contact
        </button>
        {state.userAgent && !state.envUserAgent ? (
          <button
            type="button"
            className="btn btn-ghost !py-1.5 !text-sm"
            disabled={busy}
            onClick={() => {
              setUserAgentInput("");
              void save({ musicbrainzUserAgent: "" });
            }}
          >
            Use the default
          </button>
        ) : null}
      </div>

      <Field
        label="AcoustID lookup key (optional)"
        hint={
          state.acoustidEnvKey
            ? "Set by ACOUSTID_API_KEY, which overrides anything saved here."
            : "Free from acoustid.org. With a key and Chromaprint installed, a station whose stream reports no title is identified from its own audio — no per-lookup cost."
        }
      >
        <input
          className="input"
          value={acoustidInput}
          onChange={(e) => setAcoustidInput(e.target.value)}
          placeholder={state.acoustidKeySet ? "•••••••• (saved)" : "Not set"}
          maxLength={64}
          autoComplete="off"
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-primary !py-1.5 !text-sm"
          disabled={busy || acoustidInput.trim() === ""}
          onClick={() => void save({ acoustidApiKey: acoustidInput })}
        >
          Save AcoustID key
        </button>
        {state.acoustidKeySet && !state.acoustidEnvKey ? (
          <button
            type="button"
            className="btn btn-ghost !py-1.5 !text-sm"
            disabled={busy}
            onClick={() => void save({ acoustidApiKey: "" })}
          >
            Remove key
          </button>
        ) : null}
      </div>

      <Field
        label="Lyrics server"
        hint={
          state.lyricsEnvUrl
            ? "Set by LRCLIB_URL, which overrides anything saved here."
            : `Default: ${state.lyricsUrl || "https://lrclib.net"} — change it only for your own mirror.`
        }
      >
        <input
          className="input"
          value={lyricsUrlInput}
          onChange={(e) => setLyricsUrlInput(e.target.value)}
          placeholder={state.lyricsUrl}
          maxLength={200}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-primary !py-1.5 !text-sm"
          disabled={busy}
          onClick={() => void save({ lyricsUrl: lyricsUrlInput })}
        >
          Save lyrics server
        </button>
      </div>
    </div>
  );
}
