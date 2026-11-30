"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, CopyButton } from "@/components/ui";
import {
  TRANSFER_SECTIONS,
  sectionLabel,
  type TransferSection,
} from "@/lib/transfer-sections";
import type { BundleSummary, ImportPlan, PlanEntry } from "@/lib/transfer-shared";
import { HeadingIcon } from "@/components/heading-icon";

/**
 * Portable station packages in the UI.
 *
 * Two halves of the same feature:
 *   - `StationTransferCard` on a station's Integrations tab: export the package,
 *     mint a publish link another panel can pull, or import a package into this
 *     station after previewing exactly what would change;
 *   - `ImportStationForm` on the dashboard: drop a package on this panel and get
 *     a brand-new station from it.
 *
 * Nothing is applied before a preview: the API answers with a plan (add/update/
 * keep per row) and the operator approves it, section by section.
 */

type SectionCount = { section: TransferSection; label: string; count: number };
type Outcome = { section: TransferSection; label: string; added: number; updated: number; skipped: number };

type PreviewResponse = {
  summary?: BundleSummary;
  plan?: ImportPlan;
  creation?: { sections: SectionCount[]; notes: string[] };
  warnings?: string[];
  error?: string;
  outcomes?: Outcome[];
  notes?: string[];
  restartRequired?: boolean;
  station?: { id: string; name: string };
};

type PublishLink = {
  id: string;
  label: string;
  includeSecrets: boolean;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  useCount: number;
  url: string;
};

/** Paste, choose a file, or point at another panel's publish link. */
function BundleInput({
  mode,
  setMode,
  text,
  setText,
  url,
  setUrl,
}: {
  mode: "paste" | "url";
  setMode: (m: "paste" | "url") => void;
  text: string;
  setText: (v: string) => void;
  url: string;
  setUrl: (v: string) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={mode === "paste" ? "btn btn-primary !py-1.5 !text-sm" : "btn btn-ghost !py-1.5 !text-sm"}
          onClick={() => setMode("paste")}
        >
          Paste or choose a file
        </button>
        <button
          type="button"
          className={mode === "url" ? "btn btn-primary !py-1.5 !text-sm" : "btn btn-ghost !py-1.5 !text-sm"}
          onClick={() => setMode("url")}
        >
          From another panel
        </button>
      </div>

      {mode === "paste" ? (
        <div className="space-y-2">
          <textarea
            className="input min-h-32 w-full font-mono text-xs"
            placeholder='{"format":"letsstreamit.station", …}'
            value={text}
            spellCheck={false}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-ghost !py-1.5 !text-sm" onClick={() => file.current?.click()}>
              Choose package file…
            </button>
            <input
              ref={file}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={async (e) => {
                const chosen = e.target.files?.[0];
                if (!chosen) return;
                setText(await chosen.text());
                e.target.value = "";
              }}
            />
            <span className="text-xs text-muted">
              Files are read in the browser; only the package you submit leaves this tab.
            </span>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <input
            className="input w-full"
            placeholder="https://other-panel.example.com/api/transfer/…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <p className="text-xs text-muted">
            The other panel must be reachable from this server over http(s) — on the source panel, create a
            publish link under Integrations → Station transfer.
          </p>
        </div>
      )}
    </div>
  );
}

