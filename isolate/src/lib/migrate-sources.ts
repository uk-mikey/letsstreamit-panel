/**
 * Migration sources — the broadcasting panels this one can pull a station
 * from, and the credentials each of them needs.
 *
 * This module is deliberately free of the database, `node:dns` and `fetch`: the
 * dashboard card imports it in the browser to draw the right fields per
 * provider, and the API route imports it to validate what arrives. The talking
 * to a foreign panel lives in src/lib/migrate.ts.
 *
 * A provider is described, not hard-coded into the form:
 *   - `fields` says exactly which inputs the adapter reads, so the card renders
 *     AzuraCast's "base URL + API key" and Centova's "base URL + username +
 *     password" without a branch per provider in the UI;
 *   - `capabilities` names the package sections that provider can actually
 *     fill. Anything else is left off, and the card says so instead of offering
 *     a checkbox that would import nothing;
 *   - `needsStation` separates a panel that holds many stations (pick one)
 *     from an account-scoped service (the credentials already are the station).
 *
 * Validation here is structural only: shape, length, scheme, and the absence of
 * `user:pass@` (which confuses host parsing). Whether a host is *public* is a
 * DNS question and belongs to the outbound guard, which runs immediately before
 * every request (src/lib/net-guard.ts).
 */
import type { TransferSection } from "./transfer-sections";

export const MIGRATION_PROVIDERS = ["azuracast", "radioco", "live365", "centovacast", "shoutcast9"] as const;

export type MigrationProvider = (typeof MIGRATION_PROVIDERS)[number];

/** Everything `decodeMigrationSource` may read out of a submitted form. */
export type MigrationSource = {
  /** Panel origin, for the self-hosted products (AzuraCast, Centova). */
  baseUrl?: string;
  /** API key / token, when the provider issues one. */
  apiKey?: string;
  /** Station id (or slug) on the remote panel. */
  stationId?: string;
  /** Account username, when the API is account-scoped. */
  username?: string;
  /** Account password. Never stored, never part of the package. */
  password?: string;
};

export type MigrationFieldKey = keyof MigrationSource;

export type MigrationField = {
  key: MigrationFieldKey;
  label: string;
  placeholder: string;
  secret: boolean;
  required: boolean;
  hint?: string;
};

export type MigrationProviderInfo = {
  id: MigrationProvider;
  label: string;
  /** One sentence for the card: what this panel is and what comes over. */
  blurb: string;
  /** Public API documentation, for the operator who has to find a key. */
  docsUrl: string;
  fields: MigrationField[];
  /** Package sections this provider's API can fill. */
  capabilities: TransferSection[];
  /** What stays behind — shown before anything is fetched. */
  limitation: string;
  /** True when the credentials address one station rather than a whole panel. */
  singleStation: boolean;
  /** True when the adapter can enumerate stations before choosing one. */
  listsStations: boolean;
};

