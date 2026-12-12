import {
  bigint,
  bigserial,
  boolean,
  date,
  index,
  integer,
  jsonb,
  primaryKey,
  real,
  text,
  timestamp,
  uuid,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { pgTable } from "drizzle-orm/pg-core";

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    name: text("name").notNull().default(""),
    role: text("role").notNull().default("user"), // 'user' | 'dj' | 'admin'
    suspended: boolean("suspended").notNull().default(false),
    emailVerified: boolean("email_verified").notNull().default(false),
    /**
     * Streaming server an administrator assigned to this account: the audio
     * engine its new radio stations are built on. Empty means the account picks
     * from every engine the server has, which is what every account did before
     * this column existed — and existing stations keep the engine they were
     * created on either way.
     */
    streamingEngine: text("streaming_engine").notNull().default(""),
    bio: text("bio").notNull().default(""),
    /**
     * Base URL this account's own code calls the panel's API on
     * (/dashboard/api). Empty = the panel's own origin. Stored per account
     * rather than per install because the address that works for one person's
     * tooling (a reverse proxy, a second hostname) need not be the one the
     * admin configured for the panel itself.
     */
    apiBaseUrl: text("api_base_url").notNull().default(""),
    // Optional TOTP second factor (RFC 6238). `totpEnabled` only becomes true
    // once a generated code has been confirmed, so a half-finished setup cannot
    // lock the account out; the secret is never returned once confirmed.
    totpSecret: text("totp_secret"),
    totpEnabled: boolean("totp_enabled").notNull().default(false),
    totpConfirmedAt: timestamp("totp_confirmed_at", { withTimezone: true }),
    /** Counter of the last accepted code — makes each code single-use. */
    totpLastStep: bigint("totp_last_step", { mode: "number" }),
    /** JSON array of SHA-256 hashes of single-use recovery codes; never the codes. */
    totpRecoveryCodes: text("totp_recovery_codes"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [uniqueIndex("users_email_idx").on(t.email)]
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    userAgent: text("user_agent"),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("sessions_user_idx").on(t.userId)]
);

export const tokens = pgTable(
  "tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    purpose: text("purpose").notNull(), // 'verify' | 'reset' | 'totp' (a pending second factor)
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("tokens_user_idx").on(t.userId)]
);

export const stations = pgTable(
  "stations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    engine: text("engine").notNull().default("icecast"), // 'icecast' | 'shoutcast'
    kind: text("kind").notNull().default("audio"), // 'audio' | 'video'
    // RTMP publish secret for video stations (MediaMTX path auth, SRS on_publish,
    // or Red5 Pro's round-trip validator).
    streamKey: text("stream_key"),
    mount: text("mount").notNull().default("/stream"),
    port: integer("port").notNull(),
    sourcePassword: text("source_password").notNull(),
    autodjEnabled: boolean("autodj_enabled").notNull().default(false),
    status: text("status").notNull().default("stopped"), // 'running' | 'stopped' | 'error'
    maxListeners: integer("max_listeners").notNull().default(100),
    // AutoDJ encode bitrate in kbps — fed to the Liquidsoap MP3 encoder.
    bitrate: integer("bitrate").notNull().default(128),
    // HD sound: pins the encode to 320 kbps / 48 kHz stereo (see stationBitrate
    // and mp3Encoder in src/lib/streams.ts, and HD_BITRATE in station-limits).
    hdAudio: boolean("hd_audio").notNull().default(false),
    // Per-station disk allocation in MB for this station's media library. NULL
    // is "use the server-wide quota" (Admin → Server settings, or
    // MEDIA_QUOTA_MB), which is what every station predating this column keeps.
    diskQuotaMb: integer("disk_quota_mb"),
    // Playback polish (0 = off).
    crossfade: integer("crossfade").notNull().default(0),
    normalize: boolean("normalize").notNull().default(false),
    noRepeatMinutes: integer("no_repeat_minutes").notNull().default(0),
    timezone: text("timezone").notNull().default("UTC"),
    // Access: only signed-in subscribers may use the stream proxy.
    subscriberOnly: boolean("subscriber_only").notNull().default(false),
    // Bitrate ladder: csv of extra kbps renditions ('' = off).
    ladder: text("ladder").notNull().default(""),
    // Record every broadcast to an episode archive.
    recordShows: boolean("record_shows").notNull().default(false),
    // Listener shoutbox (drizzle/0045_shoutbox.sql). Off until the owner asks
    // for it, and pre-moderated when switched on: `chat_enabled`'s old DEFAULT
    // true was the removed feature's, and the migration resets it.
    chatEnabled: boolean("chat_enabled").notNull().default(false),
    chatModeration: text("chat_moderation").notNull().default("all"), // 'all' | 'off'
    chatSlowMode: integer("chat_slow_mode").notNull().default(10),
    chatUsername: text("chat_username").notNull().default(""),
    lastError: text("last_error"),
    // Public landing page branding
    slug: text("slug"),
    tagline: text("tagline").notNull().default(""),
    accent: text("accent").notNull().default("#ff6a1a"),
    logoPath: text("logo_path"),
    backgroundPath: text("background_path"),
    backgroundPreset: text("background_preset"),
    // Public page theme preset (serialised ThemeConfig, '' / NULL = station default).
    theme: text("theme"),
    // Public directory (src/app/stations): genre shown next to the station and
    // an explicit opt-in, so no station is listed without its owner asking.
    genre: text("genre").notNull().default(""),
    directoryOptIn: boolean("directory_opt_in").notNull().default(false),
    // Muses Radio Player (https://www.muses.org) embed settings.
    musesEnabled: boolean("muses_enabled").notNull().default(false),
    musesSkin: text("muses_skin").notNull().default("mcclean"),
    musesVolume: integer("muses_volume").notNull().default(80),
    musesAutoplay: boolean("muses_autoplay").notNull().default(false),
    // Social & website links shown on the public landing page.
    socialFacebook: text("social_facebook"),
    socialX: text("social_x"),
    socialYoutube: text("social_youtube"),
    socialInstagram: text("social_instagram"),
    socialWebsite: text("social_website"),
    // SoundCloud & Mixcloud (features 14/15, src/lib/music-platforms.ts).
    // The URLs are public (embedded on the landing page); the optional tokens
    // are only used to publish the station's own recordings to that account and
    // are never rendered.
    soundcloudUrl: text("soundcloud_url"),
    mixcloudUrl: text("mixcloud_url"),
    soundcloudToken: text("soundcloud_token"),
    mixcloudToken: text("mixcloud_token"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("stations_user_idx").on(t.userId),
    uniqueIndex("stations_port_uq").on(t.port),
    uniqueIndex("stations_slug_idx").on(t.slug),
  ]
);

