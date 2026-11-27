/**
 * Mixcloud (feature 15).
 *
 * Mixcloud has no public streaming URL for third-party players either — its
 * supported way to appear on someone else's page is the embed widget (built in
 * ./music-platforms, no key required). On top of that this module adds:
 *
 *  - **account lookup** (`mixcloudUser`, `mixcloudCloudcasts`) — the public API
 *    answers without credentials for public profiles, and uses the app token
 *    when one is configured;
 *  - **uploading** (`publishCloudcast`) — publishes a station's own finished
 *    mix or show to its Mixcloud account with that station's OAuth token.
 *
 * As with SoundCloud, it never pulls other people's Mixcloud audio into the
 * AutoDJ: the terms do not allow it and no stream URL is provided.
 */
import fs from "node:fs";
import path from "node:path";
import { normalizeMusicUrl } from "./music-platforms";
import { integrationValue } from "./integration-env";

const API = "https://api.mixcloud.com";

export function mixcloudAppToken(): string {
  return integrationValue("MIXCLOUD_ACCESS_TOKEN");
}

export function mixcloudClientId(): string {
  return integrationValue("MIXCLOUD_CLIENT_ID");
}

/** Lookups need *something*; the embed widget needs nothing. */
export function mixcloudConfigured(): boolean {
  return mixcloudAppToken() !== "" || mixcloudClientId() !== "";
}

export type MixcloudUser = {
  username: string;
  name: string;
  url: string;
  followers: number;
  cloudcastCount: number;
  pictureUrl: string | null;
};

