/**
 * Portable station packages — the format, the validation and the import plan.
 *
 * One package is a single JSON document carrying a station's *configuration*:
 * how it encodes, how it looks, its weekly schedule, playlists (as track
 * identities, never audio), rotation windows, webhooks, relay nodes, DJ website
 * and membership tiers. Media files, listener history and recordings stay
 * on the machine they came from — a package is small enough to paste between
 * panels and safe enough to publish behind a link.
 *
 * Everything in this module is pure: the shapes, the validation, the diff that
 * becomes the preview, and the equality rules behind add/update/keep. The
 * database half lives in src/lib/transfer.ts, so these rules can be checked
 * without one (scripts/verify-transfer.ts).
 *
 * Two properties matter more than any single field:
 *   - a field the package does not carry is never cleared on import; an omitted
 *     value means "leave this alone", not "delete this";
 *   - secrets (webhook signing secrets, relay passwords, publishing tokens) are
 *     left out unless the operator explicitly exports them.
 */
import { createHash } from "node:crypto";
// A package carries an engine *family*, not the exact binary: both Shoutcast
// generations export as "shoutcast" and both Icecast builds as "icecast", so a
// package keeps importing onto a host that has only one member of the family
// (transferEngineValue in ./engines, which both halves of the transfer code use).
import { transferEngineValue } from "./engines";
import {
  MAX_ABOUT,
  MAX_BOOKING_NOTE,
  MAX_EMAIL,
  MAX_GENRE,
  MAX_GENRES,
  MAX_HEADLINE,
  MAX_INTRO,
  MAX_LINKS,
  MAX_PAGE_BODY,
  MAX_PAGE_TITLE,
  MAX_PAGES,
  cleanText,
  normalizeHttpUrl,
  parseGenres,
  parseLinks,
  validEmail,
  validPageSlug,
  type SiteLink,
} from "./site-shared";
import { parseThemeConfig, serializeThemeConfig } from "./themes";

/** Marker every package carries, so a random JSON file is rejected clearly. */
export const TRANSFER_FORMAT = "letsstreamit.station";

/** Format revision. A reader accepts its own version and anything older. */
export const TRANSFER_VERSION = 1;

/** A package larger than this is refused before it is parsed. */
export const MAX_BUNDLE_BYTES = 2_000_000;

/** Ceilings per section — a package is configuration, not a database dump. */
export const MAX_SCHEDULE = 200;
export const MAX_PLAYLISTS = 60;
export const MAX_PLAYLIST_TRACKS = 500;
export const MAX_ROTATION = 100;
export const MAX_WEBHOOKS = 40;
export const MAX_RELAYS = 20;
export const MAX_TIERS = 20;
export const MAX_CREW = 50;

/** Longest name/title accepted inside a package. */
const MAX_NAME = 60;

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/** A station's own settings, with every host-specific field removed. */
export type StationConfig = {
  name: string;
  engine: string;
  kind: string;
  mount: string;
  bitrate: number;
  maxListeners: number;
  crossfade: number;
  normalize: boolean;
  noRepeatMinutes: number;
  subscriberOnly: boolean;
  ladder: string;
  recordShows: boolean;
  autodjEnabled: boolean;
  tagline: string;
  slug: string | null;
  accent: string;
  backgroundPreset: string | null;
  theme: string | null;
  genre: string;
  directoryOptIn: boolean;
  musesEnabled: boolean;
  musesSkin: string;
  musesVolume: number;
  musesAutoplay: boolean;
  socialFacebook: string | null;
  socialX: string | null;
  socialYoutube: string | null;
  socialInstagram: string | null;
  socialWebsite: string | null;
  soundcloudUrl: string | null;
  mixcloudUrl: string | null;
  /** Secrets — present only in a package exported *with* secrets. */
  soundcloudToken?: string | null;
  mixcloudToken?: string | null;
};

export type ShowConfig = {
  title: string;
  description: string;
  dayOfWeek: number;
  startMinute: number;
  endMinute: number;
};

export type TrackConfig = { artist: string; title: string; path: string };

export type PlaylistConfig = { name: string; tracks: TrackConfig[] };

export type RotationConfig = {
  playlist: string;
  weight: number;
  startMinute: number;
  endMinute: number;
  /** No daypart — the rule is in force all day (see rotation_rules.always_on). */
  alwaysOn?: boolean;
  /** Queue the rule's whole playlist rather than the rolling 20-track window. */
  queueWhole?: boolean;
};

export type WebhookConfig = {
  url: string;
  events: string;
  enabled: boolean;
  /** Secret — present only in a package exported *with* secrets. */
  secret?: string | null;
};

export type RelayConfig = {
  name: string;
  host: string;
  port: number;
  mount: string;
  /** Password — present only in a package exported *with* secrets. */
  password?: string | null;
};

export type WebsiteConfig = {
  enabled: boolean;
  headline: string;
  intro: string;
  about: string;
  genres: string;
  contactEmail: string;
  bookingNote: string;
  showSchedule: boolean;
  showEpisodes: boolean;
  showDownloads: boolean;
  links: SiteLink[];
};

export type SitePageConfig = { slug: string; title: string; body: string; position: number };

export type TierConfig = {
  name: string;
  priceCents: number;
  interval: string;
  perks: string;
  active: boolean;
};

export type CrewConfig = { email: string; role: string };

export type StationPayload = {
  station: StationConfig;
  timezone: string;
  schedule: ShowConfig[];
  playlists: PlaylistConfig[];
  rotation: RotationConfig[];
  webhooks: WebhookConfig[];
  relays: RelayConfig[];
  website: WebsiteConfig | null;
  sitePages: SitePageConfig[];
  tiers: TierConfig[];
  crew: CrewConfig[];
};

export type TransferBundle = {
  format: string;
  version: number;
  exportedAt: string;
  /** True when the exporter chose to include secrets. */
  secrets: boolean;
  source: { panel: string | null; stationId: string; stationName: string };
  /** sha256 of the canonical payload — the tamper check. */
  checksum: string;
  payload: StationPayload;
};

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

// The section list lives in its own module so client components can import it
// without this one's node:crypto dependency (see src/lib/transfer-sections.ts).
export {
  TRANSFER_SECTIONS,
  TRANSFER_SECTION_LABELS,
  isTransferSection,
  sectionLabel,
  type TransferSection,
} from "./transfer-sections";
import {
  TRANSFER_SECTIONS,
  TRANSFER_SECTION_LABELS as SECTION_LABELS,
  sectionLabel,
  type TransferSection,
} from "./transfer-sections";


