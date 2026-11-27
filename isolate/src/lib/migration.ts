/**
 * Migration sources — reading a station out of another broadcasting panel.
 *
 * The five adapters here (AzuraCast, Radio.co, Live365, Centova Cast, Shoutcast
 * 1.9.8) all end in
 * the same place: a *station package*, the same versioned document a panel
 * exports by hand (src/lib/transfer-shared.ts) and the same one
 * `importAsNewStation` already knows how to apply. So a migration is not a
 * second import path with its own rules — it is a foreign API turned into a
 * package, previewed and applied by the code the transfer feature already uses.
 *
 * Two halves, on purpose:
 *   - the **mappers** (`mapAzuraCast`, `mapRadioCo`, …) are pure: plain JSON in,
 *     a `TransferSource` out. They are what scripts/verify-migrate.ts drives with
 *     canned provider payloads, so the field-by-field translation is checked
 *     without a network or an account on somebody else's service;
 *   - the **collectors** fetch the endpoints and hand the JSON to a mapper.
 *
 * What no adapter ever does:
 *   - it never copies a remote secret (Centova's source/admin/DJ passwords,
 *     AzuraCast's streamer passwords, a Radio.co key). The panel allocates its
 *     own port and passwords on import, so the package carries none at all;
 *   - it never trusts a value's type. Every field goes through a text/int/url
 *     helper that drops what it cannot understand, and a row that cannot be
 *     mapped is reported as a warning rather than imported half-formed;
 *   - it never fetches a host it was not asked to. A base URL typed by the user
 *     is passed through the same SSRF guard as every other outbound request
 *     (src/lib/net-guard.ts), immediately before the call.
 */
import { assertPublicHttpUrl } from "./net-guard";
import { validTimezone } from "./programming-shared";
import {
  MAX_PLAYLISTS,
  MAX_RELAYS,
  MAX_ROTATION,
  MAX_SCHEDULE,
  MAX_WEBHOOKS,
  buildBundle,
  suggestSlug,
  type StationSource,
  type TransferBundle,
  type TransferSource,
} from "./transfer-shared";
import {
  MIGRATION_SOURCE_INFO,
  isMigrationProvider,
  type MigrationProvider,
  type MigrationSource,
} from "./migrate-sources";

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

/**
 * AzuraCast serves its REST API under `/api` on the install's own origin. The
 * station record and the schedule are public; mounts, streamers, playlists,
 * remotes and webhooks need an API key, which is why each of those is optional
 * here and only attempted when one was given.
 */
export const AZURACAST_API = {
  stations: (base: string) => `${base}/api/stations`,
  station: (base: string, id: string) => `${base}/api/station/${encodeURIComponent(id)}`,
  mounts: (base: string, id: string) => `${base}/api/station/${encodeURIComponent(id)}/mounts`,
  streamers: (base: string, id: string) => `${base}/api/station/${encodeURIComponent(id)}/streamers`,
  playlists: (base: string, id: string) => `${base}/api/station/${encodeURIComponent(id)}/playlists`,
  remotes: (base: string, id: string) => `${base}/api/station/${encodeURIComponent(id)}/remotes`,
  webhooks: (base: string, id: string) => `${base}/api/station/${encodeURIComponent(id)}/webhooks`,
};

/**
 * Radio.co's documented public API. It is keyed by the station id alone — the
 * station id *is* the credential — and it is the only Radio.co surface that is
 * documented for third parties (their playout API is for the station's own
 * player and has no published endpoint list).
 */
export const RADIO_CO_API = {
  origin: "https://public.radio.co",
  station: (id: string) => `https://public.radio.co/api/v2/${encodeURIComponent(id)}`,
  currentTrack: (id: string) => `https://public.radio.co/api/v2/${encodeURIComponent(id)}/track/current`,
  status: (id: string) => `https://public.radio.co/stations/${encodeURIComponent(id)}/status`,
};

/** Live365's public station metadata endpoint (no key, station id in the path). */
export const LIVE365_API = {
  station: (id: string) => `https://public.api.live365.com/station/${encodeURIComponent(id)}`,
};

/**
 * Centova Cast's JSON API is one script on the control panel: a form POST to
 * `api.php` with `xm` naming the class and method (`server.getaccount`), `f=json`
 * asking for JSON, and every argument as `a[name]`. The server class is
 * account-scoped: the account's username plus its administrator password
 * (`admin|<password>`) authenticate the call.
 */
export const CENTOVA_API = {
  api: (base: string) => `${base}/api.php`,
  password: (password: string) => `admin|${password}`,
};

/**
 * Shoutcast DNAS 1.9.8 (2007) serves two status surfaces on its *listener*
 * port, and none of the `/admin.*` pages are used here: `/7.html` answers
 * without authentication as plain text ordered
 * `current,peak,max,reported,bitrate-flag,song` — HTTP/0.9, so the bare status
 * line lands in the response body — and `/stats?json=1` answers with the
 * servertitle, bitrate and listener figures when the DNAS has no admin
 * password (the default install). `/index.html` needs the password as the URL
 * parameter `?pass=` and is HTML, so it is not read here.
 */
export const SHOUTCAST9_API = {
  seven: (base: string) => `${base}/7.html`,
  stats: (base: string) => `${base}/stats?json=1`,
};

// ---------------------------------------------------------------------------
// Small, total helpers over someone else's JSON
// ---------------------------------------------------------------------------

function asObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** Rows out of a payload that may be an array, `{data: []}`, `{rows: []}` or one object. */
export function objectRows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.map(asObject).filter((row): row is Record<string, unknown> => row !== null);
  const object = asObject(value);
  if (!object) return [];
  for (const key of ["data", "rows", "items", "results"]) {
    const inner = object[key];
    if (Array.isArray(inner)) return objectRows(inner);
    if (inner && typeof inner === "object" && !Array.isArray(inner)) return [inner as Record<string, unknown>];
  }
  return [object];
}

/** Text out of any value: control characters removed, whitespace collapsed, capped. */
export function cleanText(value: unknown, max: number): string {
  if (typeof value === "number" && Number.isFinite(value)) value = String(value);
  if (typeof value !== "string") return "";
  const text = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? text.slice(0, max).trim() : text;
}

/** First non-empty value among `keys`, as capped text. */
export function pickText(row: Record<string, unknown> | null, keys: string[], max: number): string {
  if (!row) return "";
  for (const key of keys) {
    const text = cleanText(row[key], max);
    if (text) return text;
  }
  return "";
}

