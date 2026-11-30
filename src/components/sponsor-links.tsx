"use client";

import { useState } from "react";
import { Alert, CopyButton } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";

type LinkView = {
  id: string;
  sponsor: string;
  contactNote: string;
  includeJingles: boolean;
  spotIds: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastViewedAt: string | null;
  viewCount: number;
};

type SpotOption = { id: string; title: string | null; path: string; kind: string };

function when(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/**
 * Sponsor portal links (src/app/api/stations/[id]/sponsors/route.ts).
 *
 * Creating one returns the URL exactly once — the database keeps only its hash —
 * so the panel shows it with a copy button and says so. Revoking keeps the row
 * (and its view count) and stops the link working.
 */
export function SponsorLinks({
  stationId,
  initialLinks,
  spots,
  now,
}: {
  stationId: string;
  initialLinks: LinkView[];
  spots: SpotOption[];
  /** Request time from the server: expiry is a fact about the render, not a clock read here. */
  now: number;
}) {
  const [links, setLinks] = useState<LinkView[]>(initialLinks);
  const [sponsor, setSponsor] = useState("");
  const [note, setNote] = useState("");
  const [days, setDays] = useState(365);
  const [spotIds, setSpotIds] = useState<string[]>([]);
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  function toggleSpot(id: string) {
    setSpotIds((current) => (current.includes(id) ? current.filter((s) => s !== id) : [...current, id]));
  }

  async function create() {
    setError("");
    setCreated(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/stations/${stationId}/sponsors`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sponsor, contactNote: note, days, spotIds }),
      });
      const data = (await res.json()) as { url?: string; error?: string; link?: { id: string; sponsor: string } };
      if (!res.ok || !data.url) {
        setError(data.error || "Could not create the link.");
        return;
      }
      setCreated(data.url);
      setSponsor("");
      setNote("");
      setSpotIds([]);
      const refreshed = await fetch(`/api/stations/${stationId}/sponsors`).then((r) => r.json());
      setLinks((refreshed.links ?? []) as LinkView[]);
    } catch {
      setError("The panel could not be reached.");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setError("");
    const res = await fetch(`/api/stations/${stationId}/sponsors?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error || "Could not revoke that link.");
      return;
    }
    setLinks((current) =>
      current.map((link) => (link.id === id ? { ...link, revokedAt: new Date().toISOString() } : link))
    );
  }

  return (
    <div className="card p-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="💰" />
            Sponsor portal
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            A read-only report an advertiser can open without an account: plays per spot, a daily
            timeline and a CSV. Only the link&rsquo;s hash is stored, so it is shown once — revoke it
            and issue another if it leaks.
          </p>
        </div>
        <span className="text-xs uppercase tracking-widest text-muted">{links.length} links</span>
      </div>

      {error ? (
        <div className="mt-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}

      {created ? (
        <div className="mt-4 rounded-lg border border-ember/50 bg-ember/5 p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-ember">
            Copy this link now — it is not shown again
          </p>
          <div className="mt-2 flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md border border-edge bg-raised px-2 py-1.5 font-mono text-xs">
              {created}
            </code>
            <CopyButton value={created} />
          </div>
        </div>
      ) : null}

      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        <label>
          <span className="mb-1 block text-sm font-semibold">Sponsor</span>
          <input
            className="input"
            value={sponsor}
            maxLength={80}
            placeholder="Acme Coffee"
            onChange={(e) => setSponsor(e.target.value)}
          />
        </label>
        <label>
          <span className="mb-1 block text-sm font-semibold">Link expires in</span>
          <select className="input" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={30}>30 days</option>
            <option value={90}>90 days</option>
            <option value={365}>1 year</option>
            <option value={730}>2 years</option>
          </select>
        </label>
        <label className="sm:col-span-2">
          <span className="mb-1 block text-sm font-semibold">Note shown at the top (optional)</span>
          <input
            className="input"
            value={note}
            maxLength={200}
            placeholder="Thanks for backing the morning show."
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
      </div>

      {spots.length > 0 ? (
        <fieldset className="mt-4">
          <legend className="mb-2 text-sm font-semibold">
            Spots in this report <span className="font-normal text-muted">(none ticked = every sponsor spot)</span>
          </legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {spots.map((spot) => (
              <label key={spot.id} className="flex items-center gap-2 rounded-lg border border-edge px-3 py-2 text-sm">
                <input
                  type="checkbox"
                  checked={spotIds.includes(spot.id)}
                  onChange={() => toggleSpot(spot.id)}
                />
                <span className="min-w-0 flex-1 truncate">{spot.title || spot.path}</span>
                <span className="text-xs text-muted">{spot.kind}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        <p className="mt-4 text-sm text-muted">
          No spots are configured yet — add one in the Rotation tab and it can be reported on here.
        </p>
      )}

      <button className="btn btn-primary mt-4" type="button" onClick={() => void create()} disabled={busy || !sponsor.trim()}>
        {busy ? "Creating…" : "Create sponsor link"}
      </button>

      {links.length > 0 ? (
        <div className="mt-6 overflow-x-auto">
          <table className="data w-full">
            <thead>
              <tr>
                <th>Sponsor</th>
                <th>Created</th>
                <th>Expires</th>
                <th className="text-right">Views</th>
                <th>Status</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {links.map((link) => (
                <tr key={link.id}>
                  <td className="font-semibold">{link.sponsor}</td>
                  <td className="whitespace-nowrap text-sm text-muted">{when(link.createdAt)}</td>
                  <td className="whitespace-nowrap text-sm text-muted">{when(link.expiresAt)}</td>
                  <td className="text-right tabular-nums">{link.viewCount}</td>
                  <td>
                    {link.revokedAt ? (
                      <span className="badge badge-error">revoked</span>
                    ) : link.expiresAt && new Date(link.expiresAt).getTime() < now ? (
                      <span className="badge">expired</span>
                    ) : (
                      <span className="badge badge-ok">active</span>
                    )}
                    {link.lastViewedAt ? (
                      <span className="block text-xs text-muted">opened {when(link.lastViewedAt)}</span>
                    ) : null}
                  </td>
                  <td className="text-right">
                    {link.revokedAt ? null : (
                      <button className="btn btn-danger !py-1 !text-xs" type="button" onClick={() => void revoke(link.id)}>
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