/**
 * How many entries a section carries in a payload — used for the summary the
 * import dialog shows before anything is written.
 */
export function sectionCount(payload: StationPayload, section: TransferSection): number {
  if (section === "station") return 1;
  if (section === "website") return payload.website ? 1 : 0;
  return payload[section].length;
}

/**
 * Browser-safe summary of a package. Never contains a secret, so the import
 * dialog can show exactly what arrived before the operator commits.
 */
export type BundleSummary = {
  stationName: string;
  slug: string | null;
  engine: string;
  kind: string;
  exportedAt: string;
  version: number;
  secrets: boolean;
  source: { panel: string | null; stationId: string };
  sections: { section: TransferSection; label: string; count: number }[];
  playlists: { name: string; tracks: number }[];
  tracks: number;
  crewEmails: string[];
  webhookHosts: string[];
};

export function describeBundle(bundle: TransferBundle): BundleSummary {
  const p = bundle.payload;
  const hosts = new Set<string>();
  for (const hook of p.webhooks) {
    try {
      hosts.add(new URL(hook.url).host);
    } catch {
      /* a validated package cannot get here; ignore anything malformed */
    }
  }
  return {
    stationName: p.station.name,
    slug: p.station.slug,
    engine: p.station.engine,
    kind: p.station.kind,
    exportedAt: bundle.exportedAt,
    version: bundle.version,
    secrets: bundle.secrets,
    source: { panel: bundle.source.panel, stationId: bundle.source.stationId },
    sections: TRANSFER_SECTIONS.map((section) => ({
      section,
      label: SECTION_LABELS[section],
      count: sectionCount(p, section),
    })).filter((s) => s.count > 0),
    playlists: p.playlists.map((pl) => ({ name: pl.name, tracks: pl.tracks.length })),
    tracks: p.playlists.reduce((n, pl) => n + pl.tracks.length, 0),
    crewEmails: p.crew.map((c) => c.email),
    webhookHosts: Array.from(hosts),
  };
}

/**
 * What creating a station from a package will produce. A package dropped on a
 * panel that has never hosted the station cannot be diffed against anything, so
 * the preview states the counts and the values the *receiving* panel decides
 * for itself (they are never copied from the source, or two hosts would fight
 * over one port and one page address).
 */
export function describeCreation(
  bundle: TransferBundle,
  sections: TransferSection[]
): { sections: { section: TransferSection; label: string; count: number }[]; notes: string[] } {
  const chosen = new Set(sections);
  const rows = TRANSFER_SECTIONS.filter((section) => chosen.has(section)).map((section) => ({
    section,
    label: SECTION_LABELS[section],
    count: sectionCount(bundle.payload, section),
  }));
  const notes = [
    `A new ${bundle.payload.station.kind === "video" ? "live video" : "radio"} station will be created on this panel with its own listen port, source password and page address.`,
    "Media files are not part of a package — playlists fill in as their tracks are uploaded here.",
    "Shows are assigned to you, the importing account; assign other DJs afterwards.",
  ];
  if (bundle.secrets)
    notes.push(
      `The package carries secrets (${secretSections(bundle.payload)
        .map((s) => sectionLabel(s))
        .join(", ")}) and they will be written to the new station.`
    );
  if (bundle.payload.station.directoryOptIn)
    notes.push("The station is marked for the public directory — it appears on /stations once it is live.");
  return { sections: rows, notes };
}

// ---------------------------------------------------------------------------
// Building a payload
// ---------------------------------------------------------------------------

/**
 * Minimal structural view of a station row. The real Drizzle row satisfies it,
 * so building a package never needs a database connection to be tested.
 */
export type StationSource = {
  id: string;
  name: string;
  engine: string;
  kind: string;
  mount: string;
  timezone: string;
  bitrate: number;
  maxListeners: number;
  crossfade: number;
  normalize: boolean;
  noRepeatMinutes: number;
  subscriberOnly: boolean;
  ladder: string;
  recordShows: boolean;
  autodjEnabled: boolean;
  tagline: string;
  slug: string | null;
  accent: string;
  backgroundPreset: string | null;
  theme: string | null;
  genre: string;
  directoryOptIn: boolean;
  musesEnabled: boolean;
  musesSkin: string;
  musesVolume: number;
  musesAutoplay: boolean;
  socialFacebook: string | null;
  socialX: string | null;
  socialYoutube: string | null;
  socialInstagram: string | null;
  socialWebsite: string | null;
  soundcloudUrl: string | null;
  mixcloudUrl: string | null;
  soundcloudToken: string | null;
  mixcloudToken: string | null;
};

export type TransferSource = {
  station: StationSource;
  /** Schedule rows; `userId`/`djName` are dropped — presenter identity is per-host. */
  shows: { title: string; description: string; dayOfWeek: number; startMinute: number; endMinute: number }[];
  /** Playlists with their tracks resolved through the media library. */
  playlists: { name: string; tracks: TrackConfig[] }[];
  /** Rotation windows, already resolved to a playlist *name*. */
  rotation: RotationConfig[];
  webhooks: { url: string; events: string; enabled: boolean; secret: string | null }[];
  relays: { name: string; host: string; port: number; mount: string; password: string }[];
  website: WebsiteConfig | null;
  sitePages: SitePageConfig[];
  tiers: TierConfig[];
  crew: { email: string; role: string }[];
};

/**
 * Fold a full station snapshot into the payload shape. `includeSecrets` is the
 * only difference between "safe to hand to another host" and "everything" —
 * host-specific values (port, source password, stream key, status, logo files)
 * are never part of a package, because the receiving panel allocates its own.
 */