/**
 * Listener "hype" on a track (src/lib/reactions.ts) — a signed-in listener
 * marks the song that is on air right now. The row is keyed by the *normalised*
 * track (`trackKey`, from normalizeTrackKey) instead of the raw engine
 * metadata, so the same song reported as "Artist - Title", "artist - title" or
 * with punctuation differences still shares one chart row and one hype count.
 *
 * `title`/`artist` are the display copy as first hyped. One row per
 * (station, listener, track): un-hyping deletes the row, so a chart count is
 * always a count of listeners — never of taps.
 */
export const trackReactions = pgTable(
  "track_reactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    trackKey: text("track_key").notNull(),
    title: text("title").notNull(),
    artist: text("artist").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    uniqueIndex("track_reactions_pair_idx").on(t.stationId, t.userId, t.trackKey),
    index("track_reactions_station_idx").on(t.stationId, t.createdAt),
  ]
);

/**
 * The per-listener hype rate-limit ledger (src/lib/hype-limit.ts).
 *
 * `track_reactions` records only what currently stands — un-hyping deletes its
 * row — so it cannot see a toggle loop or a flood, and it says nothing about a
 * request the limit already refused. This table is the write log the limit is
 * measured from: one row per attempt, `action` being `hype`, `unhype` or
 * `blocked`. Only `hype` counts against the limit; `blocked` exists so the
 * operator can see that the rule is doing something.
 *
 * `stationId` is `set null` rather than `cascade`: deleting a station must not
 * erase the record of who hyped on it.
 */
export const hypeEvents = pgTable(
  "hype_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    stationId: uuid("station_id").references(() => stations.id, { onDelete: "set null" }),
    trackKey: text("track_key").notNull(),
    action: text("action").notNull(), // 'hype' | 'unhype' | 'blocked'
    ts: timestamp("ts", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("hype_events_user_ts_idx").on(t.userId, t.ts),
    index("hype_events_ts_idx").on(t.ts),
  ]
);

/**
 * A station's editable DJ website (src/lib/site.ts, migration 0017) — the
 * authored counterpart to the generated landing page at /s/<slug>.
 *
 * One row per station, keyed by `station_id` (unique) so the save path upserts
 * instead of racing on a read-then-write. `enabled` is the publish switch the
 * public route filters on; the copy fields fall back to the station's own name
 * and tagline at render time, so an owner can publish before the writing is
 * finished.
 *
 * `links` is JSON text rather than a table: it is a short free-form list of
 * {label,url} rows shown on the hero, only ever read as a whole, and never
 * queried by value. It is re-validated on every write (parseLinks).
 */
export const stationSites = pgTable(
  "station_sites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .unique()
      .references(() => stations.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    headline: text("headline").notNull().default(""),
    intro: text("intro").notNull().default(""),
    about: text("about").notNull().default(""),
    genres: text("genres").notNull().default(""),
    contactEmail: text("contact_email").notNull().default(""),
    bookingNote: text("booking_note").notNull().default(""),
    // Automatic sections: the station's own upcoming shows and latest
    // episodes, rendered when there is something to show (on by default, so a
    // published site gains them without the owner doing anything).
    showSchedule: boolean("show_schedule").notNull().default(true),
    showEpisodes: boolean("show_episodes").notNull().default(true),
    // Live sections: the listener mix uploads. The `show_chat` column still
    // exists on older databases; it belonged to the removed live chat, and the
    // shoutbox that replaces it is switched on per station (`stations.chat_enabled`).
    showDownloads: boolean("show_downloads").notNull().default(true),
    links: text("links").notNull().default("[]"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("station_sites_updated_idx").on(t.updatedAt)]
);

/**
 * A custom page of a station's DJ website (/s/<slug>/site/<page-slug>).
 * `position` is the authored order the public nav sorts on, and
 * (station_id, slug) is unique — both a real URL guarantee and the conflict
 * target the save path's page upsert needs.
 */
export const stationSitePages = pgTable(
  "station_site_pages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    position: integer("position").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    uniqueIndex("station_site_pages_slug_uq").on(t.stationId, t.slug),
    index("station_site_pages_order_idx").on(t.stationId, t.position),
  ]
);

/**
 * A listener-uploaded mix in a station's downloads section (src/lib/downloads.ts).
 *
 * Uploads come from signed-in listeners, not the owner, so the row records who
 * sent it (`user_id` is `set null` to keep the file attributable to a name after
 * the account is deleted) and the owner moderates by hiding rather than
 * deleting — a hidden row keeps the uploader's own copy listed for them, and
 * can be un-hidden.
 *
 * `status` is `'visible' | 'hidden'`. Files live in the station's `downloads/`
 * folder and are only ever streamed back through the panel's own route
 * (/api/stations/<id>/downloads/<id>/file), which checks this column first.
 */
