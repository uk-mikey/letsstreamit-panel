/**
 * Instant search (feature 5) — Meilisearch.
 *
 * The station directory and the media library currently filter with SQL `LIKE`,
 * which is fine for a handful of rows and wrong for a 40k-file library: no
 * ranking, no typo tolerance, no prefix matching. Meilisearch indexes both and
 * answers in single-digit milliseconds.
 *
 * The panel never depends on it: callers use `searchConfigured()` and fall back
 * to their own SQL path. `reindex()` is idempotent, so the scheduler can call it
 * after library changes.
 */
import { eq } from "drizzle-orm";
import { db } from "./db";
import { mediaFiles, stations } from "./schema";
import { integrationValue } from "./integration-env";

type Hit<T> = T & { _rankingScore?: number };

function host(): string {
  return integrationValue("MEILI_HOST").replace(/\/+$/, "");
}

function apiKey(): string {
  return integrationValue("MEILI_API_KEY");
}

/** The one sentence every unconfigured path in this module answers with. */
const NOT_CONFIGURED = "Meilisearch is not configured — add its URL in Admin → Integrations.";

export function searchConfigured(): boolean {
  return host() !== "";
}

const INDEXES = { stations: "stations", media: "media" } as const;

async function call<T>(
  path: string,
  init: { method?: string; body?: unknown } = {}
): Promise<{ ok: boolean; data?: T; error?: string }> {
  if (!searchConfigured()) return { ok: false, error: NOT_CONFIGURED };
  const key = apiKey();
  try {
    const res = await fetch(`${host()}${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    const text = await res.text();
    const data = text ? (JSON.parse(text) as T) : (undefined as T);
    if (!res.ok) {
      const message = (data as { message?: string } | undefined)?.message;
      return { ok: false, error: message || `Meilisearch error (HTTP ${res.status})` };
    }
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: `Meilisearch request failed: ${(err as Error).message}` };
  }
}

/** Create both indexes with the settings the panel needs (idempotent). */
export async function ensureIndexes(): Promise<{ ok: boolean; error?: string }> {
  if (!searchConfigured()) return { ok: false, error: NOT_CONFIGURED };
  for (const index of [INDEXES.stations, INDEXES.media]) {
    await call(`/indexes/${index}`, { method: "POST", body: { primaryKey: "id" } });
    // 404 on an upsert of a non-existent index is expected on first run only.
    await call(`/indexes/${index}/settings`, {
      method: "PATCH",
      body:
        index === INDEXES.stations
          ? {
              searchableAttributes: ["name", "genre", "tagline", "engine"],
              filterableAttributes: ["onAir", "kind", "genre"],
              sortableAttributes: ["name", "listeners"],
            }
          : {
              searchableAttributes: ["title", "artist", "fileName"],
              filterableAttributes: ["stationId"],
              sortableAttributes: ["title", "createdAt"],
            },
    });
  }
  return { ok: true };
}

/** Health probe used by the admin console. */
export async function searchHealth(): Promise<{ ok: boolean; error?: string; version?: string }> {
  const res = await call<{ status?: string; version?: string }>("/health");
  return { ok: res.ok, error: res.error, version: res.data?.version };
}

export async function indexDocuments(
  index: keyof typeof INDEXES,
  documents: Record<string, unknown>[]
): Promise<{ ok: boolean; indexed: number; error?: string }> {
  if (documents.length === 0) return { ok: true, indexed: 0 };
  const res = await call(`/indexes/${INDEXES[index]}`, { method: "POST", body: documents });
  return { ok: res.ok, indexed: res.ok ? documents.length : 0, error: res.error };
}

export async function removeDocument(index: keyof typeof INDEXES, id: string): Promise<{ ok: boolean; error?: string }> {
  const res = await call(`/indexes/${INDEXES[index]}/documents/${encodeURIComponent(id)}`, { method: "DELETE" });
  return { ok: res.ok, error: res.error };
}

/**
 * Rebuild both indexes from the database. Run by the scheduler after library or
 * station changes, and by the "Reindex now" button.
 */
export async function reindex(): Promise<{
  ok: boolean;
  stations: number;
  media: number;
  error?: string;
}> {
  if (!searchConfigured()) {
    return { ok: false, stations: 0, media: 0, error: NOT_CONFIGURED };
  }
  const setup = await ensureIndexes();
  if (!setup.ok) return { ok: false, stations: 0, media: 0, error: setup.error };

  const stationRows = await db().select().from(stations);
  const stationDocs = stationRows.map((s) => ({
    id: s.id,
    name: s.name,
    slug: s.slug ?? "",
    genre: s.genre,
    tagline: s.tagline,
    engine: s.engine,
    kind: s.kind,
    onAir: s.status === "running",
    url: `/s/${s.slug || s.id}`,
  }));
  const stationsResult = await indexDocuments("stations", stationDocs);

  const mediaRows = await db().select().from(mediaFiles);
  const mediaDocs = mediaRows.map((m) => ({
    id: m.id,
    stationId: m.stationId,
    title: m.title ?? "",
    artist: m.artist ?? "",
    fileName: m.path.split("/").pop() ?? "",
    createdAt: m.createdAt?.toISOString?.() ?? null,
  }));
  const mediaResult = await indexDocuments("media", mediaDocs);

  return {
    ok: stationsResult.ok && mediaResult.ok,
    stations: stationsResult.indexed,
    media: mediaResult.indexed,
    error: stationsResult.error || mediaResult.error,
  };
}

/** Search the station directory. Returns null when search is not configured. */
export async function searchStations(
  query: string,
  limit = 30
): Promise<{ id: string }[] | null> {
  if (!searchConfigured()) return null;
  const res = await call<{ hits?: Hit<{ id: string }>[] }>(`/indexes/${INDEXES.stations}/search`, {
    method: "POST",
    body: { q: query, limit },
  });
  if (!res.ok) return null;
  return (res.data?.hits ?? []).map((h) => ({ id: h.id }));
}

/** Search the media library of one station. Returns null when unconfigured. */
export async function searchMedia(
  stationId: string,
  query: string,
  limit = 40
): Promise<{ id: string; title: string; artist: string }[] | null> {
  if (!searchConfigured()) return null;
  const res = await call<{ hits?: Hit<{ id: string; title: string; artist: string }>[] }>(
    `/indexes/${INDEXES.media}/search`,
    { method: "POST", body: { q: query, limit, filter: [`stationId = "${stationId}"`] } }
  );
  if (!res.ok) return null;
  return (res.data?.hits ?? []).map((h) => ({ id: h.id, title: h.title, artist: h.artist }));
}

/** Reindex a single station's media after an upload or delete. */
export async function syncStationMedia(stationId: string): Promise<{ ok: boolean; error?: string }> {
  if (!searchConfigured()) return { ok: false, error: NOT_CONFIGURED };
  const rows = await db().select().from(mediaFiles).where(eq(mediaFiles.stationId, stationId));
  return indexDocuments(
    "media",
    rows.map((m) => ({
      id: m.id,
      stationId: m.stationId,
      title: m.title ?? "",
      artist: m.artist ?? "",
      fileName: m.path.split("/").pop() ?? "",
      createdAt: m.createdAt?.toISOString?.() ?? null,
    }))
  );
}