export function buildPayload(source: TransferSource, opts: { includeSecrets?: boolean } = {}): StationPayload {
  const secrets = opts.includeSecrets === true;
  const st = source.station;
  const station: StationConfig = {
    name: cleanText(st.name, MAX_NAME),
    // The package names the engine *family* (src/lib/engines.ts,
    // transferEngineValue): an Icecast KH station exports as Icecast, because the
    // host that opens the package may have only the distribution's Icecast 2 —
    // and a video station exports the ingest it was built on (MediaMTX, SRS, Red5 Free, Red5 Pro or NGINX RTMP).
    engine: transferEngineValue(st.engine, st.kind),
    kind: st.kind === "video" ? "video" : "audio",
    mount: cleanText(st.mount, 60) || "/stream",
    bitrate: clampInt(st.bitrate, 32, 320, 128),
    maxListeners: clampInt(st.maxListeners, 1, 10000, 100),
    crossfade: clampInt(st.crossfade, 0, 12, 0),
    normalize: !!st.normalize,
    noRepeatMinutes: clampInt(st.noRepeatMinutes, 0, 1440, 0),
    subscriberOnly: !!st.subscriberOnly,
    ladder: cleanText(st.ladder, 60),
    recordShows: !!st.recordShows,
    autodjEnabled: !!st.autodjEnabled,
    tagline: cleanText(st.tagline, 140),
    slug: st.slug ? cleanText(st.slug, 48) : null,
    accent: /^#[0-9a-fA-F]{6}$/.test(st.accent || "") ? st.accent.toLowerCase() : "#ff6a1a",
    backgroundPreset: st.backgroundPreset ? cleanText(st.backgroundPreset, 60) : null,
    theme: st.theme ? safeTheme(st.theme) : null,
    genre: cleanText(st.genre, 40),
    directoryOptIn: !!st.directoryOptIn,
    musesEnabled: !!st.musesEnabled,
    musesSkin: cleanText(st.musesSkin, 40) || "mcclean",
    musesVolume: clampInt(st.musesVolume, 0, 100, 80),
    musesAutoplay: !!st.musesAutoplay,
    socialFacebook: nullableUrl(st.socialFacebook),
    socialX: nullableUrl(st.socialX),
    socialYoutube: nullableUrl(st.socialYoutube),
    socialInstagram: nullableUrl(st.socialInstagram),
    socialWebsite: nullableUrl(st.socialWebsite),
    soundcloudUrl: nullableUrl(st.soundcloudUrl),
    mixcloudUrl: nullableUrl(st.mixcloudUrl),
  };
  // A secret field is either present with a value or absent entirely — never
  // null. That keeps the checksum stable across build/parse (an absent key and
  // a null one are not the same document) and keeps the "an omitted value is
  // never a deletion" rule meaningful on import.
  if (secrets) {
    if (st.soundcloudToken) station.soundcloudToken = st.soundcloudToken;
    if (st.mixcloudToken) station.mixcloudToken = st.mixcloudToken;
  }

  return {
    station,
    timezone: cleanText(st.timezone, 80) || "UTC",
    schedule: source.shows.slice(0, MAX_SCHEDULE).map((s) => ({
      title: cleanText(s.title, 80),
      description: cleanText(s.description, 500),
      dayOfWeek: clampInt(s.dayOfWeek, 0, 6, 0),
      startMinute: clampInt(s.startMinute, 0, 1439, 0),
      endMinute: clampInt(s.endMinute, 1, 1440, 1440),
    })),
    playlists: source.playlists.slice(0, MAX_PLAYLISTS).map((pl) => ({
      name: cleanText(pl.name, 80),
      tracks: pl.tracks.slice(0, MAX_PLAYLIST_TRACKS).map((t) => ({
        artist: cleanText(t.artist, 200),
        title: cleanText(t.title, 200),
        path: cleanText(t.path, 400),
      })),
    })),
    rotation: source.rotation.slice(0, MAX_ROTATION).map((r) => {
      // Carried through a transfer, because a rule that arrives without them
      // would quietly gain a daypart it never had (or lose "play it all"). An
      // always-on rule is written as the whole day it means, so the document
      // says the same thing the import side normalises it to — the bundle's
      // checksum is taken over these values, and a mismatch is a package that
      // refuses to load.
      const alwaysOn = r.alwaysOn === true;
      return {
        playlist: cleanText(r.playlist, 80),
        weight: clampInt(r.weight, 1, 100, 1),
        startMinute: alwaysOn ? 0 : clampInt(r.startMinute, 0, 1440, 0),
        endMinute: alwaysOn ? 1440 : clampInt(r.endMinute, 0, 1440, 1440),
        alwaysOn,
        queueWhole: r.queueWhole === true,
      };
    }),
    webhooks: source.webhooks.slice(0, MAX_WEBHOOKS).map((w) => {
      const hook: WebhookConfig = {
        url: cleanText(w.url, 500),
        events: cleanText(w.events, 60) || "track",
        enabled: w.enabled !== false,
      };
      if (secrets && w.secret) hook.secret = w.secret;
      return hook;
    }),
    relays: source.relays.slice(0, MAX_RELAYS).map((r) => {
      const relay: RelayConfig = {
        name: cleanText(r.name, MAX_NAME),
        host: cleanText(r.host, 200),
        port: clampInt(r.port, 1, 65535, 8000),
        mount: cleanText(r.mount, 60) || "/stream",
      };
      if (secrets && r.password) relay.password = r.password;
      return relay;
    }),
    website: source.website ? sanitizeWebsite(source.website) : null,
    sitePages: source.sitePages.slice(0, MAX_PAGES).map((p) => ({
      slug: cleanText(p.slug, 60),
      title: cleanText(p.title, MAX_PAGE_TITLE),
      body: cleanText(p.body, MAX_PAGE_BODY),
      position: clampInt(p.position, 0, 999, 0),
    })),
    tiers: source.tiers.slice(0, MAX_TIERS).map((t) => ({
      name: cleanText(t.name, 80),
      priceCents: clampInt(t.priceCents, 0, 100_000_00, 0),
      interval: t.interval === "year" ? "year" : "month",
      perks: cleanText(t.perks, 600),
      active: t.active !== false,
    })),
    crew: source.crew.slice(0, MAX_CREW).map((c) => ({
      email: cleanText(c.email, 200).toLowerCase(),
      role: "dj",
    })),
  };
}

/** Wrap a built payload in the versioned envelope, checksum included. */
export function buildBundle(
  source: TransferSource,
  opts: {
    includeSecrets?: boolean;
    panel?: string | null;
    now?: Date;
  } = {}
): TransferBundle {
  const payload = buildPayload(source, { includeSecrets: opts.includeSecrets });
  return {
    format: TRANSFER_FORMAT,
    version: TRANSFER_VERSION,
    exportedAt: (opts.now ?? new Date()).toISOString(),
    secrets: opts.includeSecrets === true,
    source: {
      panel: opts.panel ? cleanText(opts.panel, 200) : null,
      stationId: source.station.id,
      stationName: payload.station.name,
    },
    checksum: bundleChecksum(payload),
    payload,
  };
}

/**
 * sha256 over a canonical rendering of the payload: object keys sorted, so two
 * panels that build the same configuration always agree on the checksum, while
 * any edit to a value changes it.
 */