export type MixcloudCloudcast = {
  name: string;
  url: string;
  createdAt: string | null;
  playCount: number;
  lengthSecs: number | null;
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

/**
 * The account name is the first path segment of a Mixcloud URL
 * (`mixcloud.com/<user>/<show>/`). Reserved paths are not accounts.
 */
const RESERVED = new Set(["widget", "upload", "settings", "discover", "categories", "search", "login"]);

export function mixcloudUsername(raw: unknown): string | null {
  const url = normalizeMusicUrl("mixcloud", raw);
  if (!url) return null;
  const segment = new URL(url).pathname.split("/").filter(Boolean)[0] ?? "";
  if (!segment || RESERVED.has(segment.toLowerCase())) return null;
  return segment;
}

/** Auth header for API calls that accept (or require) the app token. */
function authHeaders(): Record<string, string> {
  const token = mixcloudAppToken();
  return {
    Accept: "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

/** Public profile details for an account name or Mixcloud URL. */
export async function mixcloudUser(
  account: string
): Promise<{ ok: boolean; user?: MixcloudUser; error?: string }> {
  const username = mixcloudUsername(account) ?? account.trim().replace(/^@+/, "");
  if (!username) return { ok: false, error: "No Mixcloud account name." };

  const endpoint = new URL(`${API}/${encodeURIComponent(username)}/`);
  endpoint.searchParams.set("format", "json");

  try {
    const res = await fetch(endpoint.toString(), {
      headers: authHeaders(),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const o = asRecord(body);
      return {
        ok: false,
        error: str(o.error) || str(o.message) || `Mixcloud error (HTTP ${res.status})`,
      };
    }
    const o = asRecord(body);
    const pictures = asRecord(o.pictures);
    return {
      ok: true,
      user: {
        username: str(o.username) || username,
        name: str(o.name) || username,
        url: str(o.url) || `https://www.mixcloud.com/${username}/`,
        followers: num(o.follower_count),
        cloudcastCount: num(o.cloudcast_count),
        pictureUrl: str(pictures.large) || str(pictures.thumbnail) || null,
      },
    };
  } catch (err) {
    return { ok: false, error: `Mixcloud request failed: ${(err as Error).message}` };
  }
}

/** The account's newest cloudcasts — what the dashboard card lists. */
export async function mixcloudCloudcasts(
  account: string,
  limit = 5
): Promise<{ ok: boolean; cloudcasts: MixcloudCloudcast[]; error?: string }> {
  const username = mixcloudUsername(account) ?? account.trim().replace(/^@+/, "");
  if (!username) return { ok: false, cloudcasts: [], error: "No Mixcloud account name." };

  const endpoint = new URL(`${API}/${encodeURIComponent(username)}/cloudcasts/`);
  endpoint.searchParams.set("format", "json");
  endpoint.searchParams.set("limit", String(Math.min(Math.max(limit, 1), 50)));

  try {
    const res = await fetch(endpoint.toString(), {
      headers: authHeaders(),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const o = asRecord(body);
      return {
        ok: false,
        cloudcasts: [],
        error: str(o.error) || str(o.message) || `Mixcloud error (HTTP ${res.status})`,
      };
    }
    const list = (asRecord(body).data as unknown[] | undefined) ?? [];
    const cloudcasts: MixcloudCloudcast[] = list.map((item) => {
      const o = asRecord(item);
      const length = o.audio_length;
      return {
        name: str(o.name) || "Untitled",
        url: str(o.url),
        createdAt: str(o.created_time) || null,
        playCount: num(o.play_count),
        lengthSecs: typeof length === "number" ? length : null,
      };
    });
    return { ok: true, cloudcasts };
  } catch (err) {
    return { ok: false, cloudcasts: [], error: `Mixcloud request failed: ${(err as Error).message}` };
  }
}

/**
 * oEmbed — public, no key. Gives the canonical title/author for a link.
 */
export async function mixcloudOembed(
  rawUrl: string
): Promise<{ ok: boolean; title?: string; author?: string; thumbnailUrl?: string; error?: string }> {
  const url = normalizeMusicUrl("mixcloud", rawUrl);
  if (!url) return { ok: false, error: "Not a Mixcloud address." };

  const endpoint = new URL("https://www.mixcloud.com/oembed/");
  endpoint.searchParams.set("format", "json");
  endpoint.searchParams.set("url", url);

  try {
    const res = await fetch(endpoint.toString(), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: `Mixcloud oEmbed error (HTTP ${res.status})` };
    const o = asRecord(body);
    return {
      ok: true,
      title: str(o.title) || undefined,
      author: str(o.author_name) || undefined,
      thumbnailUrl: str(o.thumbnail_url) || undefined,
    };
  } catch (err) {
    return { ok: false, error: `Mixcloud oEmbed failed: ${(err as Error).message}` };
  }
}

/**
 * Publish one of the station's own recordings as a cloudcast.
 *
 * Mixcloud's upload endpoint takes an OAuth access token (per station) and the
 * MP3 as `mp3`. Uploads only succeed for apps Mixcloud has enabled for them, so
 * a rejection is surfaced verbatim rather than retried silently.
 */
export async function publishCloudcast(input: {
  token: string;
  filePath: string;
  name: string;
  description?: string;
  tags?: string[];
}): Promise<{ ok: boolean; url?: string; error?: string }> {
  const token = (input.token || "").trim();
  if (!token) return { ok: false, error: "This station has no Mixcloud access token." };
  if (!fs.existsSync(input.filePath)) return { ok: false, error: "Recording file not found." };

  const form = new FormData();
  form.set("name", input.name.slice(0, 200) || "Untitled");
  if (input.description) form.set("description", input.description.slice(0, 4000));
  for (const [i, tag] of (input.tags ?? []).slice(0, 5).entries()) {
    form.set(`tags-${i}-tag`, tag);
  }
  const blob = await fs.openAsBlob(input.filePath);
  form.set("mp3", blob, path.basename(input.filePath));

  try {
    const endpoint = new URL(`${API}/upload/`);
    endpoint.searchParams.set("access_token", token);
    const res = await fetch(endpoint.toString(), {
      method: "POST",
      headers: { Accept: "application/json" },
      body: form,
      signal: AbortSignal.timeout(180_000),
      cache: "no-store",
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const o = asRecord(body);
      return {
        ok: false,
        error: str(o.error) || str(o.message) || `Mixcloud upload failed (HTTP ${res.status})`,
      };
    }
    return { ok: true, url: str(asRecord(body).url) || undefined };
  } catch (err) {
    return { ok: false, error: `Mixcloud upload failed: ${(err as Error).message}` };
  }
}
