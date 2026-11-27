/**
 * SoundCloud & Mixcloud per station (features 14 & 15).
 *
 * Both platforms are the same shape of integration for a radio panel, so they
 * live in one module:
 *
 *  - a **link** per station (profile, playlist or a single show) which the
 *    public landing page renders as that platform's own official embed widget.
 *    This needs no API key at all, and it is the only way these services permit
 *    their audio to appear on someone else's page;
 *  - an optional **access token** per station, used to publish that station's
 *    own finished recordings to its account (src/lib/soundcloud.ts,
 *    src/lib/mixcloud.ts).
 *
 * What this deliberately does **not** do is pull third-party SoundCloud or
 * Mixcloud audio into the AutoDJ. Their terms forbid it and neither API exposes
 * a stream URL for that purpose — the embed is the supported path.
 */
import { eq } from "drizzle-orm";
import { db } from "./db";
import { stations } from "./schema";

export type MusicPlatform = "soundcloud" | "mixcloud";

export type MusicPlatformDef = {
  platform: MusicPlatform;
  label: string;
  /** Field placeholder in the station editor. */
  placeholder: string;
  /** Prefix used when the owner types a bare account name. */
  host: string;
  /** Hostnames that belong to this platform (base domains). */
  domains: string[];
  /** Where the owner creates the app / finds the account. */
  docsUrl: string;
  /** Env keys for the optional publish token. */
  tokenKey: string;
};

export const MUSIC_PLATFORMS: MusicPlatformDef[] = [
  {
    platform: "soundcloud",
    label: "SoundCloud",
    placeholder: "soundcloud.com/yourstation",
    host: "https://soundcloud.com/",
    domains: ["soundcloud.com", "snd.sc"],
    docsUrl: "https://developers.soundcloud.com/docs/api/guide",
    tokenKey: "SOUNDCLOUD_ACCESS_TOKEN",
  },
  {
    platform: "mixcloud",
    label: "Mixcloud",
    placeholder: "mixcloud.com/yourstation",
    host: "https://www.mixcloud.com/",
    domains: ["mixcloud.com"],
    docsUrl: "https://www.mixcloud.com/developers/",
    tokenKey: "MIXCLOUD_ACCESS_TOKEN",
  },
];

export const MUSIC_PLATFORM_KEYS: MusicPlatform[] = MUSIC_PLATFORMS.map((p) => p.platform);

const MAX_URL_LENGTH = 300;

export function musicPlatformDef(platform: MusicPlatform): MusicPlatformDef {
  return MUSIC_PLATFORMS.find((p) => p.platform === platform) ?? MUSIC_PLATFORMS[0];
}

/** True when the hostname belongs to the given platform. */
export function isPlatformHost(platform: MusicPlatform, hostname: string): boolean {
  const host = hostname.toLowerCase();
  return musicPlatformDef(platform).domains.some((d) => host === d || host.endsWith(`.${d}`));
}

/**
 * Turn what the station owner typed into a safe absolute https URL on the right
 * platform, or null. Strict on purpose: the result is rendered as a widget
 * `src`/`feed`, so anything that is not http(s) on SoundCloud/Mixcloud is dropped
 * rather than passed to a third-party embed.
 */
export function normalizeMusicUrl(platform: MusicPlatform, raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (!value || value.length > MAX_URL_LENGTH) return null;

  // Whitespace/control characters are how "java\nscript:" style bypasses slip
  // past naive scheme checks, so strip them before inspecting.
  value = value.replace(/[\s\u0000-\u001f]/g, "");
  if (!value) return null;
  // Protocol-relative URLs inherit the page scheme — reject rather than guess.
  if (value.startsWith("//")) return null;

  const def = musicPlatformDef(platform);
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value);

  let candidate: string;
  if (hasScheme) {
    candidate = value;
  } else if (value.includes("/") || value.includes(".")) {
    candidate = `https://${value.replace(/^@+/, "")}`;
  } else {
    // A bare token is the account name.
    const handle = value.replace(/^@+/, "");
    if (!/^[A-Za-z0-9._-]+$/.test(handle)) return null;
    candidate = def.host + handle;
  }

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!isPlatformHost(platform, url.hostname)) return null;
  // Block embedded credentials — a common phishing trick in link previews.
  if (url.username || url.password) return null;
  // A bare domain with no path is not an account.
  if (url.pathname.replace(/\/+$/, "") === "") return null;

  url.protocol = "https:";
  return url.toString();
}

export type MusicPlatformLink = {
  platform: MusicPlatform;
  label: string;
  href: string;
  /** Ready-to-render official widget URL. */
  embedUrl: string;
  /** Widget height in px. */
  embedHeight: number;
};

