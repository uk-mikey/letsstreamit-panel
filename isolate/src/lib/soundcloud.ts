/**
 * SoundCloud (feature 14).
 *
 * Three separate capabilities, deliberately not conflated:
 *
 *  1. **Embeds** (`soundcloudOembed`, and the widget builder in
 *     ./music-platforms) — no key at all. This is how a station's SoundCloud
 *     appears on its public page, and the only route SoundCloud's terms allow
 *     for playing its audio somewhere else.
 *  2. **Lookups** (`resolveSoundCloud`, `soundcloudTracks`) — need the app's
 *     `SOUNDCLOUD_CLIENT_ID`, and are what the dashboard uses to show the
 *     account behind a pasted link.
 *  3. **Publishing** (`publishTrackToSoundCloud`) — uploads a station's *own*
 *     finished recording to its account, using that station's access token.
 *
 * It never fetches a third-party track's audio for the AutoDJ: that is exactly
 * what SoundCloud's API terms prohibit, and the API exposes no such URL.
 */
import fs from "node:fs";
import path from "node:path";
import { normalizeMusicUrl } from "./music-platforms";
import { integrationValue } from "./integration-env";

const API = "https://api.soundcloud.com";

export function soundcloudClientId(): string {
  return integrationValue("SOUNDCLOUD_CLIENT_ID");
}

/** True when app-level lookups are possible (embedding needs nothing). */
export function soundcloudConfigured(): boolean {
  return soundcloudClientId() !== "";
}

export type SoundCloudAccount = {
  id: string;
  username: string;
  permalinkUrl: string;
  followers: number;
  trackCount: number;
};

export type SoundCloudRef = {
  kind: "user" | "track" | "playlist";
  account: SoundCloudAccount | null;
  /** Track/playlist title, null for a user. */
  title: string | null;
  permalinkUrl: string;
};