/** First value among `keys` that reads as an integer inside `min`..`max`. */
export function pickInt(
  row: Record<string, unknown> | null,
  keys: string[],
  min: number,
  max: number
): number | null {
  if (!row) return null;
  for (const key of keys) {
    const raw = row[key];
    const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
    if (Number.isFinite(value) && Number.isInteger(value) && value >= min && value <= max) return value;
  }
  return null;
}

/** A genuine http(s) URL, or empty. Never a `javascript:`/`data:` page. */
export function httpUrl(value: unknown, max = 300): string {
  const text = cleanText(value, max);
  if (!text) return "";
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

/** True for a value that means "yes" in the several ways APIs say it. */
export function truthy(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return ["1", "true", "yes", "on", "enabled", "up"].includes(value.trim().toLowerCase());
  return false;
}

/**
 * A wall-clock time the way the panels write it — `"21:00"`, `"21:00:00"`, or
 * seconds since midnight — in minutes since midnight. Midnight as an *end* is
 * 1440, so a slot that runs to the end of the day is not read as a zero-length
 * show.
 */
export function parseClock(value: unknown, asEnd = false): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value < 0) return null;
    if (value <= 1440 && Number.isInteger(value)) return value === 0 && asEnd ? 1440 : value;
    const minutes = Math.round(value / 60);
    return minutes >= 0 && minutes <= 1440 ? minutes : null;
  }
  const text = cleanText(value, 20);
  if (!text) return null;
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(text);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 24 || minutes > 59) return null;
  if (hours === 24) return minutes === 0 ? 1440 : null;
  const total = hours * 60 + minutes;
  return total === 0 && asEnd ? 1440 : total;
}

const WEEKDAY_NAMES = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/** `"mon"`/`"Monday"` → 0 (Monday) … 6 (Sunday), the panel's own weekday order. */
export function weekdayFromName(value: unknown): number | null {
  const text = cleanText(value, 12).toLowerCase();
  if (!text) return null;
  const index = WEEKDAY_NAMES.findIndex((day) => text.startsWith(day));
  return index >= 0 ? index : null;
}

/** AzuraCast numbers its schedule days 1 = Monday … 7 = Sunday. */
export function weekdayFromIso(value: unknown): number | null {
  const day = typeof value === "number" ? value : Number(cleanText(value, 4));
  if (!Number.isInteger(day) || day < 1 || day > 7) return null;
  return day - 1;
}

/** A public page address this panel can take, from whatever the remote calls a slug. */
export function slugFrom(value: unknown, fallback: string): string | null {
  const text = cleanText(value, 60);
  return suggestSlug(text || fallback, []) || null;
}

/** `host:port` halves of a remote relay URL; null when there is nothing usable. */
export function hostAndPort(value: unknown): { host: string; port: number } | null {
  const text = cleanText(value, 300);
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host || host.length > 200 || /[\s/]/.test(host)) return null;
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

/** The station row a mapper is building, with every field defaulted. */
function stationSource(draft: Partial<StationSource> & { id: string; name: string }): StationSource {
  return {
    engine: "icecast",
    kind: "audio",
    mount: "/stream",
    timezone: "UTC",
    bitrate: 128,
    maxListeners: 100,
    crossfade: 0,
    normalize: false,
    noRepeatMinutes: 0,
    subscriberOnly: false,
    ladder: "",
    recordShows: false,
    autodjEnabled: false,
    tagline: "",
    slug: null,
    accent: "#ff6a1a",
    backgroundPreset: null,
    theme: null,
    genre: "",
    directoryOptIn: false,
    musesEnabled: false,
    musesSkin: "mcclean",
    musesVolume: 80,
    musesAutoplay: false,
    socialFacebook: null,
    socialX: null,
    socialYoutube: null,
    socialInstagram: null,
    socialWebsite: null,
    soundcloudUrl: null,
    mixcloudUrl: null,
    soundcloudToken: null,
    mixcloudToken: null,
    ...draft,
  };
}

/** An empty `TransferSource` shell, so each mapper only writes what it has. */
function emptySource(station: StationSource): TransferSource {
  return {
    station,
    shows: [],
    playlists: [],
    rotation: [],
    webhooks: [],
    relays: [],
    website: null,
    sitePages: [],
    tiers: [],
    crew: [],
  };
}

// ---------------------------------------------------------------------------
// AzuraCast
// ---------------------------------------------------------------------------

export type MappedDraft = {
  ok: true;
  source: TransferSource;
  remoteId: string;
  remoteName: string;
  warnings: string[];
};
export type MapFailure = { ok: false; error: string };

/**
 * `GET /api/station/{id}` (public) plus, when a key was supplied,
 * `/mounts`, `/streamers`, `/playlists`, `/remotes` and `/webhooks`. Mounts may
 * come from either call: the public station record embeds them, and the
 * authenticated mount list adds `max_listeners`.
 *
 * Schedule: each streamer's `schedule` entries become shows, one per weekday.
 * AzuraCast stores a *DJ availability window*, which is as close to a show slot
 * as its API gets, so the show is titled after the DJ and the description says
 * what the window was.
 */