export function bundleChecksum(payload: unknown): string {
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

// ---------------------------------------------------------------------------
// Parsing an incoming package
// ---------------------------------------------------------------------------

export type ParseResult =
  | { ok: true; bundle: TransferBundle; warnings: string[] }
  | { ok: false; error: string };

/**
 * Accept a package handed to this panel — pasted, uploaded, or pulled from
 * another host's publish link — and turn it into a bundle this panel may apply.
 *
 * Errors are reserved for a document that cannot be imported at all (wrong
 * format, a newer revision, a broken or edited payload). Individual rows that
 * fail validation are dropped with a warning: one malformed show must not cost
 * the operator the other 30.
 */
export function parseBundle(raw: unknown): ParseResult {
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return { ok: false, error: "The package is empty — paste the JSON or choose the file." };
    if (text.length > MAX_BUNDLE_BYTES)
      return { ok: false, error: `That package is larger than ${Math.round(MAX_BUNDLE_BYTES / 1_000_000)} MB — refuse to parse it.` };
    try {
      raw = JSON.parse(text);
    } catch {
      return { ok: false, error: "That is not valid JSON — check that the whole package was copied." };
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { ok: false, error: "That is not a station package." };

  const doc = raw as Record<string, unknown>;
  if (doc.format !== TRANSFER_FORMAT)
    return { ok: false, error: "That file is not a LetsStreamIt station package." };
  const version = Number(doc.version);
  if (!Number.isInteger(version) || version < 1)
    return { ok: false, error: "The package has no usable format version." };
  if (version > TRANSFER_VERSION)
    return {
      ok: false,
      error: `That package was written by a newer panel (format v${version}; this panel reads v${TRANSFER_VERSION}). Update this server first.`,
    };

  const warnings: string[] = [];
  const payloadRaw = doc.payload;
  if (!payloadRaw || typeof payloadRaw !== "object" || Array.isArray(payloadRaw))
    return { ok: false, error: "The package has no payload — it looks truncated." };
  const p = payloadRaw as Record<string, unknown>;

  const station = parseStation(p.station, warnings);
  if (!station) return { ok: false, error: "The package does not carry a usable station configuration." };

  const payload: StationPayload = {
    station,
    timezone: cleanText(p.timezone, 80) || "UTC",
    schedule: parseList(p.schedule, warnings, "schedule entry", MAX_SCHEDULE, parseShow),
    playlists: parseList(p.playlists, warnings, "playlist", MAX_PLAYLISTS, parsePlaylist),
    rotation: parseList(p.rotation, warnings, "rotation rule", MAX_ROTATION, parseRotation),
    webhooks: parseList(p.webhooks, warnings, "webhook", MAX_WEBHOOKS, parseWebhook),
    relays: parseList(p.relays, warnings, "relay node", MAX_RELAYS, parseRelay),
    website: parseWebsite(p.website, warnings),
    sitePages: parseList(p.sitePages, warnings, "website page", MAX_PAGES, parseSitePage),
    tiers: parseList(p.tiers, warnings, "membership tier", MAX_TIERS, parseTier),
    crew: parseList(p.crew, warnings, "crew invite", MAX_CREW, parseCrew),
  };

  const declared = typeof doc.checksum === "string" ? doc.checksum.trim().toLowerCase() : "";
  const actual = bundleChecksum(payload);
  if (!declared) {
    warnings.push("The package carries no checksum — it was hand-written or produced by an older tool.");
  } else if (declared !== actual) {
    return {
      ok: false,
      error:
        "The package does not match its own checksum — it was edited or truncated in transit. Import it unchanged, or re-export it.",
    };
  }

  const secrets = doc.secrets === true || hasSecrets(payload);
  const source = (doc.source && typeof doc.source === "object" ? doc.source : {}) as Record<string, unknown>;
  const bundle: TransferBundle = {
    format: TRANSFER_FORMAT,
    version,
    exportedAt: typeof doc.exportedAt === "string" && doc.exportedAt ? doc.exportedAt : new Date(0).toISOString(),
    secrets,
    source: {
      panel: typeof source.panel === "string" && source.panel ? source.panel.slice(0, 200) : null,
      stationId: typeof source.stationId === "string" ? source.stationId.slice(0, 64) : "",
      stationName: typeof source.stationName === "string" ? source.stationName.slice(0, MAX_NAME) : station.name,
    },
    checksum: declared || actual,
    payload,
  };
  return { ok: true, bundle, warnings };
}

/** True when a payload still carries any value we call a secret. */
export function hasSecrets(payload: StationPayload): boolean {
  if (payload.station.soundcloudToken || payload.station.mixcloudToken) return true;
  if (payload.webhooks.some((h) => h.secret)) return true;
  return payload.relays.some((r) => r.password);
}

/** Sections listed in a payload that carry secrets — shown as a warning. */
export function secretSections(payload: StationPayload): TransferSection[] {
  const out: TransferSection[] = [];
  if (payload.station.soundcloudToken || payload.station.mixcloudToken) out.push("station");
  if (payload.webhooks.some((h) => h.secret)) out.push("webhooks");
  if (payload.relays.some((r) => r.password)) out.push("relays");
  return out;
}

/** Strip every secret from a payload (used by publish links that must not carry them). */
export function withoutSecrets(payload: StationPayload): StationPayload {
  const clone: StationPayload = JSON.parse(JSON.stringify(payload)) as StationPayload;
  delete clone.station.soundcloudToken;
  delete clone.station.mixcloudToken;
  for (const hook of clone.webhooks) delete hook.secret;
  for (const relay of clone.relays) delete relay.password;
  return clone;
}

// ---------------------------------------------------------------------------
// The import plan
// ---------------------------------------------------------------------------

/** A media row as the matcher sees it (id + the identity written to disk). */
export type MediaRef = { id: string; path: string; title: string | null; artist: string | null };

export type PlanAction = "add" | "update" | "keep";
export type PlanEntry = { action: PlanAction; key: string; label: string; detail: string };
export type SectionPlan = {
  section: TransferSection;
  label: string;
  entries: PlanEntry[];
  counts: { add: number; update: number; keep: number };
};

export type TrackOutcome = {
  total: number;
  matched: number;
  missing: number;
  /** Titles of tracks the receiving library does not have (capped for display). */
  missingTitles: string[];
  /** Matched track → local media id, for the apply pass. */
  matches: { track: TrackConfig; mediaId: string }[];
};

export type ImportPlan = {
  sections: SectionPlan[];
  totals: { add: number; update: number; keep: number };
  warnings: string[];
  tracks: TrackOutcome;
  includesSecrets: boolean;
};

/** The payload *as the target station looks now* — same shape, so it can diff. */
export type ExistingPayload = StationPayload;

/**
 * Compare a package against the station it would land on and describe every
 * change. Nothing is written here: the plan is what the operator approves, and
 * the apply pass re-derives the same decisions from the same inputs.
 *
 * The matching keys are deliberately human ones (a show's title and slot, a
 * playlist's name, a webhook's URL and events, a page's slug): re-importing an
 * updated package updates rows instead of duplicating them.
 */
export function diffImport(
  bundle: TransferBundle,
  existing: ExistingPayload,
  opts: { media?: MediaRef[]; takenSlugs?: string[] } = {}
): ImportPlan {
  const p = bundle.payload;
  const warnings: string[] = [];
  const sections: SectionPlan[] = [];

  const stationEntries = diffStation(p.station, existing.station, warnings, opts.takenSlugs ?? []);
  // The timezone travels with the station section: weekly times are wall-clock,
  // so importing a schedule without its timezone would move every show.
  stationEntries.push(
    p.timezone === existing.timezone
      ? { action: "keep", key: "timezone", label: "Station timezone", detail: "already matches" }
      : {
          action: "update",
          key: "timezone",
          label: "Station timezone",
          detail: `${display(existing.timezone)} → ${display(p.timezone)}`,
        }
  );
  sections.push({
    section: "station",
    label: SECTION_LABELS.station,
    entries: stationEntries,
    counts: { add: 0, update: 0, keep: 0 },
  });
  sections.push(diffList("schedule", p.schedule, existing.schedule, showKey, showLabel, showDetail));
  sections.push(diffList("playlists", p.playlists, existing.playlists, playlistKey, playlistLabel, playlistDetail));
  sections.push(diffList("rotation", p.rotation, existing.rotation, rotationKey, rotationLabel, rotationDetail));
  sections.push({
    section: "webhooks",
    label: SECTION_LABELS.webhooks,
    entries: diffWebhooks(p.webhooks, existing.webhooks, warnings),
    counts: { add: 0, update: 0, keep: 0 },
  });
  sections.push({
    section: "relays",
    label: SECTION_LABELS.relays,
    entries: diffRelays(p.relays, existing.relays),
    counts: { add: 0, update: 0, keep: 0 },
  });
  sections.push({
    section: "website",
    label: SECTION_LABELS.website,
    entries: diffWebsite(p.website, existing.website),
    counts: { add: 0, update: 0, keep: 0 },
  });
  sections.push(diffList("sitePages", p.sitePages, existing.sitePages, pageKey, pageLabel, pageDetail));
  sections.push(diffList("tiers", p.tiers, existing.tiers, tierKey, tierLabel, tierDetail));
  sections.push(diffList("crew", p.crew, existing.crew, crewKey, crewLabel, crewDetail));

  const tracks = matchTracks(
    p.playlists.flatMap((pl) => pl.tracks),
    opts.media ?? []
  );
  if (tracks.missing > 0)
    warnings.push(
      `${tracks.missing} of ${tracks.total} playlist track(s) are not in this station's library; those playlists keep the tracks that do match.`
    );
  if (p.playlists.length > 0 && (opts.media ?? []).length === 0)
    warnings.push("This station's media library is empty, so playlist tracks cannot be matched yet.");
  if (bundle.secrets) {
    const where = secretSections(p);
    warnings.push(
      `The package carries secrets (${where.map((s) => sectionLabel(s)).join(", ")}). Only import packages you trust.`
    );
  }
  if (p.crew.length > 0)
    warnings.push("Crew entries become invites on this panel — they never grant access to the exported station.");

  const counts = (entries: PlanEntry[]) => ({
    add: entries.filter((e) => e.action === "add").length,
    update: entries.filter((e) => e.action === "update").length,
    keep: entries.filter((e) => e.action === "keep").length,
  });
  for (const section of sections) section.counts = counts(section.entries);
  const totals = { add: 0, update: 0, keep: 0 };
  for (const section of sections) {
    totals.add += section.counts.add;
    totals.update += section.counts.update;
    totals.keep += section.counts.keep;
  }
  return { sections, totals, warnings, tracks, includesSecrets: bundle.secrets };
}

/** Keep only the sections the operator selected (an empty selection keeps none). */
export function selectSections(plan: ImportPlan, sections: TransferSection[]): ImportPlan {
  const wanted = new Set(sections);
  const kept = plan.sections.filter((s) => wanted.has(s.section));
  const totals = { add: 0, update: 0, keep: 0 };
  for (const section of kept) {
    totals.add += section.counts.add;
    totals.update += section.counts.update;
    totals.keep += section.counts.keep;
  }
  return { ...plan, sections: kept, totals };
}

const STATION_FIELDS: { key: keyof StationConfig; label: string }[] = [
  { key: "name", label: "Station name" },
  { key: "engine", label: "Streaming engine" },
  { key: "kind", label: "Station type" },
  { key: "mount", label: "Mount point" },
  { key: "bitrate", label: "AutoDJ bitrate" },
  { key: "maxListeners", label: "Max listeners" },
  { key: "crossfade", label: "Crossfade" },
  { key: "normalize", label: "Loudness normalisation" },
  { key: "noRepeatMinutes", label: "No-repeat window" },
  { key: "subscriberOnly", label: "Subscriber-only stream" },
  { key: "ladder", label: "Bitrate ladder" },
  { key: "recordShows", label: "Record every broadcast" },
  { key: "autodjEnabled", label: "AutoDJ armed" },
  { key: "tagline", label: "Tagline" },
  { key: "slug", label: "Page address" },
  { key: "accent", label: "Accent colour" },
  { key: "backgroundPreset", label: "Background preset" },
  { key: "theme", label: "Public page theme" },
  { key: "genre", label: "Genre" },
  { key: "directoryOptIn", label: "Listed in the directory" },
  { key: "musesEnabled", label: "Muses player" },
  { key: "musesSkin", label: "Muses skin" },
  { key: "musesVolume", label: "Muses volume" },
  { key: "musesAutoplay", label: "Muses autoplay" },
  { key: "socialFacebook", label: "Facebook link" },
  { key: "socialX", label: "X link" },
  { key: "socialYoutube", label: "YouTube link" },
  { key: "socialInstagram", label: "Instagram link" },
  { key: "socialWebsite", label: "Website link" },
  { key: "soundcloudUrl", label: "SoundCloud link" },
  { key: "mixcloudUrl", label: "Mixcloud link" },
  { key: "soundcloudToken", label: "SoundCloud token" },
  { key: "mixcloudToken", label: "Mixcloud token" },
];

function diffStation(
  incoming: StationConfig,
  current: StationConfig,
  warnings: string[],
  takenSlugs: string[]
): PlanEntry[] {
  const entries: PlanEntry[] = [];
  for (const { key, label } of STATION_FIELDS) {
    const next = incoming[key];
    if (next === undefined) continue;
    const now = current[key];
    if (equal(now, next)) {
      entries.push({ action: "keep", key, label, detail: "already matches" });
      continue;
    }
    let detail = `${display(now)} → ${display(next)}`;
    if (key === "slug") {
      const wanted = typeof next === "string" ? next : "";
      if (wanted && takenSlugs.includes(wanted)) {
        const free = suggestSlug(wanted, takenSlugs);
        detail = `${wanted} is taken on this panel — will use ${free}`;
        warnings.push(`Page address “${wanted}” is already used here; the import will use “${free}”.`);
      }
    }
    entries.push({ action: "update", key: String(key), label, detail });
  }
  return entries;
}

function diffList<T>(
  section: TransferSection,
  incoming: T[],
  current: T[],
  keyOf: (row: T) => string,
  labelOf: (row: T) => string,
  detailOf: (row: T) => string
): SectionPlan {
  const byKey = new Map(current.map((row) => [keyOf(row), row]));
  const entries: PlanEntry[] = incoming.map((row) => {
    const key = keyOf(row);
    const existing = byKey.get(key);
    if (!existing) return { action: "add", key, label: labelOf(row), detail: detailOf(row) };
    if (equal(existing, row))
      return { action: "keep", key, label: labelOf(row), detail: "already up to date" };
    return { action: "update", key, label: labelOf(row), detail: detailOf(row) };
  });
  return { section, label: SECTION_LABELS[section], entries, counts: { add: 0, update: 0, keep: 0 } };
}

function diffWebhooks(incoming: WebhookConfig[], current: WebhookConfig[], warnings: string[]): PlanEntry[] {
  const byKey = new Map(current.map((row) => [webhookKey(row), row]));
  return incoming.map((row) => {
    const key = webhookKey(row);
    const existing = byKey.get(key);
    const label = hostOf(row.url) || row.url;
    const events = row.events || "track";
    if (!existing) return { action: "add", key, label, detail: `${events} events` };
    // A secret is compared only when the package carries one: an export without
    // secrets must never blank a stored signing secret on the receiving panel.
    const secretSame = row.secret === undefined || existing.secret === row.secret;
    if (existing.enabled === row.enabled && existing.events === row.events && secretSame)
      return { action: "keep", key, label, detail: "already up to date" };
    if (row.secret === undefined && existing.secret)
      warnings.push(`The package has no signing secret for ${label}; the stored one is kept.`);
    return { action: "update", key, label, detail: `${events} events, ${row.enabled ? "enabled" : "disabled"}` };
  });
}

/**
 * Relays compare on the node they point at, never on the password: the password
 * is derived from the *receiving* station's source password on apply (see
 * src/lib/relays.ts), so a difference there means nothing to the operator.
 */
function diffRelays(incoming: RelayConfig[], current: RelayConfig[]): PlanEntry[] {
  const byKey = new Map(current.map((row) => [relayKey(row), row]));
  return incoming.map((row) => {
    const key = relayKey(row);
    const existing = byKey.get(key);
    const label = relayLabel(row);
    if (!existing) return { action: "add", key, label, detail: relayDetail(row) };
    const same = existing.name === row.name && existing.mount === row.mount;
    return same
      ? { action: "keep", key, label, detail: "already up to date" }
      : { action: "update", key, label, detail: relayDetail(row) };
  });
}

function diffWebsite(incoming: WebsiteConfig | null, current: WebsiteConfig | null): PlanEntry[] {
  const rows: PlanEntry[] = [];
  if (!incoming) return rows;
  if (!current) return [{ action: "add", key: "website", label: "DJ website", detail: "create the site" }];
  const changed: string[] = [];
  for (const key of ["enabled", "headline", "intro", "about", "genres", "contactEmail", "bookingNote", "showSchedule", "showEpisodes", "showDownloads", "links"] as const) {
    if (!equal(current[key], incoming[key])) changed.push(key);
  }
  if (changed.length === 0)
    return [{ action: "keep", key: "website", label: "DJ website", detail: "already up to date" }];
  return [{ action: "update", key: "website", label: "DJ website", detail: `${changed.length} field(s): ${changed.join(", ")}` }];
}

const showKey = (s: ShowConfig) => `${s.dayOfWeek}:${s.startMinute}:${s.title.toLowerCase()}`;
const showLabel = (s: ShowConfig) => s.title;
const showDetail = (s: ShowConfig) => `${DAY_NAMES[s.dayOfWeek] ?? "?"} ${fmtMinute(s.startMinute)}–${fmtMinute(s.endMinute)}`;

const playlistKey = (p: PlaylistConfig) => p.name.toLowerCase();
const playlistLabel = (p: PlaylistConfig) => p.name;
const playlistDetail = (p: PlaylistConfig) => `${p.tracks.length} track(s)`;

const rotationKey = (r: RotationConfig) => `${r.playlist.toLowerCase()}:${r.startMinute}:${r.endMinute}`;
const rotationLabel = (r: RotationConfig) => r.playlist;
const rotationDetail = (r: RotationConfig) =>
  `weight ${r.weight}, ${r.alwaysOn ? "always on" : `${fmtMinute(r.startMinute)}–${fmtMinute(r.endMinute)}`}${r.queueWhole ? ", whole playlist" : ""}`;

const relayKey = (r: RelayConfig) => `${r.host.toLowerCase()}:${r.port}${r.mount}`;
const relayLabel = (r: RelayConfig) => r.name || r.host;
const relayDetail = (r: RelayConfig) => `${r.host}:${r.port}${r.mount}`;

const pageKey = (p: SitePageConfig) => p.slug.toLowerCase();
const pageLabel = (p: SitePageConfig) => p.title || p.slug;
const pageDetail = (p: SitePageConfig) => `/${p.slug}`;

const tierKey = (t: TierConfig) => t.name.toLowerCase();
const tierLabel = (t: TierConfig) => t.name;
const tierDetail = (t: TierConfig) => `${(t.priceCents / 100).toFixed(2)}/${t.interval}`;

const crewKey = (c: CrewConfig) => c.email.toLowerCase();
const crewLabel = (c: CrewConfig) => c.email;
const crewDetail = (c: CrewConfig) => `invite ${c.email} as DJ`;

const webhookKey = (w: WebhookConfig) => `${w.url}|${w.events}`;

export const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function fmtMinute(minute: number): string {
  const h = Math.floor(minute / 60) % 24;
  const m = minute % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------
// Playlist track matching
// ---------------------------------------------------------------------------

/**
 * Playlists travel as track identities (artist/title/path), never as audio. On
 * import each track is matched against the receiving library — the stored path
 * first (a package re-imported onto the same box matches exactly), then the
 * normalised artist+title, then the title alone. Unmatched tracks are reported
 * and skipped instead of silently vanishing.
 */
export function matchTracks(tracks: TrackConfig[], media: MediaRef[]): TrackOutcome {
  const byPath = new Map<string, string>();
  const byTitle = new Map<string, string[]>();
  for (const file of media) {
    byPath.set(normalizePath(file.path), file.id);
    const key = trackKey(file.artist, file.title ?? "");
    if (!key) continue;
    const list = byTitle.get(key);
    if (list) list.push(file.id);
    else byTitle.set(key, [file.id]);
  }
  const matches: { track: TrackConfig; mediaId: string }[] = [];
  const missingTitles: string[] = [];
  let missing = 0;
  const used = new Set<string>();
  for (const track of tracks) {
    const direct = byPath.get(normalizePath(track.path));
    const candidates = direct ? [direct] : byTitle.get(trackKey(track.artist, track.title)) ?? [];
    const mediaId = candidates.find((id) => !used.has(id));
    if (mediaId) {
      used.add(mediaId);
      matches.push({ track, mediaId });
    } else {
      missing += 1;
      const label = [track.artist, track.title].filter(Boolean).join(" – ") || track.path;
      if (missingTitles.length < 12) missingTitles.push(label);
    }
  }
  return { total: tracks.length, matched: matches.length, missing, missingTitles, matches };
}

/** Paths compare without their directory prefix or extension noise. */
export function normalizePath(value: string): string {
  return value
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .pop()!
    .toLowerCase();
}

/** "Artist – Title" in any punctuation/spacing becomes one comparable key. */
export function trackKey(artist: string | null | undefined, title: string | null | undefined): string {
  const part = (value: string | null | undefined) =>
    (value ?? "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const a = part(artist);
  const t = part(title);
  if (!t) return "";
  return a ? `${a}|${t}` : `|${t}`;
}

// ---------------------------------------------------------------------------
// Slugs
// ---------------------------------------------------------------------------

/**
 * A package carries the station's public page address. Another panel may
 * already serve it, so the importer suggests the next free variant instead of
 * failing or silently stealing a URL (`/my-station-2`).
 */
export function suggestSlug(desired: string, taken: string[]): string {
  const base =
    desired
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "station";
  const used = new Set(taken.map((s) => s.toLowerCase()));
  if (!used.has(base)) return base;
  for (let n = 2; n < 200; n += 1) {
    const candidate = `${base.slice(0, 44)}-${n}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${base.slice(0, 40)}-${Date.now().toString(36)}`;
}

// ---------------------------------------------------------------------------
// Field validation helpers
// ---------------------------------------------------------------------------

function parseStation(raw: unknown, warnings: string[]): StationConfig | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  const name = cleanText(s.name, MAX_NAME);
  if (!name) return null;
  const theme = s.theme === null || s.theme === undefined || s.theme === "" ? null : safeTheme(s.theme);
  if (s.theme && !theme) warnings.push("The package's page theme is not a known preset; the station default will be used.");
  return {
    name,
    engine: transferEngineValue(cleanText(s.engine, 20), s.kind),
    kind: s.kind === "video" ? "video" : "audio",
    mount: cleanText(s.mount, 60) || "/stream",
    bitrate: clampInt(s.bitrate, 32, 320, 128),
    maxListeners: clampInt(s.maxListeners, 1, 10000, 100),
    crossfade: clampInt(s.crossfade, 0, 12, 0),
    normalize: s.normalize === true,
    noRepeatMinutes: clampInt(s.noRepeatMinutes, 0, 1440, 0),
    subscriberOnly: s.subscriberOnly === true,
    ladder: cleanText(s.ladder, 60),
    recordShows: s.recordShows === true,
    autodjEnabled: s.autodjEnabled === true,
    tagline: cleanText(s.tagline, 140),
    slug: s.slug ? cleanText(s.slug, 48) : null,
    accent: /^#[0-9a-fA-F]{6}$/.test(typeof s.accent === "string" ? s.accent : "") ? (s.accent as string).toLowerCase() : "#ff6a1a",
    backgroundPreset: s.backgroundPreset ? cleanText(s.backgroundPreset, 60) : null,
    theme,
    genre: cleanText(s.genre, 40),
    directoryOptIn: s.directoryOptIn === true,
    musesEnabled: s.musesEnabled === true,
    musesSkin: cleanText(s.musesSkin, 40) || "mcclean",
    musesVolume: clampInt(s.musesVolume, 0, 100, 80),
    musesAutoplay: s.musesAutoplay === true,
    socialFacebook: nullableUrl(s.socialFacebook),
    socialX: nullableUrl(s.socialX),
    socialYoutube: nullableUrl(s.socialYoutube),
    socialInstagram: nullableUrl(s.socialInstagram),
    socialWebsite: nullableUrl(s.socialWebsite),
    soundcloudUrl: nullableUrl(s.soundcloudUrl),
    mixcloudUrl: nullableUrl(s.mixcloudUrl),
    soundcloudToken: typeof s.soundcloudToken === "string" && s.soundcloudToken ? s.soundcloudToken.slice(0, 500) : undefined,
    mixcloudToken: typeof s.mixcloudToken === "string" && s.mixcloudToken ? s.mixcloudToken.slice(0, 500) : undefined,
  };
}

function parseShow(raw: unknown): ShowConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  const title = cleanText(s.title, 80);
  const dayOfWeek = clampInt(s.dayOfWeek, -1, 7, -1);
  const startMinute = clampInt(s.startMinute, -1, 1440, -1);
  const endMinute = clampInt(s.endMinute, -1, 1440, -1);
  if (!title || dayOfWeek < 0 || startMinute < 0 || endMinute <= startMinute) return null;
  return {
    title,
    description: cleanText(s.description, 500),
    dayOfWeek,
    startMinute,
    endMinute,
  };
}

function parsePlaylist(raw: unknown): PlaylistConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  const name = cleanText(p.name, 80);
  if (!name) return null;
  const tracks = (Array.isArray(p.tracks) ? p.tracks : [])
    .slice(0, MAX_PLAYLIST_TRACKS)
    .map((entry) => {
      if (!entry || typeof entry !== "object") return null;
      const t = entry as Record<string, unknown>;
      const title = cleanText(t.title, 200);
      const path = cleanText(t.path, 400);
      if (!title && !path) return null;
      return { artist: cleanText(t.artist, 200), title, path };
    })
    .filter((t): t is TrackConfig => t !== null);
  return { name, tracks };
}

function parseRotation(raw: unknown): RotationConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const playlist = cleanText(r.playlist, 80);
  if (!playlist) return null;
  const alwaysOn = r.alwaysOn === true;
  const startMinute = clampInt(r.startMinute, 0, 1440, 0);
  const endMinute = clampInt(r.endMinute, 0, 1440, 1440);
  // An always-on rule has no daypart to be malformed: 0 → 1440 is what it means,
  // and a payload that says "always on" with anything else is normalised to it
  // rather than refused.
  if (alwaysOn) {
    return { playlist, weight: clampInt(r.weight, 1, 100, 1), startMinute: 0, endMinute: 1440, alwaysOn: true, queueWhole: r.queueWhole === true };
  }
  if (endMinute <= startMinute) return null;
  // `alwaysOn` is spelled out even when false: the bundle's checksum is taken
  // over this exact object, so a key that build writes and parse omits would
  // make every package fail to verify on arrival.
  return {
    playlist,
    weight: clampInt(r.weight, 1, 100, 1),
    startMinute,
    endMinute,
    alwaysOn: false,
    queueWhole: r.queueWhole === true,
  };
}

function parseWebhook(raw: unknown): WebhookConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const w = raw as Record<string, unknown>;
  const url = normalizeHttpUrl(w.url);
  if (!url) return null;
  const events = cleanText(w.events, 60) || "track";
  const hook: WebhookConfig = { url, events, enabled: w.enabled !== false };
  if (typeof w.secret === "string" && w.secret) hook.secret = w.secret.slice(0, 500);
  return hook;
}