export const MIGRATION_SOURCE_INFO: Record<MigrationProvider, MigrationProviderInfo> = {
  azuracast: {
    id: "azuracast",
    label: "AzuraCast",
    blurb:
      "Self-hosted AzuraCast: station settings, the DJ schedule, playlists and rotation, remote relays and webhooks.",
    docsUrl: "https://www.azuracast.com/docs/developers/apis/",
    fields: [
      {
        key: "baseUrl",
        label: "AzuraCast address",
        placeholder: "https://radio.example.com",
        secret: false,
        required: true,
        hint: "The address you open AzuraCast on. Sub-paths (/radio) are fine.",
      },
      {
        key: "apiKey",
        label: "API key",
        placeholder: "Paste a key from My API Keys",
        secret: true,
        required: false,
        hint: "Optional, but without it AzuraCast only serves public data: no streamers, playlists, relays or webhooks.",
      },
      {
        key: "stationId",
        label: "Station id",
        placeholder: "1",
        secret: false,
        required: false,
        hint: "Leave blank and press Find stations to list them.",
      },
    ],
    capabilities: ["station", "schedule", "playlists", "rotation", "webhooks", "relays"],
    limitation:
      "Audio, listener history, podcast episodes and the station's own artwork stay on the AzuraCast server.",
    singleStation: false,
    listsStations: true,
  },
  radioco: {
    id: "radioco",
    label: "Radio.co",
    blurb:
      "Hosted Radio.co station: its public identity — name, description, genre, links, artwork reference and listening details.",
    docsUrl: "https://www.radio.co/api",
    fields: [
      {
        key: "stationId",
        label: "Radio.co station id",
        placeholder: "Your station id from the Radio.co dashboard URL",
        secret: false,
        required: true,
        hint: "No API key is needed: Radio.co's public API is keyed by the station id.",
      },
    ],
    capabilities: ["station"],
    limitation:
      "Radio.co's public API carries the station and its stream, not playlists, shows, webhooks or DJs — and no media. Only station settings can come over; the panel says so before you import.",
    singleStation: true,
    listsStations: false,
  },
  live365: {
    id: "live365",
    label: "Live365",
    blurb:
      "Hosted Live365 station: public station metadata — name, description, genre and links.",
    docsUrl: "https://help.live365.com/",
    fields: [
      {
        key: "stationId",
        label: "Live365 station id",
        placeholder: "Your station id from the Live365 station page",
        secret: false,
        required: true,
        hint: "Read from Live365's public station endpoint; no API key is involved.",
      },
    ],
    capabilities: ["station"],
    limitation:
      "Live365 publishes no broadcaster configuration API: the station's library, shows, playlists and webhooks cannot be read from outside, so only the public identity comes over.",
    singleStation: true,
    listsStations: false,
  },
  centovacast: {
    id: "centovacast",
    label: "Centova Cast",
    blurb:
      "Centova Cast account: account settings, the default mount, playlists and the DJ login windows.",
    docsUrl: "https://centova.com/doc/cast/internals/API_Reference/10_JSON_API",
    fields: [
      {
        key: "baseUrl",
        label: "Centova Cast address",
        placeholder: "https://cp.example.com:2199",
        secret: false,
        required: true,
        hint: "The control-panel address; the API is api.php on the same host and port.",
      },
      {
        key: "username",
        label: "Account username",
        placeholder: "jdoe",
        secret: false,
        required: true,
      },
      {
        key: "password",
        label: "Password",
        placeholder: "The account's password",
        secret: true,
        required: true,
        hint: "Sent as the account's administrator password. Never stored; the panel keeps only what it imports.",
      },
    ],
    capabilities: ["station", "schedule", "playlists"],
    limitation:
      "Centova's media, its source and administrator passwords and its listener statistics stay where they are. DJ login windows become show slots, because Centova keeps no show names.",
    singleStation: true,
    listsStations: false,
  },
  shoutcast9: {
    id: "shoutcast9",
    label: "Shoutcast 1.9.8",
    blurb:
      "A bare Shoutcast DNAS 1.9.8 server (the 2007 generation): what its own status pages report — server title, bitrate and listeners.",
    docsUrl: "https://wiki.winamp.com/wiki/SHOUTcast_DNAS_Server",
    fields: [
      {
        key: "baseUrl",
        label: "Shoutcast address",
        placeholder: "http://stream.example.com:8000",
        secret: false,
        required: true,
        hint: "The address your players connect to, including the port. Not the website — the DNAS port itself.",
      },
      {
        key: "password",
        label: "Admin password",
        placeholder: "The DNAS admin password",
        secret: true,
        required: false,
        hint: "Optional — without it only the unauthenticated /7.html status line is read, which carries no server title.",
      },
    ],
    capabilities: ["station"],
    limitation:
      "Shoutcast 1.9.8 keeps no API beyond its status pages: the song history, playlists, AutoDJ and its passwords cannot be read from outside, so only what the status pages report comes over — and only as an Icecast-side station config.",
    singleStation: true,
    listsStations: false,
  },
};

export function isMigrationProvider(value: unknown): value is MigrationProvider {
  return typeof value === "string" && (MIGRATION_PROVIDERS as readonly string[]).includes(value);
}

export function migrationSourceInfo(provider: MigrationProvider): MigrationProviderInfo {
  return MIGRATION_SOURCE_INFO[provider];
}

