/**
 * Artist enrichment (feature 12) — Exa.
 *
 * Last.fm answers "who is this and what do they sound like"; it does not answer
 * "what has this artist done lately". Exa searches the live web and returns
 * citation-backed snippets, which fill that gap on the now-playing card: current
 * news, an upcoming tour, a fresh biography line.
 *
 * Results are cached in `integration_cache` for a day — an artist's news does not
 * change between two songs.
 */
import { eq } from "drizzle-orm";
import { db } from "./db";
import { integrationCache } from "./schema";
import { integrationValue } from "./integration-env";

export type ArtistFact = {
  title: string;
  url: string;
  snippet: string;
  publishedDate: string | null;
};

export type ArtistFacts = {
  artist: string;
  /** One-paragraph digest assembled from the top results. */
  digest: string;
  facts: ArtistFact[];
  fetchedAt: string;
};

function apiKey(): string {
  return integrationValue("EXA_API_KEY");
}

export function enrichmentConfigured(): boolean {
  return apiKey() !== "";
}

function cacheKey(artist: string): string {
  return `artist:${artist.trim().toLowerCase()}`;
}

/**
 * Ask Exa for recent, citable material about an artist. Pure HTTP so it can be
 * tested against a mock; `artistFacts()` adds the cache on top.
 */
export async function fetchArtistFacts(artist: string): Promise<{
  ok: boolean;
  facts?: ArtistFacts;
  error?: string;
}> {
  const name = artist.trim();
  if (name === "") return { ok: false, error: "No artist name." };
  if (!enrichmentConfigured()) {
    return {
      ok: false,
      error: "Artist enrichment is not configured — add the Exa API key in Admin → Integrations.",
    };
  }

  try {
    const res = await fetch("https://api.exa.ai/search", {
      method: "POST",
      headers: {
        "x-api-key": apiKey(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query: `${name} musician — latest news, upcoming tour dates and a short current biography`,
        type: "auto",
        numResults: 5,
        contents: { text: { maxCharacters: 600 } },
      }),
      signal: AbortSignal.timeout(12_000),
      cache: "no-store",
    });
    const body = (await res.json().catch(() => ({}))) as {
      results?: { title?: string; url?: string; text?: string; publishedDate?: string }[];
      error?: string;
      message?: string;
    };
    if (!res.ok) {
      return { ok: false, error: body.error || body.message || `Exa error (HTTP ${res.status})` };
    }
    const facts: ArtistFact[] = (body.results ?? []).map((r) => ({
      title: r.title || r.url || name,
      url: r.url || "",
      snippet: (r.text || "").replace(/\s+/g, " ").trim().slice(0, 320),
      publishedDate: r.publishedDate ?? null,
    }));
    const digest = facts
      .slice(0, 2)
      .map((f) => f.snippet)
      .filter(Boolean)
      .join(" ")
      .slice(0, 400);
    return {
      ok: true,
      facts: { artist: name, digest, facts, fetchedAt: new Date().toISOString() },
    };
  } catch (err) {
    return { ok: false, error: `Exa request failed: ${(err as Error).message}` };
  }
}

/** Cached artist facts (24h by default). Returns null when unavailable. */
export async function artistFacts(artist: string, ttlHours = 24): Promise<ArtistFacts | null> {
  const name = artist.trim();
  if (name === "" || !enrichmentConfigured()) return null;
  const key = cacheKey(name);

  const cached = await db().select().from(integrationCache).where(eq(integrationCache.key, key)).limit(1);
  const row = cached[0];
  if (row) {
    const ageMs = Date.now() - new Date(row.fetchedAt).getTime();
    if (ageMs < ttlHours * 3_600_000) return row.payload as ArtistFacts;
  }

  const fresh = await fetchArtistFacts(name);
  if (!fresh.ok || !fresh.facts) return (row?.payload as ArtistFacts) ?? null;

  await db()
    .insert(integrationCache)
    .values({ key, payload: fresh.facts })
    .onConflictDoUpdate({
      target: integrationCache.key,
      set: { payload: fresh.facts, fetchedAt: new Date() },
    });
  return fresh.facts;
}

/** Drop one cached entry (the "refresh" action on the admin card). */
export async function forgetArtist(artist: string): Promise<void> {
  await db().delete(integrationCache).where(eq(integrationCache.key, cacheKey(artist)));
}
