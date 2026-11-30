"use client";

import { useState } from "react";
import { Alert, CopyButton, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";
import {
  API_FUNCTIONS,
  API_KEY_PLACEHOLDER,
  API_SCOPES,
  apiUrl,
  curlExample,
  fillStationId,
  jsExample,
  type ApiFunctionDef,
  type ApiScope,
} from "@/lib/api-console-shared";

export type ApiKeyRow = {
  id: string;
  name: string;
  masked: string;
  scopes: string[];
  scopesLabel: string;
  stationId: string | null;
  stationName: string | null;
  lastUsedAt: string | null;
  createdAt: string | null;
};

export type ApiStationOption = { id: string; name: string };

type Props = {
  initialKeys: ApiKeyRow[];
  stations: ApiStationOption[];
  /** The URL the customer's own code should call (custom value, else the panel's). */
  initialBaseUrl: string;
  /** What the account stored ("" = the panel's own address). */
  initialCustomBaseUrl: string;
  /** The panel's own address, for the "reset" hint and for test calls. */
  defaultBaseUrl: string;
};

/**
 * The account's API console (`/dashboard/api`).
 *
 * Three jobs, in the order they appear, because that is the order somebody
 * setting this up needs them: say what URL to call, hand over a key, then show
 * the calls it authorises — tryable, with the snippet already filled in.
 *
 * The one thing that has to happen in the browser is minting a key. The plaintext
 * exists in exactly one HTTP response and is never stored anywhere, so a server
 * action (which cannot return it to the page that rendered the form) could only
 * tell the customer "created" and lose the secret. Hence this component fetches,
 * keeps the fresh key in memory, and uses it for the test calls below — until the
 * tab is reloaded, at which point the console knows the same thing the server
 * does: a mask.
 */
export function ApiConsole({
  initialKeys,
  stations,
  initialBaseUrl,
  initialCustomBaseUrl,
  defaultBaseUrl,
}: Props) {
  const [keys, setKeys] = useState<ApiKeyRow[]>(initialKeys);
  const [baseUrl, setBaseUrl] = useState(initialBaseUrl);
  const [customBaseUrl, setCustomBaseUrl] = useState(initialCustomBaseUrl);
  const [urlDraft, setUrlDraft] = useState(initialCustomBaseUrl);
  const [urlBusy, setUrlBusy] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [urlSaved, setUrlSaved] = useState(false);

  const [name, setName] = useState("");
  const [scope, setScope] = useState<"all" | "station">("all");
  const [stationId, setStationId] = useState(stations[0]?.id ?? "");
  const [scopes, setScopes] = useState<ApiScope[]>(["read", "stats", "history"]);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<{ key: string; masked: string; scopesLabel: string } | null>(null);

  const [revoking, setRevoking] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const [testKey, setTestKey] = useState("");
  const [testing, setTesting] = useState<string | null>(null);
  const [result, setResult] = useState<{ id: string; status: number; body: string } | null>(null);

  const [pickedStation, setPickedStation] = useState(stations[0]?.id ?? "");
  // Snippets show the key just minted when there is one, and a placeholder
  // otherwise — never a mask, which would look like something to paste.
  const snippetKey = fresh?.key ?? API_KEY_PLACEHOLDER;

  async function reloadKeys() {
    try {
      const res = await fetch("/api/account/api-keys", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) {
        setListError(data.error || "Could not read your keys.");
        return;
      }
      setKeys(data.keys ?? []);
      setListError(null);
    } catch {
      setListError("Network error — the list may be out of date.");
    }
  }

  async function saveUrl(e: React.FormEvent) {
    e.preventDefault();
    setUrlBusy(true);
    setUrlError(null);
    setUrlSaved(false);
    try {
      const res = await fetch("/api/account/api-url", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: urlDraft }),
      });
      const data = await res.json();
      if (!res.ok) {
        setUrlError(data.error || "That URL could not be saved.");
      } else {
        setBaseUrl(data.baseUrl);
        setCustomBaseUrl(data.customBaseUrl);
        setUrlDraft(data.customBaseUrl);
        setUrlSaved(true);
      }
    } catch {
      setUrlError("Network error — the URL was not saved.");
    }
    setUrlBusy(false);
  }

  async function createKey(e: React.FormEvent) {
    e.preventDefault();
    if (scope === "station" && !stationId) {
      setCreateError("Pick which station this key is for.");
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch("/api/account/api-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, scope, stationId, scopes }),
      });
      const data = await res.json();
      if (!res.ok) {
        setCreateError(data.error || "The key could not be created.");
      } else {
        setFresh({ key: data.key, masked: data.masked, scopesLabel: data.scopesLabel });
        setTestKey(data.key);
        setName("");
        await reloadKeys();
      }
    } catch {
      setCreateError("Network error — no key was created.");
    }
    setCreating(false);
  }

  async function revoke(id: string) {
    setRevoking(id);
    setListError(null);
    try {
      const res = await fetch(`/api/account/api-keys/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setListError(data.error || "The key could not be revoked.");
      } else {
        await reloadKeys();
      }
    } catch {
      setListError("Network error — the key may still be live.");
    }
    setRevoking(null);
  }

  /**
   * Run one catalogue call the way the customer's own code would: with the key
   * as a Bearer header, against this panel (not the custom URL — a test that
   * crossed to another host would be a cross-origin request the browser may
   * refuse, and the point here is what the API answers, not what the proxy does).
   *
   * A call with a sample body is sent as a POST with that body, filled in for the
   * station the picker names — so "Try" on the push call is the same request the
   * snippet below shows, not a GET that would answer with a 405.
   */
  async function test(fn: ApiFunctionDef) {
    setTesting(fn.id);
    setResult(null);
    const url = apiUrl(defaultBaseUrl, fillStationId(fn.path, pickedStation));
    const body = fn.sampleBody?.({ stationId: pickedStation }) ?? null;
    try {
      const res = await fetch(url, {
        method: fn.method,
        headers: {
          ...(testKey.trim() ? { Authorization: `Bearer ${testKey.trim()}` } : {}),
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let pretty = text;
      try {
        pretty = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        /* not JSON — show what came back, verbatim */
      }
      setResult({ id: fn.id, status: res.status, body: pretty.slice(0, 8000) });
    } catch {
      setResult({ id: fn.id, status: 0, body: "The request could not be sent from this browser." });
    }
    setTesting(null);
  }

  const stationName = (id: string | null) =>
    id ? stations.find((s) => s.id === id)?.name ?? "a deleted station" : null;

  // The push call's own snippet, built from the catalogue entry rather than
  // hand-written here, so the example above the fold and the catalogue below the
  // fold cannot describe different bodies.
  const pushSend = API_FUNCTIONS.find((f) => f.id === "push-send");
  const sendPushExample = curlExample({
    base: baseUrl,
    key: snippetKey,
    path: pushSend?.path ?? "/push/notifications",
    body: pushSend?.sampleBody?.({ stationId: pickedStation }) ?? null,
  });

  return (
    <div className="space-y-6">
      {/* ------------------------------------------------ custom API URL */}
      <section className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="🌐" />
          Your API URL
        </h2>
        <p className="mt-1 text-sm text-muted">
          The address your own site, bot or script calls. Leave it empty to use this panel&apos;s own
          address — set it when your code reaches the panel through a reverse proxy, another
          hostname or a sub-path.
        </p>
        <form onSubmit={saveUrl} className="mt-4 space-y-3">
          {urlError ? <Alert>{urlError}</Alert> : null}
          {urlSaved ? <Alert kind="ok">Saved — every snippet below now uses this address.</Alert> : null}
          <Field
            label="API base URL"
            hint={`Empty = ${defaultBaseUrl}. The /api/v1 path is added for you when you give a bare address.`}
          >
            <input
              className="input"
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
              placeholder={defaultBaseUrl}
              inputMode="url"
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <button className="btn btn-primary" type="submit" disabled={urlBusy}>
              {urlBusy ? "Saving…" : "Save URL"}
            </button>
            {customBaseUrl ? (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setUrlDraft("");
                  setUrlError(null);
                  setUrlSaved(false);
                }}
              >
                Clear
              </button>
            ) : null}
          </div>
        </form>
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-edge bg-raised px-3 py-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted">In use</span>
          <code className="code break-all">{baseUrl}</code>
          <CopyButton value={baseUrl} label="Copy URL" />
        </div>
      </section>

      {/* --------------------------------------------------------- keys */}
      <section className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="🔑" />
          API keys
        </h2>
        <p className="mt-1 text-sm text-muted">
          A key authenticates your code as <span className="code">Authorization: Bearer lsi_…</span>.
          It is shown <strong>once</strong>, when you create it — this panel stores only a hash, so a
          key nobody copied has to be revoked and replaced.
        </p>

        <form onSubmit={createKey} className="mt-5 grid gap-3 sm:grid-cols-2">
          {createError ? <div className="sm:col-span-2"><Alert>{createError}</Alert></div> : null}
          <Field label="What is it for?">
            <input
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="My website"
              maxLength={60}
              required
            />
          </Field>
          <Field label="Access">
            <select
              className="input"
              value={scope === "station" ? stationId || "" : "all"}
              onChange={(e) => {
                if (e.target.value === "all") {
                  setScope("all");
                } else {
                  setScope("station");
                  setStationId(e.target.value);
                }
              }}
              disabled={stations.length === 0}
            >
              <option value="all">All my stations</option>
              {stations.map((s) => (
                <option key={s.id} value={s.id}>
                  Only {s.name}
                </option>
              ))}
            </select>
          </Field>
          <div className="sm:col-span-2">
            <div className="text-sm font-medium text-muted">Scopes</div>
            <div className="mt-2 grid gap-2">
              {API_SCOPES.map((s) => {
                const locked = s.id === "read";
                const on = scopes.includes(s.id) || locked;
                return (
                  <label key={s.id} className="flex items-start gap-2.5 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={on}
                      disabled={locked}
                      onChange={(e) =>
                        setScopes((prev) =>
                          e.target.checked ? [...prev, s.id] : prev.filter((p) => p !== s.id)
                        )
                      }
                    />
                    <span>
                      <strong>{s.label}</strong>
                      <span className="block text-xs text-muted">{s.hint}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
          <div className="sm:col-span-2">
            <button className="btn btn-primary" type="submit" disabled={creating}>
              {creating ? "Creating…" : "Create key"}
            </button>
          </div>
        </form>

        {fresh ? (
          <div className="mt-5 rounded-lg border border-ok/40 bg-ok/10 p-4">
            <div className="font-semibold text-ok">Your new key — copy it now</div>
            <p className="mt-1 text-sm text-muted">
              It is not stored anywhere and this is the only time it is displayed. Scopes:{" "}
              {fresh.scopesLabel}.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <code className="code break-all">{fresh.key}</code>
              <CopyButton value={fresh.key} label="Copy key" />
            </div>
          </div>
        ) : null}

        {listError ? <div className="mt-4"><Alert>{listError}</Alert></div> : null}

        <div className="mt-5 overflow-x-auto">
          <table className="data w-full">
            <thead>
              <tr>
                <th>Name</th>
                <th>Key</th>
                <th>Access</th>
                <th>Scopes</th>
                <th>Last used</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k.id}>
                  <td>{k.name}</td>
                  <td className="code">{k.masked}</td>
                  <td>{k.stationId ? `only ${k.stationName ?? stationName(k.stationId)}` : "all my stations"}</td>
                  <td>{k.scopesLabel}</td>
                  <td className="text-sm text-muted">
                    {k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString() : "never"}
                  </td>
                  <td className="text-right">
                    <button
                      type="button"
                      className="btn btn-danger !py-1 !text-xs"
                      disabled={revoking === k.id}
                      onClick={() => revoke(k.id)}
                    >
                      {revoking === k.id ? "Revoking…" : "Revoke"}
                    </button>
                  </td>
                </tr>
              ))}
              {keys.length === 0 ? (
                <tr>
                  <td colSpan={6} className="text-muted">No keys yet.</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      {/* ----------------------------------------------------- functions */}
      <section className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="📡" />
          What you can call
        </h2>
        <p className="mt-1 text-sm text-muted">
          Every call the public API answers. <em>Try</em> sends it from this browser with the key
          below, so the answer is exactly what your own code will see.
        </p>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label="Station for the per-station calls">
            <select
              className="input"
              value={pickedStation}
              onChange={(e) => setPickedStation(e.target.value)}
              disabled={stations.length === 0}
            >
              {stations.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
              {stations.length === 0 ? <option value="">No stations yet</option> : null}
            </select>
          </Field>
          <Field label="Key for test calls" hint="Paste a saved key, or create one above.">
            <input
              className="input"
              type="password"
              value={testKey}
              onChange={(e) => setTestKey(e.target.value)}
              placeholder="lsi_…"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="data w-full">
            <thead>
              <tr>
                <th>Call</th>
                <th>Needs</th>
                <th>What it returns</th>
                <th aria-label="Try" />
              </tr>
            </thead>
            <tbody>
              {API_FUNCTIONS.map((fn) => {
                const needs = [
                  fn.keyRequired ? "a key" : "no key",
                  fn.scope ? `${fn.scope} scope` : null,
                ]
                  .filter(Boolean)
                  .join(" · ");
                const path = fillStationId(fn.path, pickedStation);
                const missingStation = fn.needsStation && !pickedStation;
                return (
                  <tr key={fn.id}>
                    <td className="align-top">
                      <span className={`badge ${fn.method === "POST" ? "badge-ok" : "badge-ember"}`}>
                        {fn.method}
                      </span>
                      <div className="code mt-1 inline-block break-all">{path}</div>
                      {fn.sampleBody ? (
                        <div className="mt-1 text-xs text-muted">
                          Sent with a sample body (the station above, filled in).
                        </div>
                      ) : null}
                    </td>
                    <td className="align-top text-sm text-muted">{needs}</td>
                    <td className="align-top">
                      <strong>{fn.title}</strong>
                      <span className="block text-xs text-muted">{fn.detail}</span>
                    </td>
                    <td className="align-top text-right">
                      <button
                        type="button"
                        className="btn btn-ghost !py-1 !text-xs"
                        disabled={missingStation || testing === fn.id || !testKey.trim()}
                        title={
                          !testKey.trim()
                            ? "Create a key (or paste one) to test calls"
                            : missingStation
                              ? "Pick a station first"
                              : undefined
                        }
                        onClick={() => test(fn)}
                      >
                        {testing === fn.id ? "Calling…" : "Try"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {result ? (
          <div className="mt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={`badge ${result.status >= 200 && result.status < 300 ? "badge-ok" : "badge-error"}`}>
                {result.status === 0 ? "No response" : `HTTP ${result.status}`}
              </span>
              <CopyButton value={result.body} label="Copy response" />
            </div>
            <pre className="codeblock max-h-80 overflow-auto text-xs">{result.body}</pre>
          </div>
        ) : null}
      </section>

      {/* ------------------------------------------------------ snippets */}
      <section className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="📋" />
          Copy a snippet
        </h2>
        <p className="mt-1 text-sm text-muted">
          Ready to paste, with your URL and {fresh ? "the key you just created" : "a placeholder for your key"}.
        </p>

        <div className="mt-4 space-y-4">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-semibold">Now playing (curl)</div>
              <CopyButton value={curlExample({ base: baseUrl, key: snippetKey, path: "/stations/{id}", stationId: pickedStation })} />
            </div>
            <pre className="codeblock text-xs">
              {curlExample({ base: baseUrl, key: snippetKey, path: "/stations/{id}", stationId: pickedStation })}
            </pre>
          </div>
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-semibold">Listener stats (JavaScript)</div>
              <CopyButton
                value={jsExample({ base: baseUrl, key: snippetKey, path: "/stations/{id}?view=stats&hours=24", stationId: pickedStation })}
              />
            </div>
            <pre className="codeblock text-xs">
              {jsExample({ base: baseUrl, key: snippetKey, path: "/stations/{id}?view=stats&hours=24", stationId: pickedStation })}
            </pre>
          </div>
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-semibold">Send a push to your own devices (curl)</div>
              <CopyButton value={sendPushExample} />
            </div>
            <pre className="codeblock text-xs">{sendPushExample}</pre>
          </div>
        </div>
      </section>
    </div>
  );
}