export const stationDownloads = pgTable(
  "station_downloads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    uploaderName: text("uploader_name").notNull().default(""),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    filePath: text("file_path").notNull(),
    fileName: text("file_name").notNull(),
    sizeBytes: integer("size_bytes").notNull().default(0),
    durationSecs: integer("duration_secs"),
    status: text("status").notNull().default("visible"), // 'visible' | 'hidden'
    downloads: integer("downloads").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("station_downloads_station_idx").on(t.stationId, t.status, t.createdAt),
    index("station_downloads_user_idx").on(t.userId),
  ]
);

/**
 * A station's DJ crew (src/lib/crew.ts). The owner is `stations.user_id`; every
 * row here is somebody the owner invited to *operate* the station — run the
 * library, the schedule and the AutoDJ, and go live — without owning it.
 *
 * `user_id` is null until the invite is claimed, which is how an invite to an
 * email that has no account yet is represented; `invite_token_hash` is cleared
 * once claimed so the link stops working.
 */
export const stationCrew = pgTable(
  "station_crew",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role").notNull().default("dj"), // 'dj' (operate) — room for read-only roles later
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
    inviteTokenHash: text("invite_token_hash").unique(),
    invitedAt: timestamp("invited_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  },
  (t) => [
    index("station_crew_station_idx").on(t.stationId),
    index("station_crew_user_idx").on(t.userId),
    uniqueIndex("station_crew_email_uq").on(t.stationId, t.email),
  ]
);

export const mediaFiles = pgTable(
  "media_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    title: text("title"),
    artist: text("artist"),
    duration: integer("duration"), // seconds
    sizeBytes: integer("size_bytes"),
    // Track identifiers read from the file's own tags (src/lib/media-sync.ts).
    // NULL means "the tag was not there", never "this track has no ISRC" — the
    // rights report prints a blank cell rather than inventing one.
    isrc: text("isrc"),
    bpm: integer("bpm"),
    musicalKey: text("musical_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("media_station_idx").on(t.stationId)]
);

export const playlists = pgTable(
  "playlists",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // The playlist's own play order (Playlists tab): '' lets each rotation rule
    // decide, otherwise 'sequential' | 'shuffled' | 'randomized' — see
    // PLAYLIST_MODES/effectiveRuleMode in src/lib/rotation-shared.ts.
    playbackMode: text("playback_mode").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("playlists_station_idx").on(t.stationId)]
);

export const playlistItems = pgTable(
  "playlist_items",
  {
    playlistId: uuid("playlist_id")
      .notNull()
      .references(() => playlists.id, { onDelete: "cascade" }),
    mediaId: uuid("media_id")
      .notNull()
      .references(() => mediaFiles.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.playlistId, t.mediaId], name: "playlist_items_pkey" }),
    index("playlist_items_playlist_idx").on(t.playlistId),
  ]
);

export const listenerStats = pgTable(
  "listener_stats",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    ts: timestamp("ts", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    listeners: integer("listeners").notNull().default(0),
    peak: integer("peak").notNull().default(0),
  },
  (t) => [index("listener_stats_station_ts_idx").on(t.stationId, t.ts)]
);

export const stationUsage = pgTable(
  "station_usage",
  {
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    /** The UTC day the seconds were accumulated in. */
    day: date("day").notNull(),
    listenerSeconds: bigint("listener_seconds", { mode: "number" }).notNull().default(0),
    /** Estimated bytes pushed, from listener-seconds × the station's bitrate. */
    bytes: bigint("bytes", { mode: "number" }).notNull().default(0),
    peak: integer("peak").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [primaryKey({ columns: [t.stationId, t.day] })]
);

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

// ---------------------------------------------------------------------------
// Feature pack (migration 0006): history, webhooks, DJ shows, requests,
// rotation, spots, voice tracks, API keys, health, tips, backups, listener hits.
// ---------------------------------------------------------------------------

export const trackHistory = pgTable(
  "track_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    artist: text("artist"),
    source: text("source").notNull().default("autodj"), // 'autodj' | 'live'
    durationSecs: integer("duration_secs"),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("track_history_station_ts_idx").on(t.stationId, t.startedAt)]
);

export const webhooks = pgTable(
  "webhooks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    secret: text("secret"),
    events: text("events").notNull().default("track"), // csv: track | go_live | offline
    enabled: boolean("enabled").notNull().default(true),
    lastStatus: text("last_status"),
    lastFiredAt: timestamp("last_fired_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("webhooks_station_idx").on(t.stationId)]
);

/**
 * One row per webhook delivery attempt (src/lib/webhooks.ts). Keeping retries
 * makes a broken endpoint diagnosable from the Integrations tab instead of
 * silently dropping events.
 */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    webhookId: uuid("webhook_id")
      .notNull()
      .references(() => webhooks.id, { onDelete: "cascade" }),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    attempt: integer("attempt").notNull().default(1),
    ok: boolean("ok").notNull(),
    // HTTP status when the request completed, null when it never did.
    status: integer("status"),
    durationMs: integer("duration_ms"),
    // Trimmed response body / transport error, for the delivery log.
    response: text("response"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("webhook_deliveries_hook_idx").on(t.webhookId, t.createdAt),
    index("webhook_deliveries_station_idx").on(t.stationId, t.createdAt),
  ]
);

export const shows = pgTable(
  "shows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    dayOfWeek: integer("day_of_week").notNull(), // 0=Monday .. 6=Sunday
    startMinute: integer("start_minute").notNull(), // minutes from midnight
    endMinute: integer("end_minute").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("shows_station_idx").on(t.stationId)]
);

export const songRequests = pgTable(
  "song_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    track: text("track").notNull(),
    requestedBy: text("requested_by").notNull().default(""),
    note: text("note").notNull().default(""),
    status: text("status").notNull().default("pending"), // pending|approved|rejected|played
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    playedAt: timestamp("played_at", { withTimezone: true }),
  },
  (t) => [index("song_requests_station_idx").on(t.stationId, t.status)]
);