function parseRelay(raw: unknown): RelayConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const host = cleanText(r.host, 200);
  if (!host || /[\s/]/.test(host)) return null;
  const relay: RelayConfig = {
    name: cleanText(r.name, MAX_NAME) || host,
    host,
    port: clampInt(r.port, 1, 65535, 8000),
    mount: cleanText(r.mount, 60) || "/stream",
  };
  if (typeof r.password === "string" && r.password) relay.password = r.password.slice(0, 200);
  return relay;
}

function parseWebsite(raw: unknown, warnings: string[]): WebsiteConfig | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const w = raw as Record<string, unknown>;
  const links = parseLinks(w.links, MAX_LINKS);
  if (Array.isArray(w.links) && links.length !== w.links.length)
    warnings.push("Some website links were dropped (they must be http(s) URLs with a label).");
  return {
    enabled: w.enabled === true,
    headline: cleanText(w.headline, MAX_HEADLINE),
    intro: cleanText(w.intro, MAX_INTRO),
    about: cleanText(w.about, MAX_ABOUT),
    genres: parseGenres(cleanText(w.genres, 200)).join(", ").slice(0, MAX_GENRES * (MAX_GENRE + 2)),
    contactEmail: validEmail(cleanText(w.contactEmail, MAX_EMAIL)) ? cleanText(w.contactEmail, MAX_EMAIL) : "",
    bookingNote: cleanText(w.bookingNote, MAX_BOOKING_NOTE),
    showSchedule: w.showSchedule !== false,
    showEpisodes: w.showEpisodes !== false,
    showDownloads: w.showDownloads !== false,
    links,
  };
}