export function mapAzuraCast(input: {
  station: unknown;
  mounts?: unknown;
  streamers?: unknown;
  playlists?: unknown;
  remotes?: unknown;
  webhooks?: unknown;
}): MappedDraft | MapFailure {
  const station = asObject(input.station);
  if (!station) return { ok: false, error: "AzuraCast did not return a station record for that id." };
  const name = pickText(station, ["name"], 60);
  if (!name) return { ok: false, error: "That AzuraCast station has no name this panel can read." };

  const warnings: string[] = [];
  const remoteId = cleanText(station.id ?? "", 32) || "";
  const timezone = validTimezone(station.timezone) ? (station.timezone as string) : "UTC";
  if (!validTimezone(station.timezone) && station.timezone)
    warnings.push(`AzuraCast reported the timezone “${cleanText(station.timezone, 40)}”, which is not a known zone; UTC was used.`);

  const embeddedMounts = objectRows(station.mounts);
  const mountRows = [...objectRows(input.mounts), ...embeddedMounts];
  const defaultMount =
    mountRows.find((row) => truthy(row.is_default)) ?? mountRows.find((row) => cleanText(row.path, 60)) ?? null;
  const mount = cleanText(defaultMount?.path ?? "", 60) || "/stream";
  const bitrate = pickInt(defaultMount, ["bitrate", "autodj_bitrate"], 32, 320) ?? 128;
  const maxListeners = pickInt(defaultMount, ["max_listeners"], 1, 10_000) ?? 100;
  if (maxListeners === 10_000) warnings.push("The AzuraCast mount reports unlimited listeners, which this panel caps at 10000.");
  const hls = truthy(station.hls_enabled);
  if (hls)
    warnings.push("The AzuraCast station has HLS enabled; this panel imports the audio station, not the HLS ladder.");

  const sources: TransferSource = emptySource(
    stationSource({
      id: remoteId || "azuracast",
      name,
      engine: cleanText(station.frontend, 20) === "shoutcast" ? "shoutcast" : "icecast",
      kind: "audio",
      mount,
      timezone,
      bitrate,
      maxListeners,
      autodjEnabled: !!cleanText(station.backend, 20),
      tagline: pickText(station, ["description", "short_name"], 140),
      slug: slugFrom(station.shortcode, name),
      genre: pickText(station, ["genre"], 40),
      directoryOptIn: truthy(station.is_public),
      socialWebsite: httpUrl(station.url) || null,
    })
  );

  // DJ availability windows → show slots.
  const alwaysOn: string[] = [];
  for (const streamer of objectRows(input.streamers)) {
    const dj = pickText(streamer, ["display_name", "streamer_username", "name"], 80);
    if (!dj) continue;
    const schedule = Array.isArray(streamer.schedule) ? streamer.schedule : [];
    if (schedule.length === 0) {
      if (streamer.is_active !== false) alwaysOn.push(dj);
      continue;
    }
    for (const raw of schedule) {
      const window = asObject(raw);
      if (!window) continue;
      const start = parseClock(window.start_time);
      const end = parseClock(window.end_time, true);
      const days = (Array.isArray(window.days) ? window.days : [])
        .map(weekdayFromIso)
        .filter((day): day is number => day !== null);
      if (start === null || end === null || end <= start || days.length === 0) {
        warnings.push(`An AzuraCast availability window for ${dj} (${cleanText(window.start_time, 8)}–${cleanText(window.end_time, 8)}) cannot be a show slot and was skipped.`);
        continue;
      }
      for (const dayOfWeek of days) {
        sources.shows.push({
          title: cleanText(dj, 80),
          description: cleanText(streamer.comments, 500),
          dayOfWeek,
          startMinute: start,
          endMinute: end,
        });
      }
    }
  }
  if (alwaysOn.length > 0)
    warnings.push(
      `${alwaysOn.join(", ")} ${alwaysOn.length === 1 ? "is" : "are"} set to be on air at any time in AzuraCast (no availability window), so no show slot was created.`
    );

  // Playlists: names, weights and schedule windows. Their tracks are media, and
  // media does not travel.
  const playlists = objectRows(input.playlists);
  let droppedPlaylists = 0;
  let skippedWindows = 0;
  let weekdayWindows = 0;
  for (const row of playlists) {
    const playlistName = pickText(row, ["name"], 80);
    if (!playlistName) continue;
    if (cleanText(row.source, 20) === "remote") {
      droppedPlaylists += 1;
      continue;
    }
    if (sources.playlists.length >= MAX_PLAYLISTS) {
      droppedPlaylists += 1;
      continue;
    }
    sources.playlists.push({ name: playlistName, tracks: [] });
    const weight = pickInt(row, ["weight"], 1, 100) ?? 1;
    for (const raw of Array.isArray(row.schedule_items) ? row.schedule_items : []) {
      const window = asObject(raw);
      if (!window) continue;
      const start = parseClock(window.start_time);
      const end = parseClock(window.end_time, true);
      if (start === null || end === null || end <= start) {
        skippedWindows += 1;
        continue;
      }
      if (sources.rotation.length >= MAX_ROTATION) {
        skippedWindows += 1;
        continue;
      }
      // This panel's rotation rules are daily windows, so a window that names
      // particular weekdays collapses into the day it starts on; the count is
      // reported rather than pretending the weekday set came across.
      const days = (Array.isArray(window.days) ? window.days : [])
        .map(weekdayFromIso)
        .filter((day): day is number => day !== null);
      if (days.length > 0 && days.length < 7) weekdayWindows += 1;
      sources.rotation.push({ playlist: playlistName, weight, startMinute: start, endMinute: end });
    }
  }
  if (droppedPlaylists > 0)
    warnings.push(
      `${droppedPlaylists} AzuraCast playlist(s) were left out: this panel imports ${MAX_PLAYLISTS} playlists, and a playlist that streams a remote URL has no equivalent here.`
    );
  if (skippedWindows > 0)
    warnings.push(
      `${skippedWindows} AzuraCast playlist window(s) were skipped — overnight windows and windows past the ${MAX_ROTATION}-rule limit have no equivalent in this panel's rotation rules.`
    );
  if (weekdayWindows > 0)
    warnings.push(
      `${weekdayWindows} AzuraCast playlist window(s) name particular weekdays; this panel's rotation rules are daily, so they were imported as daily windows — narrow them in the Programming tab if you need to.`
    );
  if (playlists.length > 0)
    warnings.push("AzuraCast playlists arrive as names, weights and rotation windows — the tracks inside them stay in the AzuraCast media library.");

  // Remote relays.
  let skippedRelays = 0;
  for (const row of objectRows(input.remotes)) {
    if (row.is_active === false) {
      skippedRelays += 1;
      continue;
    }
    const target = hostAndPort(pickText(row, ["url"], 300) || pickText(row, ["remote_url"], 300));
    if (!target) {
      skippedRelays += 1;
      continue;
    }
    if (sources.relays.length >= MAX_RELAYS) {
      skippedRelays += 1;
      continue;
    }
    sources.relays.push({
      name: pickText(row, ["display_name", "name"], 60) || target.host,
      host: target.host,
      port: target.port,
      mount: cleanText(row.mount, 60) || "/stream",
      password: "",
    });
  }
  if (skippedRelays > 0)
    warnings.push(`${skippedRelays} AzuraCast remote(s) were skipped (inactive, or without a usable URL).`);

  // Webhooks: AzuraCast keeps the URL in a per-type config object.
  let skippedHooks = 0;
  for (const row of objectRows(input.webhooks)) {
    const config = asObject(row.config);
    const url =
      httpUrl(config?.webhook_url) ||
      httpUrl(config?.discord_webhook_url) ||
      httpUrl(config?.slack_webhook_url) ||
      httpUrl(config?.url);
    if (!url) {
      skippedHooks += 1;
      continue;
    }
    if (sources.webhooks.length >= MAX_WEBHOOKS) {
      skippedHooks += 1;
      continue;
    }
    const triggers = (Array.isArray(row.triggers) ? row.triggers : [])
      .map((trigger) => cleanText(trigger, 20))
      .filter(Boolean);
    sources.webhooks.push({
      url,
      events: cleanText(triggers.join(",") || "track", 60),
      enabled: true,
      secret: null,
    });
  }
  if (skippedHooks > 0)
    warnings.push(
      `${skippedHooks} AzuraCast webhook(s) were skipped — this panel can only import the ones that post to a plain hook URL.`
    );

  if (sources.shows.length > MAX_SCHEDULE) {
    warnings.push(`AzuraCast had more than ${MAX_SCHEDULE} availability windows; the rest were left behind.`);
    sources.shows = sources.shows.slice(0, MAX_SCHEDULE);
  }
  if (objectRows(input.streamers).length > 0 && sources.shows.length === 0)
    warnings.push("No AzuraCast availability window could be read as a show slot, so the weekly schedule arrives empty.");

  return { ok: true, source: sources, remoteId: remoteId || "azuracast", remoteName: name, warnings };
}

