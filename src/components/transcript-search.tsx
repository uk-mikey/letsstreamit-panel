"use client";

import { useState, type FormEvent } from "react";

/**
 * Search the episodes' transcripts.
 *
 * A listener remembers a phrase, not a date — "the one where they talked about
 * the festival" — so the archive is only navigable if its transcripts are
 * searchable. The matching happens on the server (src/lib/transcript-search.ts)
 * against text the page already publishes; this component is the box and the
 * result list, and every hit links to the episode's own anchor on this page.
 */
type Hit = {
  id: string;
  title: string;
  excerpt: string;
  score: number;
  occurrences: number;
};

export function TranscriptSearch({ stationId, slug }: { stationId: string; slug: string }) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const wanted = query.trim();
    // Two characters is the server's own floor: below it a search would match
    // every episode, so the box says "nothing" without asking the panel.
    if (wanted.length < 2) {
      setHits([]);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch(
        `/api/stations/${stationId}/transcripts?q=${encodeURIComponent(wanted)}`,
        { cache: "no-store" }
      );
      const data = (await res.json()) as { hits?: Hit[]; error?: string };
      if (!res.ok) throw new Error(data.error || "Search failed.");
      setHits(Array.isArray(data.hits) ? data.hits : []);
    } catch (err) {
      setError((err as Error).message);
      setHits(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card p-6">
      <h2 className="font-bold">Search the transcripts</h2>
      <p className="mt-1 text-sm text-muted">
        Every word of every finished transcript is searched — the show, not just its title.
      </p>
      <form className="mt-4 flex flex-wrap gap-2" onSubmit={submit}>
        <input
          className="input flex-1"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="a guest, a town, a record…"
          aria-label="Search transcripts"
        />
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? "Searching…" : "Search"}
        </button>
      </form>
      {error ? <p className="mt-3 text-sm text-[#ff8a80]">{error}</p> : null}
      {hits !== null && hits.length === 0 ? (
        <p className="mt-3 text-sm text-muted">Nothing matched in these transcripts.</p>
      ) : null}
      {hits && hits.length > 0 ? (
        <ul className="mt-4 space-y-3">
          {hits.map((hit) => (
            <li key={hit.id} className="rounded-lg border border-edge bg-raised p-3">
              <a
                className="text-sm font-medium underline hover:text-ember"
                href={`/s/${slug}/episodes#${hit.id}`}
              >
                {hit.title}
              </a>
              <p className="mt-1 text-sm text-muted">{hit.excerpt}</p>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