function parseSitePage(raw: unknown): SitePageConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  const slug = cleanText(p.slug, 60);
  if (!slug || !validPageSlug(slug)) return null;
  const title = cleanText(p.title, MAX_PAGE_TITLE) || slug;
  return { slug, title, body: cleanText(p.body, MAX_PAGE_BODY), position: clampInt(p.position, 0, 999, 0) };
}

function parseTier(raw: unknown): TierConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  const name = cleanText(t.name, 80);
  if (!name) return null;
  return {
    name,
    priceCents: clampInt(t.priceCents, 0, 100_000_00, 0),
    interval: t.interval === "year" ? "year" : "month",
    perks: cleanText(t.perks, 600),
    active: t.active !== false,
  };
}

function parseCrew(raw: unknown): CrewConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  const email = cleanText(c.email, 200).toLowerCase();
  if (!validEmail(email)) return null;
  return { email, role: "dj" };
}

/** Parse an array section, dropping (and reporting) individual bad rows. */
function parseList<T>(
  raw: unknown,
  warnings: string[],
  noun: string,
  cap: number,
  parse: (entry: unknown) => T | null
): T[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    warnings.push(`The package's ${noun} list is not a list and was ignored.`);
    return [];
  }
  const out: T[] = [];
  let dropped = 0;
  for (const entry of raw.slice(0, cap)) {
    const row = parse(entry);
    if (row) out.push(row);
    else dropped += 1;
  }
  const overflow = Math.max(0, raw.length - cap);
  if (dropped) warnings.push(`${dropped} ${noun}(s) were not usable and were skipped.`);
  if (overflow) warnings.push(`${overflow} ${noun}(s) beyond the limit of ${cap} were skipped.`);
  return out;
}