export const rotationRules = pgTable(
  "rotation_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    playlistId: uuid("playlist_id").references(() => playlists.id, { onDelete: "cascade" }),
    weight: integer("weight").notNull().default(1),
    startMinute: integer("start_minute").notNull().default(0),
    endMinute: integer("end_minute").notNull().default(1440),
    // No daypart: the rule is in force every minute and the two columns above
    // are ignored, so a rule can be "this playlist, this pick, this weight" and
    // nothing else. Stored rather than inferred from 0/1440 because that pair is
    // also what a rule that genuinely spans the whole day means, and an operator
    // who turns the daypart back on must not have to re-enter the times.
    alwaysOn: boolean("always_on").notNull().default(false),
    // Queue this rule's whole playlist instead of the rolling 20-track window
    // (see WANT_WINDOW in src/lib/rotation.ts). The AutoDJ then works through
    // the entire playlist before any of it comes round again.
    queueWhole: boolean("queue_whole").notNull().default(false),
    // How this rule picks from its playlist: weighted (default), randomized,
    // sequential or shuffled — see src/lib/rotation-shared.ts.
    mode: text("mode").notNull().default("weighted"),
    // Order the planned window by tempo/key instead of leaving it in draw order
    // (src/lib/harmonic.ts). Off by default: an unanalysed library has nothing
    // to order by, and the toggle is per rule because one show may want it and
    // the overnight playlist may not.
    harmonicFlow: boolean("harmonic_flow").notNull().default(false),
    // Optional "do not select from … until …" window inside the daypart
    // (NULL = no exclusion). May wrap past midnight.
    excludeStartMinute: integer("exclude_start_minute"),
    excludeEndMinute: integer("exclude_end_minute"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("rotation_rules_station_idx").on(t.stationId)]
);

export const spots = pgTable(
  "spots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    mediaId: uuid("media_id")
      .notNull()
      .references(() => mediaFiles.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("sponsor"), // 'sponsor' | 'jingle'
    intervalMinutes: integer("interval_minutes").notNull().default(30),
    plays: integer("plays").notNull().default(0),
    lastPlayedAt: timestamp("last_played_at", { withTimezone: true }),
    enabled: boolean("enabled").notNull().default(true),
    // What a due spot does while a live show owns the output
    // (drizzle/0046_spot_live_policy.sql, src/lib/spot-policy.ts): 'wait',
    // 'break' or 'skip'. Only an airing writes a proof-of-play row.
    livePolicy: text("live_policy").notNull().default("wait"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("spots_station_idx").on(t.stationId)]
);

/**
 * A sponsorship campaign for one spot (drizzle/0043_spot_campaigns.sql).
 *
 * The spot's own `interval_minutes` says how often it may air; a campaign says
 * whether it *should* right now — inside its flight dates, inside its daypart,
 * and under its per-day and per-week caps. Caps are counted from `spot_plays`,
 * the proof-of-play log the rotation engine already writes, so the number the
 * sponsor's report shows and the number the scheduler obeys are the same rows.
 * `max_per_day` / `max_per_week` of 0 mean "no cap".
 */
export const spotCampaigns = pgTable(
  "spot_campaigns",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    spotId: uuid("spot_id")
      .notNull()
      .references(() => spots.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    sponsor: text("sponsor").notNull().default(""),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    maxPerDay: integer("max_per_day").notNull().default(0),
    maxPerWeek: integer("max_per_week").notNull().default(0),
    startMinute: integer("start_minute").notNull().default(0),
    endMinute: integer("end_minute").notNull().default(1440),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("spot_campaigns_station_idx").on(t.stationId),
    index("spot_campaigns_spot_idx").on(t.spotId),
  ]
);

export const voiceTracks = pgTable(
  "voice_tracks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    mediaId: uuid("media_id")
      .notNull()
      .references(() => mediaFiles.id, { onDelete: "cascade" }),
    title: text("title").notNull().default(""),
    intervalTracks: integer("interval_tracks").notNull().default(5),
    plays: integer("plays").notNull().default(0),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("voice_tracks_station_idx").on(t.stationId)]
);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    stationId: uuid("station_id").references(() => stations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    keyHash: text("key_hash").notNull().unique(),
    prefix: text("prefix").notNull(),
    scopes: text("scopes").notNull().default("read"), // csv: read | stats | history
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("api_keys_user_idx").on(t.userId)]
);

/**
 * One AI provider key per account (the AI section, /dashboard/ai).
 *
 * A customer brings their own key from Anthropic, OpenAI, Google or xAI. The
 * plaintext is encrypted before it is written (src/lib/ai-assistant.ts) and is
 * never returned to a browser; `keyHint` is the last four characters, enough for
 * the owner to recognise the key in a list.
 */
export const aiCredentials = pgTable(
  "ai_credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(), // anthropic | openai | gemini | xai
    /** Empty = the provider's default model from src/lib/ai-shared.ts. */
    model: text("model").notNull().default(""),
    keyCipher: text("key_cipher").notNull(),
    keyHint: text("key_hint").notNull().default(""),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [uniqueIndex("ai_credentials_user_idx").on(t.userId)]
);

export const healthEvents = pgTable(
  "health_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    ts: timestamp("ts", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    kind: text("kind").notNull(), // 'down' | 'recovered' | 'restarted' | 'alerted'
    detail: text("detail").notNull().default(""),
  },
  (t) => [index("health_events_station_ts_idx").on(t.stationId, t.ts)]
);

