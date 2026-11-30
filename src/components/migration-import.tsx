"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";
import { sectionLabel, type TransferSection } from "@/lib/transfer-sections";
import {
  MIGRATION_PROVIDERS,
  MIGRATION_SOURCE_INFO,
  type MigrationFieldKey,
  type MigrationProvider,
  type MigrationSource,
} from "@/lib/migrate-sources";

/**
 * Migrate a station in from AzuraCast, Radio.co, Live365, Centova Cast or Shoutcast 1.9.8.
 *
 * The card is driven entirely by the provider registry
 * (src/lib/migrate-sources.ts): the fields, the section chips and the "what
 * stays behind" sentence come from the same description the server validates
 * against, so the form cannot offer an input or a section an adapter does not
 * read. Nothing is written until the operator has seen the preview, and the
 * credentials live in this component's state for the one request and no longer.
 */

type SectionCount = { section: TransferSection; label: string; count: number };
type RemoteStation = { id: string; name: string; detail: string };

type PreviewResponse = {
  error?: string;
  stations?: RemoteStation[];
  remote?: { provider: string; label: string; origin: string; stationId: string; stationName: string; limitation: string };
  summary?: { stationName: string; engine: string; kind: string };
  creation?: { sections: SectionCount[]; notes: string[] };
  warnings?: string[];
  sections?: TransferSection[];
  station?: { id: string };
};