// ---------------------------------------------------------------------------
// Radio.co
// ---------------------------------------------------------------------------

/**
 * Radio.co's public API (`public.radio.co`) is the only documented surface
 * outside its player, and it describes one station: its identity and its
 * stream. That is genuinely all it publishes, so the adapter maps identity and
 * says plainly what is missing rather than pretending a library came across.
 */
export function mapRadioCo(input: { station: unknown; status?: unknown; stationId: string }): MappedDraft | MapFailure {
  const body = asObject(input.station);
  if (!body) return { ok: false, error: "Radio.co did not return station details for that id." };
  // Some responses nest the station one level down.
  const station = asObject(body.station) ?? body;
  const name = pickText(station, ["name", "station_name", "title"], 60);
  if (!name)
    return { ok: false, error: "Radio.co returned no station name — check the station id from the dashboard URL." };

  const warnings: string[] = [];
  const status = asObject(input.status);
  const bitrate = pickInt(status, ["bitrate", "stream_bitrate", "audio_bitrate"], 32, 320) ?? pickInt(station, ["bitrate", "stream_bitrate", "audio_bitrate"], 32, 320);
  const listeners = pickInt(status, ["listeners", "listener_count", "current_listeners"], 0, 100_000_000);
  const genres = station.genres ?? station.genre ?? station.categories;

  const source: TransferSource = emptySource(
    stationSource({
      id: input.stationId,
      name,
      engine: "icecast",
      kind: "audio",
      mount: "/stream",
      timezone: "UTC",
      autodjEnabled: true,
      tagline: pickText(station, ["description", "tagline", "slogan", "about"], 140),
      slug: slugFrom(name, input.stationId),
      genre: Array.isArray(genres)
        ? cleanText(genres.map((g) => cleanText(g, 30)).filter(Boolean).join(", "), 40)
        : pickText(station, ["genre", "category"], 40),
      socialWebsite: httpUrl(station.website) || httpUrl(station.url) || null,
      ...(bitrate === null ? {} : { bitrate }),
    })
  );

  warnings.push(
    "Radio.co's public API publishes the station and its stream, not its library, shows, playlists, webhooks or DJs, so only station settings were imported."
  );
  if (listeners !== null && listeners > 0)
    warnings.push(`Radio.co reported ${listeners} listener(s) on air; listener history is not part of a package.`);
  const artwork = httpUrl(station.logo ?? station.logo_url ?? station.artwork ?? station.image);
  if (artwork) warnings.push("Radio.co's station artwork is not copied between panels — upload your logo on the new station.");
  const streamUrl = httpUrl(station.stream_url ?? station.listen_url ?? station.stream);
  if (streamUrl) warnings.push(`The old stream stays at ${new URL(streamUrl).host}; this station gets a listen URL of its own.`);

  return { ok: true, source, remoteId: input.stationId, remoteName: name, warnings };
}

// ---------------------------------------------------------------------------
// Live365
// ---------------------------------------------------------------------------

/**
 * Live365 has no broadcaster configuration API — its public station endpoint is
 * the only machine-readable view of a station, and it carries metadata (name,
 * description, genre) rather than a library or a schedule. The adapter reads it
 * with a tolerant key list, because the payload's field names are not part of a
 * documented contract.
 */
export function mapLive365(input: { station: unknown; stationId: string }): MappedDraft | MapFailure {
  const body = asObject(input.station);
  if (!body) return { ok: false, error: "Live365 did not return station metadata for that id." };
  const station = asObject(body.station) ?? asObject(body.data) ?? body;
  const name = pickText(station, ["name", "station_name", "title", "display_name"], 60);
  if (!name)
    return {
      ok: false,
      error: "Live365 returned no station name — check the station id from the Live365 station page.",
    };

  const warnings: string[] = [
    "Live365 publishes no configuration API: library, shows, playlists, webhooks and DJ accounts cannot be read from outside, so only public station metadata was imported.",
  ];
  const genres = station.genres ?? station.genre ?? station.categories;
  const bitrate = pickInt(station, ["bitrate", "stream_bitrate", "audio_bitrate"], 32, 320);
  const listeners = pickInt(station, ["listeners", "listener_count", "current_listeners"], 0, 100_000_000);

  const source: TransferSource = emptySource(
    stationSource({
      id: input.stationId,
      name,
      engine: "icecast",
      kind: "audio",
      mount: "/stream",
      timezone: "UTC",
      autodjEnabled: true,
      tagline: pickText(station, ["description", "tagline", "slogan", "about", "short_description"], 140),
      slug: slugFrom(name, input.stationId),
      genre: Array.isArray(genres)
        ? cleanText(genres.map((g) => cleanText(g, 30)).filter(Boolean).join(", "), 40)
        : pickText(station, ["genre", "category"], 40),
      socialWebsite: httpUrl(station.website) || httpUrl(station.url) || httpUrl(station.homepage) || null,
      ...(bitrate === null ? {} : { bitrate }),
    })
  );

  if (listeners !== null && listeners > 0)
    warnings.push(`Live365 reported ${listeners} listener(s) on air; listener history is not part of a package.`);
  if (httpUrl(station.stream_url ?? station.listen_url ?? station.stream))
    warnings.push("The old Live365 stream link is not reused — this station gets a listen URL of its own.");
  if (httpUrl(station.logo ?? station.logo_url ?? station.artwork ?? station.image))
    warnings.push("The Live365 artwork is not copied between panels — upload your logo on the new station.");

  return { ok: true, source, remoteId: input.stationId, remoteName: name, warnings };
}