export const tips = pgTable(
  "tips",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    showId: uuid("show_id").references(() => shows.id, { onDelete: "set null" }),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull().default("usd"),
    supporterName: text("supporter_name").notNull().default(""),
    message: text("message").notNull().default(""),
    status: text("status").notNull().default("pending"), // 'pending' | 'paid' | 'refunded'
    stripeSessionId: text("stripe_session_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("tips_station_idx").on(t.stationId)]
);

export const backups = pgTable("backups", {
  id: uuid("id").primaryKey().defaultRandom(),
  filename: text("filename").notNull(),
  sizeBytes: integer("size_bytes").notNull().default(0),
  kind: text("kind").notNull().default("full"), // 'full' | 'db'
  remoteStatus: text("remote_status").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .default(sql`now()`),
});

export const listenerHits = pgTable(
  "listener_hits",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    ts: timestamp("ts", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    country: text("country"),
    referrer: text("referrer"),
  },
  (t) => [index("listener_hits_station_ts_idx").on(t.stationId, t.ts)]
);

// ---------------------------------------------------------------------------
// Feature pack 2 (migration 0007): memberships, recordings, clips,
// follows, request votes, sponsor plays, relays, errors, notifications.
// ---------------------------------------------------------------------------

export const membershipTiers = pgTable(
  "membership_tiers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    priceCents: integer("price_cents").notNull(),
    interval: text("interval").notNull().default("month"),
    perks: text("perks").notNull().default(""),
    stripePriceId: text("stripe_price_id"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("membership_tiers_station_idx").on(t.stationId)]
);

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    tierId: uuid("tier_id").references(() => membershipTiers.id, { onDelete: "set null" }),
    status: text("status").notNull().default("active"), // active | past_due | canceled
    stripeCustomerId: text("stripe_customer_id"),
    stripeSubscriptionId: text("stripe_subscription_id"),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("memberships_station_idx").on(t.stationId, t.status),
    index("memberships_user_idx").on(t.userId),
  ]
);

export const recordings = pgTable(
  "recordings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    showId: uuid("show_id").references(() => shows.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    filePath: text("file_path").notNull(),
    remoteKey: text("remote_key"),
    sizeBytes: integer("size_bytes").notNull().default(0),
    durationSecs: integer("duration_secs"),
    status: text("status").notNull().default("ready"), // recording | ready | uploaded | failed
    transcript: text("transcript"),
    summary: text("summary"),
    topics: text("topics"),
    manualChapters: text("manual_chapters"),
    transcriptStatus: text("transcript_status").notNull().default(""), // '' | pending | done | failed | unconfigured
    transcriptJobId: text("transcript_job_id"),
    // Video delivery through Mux (src/lib/mux.ts) — set when a finished show is
    // pushed to Mux so the episode page can play it back as HLS.
    muxAssetId: text("mux_asset_id"),
    muxPlaybackId: text("mux_playback_id"),
    // Offsite archive (src/lib/archive.ts): '' | pending | uploaded | failed.
    archiveStatus: text("archive_status").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("recordings_station_idx").on(t.stationId, t.createdAt)]
);

/** Newsletter signups (src/lib/newsletter.ts) — beehiiv or Buttondown holds the
 *  list; this is the local audit trail and the per-station count. */
export const newsletterSubscribers = pgTable(
  "newsletter_subscribers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id").references(() => stations.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    source: text("source").notNull().default("station-page"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("newsletter_subscribers_station_idx").on(t.stationId)]
);

/** Small JSON cache for third-party lookups (artist enrichment, status pages). */
export const integrationCache = pgTable("integration_cache", {
  key: text("key").primaryKey(),
  payload: jsonb("payload").notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true })
    .notNull()
    .default(sql`now()`),
});

/** Abuse/abuse-prevention flags (src/lib/fingerprint.ts). */
export const abuseFlags = pgTable(
  "abuse_flags",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    stationId: uuid("station_id").references(() => stations.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    visitorHash: text("visitor_hash").notNull(),
    reason: text("reason").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("abuse_flags_kind_visitor_idx").on(t.kind, t.visitorHash, t.createdAt)]
);

export const clips = pgTable(
  "clips",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    recordingId: uuid("recording_id").references(() => recordings.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    startSecs: integer("start_secs").notNull().default(0),
    endSecs: integer("end_secs").notNull().default(0),
    filePath: text("file_path").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("clips_station_idx").on(t.stationId, t.createdAt)]
);

/**
 * The listener shoutbox (drizzle/0045_shoutbox.sql).
 *
 * One row is one shout. `status` is the moderation state and the only one the
 * public read looks at: `pending` is written by pre-moderated stations and
 * waits for the owner, `hidden` is a moderator's soft hide, `deleted` keeps the
 * row for the record while removing it from every read. The old `hidden` boolean
 * and the room columns were dropped in the same migration: nothing had read them
 * since the previous live chat was removed.
 */
export const chatMessages = pgTable(
  "chat_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    name: text("name").notNull().default(""),
    body: text("body").notNull(),
    pinned: boolean("pinned").notNull().default(false),
    status: text("status").notNull().default("visible"),
    moderatedAt: timestamp("moderated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("chat_messages_queue_idx").on(t.stationId, t.status, t.createdAt)]
);

/**
 * Feature requests — the public board and its Admin → Requests triage queue were
 * removed from the panel. The table stays: the rows are users' submissions, a
 * migration (`drizzle/0039_feature_requests.sql`) still creates it, and deleting
 * a table to remove a screen would take the data with it. Nothing reads it now.
 */
export const featureRequests = pgTable(
  "feature_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Signed-in submitters are attributed; a signed-out request keeps only the
    // name and email they typed, so deleting the account does not delete it.
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    name: text("name").notNull().default(""),
    email: text("email").notNull().default(""),
    // Which part of the panel the idea is about (a fixed list, once validated in
    // src/lib/feature-requests-shared.ts, which was removed with the screens).
    area: text("area").notNull().default(""),
    title: text("title").notNull(),
    body: text("body").notNull(),
    // new | planned | in_progress | shipped | declined
    status: text("status").notNull().default("new"),
    adminNote: text("admin_note").notNull().default(""),
    // Kept out of the public list without being deleted.
    hidden: boolean("hidden").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("feature_requests_status_idx").on(t.status, t.createdAt)]
);

export const stationFollows = pgTable(
  "station_follows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    notifyShows: boolean("notify_shows").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [uniqueIndex("station_follows_pair_idx").on(t.userId, t.stationId)]
);

