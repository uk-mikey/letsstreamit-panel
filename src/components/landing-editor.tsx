"use client";

import { useEffect, useState } from "react";
import { Alert, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";
import { BackgroundPicker } from "@/components/background-picker";
import type { LandingBlock, LandingContent } from "@/lib/landing";

type Engine = { name: string; desc: string };
type Item = { title?: string; body?: string; name?: string; desc?: string };

/** One editable row in a list section (feature or engine). */
function ListRow({
  label,
  item,
  onChange,
  onRemove,
  twoFields,
}: {
  label: string;
  item: Item;
  onChange: (next: Item) => void;
  onRemove: () => void;
  twoFields?: boolean;
}) {
  return (
    <div className="rounded-lg border border-edge bg-raised p-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted">{label}</span>
        <button
          type="button"
          className="btn btn-ghost !py-1 !px-2 !text-xs"
          onClick={onRemove}
        >
          Remove
        </button>
      </div>
      <div className="mt-2 space-y-2">
        {twoFields ? (
          <input
            className="input"
            placeholder="Title"
            value={item.name ?? ""}
            onChange={(e) => onChange({ ...item, name: e.target.value })}
          />
        ) : (
          <input
            className="input"
            placeholder="Title"
            value={item.title ?? ""}
            onChange={(e) => onChange({ ...item, title: e.target.value })}
          />
        )}
        {twoFields ? (
          <textarea
            className="input min-h-16"
            placeholder="Description"
            value={item.desc ?? ""}
            onChange={(e) => onChange({ ...item, desc: e.target.value })}
          />
        ) : (
          <textarea
            className="input min-h-16"
            placeholder="Body"
            value={item.body ?? ""}
            onChange={(e) => onChange({ ...item, body: e.target.value })}
          />
        )}
      </div>
    </div>
  );
}

export function LandingEditor({ maxEngines }: { maxEngines: number }) {
  const [content, setContent] = useState<LandingContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/admin/landing");
        const data = await res.json();
        if (!alive) return;
        if (res.ok) setContent(data);
        else setError(data.error || "Failed to load landing content.");
      } catch {
        if (alive) setError("Network error.");
      }
      if (alive) setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, []);

  function set<K extends keyof LandingContent>(key: K, value: LandingContent[K]) {
    setContent((prev) => (prev ? { ...prev, [key]: value } : prev));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!content) return;
    setBusy(true);
    setError(null);
    setOk(false);
    try {
      const res = await fetch("/api/admin/landing", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(content),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error || "Save failed.");
      else {
        setOk(true);
        if (data.content) setContent(data.content);
      }
    } catch {
      setError("Network error.");
    }
    setBusy(false);
  }

  if (loading) return <div className="card p-6 text-muted">Loading…</div>;
  if (!content)
    return <Alert>{error || "Could not load landing content."}</Alert>;

  const field = (key: keyof LandingContent, label: string, opts?: { long?: boolean; hint?: string }) => (
    <Field label={label} hint={opts?.hint}>
      {opts?.long ? (
        <textarea
          className="input min-h-24"
          value={String(content[key])}
          onChange={(e) => set(key, e.target.value as LandingContent[typeof key])}
        />
      ) : (
        <input
          className="input"
          value={String(content[key])}
          onChange={(e) => set(key, e.target.value as LandingContent[typeof key])}
        />
      )}
    </Field>
  );

  return (
    <form onSubmit={save} className="space-y-6">
      {error ? <Alert>{error}</Alert> : null}        {ok ? <Alert kind="ok">Landing page saved — it&apos;s live on / right now.</Alert> : null}

      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="🚀" />
          Hero
        </h2>
        <p className="mt-1 text-sm text-muted">
          The headline area at the top of the public page.
        </p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {field("badge", "Badge label")}
          {field("ctaNote", "Under-button note")}
          {field("headlineTop", "Headline (top line)")}
          {field("headlineAccent", "Headline (accent line)", {
            hint: "Rendered with the ember gradient.",
          })}
          {field("subhead", "Sub-headline", { long: true })}
          {field("ctaPrimary", "Primary button")}
          {field("ctaSecondary", "Secondary button")}
        </div>
      </div>

      <div className="card p-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="🖼️" />
              Background
            </h2>
            <p className="mt-1 text-sm text-muted">
              Changeable background for the public landing pages
              <code className="mx-1 rounded bg-raised px-1.5 py-0.5 text-xs">/</code> and
              <code className="mx-1 rounded bg-raised px-1.5 py-0.5 text-xs">/features</code> —
              separate from the app-wide background in Admin → Server settings.
            </p>
          </div>
          <span
            className={`badge ${content.background && content.background.mode !== "default" ? "badge-ok" : "badge-stopped"}`}
          >
            {content.background && content.background.mode !== "default" ? "custom" : "default"}
          </span>
        </div>
        <div className="mt-4">
          <BackgroundPicker
            value={content.background}
            onChange={(bg) => set("background", bg)}
            idPrefix="landing-bg"
          />
        </div>
      </div>

      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="📡" />
          On-air preview
        </h2>
        <p className="mt-1 text-sm text-muted">
          The heading and note above the on-air desk under the hero. Station name, status and
          listener numbers are read from your live stations, so the desk is hidden entirely
          until you create your first station.
        </p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {field("showTitle", "Section label")}
          {field("showLead", "Section note", { long: true })}
        </div>
      </div>

      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="⚙️" />
          Engines
        </h2>
        <div className="mt-4 grid gap-4">
          {field("enginesTitle", "Section title")}
          {field("enginesLead", "Section lead", { long: true })}
          <div className="grid gap-3">
            {content.engines.map((e, i) => (
              <ListRow
                key={i}
                label={`Engine ${i + 1}`}
                twoFields
                item={e}
                onChange={(next) => {
                  const list = [...content.engines];
                  list[i] = next as Engine;
                  set("engines", list);
                }}
                onRemove={() => set("engines", content.engines.filter((_, j) => j !== i))}
              />
            ))}
            {content.engines.length < maxEngines ? (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() =>
                  set("engines", [...content.engines, { name: "New engine", desc: "" }])
                }
              >
                + Add engine
              </button>
            ) : null}
          </div>
        </div>
      </div>

      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="✨" />
          Features
        </h2>
        <div className="mt-4 grid gap-4">
          {field("featuresTitle", "Section title")}
          {field("featuresLead", "Section lead", { long: true })}
          <div className="grid gap-3">
            {content.features.map((f: LandingBlock, i) => (
              <ListRow
                key={i}
                label={`Feature ${i + 1}`}
                item={f}
                onChange={(next) => {
                  const list = [...content.features];
                  list[i] = next as LandingBlock;
                  set("features", list);
                }}
                onRemove={() => set("features", content.features.filter((_, j) => j !== i))}
              />
            ))}
            {content.features.length < 9 ? (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() =>
                  set("features", [...content.features, { title: "New feature", body: "" }])
                }
              >
                + Add feature
              </button>
            ) : null}
          </div>
        </div>
      </div>

      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="🏁" />
          Closing CTA &amp; footer
        </h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {field("ctaTitle", "CTA title")}
          {field("ctaLead", "CTA lead", { long: true })}
          {field("ctaButton", "Primary button")}
          {field("ctaButtonSecondary", "Secondary button")}
          {field("footerNote", "Footer note", {
            hint: "Appended after © year LetsStreamIt ·",
          })}
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button className="btn btn-primary !px-6 !py-2.5" disabled={busy}>
          {busy ? "Saving…" : "Save landing page"}
        </button>
        <a href="/" target="_blank" className="btn btn-ghost">
          Preview in new tab
        </a>
      </div>
    </form>
  );
}