// ---------------------------------------------------------------------------
// Centova Cast
// ---------------------------------------------------------------------------

/** A Centova JSON reply: `{"type":"success","response":{"data":…,"message":…}}`. */
export function centovaReply(payload: unknown): { ok: boolean; data: unknown; message: string } {
  const body = asObject(payload);
  if (!body) return { ok: false, data: null, message: "Centova Cast answered with something that is not a JSON object." };
  const response = asObject(body.response);
  return {
    ok: cleanText(body.type, 20) === "success",
    data: response?.data ?? null,
    message: cleanText(response?.message, 200),
  };
}

/**
 * Centova Cast stores an account, not a radio station: the configuration is a
 * bag of account settings (`server.getaccount`), one or more streams
 * (`server.getstatus`), playlists (`server.playlist` with `action=list`) and DJ
 * accounts with allowed login windows (`server.managedj` with `action=list`).
 *
 * Those login windows are the closest thing to a schedule, so they become show
 * slots titled after the DJ — and the operator is told that is what happened.
 * DJ accounts carry no email address, so they cannot be invited as crew.
 */
export function mapCentovaCast(input: {
  account: unknown;
  status?: unknown;
  playlists?: unknown;
  djs?: unknown;
}): MappedDraft | MapFailure {
  const reply = centovaReply(input.account);
  const rows = objectRows(reply.data);
  const outer = rows[0] ?? null;
  const account = asObject(outer?.account) ?? outer;
  if (!account) return { ok: false, error: "Centova Cast returned no account configuration for those credentials." };

  const name = pickText(account, ["title", "name"], 60) || cleanText(outer?.username, 60);
  if (!name) return { ok: false, error: "That Centova Cast account has no title to name the station after." };

  const warnings: string[] = [];
  const rawTimezone = cleanText(account.timezone, 80);
  const timezone = validTimezone(rawTimezone) ? rawTimezone : "UTC";
  if (rawTimezone && !validTimezone(rawTimezone))
    warnings.push(`Centova Cast reported the timezone “${rawTimezone}”, which is not a known zone; UTC was used.`);

  const statusReply = centovaReply(input.status);
  const status = objectRows(statusReply.data)[0] ?? null;
  const maxClients = pickInt(account, ["maxclients"], 1, 10_000);
  const bitrate = pickInt(account, ["maxbitrate", "bitrate"], 32, 320) ?? pickInt(status, ["maxbitrate", "bitrate"], 32, 320);
  const serverType =
    pickText(account, ["servertype", "streamtype", "sourcetype"], 30) || pickText(status, ["servertype"], 30);

  const source: TransferSource = emptySource(
    stationSource({
      id: cleanText(outer?.username, 40) || cleanText(account.username, 40) || "centovacast",
      name,
      engine: /shoutcast/i.test(serverType) ? "shoutcast" : "icecast",
      kind: "audio",
      mount: cleanText(status?.mount ?? account.mount, 60) || "/stream",
      timezone,
      autodjEnabled: truthy(account.usesource) || /liquidsoap|sc_trans|ices/i.test(pickText(account, ["autodjtype", "usesource"], 40)),
      tagline: pickText(account, ["organization", "description"], 140),
      slug: slugFrom(name, cleanText(outer?.username, 40) || name),
      genre: pickText(account, ["genre"], 40),
      socialWebsite: httpUrl(account.url) || null,
      ...(maxClients === null ? {} : { maxListeners: maxClients }),
      ...(bitrate === null ? {} : { bitrate }),
    })
  );

  // DJ accounts → show slots, one per allowed weekday.
  let djsWithoutWindow = 0;
  const djReply = centovaReply(input.djs);
  for (const row of objectRows(djReply.data)) {
    const dj = pickText(row, ["realname", "djusername", "username", "name"], 80);
    if (!dj) continue;
    const start = parseClock(row.login_starttime);
    const end = parseClock(row.login_endtime, true);
    const days = cleanText(row.login_weekdays, 80)
      .split(",")
      .map(weekdayFromName)
      .filter((day): day is number => day !== null);
    if (start === null || end === null || end <= start || days.length === 0) {
      djsWithoutWindow += 1;
      continue;
    }
    for (const dayOfWeek of days) {
      if (source.shows.length >= MAX_SCHEDULE) break;
      source.shows.push({
        title: cleanText(dj, 80),
        description: "Centova Cast DJ login window (UTC).",
        dayOfWeek,
        startMinute: start,
        endMinute: end,
      });
    }
  }
  if (source.shows.length > 0)
    warnings.push(
      "Centova Cast records DJ login windows rather than shows, so each window became a show slot titled after the DJ — rename them here once you know the programme names."
    );
  if (djsWithoutWindow > 0)
    warnings.push(
      `${djsWithoutWindow} Centova Cast DJ account(s) have no usable login window, so they have no show slot on this panel.`
    );
  if (objectRows(djReply.data).length > 0)
    warnings.push("Centova Cast DJ accounts carry no email address, so nobody could be invited to the new station — add DJs in the panel.");

  // Playlists: names only.
  const playlistReply = centovaReply(input.playlists);
  for (const row of objectRows(playlistReply.data)) {
    const playlistName = pickText(row, ["playlistname", "name", "title"], 80);
    if (!playlistName || source.playlists.length >= MAX_PLAYLISTS) continue;
    source.playlists.push({ name: playlistName, tracks: [] });
  }
  if (source.playlists.length > 0)
    warnings.push("Centova Cast playlists arrive as names; their tracks (and their media) stay on the old server.");

  warnings.push(
    "Centova Cast's source password, administrator password and DJ passwords are never read into a package — this station got credentials of its own."
  );

  return { ok: true, source, remoteId: source.station.id, remoteName: name, warnings };
}

// ---------------------------------------------------------------------------
// Shoutcast 1.9.8
// ---------------------------------------------------------------------------

export type Shoutcast9Seven = {
  current: number | null;
  peak: number | null;
  max: number | null;
  song: string;
};