export const artistFollows = pgTable(
  "artist_follows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    artist: text("artist").notNull(),
    stationId: uuid("station_id").references(() => stations.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [uniqueIndex("artist_follows_pair_idx").on(t.userId, t.artist)]
);

export const requestVotes = pgTable(
  "request_votes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    requestId: uuid("request_id")
      .notNull()
      .references(() => songRequests.id, { onDelete: "cascade" }),
    voterKey: text("voter_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [uniqueIndex("request_votes_pair_idx").on(t.requestId, t.voterKey)]
);

export const spotPlays = pgTable(
  "spot_plays",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    spotId: uuid("spot_id")
      .notNull()
      .references(() => spots.id, { onDelete: "cascade" }),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    ts: timestamp("ts", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("spot_plays_station_ts_idx").on(t.stationId, t.ts)]
);

export const stationRelays = pgTable(
  "station_relays",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    host: text("host").notNull(),
    port: integer("port").notNull().default(8000),
    mount: text("mount").notNull().default("/stream"),
    password: text("password").notNull(),
    status: text("status").notNull().default("unknown"),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("station_relays_station_idx").on(t.stationId)]
);

export const errorEvents = pgTable(
  "error_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    level: text("level").notNull().default("error"),
    message: text("message").notNull(),
    stack: text("stack"),
    context: text("context"),
    path: text("path"),
    ts: timestamp("ts", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("error_events_ts_idx").on(t.ts)]
);

export const notificationLog = pgTable(
  "notification_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    event: text("event").notNull(),
    recipient: text("recipient"),
    channel: text("channel").notNull().default("log"),
    payload: text("payload").notNull().default(""),
    status: text("status").notNull().default("logged"),
    ts: timestamp("ts", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("notification_log_ts_idx").on(t.ts)]
);

/**
 * Plugins — operator-installed feature modules (see plugins/README.md).
 *
 * `plugin_states` holds one JSONB document per plugin: the plugin's own
 * namespaced key/value state, written through `panel.state.set` and hydrated
 * back into memory at boot. `plugin_log` is the plugin's own structured log
 * (written through `panel.log`), surfaced in Admin → Plugins with per-plugin
 * retention: only the newest 200 lines per plugin survive a prune.
 */
export const pluginStates = pgTable("plugin_states", {
  plugin: text("plugin").primaryKey(),
  state: jsonb("state").notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .default(sql`now()`),
});

export const pluginLog = pgTable(
  "plugin_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    plugin: text("plugin").notNull(),
    message: text("message").notNull(),
    data: text("data").notNull().default(""),
    ts: timestamp("ts", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("plugin_log_plugin_ts_idx").on(t.plugin, t.ts)]
);

/**
 * A social sign-in identity (migration 0024, src/lib/oauth-store.ts).
 *
 * One row per provider account, keyed by (provider, provider_user_id) so the
 * same Google/Microsoft/Facebook/Apple account can never resolve to two local
 * users. `email` is the address the provider reported, kept for the operator's
 * benefit — who signs in is decided by the provider id, never by matching an
 * address, which is why an unverified address never reaches this table's
 * linking path (see resolveOauthUser).
 */
export const oauthAccounts = pgTable(
  "oauth_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    providerUserId: text("provider_user_id").notNull(),
    email: text("email").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    uniqueIndex("oauth_accounts_provider_uq").on(t.provider, t.providerUserId),
    index("oauth_accounts_user_idx").on(t.userId),
  ]
);

/**
 * A publish link for a portable station package (migration 0025, src/lib/transfer.ts).
 *
 * The station's configuration is exported from one panel and imported on
 * another; this table is how the *source* panel serves a bundle to a host that
 * only has a URL. The token is stored hashed — the raw value is shown once when
 * the link is created — and the row records whether the link was allowed to
 * carry secrets, when it expires, and how often it was read, so a link can be
 * handed over and later revoked without touching the station.
 */
export const stationTransferLinks = pgTable(
  "station_transfer_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    label: text("label").notNull().default(""),
    includeSecrets: boolean("include_secrets").notNull().default(false),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    useCount: integer("use_count").notNull().default(0),
  },
  (t) => [index("station_transfer_links_station_idx").on(t.stationId, t.createdAt)]
);

/**
 * An authorization that is in flight (migration 0024).
 * *
 * The state, PKCE verifier and nonce live here rather than in the cookie so a
 * forged cookie cannot supply its own verifier, and the row is deleted the
 * moment the callback arrives — an authorization is spent exactly once.
 */
export const oauthStates = pgTable(
  "oauth_states",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stateHash: text("state_hash").notNull().unique(),
    provider: text("provider").notNull(),
    codeVerifier: text("code_verifier").notNull(),
    nonce: text("nonce").notNull().default(""),
    nextPath: text("next_path").notNull().default("/dashboard"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("oauth_states_expires_idx").on(t.expiresAt)]
);

/**
 * One service a billing platform manages on this panel (migration 0027,
 * src/lib/provisioning.ts).
 *
 * WHMCS, Blesta, HostBill, Upmind, ClientExec and FOSSBilling each identify a
 * sold service their own way, so this table is the mapping between *their* id
 * and the account + station here: (panel, externalId) is unique, which is what
 * makes `create` idempotent — a repeated provisioning call finds the existing
 * row instead of creating a second station nobody is paying for.
 *
 * `stationId` is nullable on purpose: terminating a service deletes the
 * station (and its media), and the row has to survive that to remember that
 * this external id was terminated — otherwise a cancellation would look like a
 * service that never existed.
 */