/** Station columns this module reads. */
export type MusicPlatformSource = {
  soundcloudUrl?: string | null;
  mixcloudUrl?: string | null;
  soundcloudToken?: string | null;
  mixcloudToken?: string | null;
};

const URL_FIELD: Record<MusicPlatform, keyof MusicPlatformSource> = {
  soundcloud: "soundcloudUrl",
  mixcloud: "mixcloudUrl",
};

/**
 * The official embed widget for a profile, playlist or single show.
 *
 * SoundCloud's player takes the page URL and renders whatever it resolves to;
 * Mixcloud's iframe widget takes the same URL as `feed`. Neither needs an API
 * key, which is what lets this feature work on a fresh, key-free install.
 */
export function embedUrlFor(platform: MusicPlatform, href: string): string {
  const encoded = encodeURIComponent(href);
  if (platform === "soundcloud") {
    return (
      "https://w.soundcloud.com/player/?" +
      `url=${encoded}&color=%23ff5500&auto_play=false&hide_related=true` +
      "&show_comments=false&show_user=true&show_reposts=false&show_teaser=false&visual=false"
    );
  }
  return `https://www.mixcloud.com/widget/iframe/?hide_cover=1&light=0&feed=${encoded}`;
}

/** Sets need more room than a single track; Mixcloud's widget is compact. */
export function embedHeightFor(platform: MusicPlatform, href: string): number {
  if (platform === "soundcloud") return /\/sets\//.test(href) ? 400 : 166;
  return 180;
}

/** The station's valid platform links, in display order. Invalid ones skipped. */
export function musicPlatformLinksFor(st: MusicPlatformSource): MusicPlatformLink[] {
  const out: MusicPlatformLink[] = [];
  for (const platform of MUSIC_PLATFORM_KEYS) {
    const href = normalizeMusicUrl(platform, st[URL_FIELD[platform]]);
    if (!href) continue;
    out.push({
      platform,
      label: musicPlatformDef(platform).label,
      href,
      embedUrl: embedUrlFor(platform, href),
      embedHeight: embedHeightFor(platform, href),
    });
  }
  return out;
}

/**
 * What the dashboard shows for one station: the saved link and whether a
 * publish token exists. The token value itself is never returned.
 */
export function musicPlatformConfig(st: MusicPlatformSource): {
  platform: MusicPlatform;
  label: string;
  url: string | null;
  hasToken: boolean;
}[] {
  return MUSIC_PLATFORMS.map((def) => ({
    platform: def.platform,
    label: def.label,
    url: (st[URL_FIELD[def.platform]] as string | null) ?? null,
    hasToken: Boolean(
      (def.platform === "soundcloud" ? st.soundcloudToken : st.mixcloudToken)?.trim()
    ),
  }));
}

/**
 * Save a station's platform link and/or publish token.
 *
 * Passing an invalid URL is an error rather than a silent clear, so a typo in
 * the editor never quietly removes a station's player from its public page.
 */
export async function saveMusicPlatform(
  stationId: string,
  input: {
    platform: MusicPlatform;
    url?: string | null;
    token?: string | null;
  }
): Promise<{ ok: true } | { ok: false; error: string }> {
  const def = musicPlatformDef(input.platform);
  const patch: Partial<typeof stations.$inferInsert> = {};

  if (input.url !== undefined) {
    if (input.url === null || input.url.trim() === "") {
      patch[URL_FIELD[def.platform]] = null;
    } else {
      const normalized = normalizeMusicUrl(def.platform, input.url);
      if (!normalized) {
        return { ok: false, error: `${def.label} link must be a ${def.label} web address.` };
      }
      patch[URL_FIELD[def.platform]] = normalized;
    }
  }

  if (input.token !== undefined) {
    const token = (input.token || "").trim();
    if (token.length > 512) return { ok: false, error: "Access token is too long." };
    const field = def.platform === "soundcloud" ? "soundcloudToken" : "mixcloudToken";
    patch[field] = token === "" ? null : token;
  }

  if (Object.keys(patch).length === 0) return { ok: false, error: "Nothing to update." };
  await db().update(stations).set(patch).where(eq(stations.id, stationId));
  return { ok: true };
}

/** Forget a station's link *and* token for one platform. */
export async function clearMusicPlatform(stationId: string, platform: MusicPlatform): Promise<void> {
  const def = musicPlatformDef(platform);
  const tokenField =
    def.platform === "soundcloud"
      ? ({ soundcloudToken: null } as const)
      : ({ mixcloudToken: null } as const);
  await db()
    .update(stations)
    .set({ [URL_FIELD[def.platform]]: null, ...tokenField })
    .where(eq(stations.id, stationId));
}