/** Longest accepted credential/base URL — a paste-bomb is refused, not truncated. */
const MAX_FIELD = 300;
const MAX_STATION_ID = 64;

export type SourceValidation = { ok: true; source: MigrationSource } | { ok: false; error: string };

/**
 * Turn a submitted credential blob into the exact fields this provider's
 * adapter reads. Unknown keys are dropped rather than passed on, so a request
 * cannot smuggle extra options into the adapter.
 */
export function decodeMigrationSource(provider: unknown, raw: unknown): SourceValidation {
  if (!isMigrationProvider(provider)) return { ok: false, error: "Choose a source panel to migrate from." };
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { ok: false, error: "The migration credentials were not sent." };

  const input = raw as Record<string, unknown>;
  const info = MIGRATION_SOURCE_INFO[provider];
  const source: MigrationSource = {};

  for (const field of info.fields) {
    const value = input[field.key];
    if (value === undefined || value === null || value === "") {
      if (field.required) return { ok: false, error: `“${field.label}” is required for ${info.label}.` };
      continue;
    }
    if (typeof value !== "string") return { ok: false, error: `“${field.label}” must be text.` };
    const text = value.trim();
    if (!text) {
      if (field.required) return { ok: false, error: `“${field.label}” is required for ${info.label}.` };
      continue;
    }
    if (text.length > (field.key === "stationId" ? MAX_STATION_ID : MAX_FIELD))
      return { ok: false, error: `“${field.label}” is too long.` };
    // A newline in a header or a form body is a request-splitting trick; no
    // legitimate credential carries one.
    if (/[\u0000-\u001f\u007f]/.test(text))
      return { ok: false, error: `“${field.label}” contains characters a credential cannot contain.` };
    source[field.key] = text;
  }

  if (source.baseUrl !== undefined) {
    const checked = cleanBaseUrl(source.baseUrl);
    if (!checked.ok) return checked;
    source.baseUrl = checked.value;
  }
  if (source.stationId !== undefined && !/^[A-Za-z0-9._~-]+$/.test(source.stationId))
    return { ok: false, error: "That station id contains characters that are not allowed in an API path." };

  return { ok: true, source };
}

/**
 * A base URL has to be an absolute http(s) origin (or a sub-path of one), with
 * no embedded login: the adapters append their own API paths, and a `user:pass@`
 * prefix would silently change which host is asked.
 */
export function cleanBaseUrl(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: "That panel address is not a valid URL — include http:// or https://." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return { ok: false, error: "Only http(s) panel addresses are supported." };
  if (!url.hostname) return { ok: false, error: "That panel address has no host." };
  if (url.username || url.password) return { ok: false, error: "Remove the login from the panel address." };
  if (url.search || url.hash)
    return { ok: false, error: "That panel address should point at the install root, without a query string." };
  return { ok: true, value: `${url.origin}${url.pathname.replace(/\/+$/, "")}` };
}

/**
 * Which sections to pull. The operator's choice is honoured, but only within
 * what the provider can fill; asking this panel for sections a source has no
 * API for is reported rather than quietly imported as nothing.
 */
export function resolveMigrationSections(
  provider: MigrationProvider,
  requested: unknown
): { ok: true; sections: TransferSection[]; ignored: string[] } | { ok: false; error: string } {
  const info = MIGRATION_SOURCE_INFO[provider];
  if (requested === undefined || requested === null) return { ok: true, sections: [...info.capabilities], ignored: [] };
  if (!Array.isArray(requested)) return { ok: false, error: "The section list is malformed." };

  const asked = requested.filter((value): value is string => typeof value === "string");
  const wanted = new Set(asked);
  const sections = info.capabilities.filter((section) => wanted.has(section));
  const ignored = asked.filter((value) => !(info.capabilities as readonly string[]).includes(value));
  if (sections.length === 0)
    return {
      ok: false,
      error:
        ignored.length > 0
          ? `Nothing selected can be read from ${info.label} (${ignored.join(", ")} is not part of its API).`
          : "Choose at least one section to bring over.",
    };
  return { ok: true, sections, ignored };
}