export const provisionedServices = pgTable(
  "provisioned_services",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    panel: text("panel").notNull(), // 'whmcs' | 'blesta' | 'hostbill' | 'upmind' | 'clientexec' | 'fossbilling' | 'other'
    externalId: text("external_id").notNull(),
    label: text("label").notNull().default(""),
    clientEmail: text("client_email").notNull().default(""),
    // Nullable and SET NULL, like stationId: terminating a service may delete
    // the client account, and the mapping has to survive that — it is what keeps
    // a cancellation visible and what the terminate event log row points at.
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    stationId: uuid("station_id").references(() => stations.id, { onDelete: "set null" }),
    package: text("package").notNull().default(""),
    status: text("status").notNull().default("active"), // 'active' | 'suspended' | 'terminated'
    // The limits applied at provisioning time, so a plan change is auditable
    // and a suspended service can be described without reading the station.
    config: jsonb("config").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    suspendedAt: timestamp("suspended_at", { withTimezone: true }),
    terminatedAt: timestamp("terminated_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("provisioned_services_external_uq").on(t.panel, t.externalId),
    index("provisioned_services_station_idx").on(t.stationId),
    index("provisioned_services_user_idx").on(t.userId),
  ]
);

/**
 * The provisioning audit trail (migration 0027).
 *
 * Every action a billing platform sends is recorded — including the refusals,
 * which are the ones support actually needs ("WHMCS says the account was
 * created but there is no station" is answered by reading the last few rows
 * here). Pruned with the rest of the panel's logs; see listProvisioningEvents.
 */
export const provisioningEvents = pgTable(
  "provisioning_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    serviceId: uuid("service_id").references(() => provisionedServices.id, {
      onDelete: "set null",
    }),
    panel: text("panel").notNull().default(""),
    externalId: text("external_id").notNull().default(""),
    action: text("action").notNull(),
    ok: boolean("ok").notNull().default(true),
    message: text("message").notNull().default(""),
    detail: jsonb("detail").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("provisioning_events_created_idx").on(t.createdAt)]
);

/**
 * The listener mobile app's registered installs (migration 0031,
 * src/lib/push.ts).
 *
 * One row per app install that asked for push. `token` is the device's own
 * APNs/FCM token and is unique: a phone re-registering updates its row, and a
 * phone handed to somebody else moves rather than leaving a second row that
 * would push to the wrong person. It is never returned in full by the API — only
 * a mask — because a leaked token is a way to send that device a notification
 * that looks like it came from this station's app.
 *
 * `events` and `stations` are the device's preferences as the CSV the routes
 * read (`*` = everything, including things added later); `enabled` is the
 * listener's master switch, kept separate from the preferences so switching
 * back on does not have to rediscover them.
 *
 * `provider` (migration 0032) is which service delivers to it — 'fcm', 'apns',
 * or 'auto' — because the same phone hands Apple and Google different tokens and
 * guessing wrong means a notification that silently goes nowhere. `last_error`
 * is the last refusal from that service: only the phone knows its own token is
 * dead, so the answer is kept beside the device instead of only in a send's
 * history, and a successful delivery clears it.
 */
export const pushDevices = pgTable(
  "push_devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text("token").notNull(),
    platform: text("platform").notNull().default("unknown"),
    app: text("app").notNull().default(""),
    deviceName: text("device_name").notNull().default(""),
    appVersion: text("app_version").notNull().default(""),
    events: text("events").notNull().default("*"),
    stations: text("stations").notNull().default("*"),
    enabled: boolean("enabled").notNull().default(true),
    /** Which service reaches it: 'fcm', 'apns', or 'auto' (migration 0032). */
    provider: text("provider").notNull().default("auto"),
    /** The last refusal this device's token got, kept on the device itself. */
    lastError: text("last_error").notNull().default(""),
    lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    uniqueIndex("push_devices_token_uq").on(t.token),
    index("push_devices_user_idx").on(t.userId),
  ]
);

/**
 * The push audit log (migration 0031): one row per send, with what it targeted
 * and how it went.
 *
 * Kept apart from `push_devices` on purpose — deleting a device must not erase
 * what was sent while it existed. `transport` says how the send went out: 'fcm',
 * 'apns' or 'fcm+apns' (a mixed audience), or 'log' when the panel had no
 * credentials and could only record it — which is not a failure but the same
 * contract src/lib/notify.ts keeps for mail, so the feature is usable with
 * nothing configured. `station_id` cascades with the station; `user_id` is SET
 * NULL, so deleting an account does not erase what its stations sent.
 */
export const pushNotifications = pgTable(
  "push_notifications",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    stationId: uuid("station_id").references(() => stations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    event: text("event").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    /** The payload the app receives, as a JSON string. */
    data: text("data").notNull().default("{}"),
    audience: text("audience").notNull().default("subscribers"),
    transport: text("transport").notNull().default("log"),
    targeted: integer("targeted").notNull().default(0),
    delivered: integer("delivered").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    status: text("status").notNull().default("sent"),
    /** One sentence when nothing went out, or why part of it did not. */
    detail: text("detail").notNull().default(""),
    /** Per-device outcomes, JSON array, newest first, capped at 50. */
    results: text("results").notNull().default("[]"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("push_notifications_station_idx").on(t.stationId, t.createdAt),
    index("push_notifications_created_idx").on(t.createdAt),
  ]
);

/**
 * A licence key the host has issued (migration 0037, src/lib/license.ts).
 *
 * Only a SHA-256 of the canonical key is stored — `key_hash` — so the plaintext
 * exists once, in the response that created it, exactly like an API key.
 * `key_prefix` keeps the first group so the admin list can name a key without
 * revealing it. `seats`/`activations` are the redemption budget (one by
 * default), `expires_at` and `revoked_at` are read on every gate check, so an
 * expired or revoked key locks the account it had activated.
 */
export const licenseKeys = pgTable(
  "license_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    keyHash: text("key_hash").notNull().unique(),
    keyPrefix: text("key_prefix").notNull(),
    label: text("label").notNull().default(""),
    plan: text("plan").notNull().default(""),
    seats: integer("seats").notNull().default(1),
    activations: integer("activations").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("license_keys_created_idx").on(t.createdAt)]
);

