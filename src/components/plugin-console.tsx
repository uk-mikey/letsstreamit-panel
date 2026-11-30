"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";
import {
  PLUGIN_CATEGORIES,
  describeConfigValue,
  type PluginCatalog,
  type PluginCategory,
  type PluginField,
} from "@/lib/plugins/catalog-shared";
import type { PluginSnapshot } from "@/lib/plugins/registry";

/**
 * Admin → Plugins: the store.
 *
 * Two things make this screen different from the folder it replaces:
 *
 *   1. **Installing is a press, not an SSH session.** Every plugin the panel
 *      ships is on the shelf with what it does, what it needs and how it is set
 *      up. Install records the choice, switches it on and seeds its settings;
 *      Uninstall stops it and deletes the data it stored here, leaving the code
 *      in `plugins/` so reinstalling costs nothing.
 *   2. **A plugin is configured, not patched.** Its `catalog.json` declares the
 *      settings form, so the console draws it from data — a webhook URL, an
 *      email address, a quiet-yourself threshold — and the same declaration is
 *      what the server validates a save against.
 *
 * Everything shown arrives from the server page as `initial`; every action posts
 * to `/api/admin/plugins`, which answers with a sentence for the host and the
 * refreshed snapshot, and then `router.refresh()` re-renders this component with
 * fresh props. The console therefore cannot show a state the panel is not in.
 *
 * Test is the one action that does not go through the panel's own API: it calls
 * the plugin's own `/test` endpoint, because the point of a test is to prove the
 * plugin's real path works — the webhook it posts to, the mail it sends, the
 * document it would serve.
 */

/** A station the scope picker can name (a slug is only earned once it is published). */
type StationOption = { id: string; name: string; slug: string | null };

/** A settings draft: one value per declared field, plus the scope list. */
type Draft = Record<string, string | number | boolean | string[]>;

type Notice = { kind: "ok" | "error"; text: string };

/** Where a plugin stands, for the badge in the list and at the top of its page. */
function stateOf(p: PluginSnapshot): { label: string; badge: string } {
  if (p.status === "error") return { label: "Load error", badge: "badge badge-error" };
  if (!p.installed) return { label: "Not installed", badge: "badge" };
  if (!p.enabled) return { label: "Paused", badge: "badge badge-stopped" };
  if (p.missing.length > 0) return { label: "Needs setup", badge: "badge badge-ember" };
  return { label: "Running", badge: "badge badge-ok" };
}

function when(iso: string | null): string {
  if (!iso) return "never";
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : "never";
}

/** The draft a settings form starts from: what is saved, else the field default. */
function draftFor(catalog: PluginCatalog, config: Record<string, unknown>, scope: string[]): Draft {
  const draft: Draft = {};
  for (const field of catalog.fields) {
    const saved = config[field.key];
    if (field.type === "boolean") draft[field.key] = saved === true || saved === "true";
    else if (saved !== undefined && saved !== null && !Array.isArray(saved)) draft[field.key] = String(saved);
    else draft[field.key] = field.default === null || field.default === undefined ? "" : String(field.default);
  }
  draft.stations = scope;
  return draft;
}