export function MigrationImportForm() {
  const router = useRouter();
  const [provider, setProvider] = useState<MigrationProvider>("azuracast");
  const [values, setValues] = useState<Record<MigrationProvider, Partial<Record<MigrationFieldKey, string>>>>(
    () => Object.fromEntries(MIGRATION_PROVIDERS.map((id) => [id, {}])) as Record<
      MigrationProvider,
      Partial<Record<MigrationFieldKey, string>>
    >
  );
  const [chosen, setChosen] = useState<TransferSection[]>(() => [...MIGRATION_SOURCE_INFO.azuracast.capabilities]);
  const [stations, setStations] = useState<RemoteStation[]>([]);
  const [stationId, setStationId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);

  const info = MIGRATION_SOURCE_INFO[provider];
  const current = values[provider];
  const credentials: MigrationSource = {
    ...(current.baseUrl ? { baseUrl: current.baseUrl } : {}),
    ...(current.apiKey ? { apiKey: current.apiKey } : {}),
    ...(current.stationId ? { stationId: current.stationId } : {}),
    ...(current.username ? { username: current.username } : {}),
    ...(current.password ? { password: current.password } : {}),
  };
  const requiredMissing = info.fields.some((field) => field.required && !current[field.key]?.trim());
  const target = stationId || current.stationId?.trim() || current.username?.trim() || current.baseUrl?.trim() || "";
  // A panel that holds many stations needs one picked; the rest are keyed by
  // their own credentials, so the id field is enough.
  const ready = !requiredMissing && !!target && chosen.length > 0;

  function switchProvider(next: MigrationProvider) {
    setProvider(next);
    setChosen([...MIGRATION_SOURCE_INFO[next].capabilities]);
    setStations([]);
    setStationId("");
    setPreview(null);
    setError(null);
  }

  function set(key: MigrationFieldKey, value: string) {
    setValues((prev) => ({ ...prev, [provider]: { ...prev[provider], [key]: value } }));
    setPreview(null);
  }

  function toggle(section: TransferSection) {
    setChosen((prev) =>
      prev.includes(section)
        ? prev.filter((s) => s !== section)
        : MIGRATION_SOURCE_INFO[provider].capabilities.filter((s) => prev.includes(s) || s === section)
    );
  }

  async function call(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/migrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, source: credentials, ...body }),
      });
      const data = (await res.json()) as PreviewResponse;
      if (!res.ok) {
        setError(data.error || "That panel could not be read.");
        return null;
      }
      return data;
    } catch {
      setError("Network error — try again.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function findStations() {
    const data = await call({ action: "stations" });
    if (!data) return;
    setStations(data.stations ?? []);
    if ((data.stations ?? []).length === 1) setStationId(data.stations![0].id);
    setPreview(null);
  }

  async function run(apply: boolean) {
    const data = await call({ stationId: target, sections: chosen, apply });
    if (!data) return;
    setPreview(data);
    if (apply && data.station) {
      router.push(`/dashboard/stations/${data.station.id}`);
      router.refresh();
    }
  }

  return (
    <div className="card p-6">
      <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="📥" />Migrate from another panel</h2>
      <p className="mt-1 text-sm text-muted">
        Pull a station out of AzuraCast, Radio.co, Live365, Centova Cast or a bare Shoutcast 1.9.8 server and rebuild it
        here. This panel allocates a fresh port, source password and page address; media never crosses over.
      </p>

      <div className="mt-4 flex flex-wrap gap-2">
        {MIGRATION_PROVIDERS.map((id) => (
          <button
            key={id}
            type="button"
            className={id === provider ? "btn btn-primary !py-1.5 !text-sm" : "btn btn-ghost !py-1.5 !text-sm"}
            onClick={() => switchProvider(id)}
          >
            {MIGRATION_SOURCE_INFO[id].label}
          </button>
        ))}
      </div>

      <p className="mt-3 text-sm text-muted">{info.blurb}</p>

      <div className="mt-4 space-y-3">
        {info.fields.map((field) => (
          <label key={field.key} className="block text-xs font-semibold uppercase tracking-wide text-muted">
            {field.label}
            {field.required ? null : <span className="ml-1 normal-case text-muted">(optional)</span>}
            <input
              className="input mt-1 w-full font-normal normal-case"
              type={field.secret ? "password" : "text"}
              autoComplete="off"
              placeholder={field.placeholder}
              value={current[field.key] ?? ""}
              onChange={(e) => set(field.key, e.target.value)}
            />
            {field.hint ? <span className="mt-1 block font-normal normal-case text-muted">{field.hint}</span> : null}
          </label>
        ))}

        {stations.length > 0 ? (
          <div className="rounded-lg border border-edge bg-panel/50 p-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">Stations on that panel</div>
            <div className="mt-2 space-y-1">
              {stations.map((station) => (
                <label key={station.id} className="flex cursor-pointer items-baseline gap-2 text-sm">
                  <input
                    type="radio"
                    name="remote-station"
                    checked={stationId === station.id}
                    onChange={() => {
                      setStationId(station.id);
                      setPreview(null);
                    }}
                  />
                  <span className="font-semibold">{station.name}</span>
                  <span className="text-xs text-muted">{station.detail}</span>
                </label>
              ))}
            </div>
          </div>
        ) : null}

        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">What to bring over</div>
          <div className="mt-2 flex flex-wrap gap-2">
            {info.capabilities.map((section) => {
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
        </div>

        <p className="text-xs text-muted">{info.limitation}</p>
        {error ? <Alert>{error}</Alert> : null}

        <div className="flex flex-wrap gap-2">
          {info.listsStations ? (
            <button
              type="button"
              className="btn btn-ghost !py-1.5 !text-sm"
              disabled={busy || requiredMissing}
              onClick={findStations}
            >
              {busy ? "Reading…" : "Find stations"}
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-ghost !py-1.5 !text-sm"
            disabled={busy || !ready}
            onClick={() => run(false)}
          >
            {busy ? "Reading…" : "Check import"}
          </button>
          {preview?.creation ? (
            <button type="button" className="btn btn-primary !py-1.5 !text-sm" disabled={busy} onClick={() => run(true)}>
              Create station
            </button>
          ) : null}
        </div>

        {preview?.warnings?.map((warning) => (
          <p key={warning} className="text-xs text-muted">
            • {warning}
          </p>
        ))}

        {preview?.remote && preview.creation ? (
          <div className="rounded-lg border border-edge bg-panel/50 p-3 text-sm">
            <div className="font-semibold">
              {preview.remote.stationName} → new station
              <span className="text-muted">
                {" "}
                · from {preview.remote.label}
                {preview.remote.origin ? ` at ${preview.remote.origin}` : ""}
              </span>
            </div>
            <ul className="mt-2 space-y-1 text-xs text-muted">
              {preview.creation.sections.map((s) => (
                <li key={s.section}>
                  {s.label}: {s.count}
                </li>
              ))}
              {preview.creation.notes.map((note) => (
                <li key={note}>• {note}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </div>
  );
}