/**
 * Who redeemed a licence key, and when they stopped (migration 0037).
 *
 * A released row is kept rather than deleted: "licensed from March to June, then
 * revoked" is the audit trail a host reading a support ticket needs. The partial
 * unique index on `user_id` (migration 0037) is the one-live-activation rule
 * expressed where it cannot be bypassed.
 */
export const licenseActivations = pgTable(
  "license_activations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    keyId: uuid("key_id")
      .notNull()
      .references(() => licenseKeys.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    activatedFrom: text("activated_from").notNull().default(""),
    activatedAt: timestamp("activated_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releasedReason: text("released_reason").notNull().default(""),
  },
  (t) => [index("license_activations_key_idx").on(t.keyId)]
);

// ---------------------------------------------------------------------------
// Insights pack (migration 0040): tune-out sessions, sponsor links, scheduled
// station email, listen later, library QC. Each table's reasoning lives in the
// migration that creates it and in the lib that owns it.
// ---------------------------------------------------------------------------

/**
 * One listening session that ended (src/lib/tune-out.ts). The player reports
 * what it actually played and what was on air when it stopped, which is how the
 * station learns where listeners leave — a number listener counts cannot give.
 * `sessionKey` is the browser's own random id, unique per station, so a beacon
 * retried on a flaky connection is recorded once.
 */
export const listenerSessions = pgTable(
  "listener_sessions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    sessionKey: text("session_key").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    endedAt: timestamp("ended_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    seconds: integer("seconds").notNull().default(0),
    trackTitle: text("track_title").notNull().default(""),
    trackArtist: text("track_artist").notNull().default(""),
    trackOffsetSecs: integer("track_offset_secs").notNull().default(0),
    reason: text("reason").notNull().default("closed"),
  },
  (t) => [
    uniqueIndex("listener_sessions_key_uq").on(t.stationId, t.sessionKey),
    index("listener_sessions_station_idx").on(t.stationId, t.endedAt),
  ]
);

/**
 * A read-only report link handed to a sponsor (src/lib/sponsor-portal.ts). Only
 * the token's SHA-256 is stored; the plaintext is shown once. `viewCount` and
 * `lastViewedAt` exist so an owner can see whether the sponsor ever opened it.
 */
export const sponsorLinks = pgTable(
  "sponsor_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    sponsor: text("sponsor").notNull(),
    contactNote: text("contact_note").notNull().default(""),
    includeJingles: boolean("include_jingles").notNull().default(true),
    /** CSV of spot ids this link reports on; empty = every sponsor spot. */
    spotIds: text("spot_ids").notNull().default(""),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }),
    viewCount: integer("view_count").notNull().default(0),
  },
  (t) => [index("sponsor_links_station_idx").on(t.stationId, t.createdAt)]
);

/**
 * A station's scheduled email (src/lib/digest.ts): the weekly listener digest
 * and the monthly rights report share one row because they are one switchboard —
 * a time to send and when it last went out. `digestDay` is 0=Monday..6=Sunday,
 * the same numbering `shows` uses, so "the schedule" means one thing.
 */
export const stationEmailJobs = pgTable("station_email_jobs", {
  stationId: uuid("station_id")
    .primaryKey()
    .references(() => stations.id, { onDelete: "cascade" }),
  digestEnabled: boolean("digest_enabled").notNull().default(false),
  digestDay: integer("digest_day").notNull().default(1),
  digestHour: integer("digest_hour").notNull().default(9),
  digestLastSentAt: timestamp("digest_last_sent_at", { withTimezone: true }),
  /** Ask the station owner's AI key for a short intro at send time. */
  aiSummary: boolean("ai_summary").notNull().default(false),
  rightsEnabled: boolean("rights_enabled").notNull().default(false),
  rightsLastSentAt: timestamp("rights_last_sent_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .default(sql`now()`),
});

/**
 * One row for each AutoDJ action a person confirmed from an AI proposal.
 * The model cannot write this table; only the confirm route does.
 */
export const aiActionLog = pgTable(
  "ai_action_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    action: text("action").notNull(),
    ok: boolean("ok").notNull().default(false),
    detail: text("detail").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("ai_action_log_user_idx").on(t.userId),
    index("ai_action_log_station_idx").on(t.stationId),
  ]
);

/**
 * A listener's own play-later queue (src/lib/listen-later.ts). Unique per
 * (user, kind, refId) so saving is idempotent; `stationId` is SET NULL rather
 * than cascade because deleting a station must not silently empty a listener's
 * queue of everything else they saved.
 */
export const listenLater = pgTable(
  "listen_later",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    stationId: uuid("station_id").references(() => stations.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("episode"),
    refId: text("ref_id").notNull(),
    title: text("title").notNull(),
    subtitle: text("subtitle").notNull().default(""),
    href: text("href").notNull(),
    offlineUrl: text("offline_url"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    uniqueIndex("listen_later_uq").on(t.userId, t.kind, t.refId),
    index("listen_later_user_idx").on(t.userId, t.createdAt),
  ]
);

/**
 * What the library check found in one file (src/lib/library-qc.ts). `issues` is
 * a comma-separated fixed vocabulary (see QC_ISSUES) so counts group without
 * parsing prose; the measurements sit beside it so a fixed file can be re-checked.
 */
export const mediaQc = pgTable(
  "media_qc",
  {
    mediaId: uuid("media_id")
      .primaryKey()
      .references(() => mediaFiles.id, { onDelete: "cascade" }),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    checkedAt: timestamp("checked_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    issues: text("issues").notNull().default(""),
    leadSilenceSecs: integer("lead_silence_secs"),
    tailSilenceSecs: integer("tail_silence_secs"),
    peakDb: real("peak_db"),
    note: text("note").notNull().default(""),
  },
  (t) => [index("media_qc_station_idx").on(t.stationId, t.checkedAt)]
);