export function PluginConsole({
  initial,
  stations,
}: {
  initial: PluginSnapshot[];
  stations: StationOption[];
}) {
  const router = useRouter();
  const [tab, setTab] = useState<"store" | "installed">("store");
  const [category, setCategory] = useState<PluginCategory | "All">("All");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [tested, setTested] = useState<{ id: string; ok: boolean; text: string; json: string } | null>(null);

  const installed = initial.filter((p) => p.installed);
  const available = initial.filter((p) => !p.installed);
  const selectedPlugin = selected ? initial.find((p) => p.id === selected) ?? null : null;

  const matches = (p: PluginSnapshot) => {
    if (category !== "All" && p.catalog.category !== category) return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.id.includes(q) ||
      p.catalog.tagline.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q)
    );
  };
  const listed = (tab === "store" ? available : installed).filter(matches);

  /** Run one management action and tell the host what it did. */
  async function act(action: string, payload: Record<string, unknown>, key: string) {
    setBusy(key);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/plugins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...payload }),
      });
      const data = (await res.json()) as { error?: string; note?: string };
      if (!res.ok) setNotice({ kind: "error", text: data.error || "That did not work." });
      else setNotice({ kind: "ok", text: data.note || "Done." });
      router.refresh();
    } catch {
      setNotice({ kind: "error", text: "Network error — nothing was changed." });
    }
    setBusy(null);
  }

  /** Call the plugin's own `/test` endpoint: the real thing, once. */
  async function test(p: PluginSnapshot) {
    setBusy(`test-${p.id}`);
    setNotice(null);
    setTested(null);
    try {
      const res = await fetch(`/api/plugins/${p.id}/test`);
      const text = await res.text();
      let body: { ok?: boolean; message?: string; error?: string } | null = null;
      try {
        body = JSON.parse(text) as { ok?: boolean; message?: string; error?: string };
      } catch {
        body = null;
      }
      const ok = res.ok && body?.ok !== false;
      setTested({
        id: p.id,
        ok,
        text:
          body?.message ||
          body?.error ||
          (body ? "The plugin answered, but said nothing about it." : text.slice(0, 400) || "No response body."),
        json: body ? JSON.stringify(body, null, 2) : text.slice(0, 2000),
      });
      router.refresh();
    } catch {
      setTested({ id: p.id, ok: false, text: "Network error — the plugin was not reached.", json: "" });
    }
    setBusy(null);
  }

  /* ------------------------------------------------------------- the detail */

  if (selectedPlugin) {
    const p = selectedPlugin;
    const state = stateOf(p);
    return (
      <div className="space-y-4">
        <button className="btn btn-ghost !py-1.5 !text-sm" onClick={() => setSelected(null)}>
          ← All plugins
        </button>
        {notice ? <Alert kind={notice.kind}>{notice.text}</Alert> : null}
        <div className="card p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span aria-hidden className="text-2xl">
                  {p.catalog.icon}
                </span>
                <h2 className="flex items-center gap-2 text-xl font-bold"><HeadingIcon icon="🧩" className="text-xl" />{p.name}</h2>
                <span className="text-xs text-muted">v{p.version}</span>
                <span className={state.badge}>{state.label}</span>
                <span className="badge badge-ember !px-1.5 !py-0 !text-[10px]">{p.catalog.category}</span>
              </div>
              <p className="mt-2 max-w-3xl text-sm leading-relaxed text-muted">
                {p.catalog.what || p.description}
              </p>
              <p className="mt-2 text-xs text-muted">
                <code className="code">{p.id}</code>
                {p.author ? ` · by ${p.author}` : ""}
                {p.catalog.audience ? ` · for ${p.catalog.audience.toLowerCase()}` : ""}
                {p.installed ? ` · installed ${when(p.installedAt)}` : " · not installed on this panel"}
                {p.stateBytes > 0 ? ` · state ${Math.ceil(p.stateBytes / 1024)} KB` : ""}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {p.installed ? (
                <>
                  <button
                    className="btn btn-ghost !py-1.5 !text-sm"
                    disabled={busy !== null}
                    onClick={() => act("enable", { id: p.id, enabled: !p.enabled }, `enable-${p.id}`)}
                  >
                    {busy === `enable-${p.id}` ? "Saving…" : p.enabled ? "Pause" : "Resume"}
                  </button>
                  <button
                    className="btn btn-danger !py-1.5 !text-sm"
                    disabled={busy !== null}
                    onClick={() => {
                      if (
                        !confirm(
                          `Uninstall ${p.name}? It stops receiving events and the data it stored on this panel — its settings, its state and its log — is deleted. The plugin's code stays in the plugins folder, so you can install it again at any time.`
                        )
                      )
                        return;
                      void act("uninstall", { id: p.id }, `uninstall-${p.id}`).then(() => setSelected(null));
                    }}
                  >
                    {busy === `uninstall-${p.id}` ? "Uninstalling…" : "Uninstall"}
                  </button>
                </>
              ) : (
                <button
                  className="btn btn-primary !py-2"
                  disabled={busy !== null || p.status === "error"}
                  onClick={() => act("install", { id: p.id }, `install-${p.id}`)}
                >
                  {busy === `install-${p.id}` ? "Installing…" : "Install"}
                </button>
              )}
            </div>
          </div>

          {p.status === "error" ? (
            <div className="mt-4">
              <Alert>
                <strong>This one did not load.</strong> The panel found the folder but could not put
                its hooks to work, so it is receiving nothing. Fix the module, then press Rescan.
              </Alert>
              {p.error ? (
                <pre className="mt-2 max-h-40 overflow-auto rounded-lg border border-edge bg-raised p-3 text-[11px] text-flame">
                  {p.error}
                </pre>
              ) : null}
            </div>
          ) : null}

          {p.installed && p.missing.length > 0 ? (
            <p className="mt-4 rounded-lg border border-ember/40 bg-ember/10 px-3 py-2 text-sm text-ember-soft">
              Installed, but not doing anything yet — it still needs {p.missing.join(" and ")}.
            </p>
          ) : null}

          {!p.catalog.declared ? (
            <p className="mt-4 text-xs leading-relaxed text-muted">
              This plugin shipped no <code className="code">catalog.json</code>, so it has no store
              page of its own: no category, no settings form. It still runs — its manifest and its
              code are what the panel loads — and adding a catalog file beside them is all it takes
              for it to appear here properly.
            </p>
          ) : null}

          {p.catalog.how.length > 0 ? (
            <ul className="mt-5 grid gap-2 text-sm leading-relaxed text-muted sm:grid-cols-2">
              {p.catalog.how.map((line) => (
                <li key={line} className="rounded-lg border border-edge bg-raised/60 p-3">
                  {line}
                </li>
              ))}
            </ul>
          ) : null}

          <div className="mt-5 flex flex-wrap gap-x-6 gap-y-2 text-xs text-muted">
            <span>
              <strong className="text-foreground">Hooks:</strong>{" "}
              {(p.hooks.length ? p.hooks : p.catalog.hooks).join(", ") || "none yet"}
            </span>
            <span>
              <strong className="text-foreground">Permissions:</strong>{" "}
              {p.permissions.length ? p.permissions.join(", ") : "none"}
            </span>
            <span>
              <strong className="text-foreground">Last log:</strong> {when(p.lastLogAt)}
            </span>
          </div>

          {p.catalog.endpoints.length > 0 ? (
            <div className="mt-5 overflow-x-auto">
              <table className="data">
                <thead>
                  <tr>
                    <th>Endpoint</th>
                    <th>What it answers</th>
                  </tr>
                </thead>
                <tbody>
                  {p.catalog.endpoints.map((e) => (
                    <tr key={`${e.method}-${e.path}`}>
                      <td className="font-mono text-xs">
                        {e.method} /api/plugins/{p.id}/{e.path}
                      </td>
                      <td className="text-muted">{e.what}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>

        {p.catalog.fields.length > 0 || p.catalog.perStation ? (
          <SettingsForm
            key={p.id}
            snapshot={p}
            stations={stations}
            busy={busy}
            onSave={(config) => act("config", { id: p.id, config }, `config-${p.id}`)}
          />
        ) : null}

        <div className="card p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🧪" />Test it</h3>
              <p className="mt-1 max-w-2xl text-sm text-muted">
                Runs the plugin's real action once — it posts to the webhook, sends the mail or draws
                the document it would serve, and reports exactly what came back. Testing does not
                mark anything as already done, so it is safe to press twice.
              </p>
            </div>
            <button
              className="btn btn-primary !py-1.5 !text-sm"
              disabled={busy !== null || !p.installed}
              title={p.installed ? "" : "Install it first"}
              onClick={() => test(p)}
            >
              {busy === `test-${p.id}` ? "Testing…" : "Run test"}
            </button>
          </div>
          {tested && tested.id === p.id ? (
            <div className="mt-4">
              <Alert kind={tested.ok ? "ok" : "error"}>{tested.text}</Alert>
              {tested.json ? (
                <pre className="mt-2 max-h-72 overflow-auto rounded-lg border border-edge bg-raised p-3 text-[11px]">
                  {tested.json}
                </pre>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="card p-6">
          <h3 className="flex items-center gap-2 font-bold"><HeadingIcon icon="📜" />Recent log</h3>
          <p className="mt-1 text-sm text-muted">
            The newest lines this plugin wrote — trimmed to 200 per plugin by Prune logs.
          </p>
          {p.recentLogs.length === 0 ? (
            <p className="mt-3 text-sm text-muted">
              Nothing logged yet. A plugin writes here when something happened worth telling you
              about, and an installed plugin that never logs anything is usually a quiet one rather
              than a broken one.
            </p>
          ) : (
            <ul className="mt-3 space-y-1.5 font-mono text-xs">
              {p.recentLogs.map((line) => (
                <li key={`${line.ts}-${line.message}`} className="flex gap-3">
                  <span className="shrink-0 text-muted">{new Date(line.ts).toLocaleTimeString()}</span>
                  <span className="min-w-0 break-words">{line.message}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    );
  }

  /* --------------------------------------------------------------- the list */

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg border border-edge p-0.5">
          {(["store", "installed"] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={tab === value}
              onClick={() => setTab(value)}
              className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
                tab === value ? "bg-ember/15 text-foreground" : "text-muted hover:text-foreground"
              }`}
            >
              {value === "store" ? `Available (${available.length})` : `Installed (${installed.length})`}
            </button>
          ))}
        </div>
        <input
          className="input max-w-56"
          placeholder="Search plugins…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search plugins"
        />
        <button
          className="btn btn-ghost !py-1.5 !text-sm"
          disabled={busy !== null}
          onClick={() => act("rescan", {}, "rescan")}
        >
          {busy === "rescan" ? "Scanning…" : "Rescan folder"}
        </button>
        <button
          className="btn btn-ghost !py-1.5 !text-sm"
          disabled={busy !== null}
          onClick={() => act("prune", {}, "prune")}
        >
          {busy === "prune" ? "Trimming…" : "Prune logs"}
        </button>
      </div>

      {notice ? <Alert kind={notice.kind}>{notice.text}</Alert> : null}

      <div className="flex flex-wrap gap-1.5">
        {(["All", ...PLUGIN_CATEGORIES] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={category === value}
            onClick={() => setCategory(value as PluginCategory | "All")}
            className={`rounded-full border px-3 py-1 text-xs transition-colors ${
              category === value ? "border-ember bg-ember/10 text-foreground" : "border-edge text-muted hover:text-foreground"
            }`}
          >
            {value}
          </button>
        ))}
      </div>

      {listed.length === 0 ? (
        <div className="card p-6 text-sm text-muted">
          {tab === "installed"
            ? installed.length === 0
              ? "Nothing is installed yet. Open the Available tab and install what your stations need."
              : "No installed plugin matches that filter."
            : "No available plugin matches that filter. Press Rescan folder if you have just dropped one into plugins/ by hand."}
        </div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {listed.map((p) => {
            const state = stateOf(p);
            return (
              <div key={p.id} className="card flex flex-col p-5">
                <div className="flex items-start gap-3">
                  <span aria-hidden className="text-2xl">
                    {p.catalog.icon}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="truncate">{p.name}</strong>
                      <span className="text-xs text-muted">v{p.version}</span>
                      <span className={state.badge}>{state.label}</span>
                    </div>
                    <p className="mt-1.5 text-sm leading-relaxed text-muted">
                      {p.catalog.tagline || p.description}
                    </p>
                    <p className="mt-2 text-xs text-muted">
                      {p.catalog.category}
                      {p.catalog.audience ? ` · ${p.catalog.audience}` : ""}
                      {(p.hooks.length ? p.hooks : p.catalog.hooks).length
                        ? ` · hooks: ${(p.hooks.length ? p.hooks : p.catalog.hooks).join(", ")}`
                        : ""}
                    </p>
                  </div>
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  {p.installed ? (
                    <>
                      <button className="btn btn-primary !py-1.5 !text-sm" onClick={() => setSelected(p.id)}>
                        Open
                      </button>
                      <button
                        className="btn btn-ghost !py-1.5 !text-sm"
                        disabled={busy !== null}
                        onClick={() => act("enable", { id: p.id, enabled: !p.enabled }, `enable-${p.id}`)}
                      >
                        {busy === `enable-${p.id}` ? "Saving…" : p.enabled ? "Pause" : "Resume"}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        className="btn btn-primary !py-1.5 !text-sm"
                        disabled={busy !== null || p.status === "error"}
                        onClick={() => act("install", { id: p.id }, `install-${p.id}`)}
                      >
                        {busy === `install-${p.id}` ? "Installing…" : "Install"}
                      </button>
                      <button className="btn btn-ghost !py-1.5 !text-sm" onClick={() => setSelected(p.id)}>
                        Details
                      </button>
                    </>
                  )}
                  {p.status === "error" ? (
                    <span className="text-xs text-flame">Did not load — open it to read why.</span>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * The settings form — drawn from the plugin's own catalog.json
 * ------------------------------------------------------------------------ */

/**
 * One form for every plugin: the fields come from the catalog, so a plugin that
 * gains a setting gains the input for it without a line of console code. The
 * values are sent as typed and validated by the server against the same
 * declaration, which is why a bad URL comes back as a sentence about that field.
 */
function SettingsForm({
  snapshot,
  stations,
  busy,
  onSave,
}: {
  snapshot: PluginSnapshot;
  stations: StationOption[];
  busy: string | null;
  onSave: (config: Draft) => void;
}) {
  const catalog = snapshot.catalog;
  const [draft, setDraft] = useState<Draft>(() =>
    draftFor(catalog, snapshot.config as Record<string, unknown>, snapshot.stations)
  );

  const scope = (draft.stations as string[]) ?? [];
  const set = (key: string, value: string | number | boolean | string[]) =>
    setDraft((prev) => ({ ...prev, [key]: value }));

  return (
    <div className="card p-6">
      <h3 className="flex items-center gap-2 font-bold"><HeadingIcon icon="⚙️" />Settings</h3>
      <p className="mt-1 max-w-2xl text-sm text-muted">
        These are the settings the plugin itself reads. Nothing is saved until you press Save, and a
        value the plugin cannot use is refused with the field it belongs to named.
      </p>

      {catalog.fields.length === 0 ? (
        <p className="mt-4 text-sm text-muted">
          This plugin has no settings — it does one thing and the install is the configuration.
        </p>
      ) : (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {catalog.fields.map((field) => (
            <div key={field.key} className={field.type === "textarea" ? "sm:col-span-2" : undefined}>
              <Field
                label={
                  <>
                    {field.label}
                    {field.required ? <span className="text-ember"> *</span> : null}
                  </>
                }
                hint={field.hint || undefined}
              >
                <FieldInput
                  field={field}
                  value={draft[field.key]}
                  onChange={(value) => set(field.key, value)}
                />
              </Field>
            </div>
          ))}
        </div>
      )}

      {catalog.perStation ? (
        <div className="mt-5 border-t border-edge pt-4">
          <h4 className="text-sm font-bold">Which stations</h4>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Leave every box empty and the plugin covers every station, including ones you add later.
            Tick stations and it only ever hears about those — the way to install a plugin for some
            of the people you host without it reaching the rest.
          </p>
          {stations.length === 0 ? (
            <p className="mt-3 text-sm text-muted">No stations exist yet.</p>
          ) : (
            <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {stations.map((s) => (
                <label key={s.id} className="flex items-center gap-2 rounded-lg border border-edge px-3 py-2 text-sm">
                  <input
                    type="checkbox"
                    checked={scope.includes(s.id)}
                    onChange={(e) =>
                      set("stations", e.target.checked ? [...scope, s.id] : scope.filter((id) => id !== s.id))
                    }
                  />
                  <span className="min-w-0 truncate">{s.name}</span>
                  <span className="ml-auto shrink-0 text-xs text-muted">{s.slug ?? "—"}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      ) : null}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button
          className="btn btn-primary !py-1.5 !text-sm"
          disabled={busy !== null}
          onClick={() => onSave(draft)}
        >
          {busy === `config-${snapshot.id}` ? "Saving…" : "Save settings"}
        </button>
        <span className="text-xs text-muted">
          Saved for this plugin alone, in <code className="code">plugin_config_{snapshot.id}</code>.
        </span>
      </div>

      {catalog.fields.length > 0 ? (
        <div className="mt-5 border-t border-edge pt-4">
          <h4 className="text-sm font-bold">In force right now</h4>
          <ul className="mt-2 grid gap-1 text-xs text-muted sm:grid-cols-2">
            {catalog.fields.map((field) => (
              <li key={field.key}>
                {field.label}: {describeConfigValue(field, snapshot.config[field.key])}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** The input a field type asks for. */
function FieldInput({
  field,
  value,
  onChange,
}: {
  field: PluginField;
  value: string | number | boolean | string[] | undefined;
  onChange: (value: string | number | boolean) => void;
}) {
  if (field.type === "boolean") {
    return (
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
        <span className="text-muted">{value === true ? "On" : "Off"}</span>
      </label>
    );
  }
  if (field.type === "select") {
    return (
      <select className="input" value={String(value ?? "")} onChange={(e) => onChange(e.target.value)}>
        {field.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  }
  if (field.type === "textarea") {
    return (
      <textarea
        className="input"
        rows={3}
        placeholder={field.placeholder || undefined}
        value={String(value ?? "")}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  return (
    <input
      className="input"
      type={field.type === "number" ? "number" : field.type === "email" ? "email" : "text"}
      min={field.min ?? undefined}
      max={field.max ?? undefined}
      placeholder={field.placeholder || undefined}
      value={String(value ?? "")}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