/**
 * `/7.html`'s one unauthenticated status line:
 * `current,peak,max,reported,bitrate-flag,song` — the song carries commas of
 * its own, so the song is always the fields after the fifth. An offline DNAS
 * reports itself as `-1` and still names the song. Multi-server 1.9.8 builds
 * answer with one line per relay; only the first (the station) is read.
 */
export function parseShoutcast9Seven(body: string): Shoutcast9Seven | null {
  const line = body
    .replace(/[\u0000-\u001f\u007f]+/g, "\n")
    .split("\n")
    .map((row) => row.trim())
    .filter(Boolean)[0];
  if (!line) return null;
  const fields = line.split(",");
  if (fields.length < 6) return null;
  const integer = (raw: string): number | null => {
    const value = Number(raw.trim());
    return Number.isInteger(value) && value >= 0 ? value : null;
  };
  return {
    current: integer(fields[0]),
    peak: integer(fields[1]),
    max: integer(fields[2]),
    song: fields.slice(5).join(",").trim(),
  };
}

/**
 * A 1.9.8 server cannot be migrated from as Shoutcast: its admin interface is
 * HTML keyed by the password in the URL, and this panel provisions engines, not
 * passwords. So the imported station is what this panel runs for the address
 * the operator typed — an Icecast-side station config — and the transfer note
 * says the stream itself never moved.
 */