function SectionPick({
  chosen,
  toggle,
}: {
  chosen: TransferSection[];
  toggle: (s: TransferSection) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {TRANSFER_SECTIONS.map((section) => {
        const on = chosen.includes(section);
        return (
          <label
            key={section}
            className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${
              on ? "border-ember/50 bg-ember/10 text-ember" : "border-edge text-muted"
            }`}
          >
            <input type="checkbox" checked={on} onChange={() => toggle(section)} />
            {sectionLabel(section)}
          </label>
        );
      })}
    </div>
  );
}

const ACTION_BADGE: Record<PlanEntry["action"], string> = {
  add: "badge badge-ok",
  update: "badge badge-ember",
  keep: "badge badge-stopped",
};

function PlanView({ plan }: { plan: ImportPlan }) {
  return (
    <div className="space-y-3">
      {plan.sections.map((section) => (
        <details key={section.section} className="rounded-lg border border-edge bg-panel/50 px-3 py-2" open={section.counts.add + section.counts.update > 0}>
          <summary className="cursor-pointer text-sm font-semibold">
            {section.label}{" "}
            <span className="ml-1 text-xs font-normal text-muted">
              +{section.counts.add} added · {section.counts.update} updated · {section.counts.keep} unchanged
            </span>
          </summary>
          <ul className="mt-2 space-y-1">
            {section.entries.slice(0, 12).map((entry, i) => (
              <li key={`${section.section}-${i}`} className="flex flex-wrap items-baseline gap-2 text-xs">
                <span className={ACTION_BADGE[entry.action]}>{entry.action}</span>
                <span className="font-semibold">{entry.label}</span>
                <span className="text-muted">{entry.detail}</span>
              </li>
            ))}
          </ul>
          {section.entries.length > 12 ? (
            <p className="mt-2 text-xs text-muted">…and {section.entries.length - 12} more.</p>
          ) : null}
        </details>
      ))}
    </div>
  );
}

export function StationTransferCard({ stationId }: { stationId: string }) {
  const router = useRouter();
  const [tab, setTab] = useState<"export" | "publish" | "import">("export");
  const [secrets, setSecrets] = useState(false);
  const [bundleText, setBundleText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Publish links
  const [links, setLinks] = useState<PublishLink[]>([]);
  /** Read once, outside render, so "this link has expired" is stable. */
  const [now, setNow] = useState<number | null>(null);
  const [linkLabel, setLinkLabel] = useState("For the staging panel");
  const [linkSecrets, setLinkSecrets] = useState(false);
  const [linkDays, setLinkDays] = useState("30");
  const [freshLink, setFreshLink] = useState<string | null>(null);

  // Import
  const [mode, setMode] = useState<"paste" | "url">("paste");
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [chosen, setChosen] = useState<TransferSection[]>([...TRANSFER_SECTIONS]);
  const [summary, setSummary] = useState<BundleSummary | null>(null);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [applied, setApplied] = useState<{ outcomes: Outcome[]; notes: string[]; restartRequired: boolean } | null>(null);

  async function loadLinks() {
    // Stamped here (not in the effect body) so "expired" is decided once per
    // load instead of on every render.
    setNow(Date.now());
    try {
      const res = await fetch(`/api/stations/${stationId}/transfer/links`, { cache: "no-store" });
      const data = (await res.json()) as { links?: PublishLink[] };
      if (res.ok) setLinks(data.links ?? []);
    } catch {
      /* the card still works without the list */
    }
  }

  useEffect(() => {
    void loadLinks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stationId]);

  function toggle(section: TransferSection) {
    setChosen((prev) =>
      prev.includes(section) ? prev.filter((s) => s !== section) : [...TRANSFER_SECTIONS].filter((s) => prev.includes(s) || s === section)
    );
  }

  /** Load the package into the page so CopyButton has something to copy. */
  async function loadBundleText() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/transfer${secrets ? "?secrets=1" : ""}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        setError("Could not build the package.");
        return;
      }
      setBundleText(await res.text());
    } catch {
      setError("Network error — try again.");
    } finally {
      setBusy(false);
    }
  }

  async function submit(apply: boolean) {
    setBusy(true);
    setError(null);
    setApplied(null);
    try {
      const payload: Record<string, unknown> =
        mode === "url" ? { url: url.trim() } : { bundle: text };
      const res = await fetch(`/api/stations/${stationId}/transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, sections: chosen, apply }),
      });
      const data = (await res.json()) as PreviewResponse;
      if (!res.ok) {
        setError(data.error || "That package could not be read.");
        return;
      }
      setSummary(data.summary ?? null);
      setPlan(data.plan ?? null);
      setWarnings(data.warnings ?? []);
      if (apply && data.outcomes) {
        setApplied({ outcomes: data.outcomes, notes: data.notes ?? [], restartRequired: !!data.restartRequired });
        router.refresh();
      }
    } catch {
      setError("Network error — try again.");
    } finally {
      setBusy(false);
    }
  }

  async function createLink() {
    setBusy(true);
    setError(null);
    setFreshLink(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/transfer/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: linkLabel, includeSecrets: linkSecrets, expiresInDays: Number(linkDays) }),
      });
      const data = (await res.json()) as { link?: { url: string }; error?: string };
      if (!res.ok || !data.link) {
        setError(data.error || "Could not create that link.");
        return;
      }
      setFreshLink(data.link.url);
      await loadLinks();
    } catch {
      setError("Network error — try again.");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true);
    try {
      await fetch(`/api/stations/${stationId}/transfer/links?id=${id}`, { method: "DELETE" });
      await loadLinks();
    } finally {
      setBusy(false);
    }
  }

  const cleaned = mode === "url" ? url.trim() : text.trim();

  return (
    <div className="card p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="📦" />
            Station transfer
          </h2>
          <p className="mt-1 text-sm text-muted">
            Move this station&apos;s configuration — settings, schedule, playlists, rotation, webhooks, relays and
            website — to another panel, or bring one in.
          </p>
        </div>
        <div className="flex gap-1 rounded-xl border border-edge bg-raised p-1">
          {(["export", "publish", "import"] as const).map((t) => (
            <button
              key={t}
              type="button"
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold capitalize ${
                tab === t ? "bg-panel text-foreground" : "text-muted hover:text-foreground"
              }`}
              onClick={() => setTab(t)}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <div className="mt-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}

      {tab === "export" ? (
        <div className="mt-4 space-y-4">
          <p className="text-sm text-muted">
            The package carries no audio, no listener history and no credentials from this server: the receiving
            panel allocates its own port, source password and page address. Media and recordings stay here.
          </p>
          <label className="flex items-center gap-2 text-sm font-semibold">
            <input type="checkbox" checked={secrets} onChange={(e) => setSecrets(e.target.checked)} />
            Include secrets (webhook signing secrets, publishing tokens)
          </label>
          {secrets ? (
            <Alert>
              A package with secrets is a credential: anyone who opens it can post to your webhook endpoints and
              publish with your tokens.
            </Alert>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <a
              className="btn btn-primary !py-1.5 !text-sm"
              href={`/api/stations/${stationId}/transfer?download=1${secrets ? "&secrets=1" : ""}`}
            >
              Download package
            </a>
            {bundleText ? (
              <CopyButton label="Copy package JSON" value={bundleText} />
            ) : (
              <button className="btn btn-ghost !py-1.5 !text-sm" disabled={busy} onClick={loadBundleText}>
                Copy package JSON
              </button>
            )}
          </div>
          <p className="text-xs text-muted">
            “Copy package JSON” loads the package into this page first (so a secret-bearing export never lands in a
            URL); the download link above is a plain file.
          </p>
        </div>
      ) : null}

      {tab === "publish" ? (
        <div className="mt-4 space-y-4">
          <p className="text-sm text-muted">
            A publish link is a URL the other panel reads the package from. The token is shown once and stored
            hashed; revoke it here the moment the move is done.
          </p>
          <div className="grid gap-3 sm:grid-cols-4">
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-sm font-semibold">Label</span>
              <input className="input w-full" value={linkLabel} maxLength={80} onChange={(e) => setLinkLabel(e.target.value)} />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold">Expires</span>
              <select className="input w-full" value={linkDays} onChange={(e) => setLinkDays(e.target.value)}>
                <option value="7">7 days</option>
                <option value="30">30 days</option>
                <option value="90">90 days</option>
                <option value="0">Never</option>
              </select>
            </label>
            <label className="flex items-end gap-2 pb-2 text-sm font-semibold">
              <input type="checkbox" checked={linkSecrets} onChange={(e) => setLinkSecrets(e.target.checked)} />
              Include secrets
            </label>
          </div>
          <button className="btn btn-primary !py-1.5 !text-sm" disabled={busy} onClick={createLink}>
            {busy ? "Working…" : "Create publish link"}
          </button>

          {freshLink ? (
            <div className="rounded-lg border border-ok/40 bg-ok/10 p-3">
              <div className="text-sm font-semibold text-ok">Copy this link now — it is not shown again</div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className="code text-xs break-all">{freshLink}</code>
                <CopyButton value={freshLink} label="Copy link" />
              </div>
              <p className="mt-1 text-xs text-muted">
                On the other panel: Station → Integrations → Station transfer → Import → “From another panel”, then
                paste this URL.
              </p>
            </div>
          ) : null}

          <ul className="space-y-2">
            {links.map((link) => {
              const dead =
                !!link.revokedAt ||
                (now !== null && link.expiresAt ? new Date(link.expiresAt).getTime() <= now : false);
              return (
                <li key={link.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-edge bg-panel/50 px-3 py-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold">
                      {link.label}{" "}
                      <span className={dead ? "badge badge-stopped" : "badge badge-ok"}>
                        {link.revokedAt ? "revoked" : dead ? "expired" : "active"}
                      </span>
                      {link.includeSecrets ? <span className="badge badge-ember ml-1">with secrets</span> : null}
                    </div>
                    <div className="text-xs text-muted">
                      created {new Date(link.createdAt).toLocaleDateString()} ·{" "}
                      {link.expiresAt ? `expires ${new Date(link.expiresAt).toLocaleDateString()}` : "no expiry"} · used{" "}
                      {link.useCount} time{link.useCount === 1 ? "" : "s"}
                      {link.lastUsedAt ? ` (last ${new Date(link.lastUsedAt).toLocaleString()})` : ""}
                    </div>
                  </div>
                  {!link.revokedAt ? (
                    <button className="btn btn-danger !py-1 !text-xs" disabled={busy} onClick={() => revoke(link.id)}>
                      Revoke
                    </button>
                  ) : null}
                </li>
              );
            })}
            {links.length === 0 ? <li className="text-sm text-muted">No publish links yet.</li> : null}
          </ul>
        </div>
      ) : null}

      {tab === "import" ? (
        <div className="mt-4 space-y-4">
          <BundleInput mode={mode} setMode={setMode} text={text} setText={setText} url={url} setUrl={setUrl} />
          <div>
            <div className="mb-2 text-sm font-semibold">Sections to import</div>
            <SectionPick chosen={chosen} toggle={toggle} />
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              className="btn btn-primary !py-1.5 !text-sm"
              disabled={busy || !cleaned || chosen.length === 0}
              onClick={() => submit(false)}
            >
              {busy ? "Reading…" : "Preview changes"}
            </button>
            {plan ? (
              <button className="btn btn-danger !py-1.5 !text-sm" disabled={busy} onClick={() => submit(true)}>
                Apply to this station
              </button>
            ) : null}
          </div>

          {warnings.length > 0 ? (
            <ul className="space-y-1">
              {warnings.map((w) => (
                <li key={w} className="text-xs text-muted">
                  • {w}
                </li>
              ))}
            </ul>
          ) : null}

          {summary ? (
            <div className="rounded-lg border border-edge bg-panel/50 p-3 text-sm">
              <div className="font-semibold">
                {summary.stationName}
                {summary.source.panel ? <span className="text-muted"> · from {summary.source.panel}</span> : null}
              </div>
              <div className="mt-1 text-xs text-muted">
                {summary.engine} · {summary.kind} · exported {new Date(summary.exportedAt).toLocaleString()} ·{" "}
                {summary.sections.map((s) => `${s.count} ${s.label.toLowerCase()}`).join(", ") || "settings only"}
              </div>
            </div>
          ) : null}

          {plan ? <PlanView plan={plan} /> : null}

          {applied ? (
            <div className="space-y-2">
              <Alert kind="ok">
                Import applied:{" "}
                {applied.outcomes
                  .filter((o) => o.added + o.updated > 0)
                  .map((o) =>
                    [o.added ? `${o.added} added` : "", o.updated ? `${o.updated} updated` : ""]
                      .filter(Boolean)
                      .join(", ")
                      .replace(/^/, `${o.label}: `)
                  )
                  .join(" · ") || "nothing changed"}
              </Alert>
              {applied.notes.map((note) => (
                <p key={note} className="text-xs text-muted">
                  • {note}
                </p>
              ))}
              {applied.restartRequired ? (
                <Alert>Encoding settings changed — restart the station so the new engine config takes effect.</Alert>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function ImportStationForm() {
  const router = useRouter();
  const [mode, setMode] = useState<"paste" | "url">("paste");
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [chosen, setChosen] = useState<TransferSection[]>([...TRANSFER_SECTIONS]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<BundleSummary | null>(null);
  const [creation, setCreation] = useState<{ sections: SectionCount[]; notes: string[] } | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  function toggle(section: TransferSection) {
    setChosen((prev) =>
      prev.includes(section) ? prev.filter((s) => s !== section) : [...TRANSFER_SECTIONS].filter((s) => prev.includes(s) || s === section)
    );
  }

  async function submit(apply: boolean) {
    setBusy(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = mode === "url" ? { url: url.trim() } : { bundle: text };
      const res = await fetch("/api/stations/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, sections: chosen, apply }),
      });
      const data = (await res.json()) as PreviewResponse;
      if (!res.ok) {
        setError(data.error || "That package could not be read.");
        return;
      }
      setSummary(data.summary ?? null);
      setCreation(data.creation ?? null);
      setWarnings(data.warnings ?? []);
      if (apply && data.station) {
        router.push(`/dashboard/stations/${data.station.id}`);
        router.refresh();
      }
    } catch {
      setError("Network error — try again.");
    } finally {
      setBusy(false);
    }
  }

  const cleaned = mode === "url" ? url.trim() : text.trim();

  return (
    <div className="card p-6">
      <h2 className="flex items-center gap-2 font-bold">
        <HeadingIcon icon="📥" />
        Import a station
      </h2>
      <p className="mt-1 text-sm text-muted">
        Bring a station over from another panel: paste its package, choose the file, or paste the publish link the
        other panel gave you. This panel allocates a fresh port, source password and page address; media stays behind.
      </p>
      <div className="mt-4 space-y-4">
        <BundleInput mode={mode} setMode={setMode} text={text} setText={setText} url={url} setUrl={setUrl} />
        <SectionPick chosen={chosen} toggle={toggle} />
        {error ? <Alert>{error}</Alert> : null}
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-ghost !py-1.5 !text-sm" disabled={busy || !cleaned || chosen.length === 0} onClick={() => submit(false)}>
            {busy ? "Reading…" : "Check package"}
          </button>
          {creation ? (
            <button className="btn btn-primary !py-1.5 !text-sm" disabled={busy} onClick={() => submit(true)}>
              Create station
            </button>
          ) : null}
        </div>

        {warnings.map((w) => (
          <p key={w} className="text-xs text-muted">
            • {w}
          </p>
        ))}

        {summary && creation ? (
          <div className="rounded-lg border border-edge bg-panel/50 p-3 text-sm">
            <div className="font-semibold">
              {summary.stationName} → new station
              {summary.source.panel ? <span className="text-muted"> · from {summary.source.panel}</span> : null}
            </div>
            <ul className="mt-2 space-y-1 text-xs text-muted">
              {creation.sections.map((s) => (
                <li key={s.section}>
                  {s.label}: {s.count}
                </li>
              ))}
              {creation.notes.map((note) => (
                <li key={note}>• {note}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </div>
  );
}