export type SoundCloudTrack = {
  title: string;
  permalinkUrl: string;
  durationMs: number;
  artworkUrl: string | null;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function accountFrom(raw: unknown): SoundCloudAccount | null {
  const o = asRecord(raw);
  const id = o.id === undefined || o.id === null ? "" : String(o.id);
  const username = str(o.username) || str(o.permalink);
  if (!id || !username) return null;
  return {
    id,
    username,
    permalinkUrl: str(o.permalink_url),
    followers: num(o.followers_count),
    trackCount: num(o.track_count),
  };
}

/**
 * Resolve a pasted SoundCloud page URL into a user, track or playlist.
 * `GET /resolve` is the documented endpoint for exactly this.
 */
export async function resolveSoundCloud(
  rawUrl: string
): Promise<{ ok: boolean; ref?: SoundCloudRef; error?: string }> {
  const url = normalizeMusicUrl("soundcloud", rawUrl);
  if (!url) return { ok: false, error: "Not a SoundCloud address." };
  if (!soundcloudConfigured()) {
    return {
      ok: false,
      error: "SoundCloud lookups are not configured — add the app's client id in Admin → Integrations.",
    };
  }

  const endpoint = new URL(`${API}/resolve`);
  endpoint.searchParams.set("url", url);
  endpoint.searchParams.set("client_id", soundcloudClientId());

  try {
    const res = await fetch(endpoint.toString(), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const o = asRecord(body);
      return {
        ok: false,
        error: str(o.message) || str(o.error) || `SoundCloud error (HTTP ${res.status})`,
      };
    }
    const o = asRecord(body);
    const kindRaw = str(o.kind);
    const kind: SoundCloudRef["kind"] =
      kindRaw === "track" ? "track" : kindRaw === "playlist" || kindRaw === "playlist-album" ? "playlist" : "user";
    const account = kind === "user" ? accountFrom(o) : accountFrom(o.user);
    return {
      ok: true,
      ref: {
        kind,
        account,
        title: kind === "user" ? null : str(o.title) || null,
        permalinkUrl: str(o.permalink_url) || url,
      },
    };
  } catch (err) {
    return { ok: false, error: `SoundCloud request failed: ${(err as Error).message}` };
  }
}

/** The account's newest public tracks — what the dashboard card lists. */
export async function soundcloudTracks(
  userId: string,
  limit = 5
): Promise<{ ok: boolean; tracks: SoundCloudTrack[]; error?: string }> {
  if (!soundcloudConfigured()) {
    return {
      ok: false,
      tracks: [],
      error: "SoundCloud lookups are not configured — add the app's client id in Admin → Integrations.",
    };
  }
  const id = userId.trim();
  if (!id) return { ok: false, tracks: [], error: "No SoundCloud user id." };

  const endpoint = new URL(`${API}/users/${encodeURIComponent(id)}/tracks`);
  endpoint.searchParams.set("client_id", soundcloudClientId());
  endpoint.searchParams.set("limit", String(Math.min(Math.max(limit, 1), 50)));
  endpoint.searchParams.set("linked_partitioning", "1");

  try {
    const res = await fetch(endpoint.toString(), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const o = asRecord(body);
      return {
        ok: false,
        tracks: [],
        error: str(o.message) || str(o.error) || `SoundCloud error (HTTP ${res.status})`,
      };
    }
    // v2 answers with { collection: [...] }; older shapes return a bare array.
    const list = Array.isArray(body) ? body : (asRecord(body).collection as unknown[] | undefined) ?? [];
    const tracks: SoundCloudTrack[] = list.map((item) => {
      const o = asRecord(item);
      return {
        title: str(o.title) || "Untitled",
        permalinkUrl: str(o.permalink_url),
        durationMs: num(o.duration),
        artworkUrl: str(o.artwork_url) || null,
      };
    });
    return { ok: true, tracks };
  } catch (err) {
    return { ok: false, tracks: [], error: `SoundCloud request failed: ${(err as Error).message}` };
  }
}

/**
 * oEmbed — public, no key. Useful for the dashboard preview and for anyone who
 * only wants the canonical title/author of a link.
 */
export async function soundcloudOembed(
  rawUrl: string
): Promise<{ ok: boolean; title?: string; author?: string; thumbnailUrl?: string; error?: string }> {
  const url = normalizeMusicUrl("soundcloud", rawUrl);
  if (!url) return { ok: false, error: "Not a SoundCloud address." };

  const endpoint = new URL("https://soundcloud.com/oembed");
  endpoint.searchParams.set("format", "json");
  endpoint.searchParams.set("url", url);
  endpoint.searchParams.set("maxheight", "166");

  try {
    const res = await fetch(endpoint.toString(), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: `SoundCloud oEmbed error (HTTP ${res.status})` };
    const o = asRecord(body);
    return {
      ok: true,
      title: str(o.title) || undefined,
      author: str(o.author_name) || undefined,
      thumbnailUrl: str(o.thumbnail_url) || undefined,
    };
  } catch (err) {
    return { ok: false, error: `SoundCloud oEmbed failed: ${(err as Error).message}` };
  }
}

/**
 * Upload one of the station's own recordings to its SoundCloud account.
 *
 * Needs that station's OAuth access token (stored per station), because uploads
 * are always on behalf of a user — an app client id is not enough.
 */
export async function publishTrackToSoundCloud(input: {
  token: string;
  filePath: string;
  title: string;
  description?: string;
  genre?: string;
  permalink?: string;
}): Promise<{ ok: boolean; permalinkUrl?: string; error?: string }> {
  const token = (input.token || "").trim();
  if (!token) return { ok: false, error: "This station has no SoundCloud access token." };
  if (!fs.existsSync(input.filePath)) return { ok: false, error: "Recording file not found." };

  const form = new FormData();
  form.set("track[title]", input.title.slice(0, 200) || "Untitled");
  if (input.description) form.set("track[description]", input.description.slice(0, 2000));
  if (input.genre) form.set("track[genre]", input.genre.slice(0, 100));
  if (input.permalink) form.set("track[permalink]", input.permalink);
  form.set("track[sharing]", "public");
  const blob = await fs.openAsBlob(input.filePath);
  form.set("track[asset_data]", blob, path.basename(input.filePath));

  try {
    const res = await fetch(`${API}/tracks`, {
      method: "POST",
      headers: { Authorization: `OAuth ${token}`, Accept: "application/json" },
      body: form,
      signal: AbortSignal.timeout(120_000),
      cache: "no-store",
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const o = asRecord(body);
      return {
        ok: false,
        error: str(o.message) || str(o.error) || `SoundCloud upload failed (HTTP ${res.status})`,
      };
    }
    return { ok: true, permalinkUrl: str(asRecord(body).permalink_url) || undefined };
  } catch (err) {
    return { ok: false, error: `SoundCloud upload failed: ${(err as Error).message}` };
  }
}