export function mapShoutcast9(input: {
  seven: string | Shoutcast9Seven;
  stats?: unknown;
  origin: string;
  stationId: string;
}): MappedDraft | MapFailure {
  const seven = typeof input.seven === "string" ? parseShoutcast9Seven(input.seven) : input.seven;
  if (!seven || seven.current === null)
    return { ok: false, error: "That Shoutcast server did not answer its status page with a status line." };

  const warnings: string[] = [];
  const stats = asObject(input.stats);
  const name = pickText(stats, ["servertitle", "title", "stationtitle"], 60);
  if (!name) {
    if (stats) warnings.push("The Shoutcast stats page carried no server title, so the station is named after its address — set a better name on the new station.");
  }
  const bitrate = pickInt(stats, ["bitrate"], 16, 320) ?? 128;
  if (stats && pickInt(stats, ["bitrate"], 16, 320) === null)
    warnings.push(`The Shoutcast stats page carried no readable bitrate, so ${bitrate} kbps was assumed and can be changed on the new station.`);
  const genre = pickText(stats, ["genre"], 40);
  const songTitle = pickText(stats, ["songtitle"], 140) || seven.song;
  const listeners = pickInt(stats, ["currentlisteners", "listeners"], 0, 1_000_000) ?? seven.current;
  const peak = pickInt(stats, ["peaklisteners", "peak"], 0, 1_000_000) ?? seven.peak;
  const statusCap = seven.max;
  if (statusCap !== null && (listeners ?? 0) > statusCap)
    warnings.push(`Shoutcast reported more listeners on air (${listeners}) than its own listener cap (${statusCap}); the cap was read as ${statusCap}.`);
  if (songTitle) warnings.push(`Shoutcast was playing “${songTitle}” when this was read; the song history is not readable from a 1.9.8 server and the new station starts with none.`);
  if (!stats && statusCap !== null && listeners !== null && peak !== null && peak > listeners)
    warnings.push(`Only the unauthenticated status line was readable — Shoutcast had peaked at ${peak} listener(s), and the listener cap was taken from that line.`);

  const host = (() => {
    try {
      return new URL(input.origin).host;
    } catch {
      return cleanText(input.origin, 120);
    }
  })();
  const source: TransferSource = emptySource(
    stationSource({
      id: input.stationId,
      name: name || `Shoutcast (${host})`,
      engine: "icecast",
      kind: "audio",
      mount: "/stream",
      timezone: "UTC",
      autodjEnabled: true,
      genre,
      slug: slugFrom(name || host, input.stationId),
      maxListeners: seven.max ?? 100,
      bitrate,
    })
  );

  warnings.push(
    "A 1.9.8 DNAS has no API for its library, AutoDJ or passwords, so only the status page values were read — and those passwords were never read at all. This panel provisions its own engine: the new station streams from its own address, and the old stream stays where it was."
  );

  return {
    ok: true,
    source,
    remoteId: input.stationId,
    remoteName: name || `Shoutcast (${host})`,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Shoutcast 1.9.8
// ---------------------------------------------------------------------------

export type FetchInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
};

export type FetchResult = { ok: true; status: number; json: unknown } | { ok: false; status: number; error: string };

/** The seam the checks inject: any function that can fetch JSON for the adapters. */
export type FetchJson = (url: string, init?: FetchInit) => Promise<FetchResult>;

/** Bodies larger than this are refused outright — a station is configuration, not a dump. */
const MAX_BODY = 4_000_000;

/**
 * The real fetch. Every URL here is either fixed by an adapter or built from a
 * user-typed base URL, and both go through the outbound guard first: a private
 * address is refused with a sentence the operator can act on, redirects are not
 * followed (a redirect could land on an address the guard just cleared), and the
 * request is given a deadline so a half-open panel cannot hold a route open.
 */
export const guardedFetchJson: FetchJson = async (url, init = {}) => {
  const checked = await assertPublicHttpUrl(url);
  if (!checked.ok) return { ok: false, status: 0, error: checked.error };

  let response: Response;
  try {
    response = await fetch(checked.value, {
      method: init.method ?? "GET",
      headers: { accept: "application/json", ...init.headers },
      body: init.body,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(Math.min(Math.max(init.timeoutMs ?? 8000, 1000), 15_000)),
    });
  } catch {
    return {
      ok: false,
      status: 0,
      error: `Could not reach ${checked.value.host} — check the address, the port and that the panel is online.`,
    };
  }

  const text = await response.text().catch(() => "");
  if (text.length > MAX_BODY)
    return { ok: false, status: response.status, error: "That panel answered with more data than this import will read." };
  if (!response.ok)
    return {
      ok: false,
      status: response.status,
      error:
        response.status === 401 || response.status === 403
          ? `${checked.value.host} refused the request (${response.status}) — check the credentials and their permissions.`
          : `${checked.value.host} answered ${response.status} instead of JSON.`,
    };

  try {
    return { ok: true, status: response.status, json: JSON.parse(text) as unknown };
  } catch {
    return {
      ok: false,
      status: response.status,
      error: `${checked.value.host} answered with something that is not JSON — the address may be wrong, or a login page came back.`,
    };
  }
};

/**
 * The same guard for a plain-text endpoint: Shoutcast 1.9.8's `/7.html` answers
 * unauthenticated and un-JSON (often in HTTP/0.9, so the status line arrives in
 * the response body, and `response.ok` may not even be meaningful). Whatever
 * comes back is handed to the mapper to accept or refuse.
 */
export const guardedFetchText = async (
  url: string
): Promise<{ ok: true; status: number; body: string } | { ok: false; status: number; error: string }> => {
  const checked = await assertPublicHttpUrl(url);
  if (!checked.ok) return { ok: false, status: 0, error: checked.error };

  let response: Response;
  try {
    response = await fetch(checked.value, {
      redirect: "error",
      cache: "no-store",
      headers: { accept: "*/*" },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return {
      ok: false,
      status: 0,
      error: `Could not reach ${checked.value.host} — check the address, the port and that the server is online.`,
    };
  }

  const body = (await response.text().catch(() => "")).slice(0, MAX_BODY);
  if (!body.trim())
    return {
      ok: false,
      status: response.status,
      error: `${checked.value.host} answered with an empty status page.`,
    };
  return { ok: true, status: response.status, body };
};

// ---------------------------------------------------------------------------
// Collectors
// ---------------------------------------------------------------------------

export type RemoteStation = { id: string; name: string; detail: string };
export type MigrationDeps = { fetchJson?: FetchJson; fetchText?: typeof guardedFetchText };

export type CollectResult =
  | {
      ok: true;
      provider: MigrationProvider;
      label: string;
      origin: string;
      remoteId: string;
      remoteName: string;
      source: TransferSource;
      warnings: string[];
    }
  | { ok: false; error: string };

function azuraCastHeaders(source: MigrationSource): Record<string, string> {
  // AzuraCast accepts the key as a bearer token (documented as the preferred
  // form) or in `X-API-Key`; the stricter one is used here.
  return source.apiKey ? { authorization: `Bearer ${source.apiKey}` } : {};
}

export function azuraCastBase(source: MigrationSource): string {
  return (source.baseUrl ?? "").replace(/\/+$/, "");
}

/**
 * The stations an operator can choose from. AzuraCast is the only provider here
 * that holds several stations; the account-scoped services answer with the one
 * station their credentials already name, so the card can show the same
 * confirmation step everywhere.
 */
export async function listRemoteStations(
  provider: MigrationProvider,
  source: MigrationSource,
  deps: MigrationDeps = {}
): Promise<{ ok: true; stations: RemoteStation[]; warnings: string[] } | { ok: false; error: string }> {
  const info = MIGRATION_SOURCE_INFO[provider];
  if (provider !== "azuracast") {
    const id = source.stationId ?? source.username ?? "";
    return {
      ok: true,
      stations: [{ id, name: info.label, detail: `Account-scoped: ${info.label} hands over this one station.` }],
      warnings: [],
    };
  }

  const fetchJson = deps.fetchJson ?? guardedFetchJson;
  const base = azuraCastBase(source);
  const res = await fetchJson(AZURACAST_API.stations(base), { headers: azuraCastHeaders(source) });
  if (!res.ok) return { ok: false, error: `The AzuraCast station list could not be read: ${res.error}` };

  const stations: RemoteStation[] = [];
  for (const row of objectRows(res.json)) {
    const id = cleanText(row.id, 32);
    const name = pickText(row, ["name"], 60);
    if (!id || !name) continue;
    stations.push({
      id,
      name,
      detail: pickText(row, ["description", "shortcode", "listen_url"], 120) || `Station ${id}`,
    });
  }
  if (stations.length === 0)
    return {
      ok: false,
      error: "That AzuraCast install listed no stations. Check the address, and that the API key may see them.",
    };
  return { ok: true, stations, warnings: [] };
}

/**
 * Read one station out of a remote panel and fold it into a package's source
 * shape. A provider whose required call fails is a plain error; an *optional*
 * endpoint that fails (an AzuraCast key without permission for webhooks, a
 * Centova account whose licence has no playlists) becomes a warning, so one
 * unavailable corner of a foreign API never costs the operator the whole
 * migration.
 */
export async function collectMigrationSource(
  provider: MigrationProvider,
  source: MigrationSource,
  opts: { stationId?: string | null } & MigrationDeps = {}
): Promise<CollectResult> {
  if (!isMigrationProvider(provider)) return { ok: false, error: "Choose a source panel to migrate from." };
  const info = MIGRATION_SOURCE_INFO[provider];
  const fetchJson = opts.fetchJson ?? guardedFetchJson;
  const fetchText = opts.fetchText ?? guardedFetchText;
  const stationId = cleanText(opts.stationId ?? source.stationId ?? source.username ?? "", 64);
  if (provider === "azuracast") {
    const base = azuraCastBase(source);
    if (!stationId) return { ok: false, error: "Choose which AzuraCast station to migrate." };
    const headers = azuraCastHeaders(source);
    const detail = await fetchJson(AZURACAST_API.station(base, stationId), { headers });
    if (!detail.ok) return { ok: false, error: `The AzuraCast station could not be read: ${detail.error}` };

    const optional: { key: "mounts" | "streamers" | "playlists" | "remotes" | "webhooks"; url: string }[] = [
      { key: "mounts", url: AZURACAST_API.mounts(base, stationId) },
      { key: "streamers", url: AZURACAST_API.streamers(base, stationId) },
      { key: "playlists", url: AZURACAST_API.playlists(base, stationId) },
      { key: "remotes", url: AZURACAST_API.remotes(base, stationId) },
      { key: "webhooks", url: AZURACAST_API.webhooks(base, stationId) },
    ];
    const extra: Record<string, unknown> = {};
    const warnings: string[] = [];
    if (!source.apiKey) {
      warnings.push(
        "No AzuraCast API key was supplied, so streamers, playlists, remote relays and webhooks (which AzuraCast keeps behind authentication) were not read."
      );
    } else {
      for (const part of optional) {
        const res = await fetchJson(part.url, { headers });
        if (res.ok) extra[part.key] = res.json;
        else warnings.push(`AzuraCast did not hand over its ${part.key} (${res.error}).`);
      }
    }

    const mapped = mapAzuraCast({ station: detail.json, ...extra });
    if (!mapped.ok) return mapped;
    return {
      ok: true,
      provider,
      label: info.label,
      origin: base,
      remoteId: mapped.remoteId,
      remoteName: mapped.remoteName,
      source: mapped.source,
      warnings: [...warnings, ...mapped.warnings],
    };
  }

  if (provider === "radioco") {
    if (!stationId) return { ok: false, error: "Enter the Radio.co station id." };
    const station = await fetchJson(RADIO_CO_API.station(stationId));
    if (!station.ok) return { ok: false, error: `Radio.co could not be read: ${station.error}` };
    const warnings: string[] = [];
    let status: unknown = null;
    const statusRes = await fetchJson(RADIO_CO_API.status(stationId));
    if (statusRes.ok) status = statusRes.json;
    else warnings.push(`Radio.co's status endpoint did not answer (${statusRes.error}); bitrate and listener counts were left out.`);
    const mapped = mapRadioCo({ station: station.json, status, stationId });
    if (!mapped.ok) return mapped;
    return {
      ok: true,
      provider,
      label: info.label,
      origin: RADIO_CO_API.origin,
      remoteId: mapped.remoteId,
      remoteName: mapped.remoteName,
      source: mapped.source,
      warnings: [...warnings, ...mapped.warnings],
    };
  }

  if (provider === "live365") {
    if (!stationId) return { ok: false, error: "Enter the Live365 station id." };
    const station = await fetchJson(LIVE365_API.station(stationId));
    if (!station.ok) return { ok: false, error: `Live365 could not be read: ${station.error}` };
    const mapped = mapLive365({ station: station.json, stationId });
    if (!mapped.ok) return mapped;
    return {
      ok: true,
      provider,
      label: info.label,
      origin: "https://public.api.live365.com",
      remoteId: mapped.remoteId,
      remoteName: mapped.remoteName,
      source: mapped.source,
      warnings: mapped.warnings,
    };
  }

  if (provider === "shoutcast9") {
    const base = azuraCastBase(source);
    if (!base) return { ok: false, error: "Enter the Shoutcast server address, including its port." };
    const sevenRes = await fetchText(SHOUTCAST9_API.seven(base));
    if (!sevenRes.ok) return { ok: false, error: `Shoutcast's status page could not be read: ${sevenRes.error}` };
    const warnings: string[] = [];
    let stats: unknown = null;
    const statsRes = await fetchJson(SHOUTCAST9_API.stats(base));
    if (statsRes.ok) stats = statsRes.json;
    else
      warnings.push(
        `The Shoutcast stats page did not answer (${statsRes.error}); only the unauthenticated status line was used.`
      );
    const mapped = mapShoutcast9({ seven: sevenRes.body, stats, origin: base, stationId: base });
    if (!mapped.ok) return mapped;
    return {
      ok: true,
      provider,
      label: info.label,
      origin: base,
      remoteId: mapped.remoteId,
      remoteName: mapped.remoteName,
      source: mapped.source,
      warnings: [...warnings, ...mapped.warnings],
    };
  }

  // Centova Cast: one account, one call per corner of the account.
  const base = azuraCastBase(source);
  const username = cleanText(source.username, 64);
  const password = source.password ?? "";
  if (!username || !password)
    return { ok: false, error: "Centova Cast needs the account username and password." };

  const form = (xm: string, params: Record<string, string>, admin: boolean): FetchInit => {
    const body = new URLSearchParams({ xm, f: "json" });
    body.set("a[username]", username);
    body.set("a[password]", admin ? CENTOVA_API.password(password) : password);
    for (const [key, value] of Object.entries(params)) body.set(`a[${key}]`, value);
    return {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    };
  };

  // The server class authenticates with the account's *administrator* password.
  // An install that accepts only the account's own password is fine too, so the
  // first refusal is retried once while it looks like an authentication problem.
  const call = async (xm: string, params: Record<string, string>): Promise<FetchResult> => {
    const first = await fetchJson(CENTOVA_API.api(base), form(xm, params, true));
    if (first.ok && centovaReply(first.json).ok) return first;
    if (first.ok && /password|credential|login|authentication/i.test(centovaReply(first.json).message))
      return fetchJson(CENTOVA_API.api(base), form(xm, params, false));
    if (!first.ok && (first.status === 401 || first.status === 403))
      return fetchJson(CENTOVA_API.api(base), form(xm, params, false));
    return first;
  };

  const account = await call("server.getaccount", {});
  if (!account.ok) return { ok: false, error: `Centova Cast could not be read: ${account.error}` };
  const accountReply = centovaReply(account.json);
  if (!accountReply.ok)
    return {
      ok: false,
      error: `Centova Cast refused the request${accountReply.message ? `: ${accountReply.message}` : "."} Check the account username and its administrator password.`,
    };

  const warnings: string[] = [];
  const optional: { key: "status" | "playlists" | "djs"; xm: string; params: Record<string, string> }[] = [
    { key: "status", xm: "server.getstatus", params: {} },
    { key: "playlists", xm: "server.playlist", params: { action: "list" } },
    { key: "djs", xm: "server.managedj", params: { action: "list" } },
  ];
  const extra: Record<string, unknown> = {};
  for (const part of optional) {
    const res = await call(part.xm, part.params);
    if (!res.ok) {
      warnings.push(`Centova Cast did not answer ${part.xm} (${res.error}).`);
      continue;
    }
    const reply = centovaReply(res.json);
    if (!reply.ok) {
      warnings.push(`Centova Cast refused ${part.xm}${reply.message ? `: ${reply.message}` : "."}`);
      continue;
    }
    extra[part.key] = res.json;
  }

  const mapped = mapCentovaCast({ account: account.json, ...extra });
  if (!mapped.ok) return mapped;
  return {
    ok: true,
    provider,
    label: info.label,
    origin: base,
    remoteId: mapped.remoteId,
    remoteName: mapped.remoteName,
    source: mapped.source,
    warnings: [...warnings, ...mapped.warnings],
  };
}

/**
 * Wrap a collected source in the same versioned envelope a hand-made export
 * produces, so import, preview and the audit trail do not care where it came
 * from. The package carries no secrets: nothing a foreign API hands over is
 * written into a document that can be copied between hosts.
 */
export function migrationBundle(
  collected: Extract<CollectResult, { ok: true }>,
  opts: { now?: Date } = {}
): TransferBundle {
  return buildBundle(collected.source, {
    includeSecrets: false,
    panel: collected.origin,
    now: opts.now,
  });
}