/** Keep a serialised theme only when it is a preset this panel knows. */
export function safeTheme(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  const parsed = parseThemeConfig(value);
  if (!parsed) return null;
  return serializeThemeConfig(parsed);
}

function sanitizeWebsite(site: WebsiteConfig): WebsiteConfig {
  return {
    enabled: !!site.enabled,
    headline: cleanText(site.headline, MAX_HEADLINE),
    intro: cleanText(site.intro, MAX_INTRO),
    about: cleanText(site.about, MAX_ABOUT),
    genres: parseGenres(site.genres).join(", "),
    contactEmail: validEmail(site.contactEmail) ? site.contactEmail : "",
    bookingNote: cleanText(site.bookingNote, MAX_BOOKING_NOTE),
    showSchedule: site.showSchedule !== false,
    showEpisodes: site.showEpisodes !== false,
    showDownloads: site.showDownloads !== false,
    links: parseLinks(site.links, MAX_LINKS),
  };
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function nullableUrl(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  return normalizeHttpUrl(value) ?? null;
}

/** Structural equality over JSON values (objects compared key by key). */
export function equal(a: unknown, b: unknown): boolean {
  return canonicalJson(a ?? null) === canonicalJson(b ?? null);
}

/** How a value reads in a plan line. */
function display(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "on" : "off";
  const text = String(value);
  return text.length > 48 ? `${text.slice(0, 45)}…` : text;
}
