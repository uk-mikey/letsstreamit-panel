/**
 * The panel's optional third-party services, in one registry.
 *
 * Every integration follows the same contract: it reads its credentials through
 * `integrationValue()` (src/lib/integration-env.ts) — the value saved in Admin →
 * Integrations, or the server's own environment variable when one is set —
 * reports whether it is configured, and degrades to a built-in behaviour (or a
 * clear "add its credentials in Admin → Integrations" error) when it is not.
 * Nothing here ever throws because a key is missing, and no secret is ever
 * returned.
 *
 * Admin → Integrations renders this list and the credential form each entry
 * needs; README documents each entry.
 */
import { anyIntegrationConfigured, integrationConfigured, integrationValue } from "./integration-env";
import { configuredProviders } from "./push-providers";

export type IntegrationId =
  | "database"
  | "uptime"
  | "heartbeat"
  | "video"
  | "search"
  | "support"
  | "analytics"
  | "newsletter"
  | "voice"
  | "callin"
  | "merch"
  | "enrichment"
  | "archive"
  | "abuse"
  | "soundcloud"
  | "mixcloud"
  | "recognition"
  | "metadata"
  | "lyrics"
  | "cloudflare"
  | "payments"
  | "notifications"
  | "mobilepush"
  | "transcription"
  | "errors"
  | "ssl";

export type IntegrationDef = {
  id: IntegrationId;
  /**
   * Position in the "features 1–13" plan, for the admin list and docs. Two
   * entries share #9 (voice providers and the call-in line are one feature with
   * two halves) and #12 covers storage and upload normalisation.
   */
  n: number;
  name: string;
  category: string;
  /** What it adds to the panel, in one sentence. */
  summary: string;
  /** Where it shows up in the product. */
  hook: string;
  /**
   * The keys this integration reads (names only). They are the same names the
   * admin form saves, and src/lib/integration-keys.ts describes each one.
   */
  envKeys: string[];
  /** All of these must be present for the integration to be live. */
  requiredKeys: string[];
  docsUrl: string;
  configured: () => boolean;
  /**
   * Set when the credentials are edited somewhere else in the panel that already
   * has the form for them (the recognition, metadata and lyrics cards, whose keys
   * live in the settings table with Server settings → Music data & lyrics). The
   * card links there instead of drawing a second set of fields for one value.
   */
  panelManaged?: { href: string; label: string };
};

/** All of these must have a value (saved in the panel or set on the server). */
function has(...keys: string[]): boolean {
  return integrationConfigured(...keys);
}

/** At least one of these must have a value. */
function anyOf(...keys: string[]): boolean {
  return anyIntegrationConfigured(...keys);
}

export const INTEGRATIONS: IntegrationDef[] = [
  {
    id: "database",
    n: 1,
    name: "Managed Postgres",
    category: "Database",
    summary:
      "Run the panel's control plane on managed Postgres instead of the local cluster — backups, connection pooling and a staging copy without touching the live schema.",
    hook: "DATABASE_URL is read by src/lib/db.ts; Admin → Integrations shows the host, database and migration state in use.",
    envKeys: ["DATABASE_URL"],
    requiredKeys: ["DATABASE_URL"],
    docsUrl: "https://www.tigerdata.com/docs/learn/tiger-cloud",
    configured: () => has("DATABASE_URL"),
  },
  {
    id: "uptime",
    n: 2,
    name: "Uptime monitoring & status page",
    category: "Monitoring",
    summary:
      "External HTTP checks on the panel and on every station's engine port, plus a public /status page — so an outage is seen from outside the box that hosts it.",
    hook: "Admin → Integrations syncs one monitor per station; /status renders the live summary for anyone.",
    envKeys: ["UPTIMEROBOT_API_KEY"],
    requiredKeys: ["UPTIMEROBOT_API_KEY"],
    docsUrl: "https://uptimerobot.com/api/",
    configured: () => has("UPTIMEROBOT_API_KEY"),
  },
  {
    id: "heartbeat",
    n: 3,
    name: "Scheduler heartbeat",
    category: "Monitoring",
    summary:
      "A heartbeat from the 60-second scheduler loop: if reconcile, stats or recording cleanup stops running, the check fails instead of failing silently.",
    hook: "src/lib/scheduler.ts pings on every tick; Admin → Integrations shows the last ping and the loop age.",
    envKeys: ["CRONITOR_PING_KEY", "CRONITOR_MONITOR"],
    requiredKeys: ["CRONITOR_PING_KEY"],
    docsUrl: "https://cronitor.io/docs",
    configured: () => has("CRONITOR_PING_KEY"),
  },
  {
    id: "video",
    n: 4,
    name: "Video VOD delivery",
    category: "Video",
    summary:
      "Push finished show recordings to Mux and play them back as HLS from a CDN — the box stops serving bytes for replays and old episodes.",
    hook: "Episode pages play the Mux playback id when a recording has been published; Admin → Integrations publishes on demand.",
    envKeys: ["MUX_TOKEN_ID", "MUX_TOKEN_SECRET"],
    requiredKeys: ["MUX_TOKEN_ID", "MUX_TOKEN_SECRET"],
    docsUrl: "https://docs.mux.com/",
    configured: () => has("MUX_TOKEN_ID", "MUX_TOKEN_SECRET"),
  },
  {
    id: "search",
    n: 5,
    name: "Instant search",
    category: "Search",
    summary:
      "Typo-tolerant, instant search over the media library and the station directory instead of SQL LIKE scans.",
    hook: "GET /api/search powers directory and library search when configured, and falls back to Postgres when it is not.",
    envKeys: ["MEILI_HOST", "MEILI_API_KEY"],
    requiredKeys: ["MEILI_HOST"],
    docsUrl: "https://www.meilisearch.com/docs",
    configured: () => has("MEILI_HOST"),
  },
  {
    id: "support",
    n: 6,
    name: "Support inbox",
    category: "Support",
    summary:
      "A listener-facing help widget on the public pages that lands in a real inbox, with the station name and page attached.",
    hook: "The widget loads on /s/<slug> and the dashboard when configured; POST /api/support raises a conversation.",
    envKeys: [
      "CHATWOOT_URL",
      "CHATWOOT_WEBSITE_TOKEN",
      "CHATWOOT_API_ACCESS_TOKEN",
      "CHATWOOT_ACCOUNT_ID",
      "CHATWOOT_INBOX_ID",
    ],
    requiredKeys: ["CHATWOOT_URL"],
    docsUrl: "https://www.chatwoot.com/docs/product/",
    configured: () => has("CHATWOOT_URL") && anyOf("CHATWOOT_WEBSITE_TOKEN", "CHATWOOT_API_ACCESS_TOKEN"),
  },
  {
    id: "analytics",
    n: 7,
    name: "Product analytics",
    category: "Analytics",
    summary:
      "Server and browser events for signups, stations, tune-ins and requests — funnels and retention for the panel itself.",
    hook: "capture() is called from station, request and playback flows; the browser snippet loads only when the public key is set.",
    envKeys: ["POSTHOG_API_KEY", "NEXT_PUBLIC_POSTHOG_KEY", "NEXT_PUBLIC_POSTHOG_HOST"],
    requiredKeys: ["POSTHOG_API_KEY"],
    docsUrl: "https://posthog.com/docs",
    configured: () => has("POSTHOG_API_KEY") || has("NEXT_PUBLIC_POSTHOG_KEY"),
  },
  {
    id: "newsletter",
    n: 8,
    name: "Newsletters",
    category: "Email",
    summary:
      "Collect listener email addresses on station pages and send the schedule or the week's top tracks as a newsletter.",
    hook: "The signup form on /s/<slug> posts to /api/newsletter; the list itself lives in beehiiv or Buttondown.",
    envKeys: [
      "BEEHIIV_API_KEY",
      "BEEHIIV_PUBLICATION_ID",
      "BUTTONDOWN_API_KEY",
      "NEWSLETTER_FROM_NAME",
    ],
    requiredKeys: ["BEEHIIV_API_KEY"],
    docsUrl: "https://developers.beehiiv.com/",
    configured: () => has("BEEHIIV_API_KEY", "BEEHIIV_PUBLICATION_ID") || has("BUTTONDOWN_API_KEY"),
  },
  {
    id: "voice",
    n: 9,
    name: "AI voice providers",
    category: "AI",
    summary:
      "Generate station liners and voice tracks with a choice of speech engines — ElevenLabs, Cartesia, PlayHT or Resemble.",
    hook: "Liner Studio picks the first configured provider; the voice track lands in the library like any other media file.",
    envKeys: [
      "ELEVENLABS_API_KEY",
      "CARTESIA_API_KEY",
      "PLAYHT_USER_ID",
      "PLAYHT_SECRET_KEY",
      "RESEMBLE_API_KEY",
    ],
    requiredKeys: ["CARTESIA_API_KEY"],
    docsUrl: "https://docs.cartesia.ai",
    configured: () =>
      has("ELEVENLABS_API_KEY") || has("CARTESIA_API_KEY") || has("PLAYHT_USER_ID", "PLAYHT_SECRET_KEY") || has("RESEMBLE_API_KEY"),
  },
  {
    id: "callin",
    n: 9,
    name: "AI call-in line",
    category: "AI",
    summary:
      "A phone line where a voice agent takes song requests and shoutouts, transcribes them and drops them into the request queue.",
    hook: "POST /api/webhooks/callin creates a song request per call, visible in the station's Requests tab.",
    envKeys: ["VAPI_API_KEY", "RETELL_API_KEY", "BLAND_API_KEY", "CALLIN_WEBHOOK_TOKEN", "CALLIN_PHONE_NUMBER"],
    requiredKeys: ["CALLIN_WEBHOOK_TOKEN"],
    docsUrl: "https://docs.vapi.ai",
    configured: () => has("CALLIN_WEBHOOK_TOKEN") && anyOf("VAPI_API_KEY", "RETELL_API_KEY", "BLAND_API_KEY"),
  },
  {
    id: "merch",
    n: 10,
    name: "Merch & commerce",
    category: "Commerce",
    summary:
      "Sell station merch — shirts, stickers, limited drops — from the station's public page, checking out on your existing store.",
    hook: "A Merch section on /s/<slug> lists products from Shopify or Medusa; without a store it shows a plain shop link.",
    envKeys: [
      "SHOPIFY_STORE_DOMAIN",
      "SHOPIFY_STOREFRONT_TOKEN",
      "MEDUSA_BACKEND_URL",
      "MEDUSA_PUBLISHABLE_KEY",
      "MERCH_URL",
    ],
    requiredKeys: ["SHOPIFY_STOREFRONT_TOKEN"],
    docsUrl: "https://shopify.dev/docs",
    configured: () =>
      has("SHOPIFY_STORE_DOMAIN", "SHOPIFY_STOREFRONT_TOKEN") ||
      has("MEDUSA_BACKEND_URL", "MEDUSA_PUBLISHABLE_KEY") ||
      has("MERCH_URL"),
  },
  {
    id: "enrichment",
    n: 11,
    name: "Artist enrichment",
    category: "Web Search",
    summary:
      "Ground the now-playing card with an artist's news, tour dates and a current biography — the part Last.fm does not cover.",
    hook: "The Last.fm block on station pages gains a news/tour line; results are cached in integration_cache.",
    envKeys: ["EXA_API_KEY"],
    requiredKeys: ["EXA_API_KEY"],
    docsUrl: "https://exa.ai/docs/reference/search-api-guide",
    configured: () => has("EXA_API_KEY"),
  },
  {
    id: "archive",
    n: 12,
    name: "Offsite archive",
    category: "Storage",
    summary:
      "Copy finished recordings, clips and database backups to cheap object storage (Backblaze B2, Wasabi, R2 or S3) so the box is not the only copy.",
    hook: "The scheduler archives new recordings; Admin → Integrations has a preset picker and an Archive now action.",
    envKeys: [
      "S3_ENDPOINT",
      "S3_BUCKET",
      "S3_REGION",
      "S3_ACCESS_KEY_ID",
      "S3_SECRET_ACCESS_KEY",
      "TRANSLOADIT_AUTH_KEY",
      "TRANSLOADIT_AUTH_SECRET",
    ],
    requiredKeys: ["S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"],
    docsUrl: "https://www.backblaze.com/b2/docs/",
    configured: () =>
      has("S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY") ||
      has("TRANSLOADIT_AUTH_KEY", "TRANSLOADIT_AUTH_SECRET"),
  },
  {
    id: "abuse",
    n: 13,
    name: "Abuse protection",
    category: "Analytics",
    summary:
      "Fingerprint repeat abusers behind song requests, support messages and signups — on top of the IP rate limits the panel already applies.",
    hook: "Requests, support messages and signup call guardAbuse(); flagged visitors appear in Admin → Integrations.",
    envKeys: ["FINGERPRINT_API_KEY", "FINGERPRINT_REGION", "NEXT_PUBLIC_FINGERPRINT_PUBLIC_KEY"],
    requiredKeys: ["FINGERPRINT_API_KEY"],
    docsUrl: "https://dev.fingerprint.com/",
    configured: () => has("FINGERPRINT_API_KEY") || has("NEXT_PUBLIC_FINGERPRINT_PUBLIC_KEY"),
  },
  {
    id: "soundcloud",
    n: 14,
    name: "SoundCloud",
    category: "Music",
    summary:
      "Show a station's SoundCloud on its public page as SoundCloud's own official player, and publish its finished recordings to that account.",
    hook:
      "Landing page & branding → SoundCloud takes a profile/set/track link per station; the widget needs no key, lookups use SOUNDCLOUD_CLIENT_ID and uploads use the station's token.",
    envKeys: ["SOUNDCLOUD_CLIENT_ID", "SOUNDCLOUD_CLIENT_SECRET", "SOUNDCLOUD_ACCESS_TOKEN"],
    requiredKeys: ["SOUNDCLOUD_CLIENT_ID"],
    docsUrl: "https://developers.soundcloud.com/docs/api/guide",
    configured: () => has("SOUNDCLOUD_CLIENT_ID") || has("SOUNDCLOUD_ACCESS_TOKEN"),
  },
  {
    id: "mixcloud",
    n: 15,
    name: "Mixcloud",
    category: "Music",
    summary:
      "Embed a station's Mixcloud profile or show with Mixcloud's own widget, and publish finished mixes and shows to that account.",
    hook:
      "Landing page & branding → Mixcloud takes a profile/show link per station; the widget needs no key, lookups use the app token and uploads use the station's token.",
    envKeys: ["MIXCLOUD_CLIENT_ID", "MIXCLOUD_CLIENT_SECRET", "MIXCLOUD_ACCESS_TOKEN"],
    requiredKeys: ["MIXCLOUD_ACCESS_TOKEN"],
    docsUrl: "https://www.mixcloud.com/developers/",
    configured: () => has("MIXCLOUD_ACCESS_TOKEN") || has("MIXCLOUD_CLIENT_ID"),
  },
  {
    id: "metadata",
    n: 16,
    name: "Music metadata (MusicBrainz + Cover Art Archive)",
    category: "Music",
    summary:
      "Album, release year, label, catalogue ISRC, genres and cover art for the on-air track — from the open database behind most music apps, with artwork served by the Cover Art Archive.",
    hook:
      "A “Now playing · MusicBrainz” card on every station page, the now-playing page and the dashboard overview; Admin → Server settings → Music data & lyrics takes the contact string their policy asks for. AcoustID (ACOUSTID_API_KEY + Chromaprint) adds free audio-fingerprint identification for streams that report no title.",
    envKeys: ["MUSICBRAINZ_USER_AGENT", "ACOUSTID_API_KEY"],
    // No account and no key are required, so this is live on every install.
    requiredKeys: [],
    docsUrl: "https://musicbrainz.org/doc/MusicBrainz_API",
    configured: () => true,
    panelManaged: { href: "/admin/settings#metadata", label: "Server settings → Music data & lyrics" },
  },
  {
    id: "lyrics",
    n: 17,
    name: "Lyrics (LRCLIB)",
    category: "Music",
    summary:
      "Plain and time-coded lyrics for the on-air song, matched against the artist, title, album and duration the engine reports.",
    hook:
      "A collapsible lyrics block beside the now-playing card on every station page and the dashboard; results are cached for 15 minutes, and instrumentals are marked as such instead of showing nothing.",
    envKeys: ["LRCLIB_URL"],
    requiredKeys: [],
    docsUrl: "https://lrclib.net/docs",
    configured: () => true,
    panelManaged: { href: "/admin/settings#metadata", label: "Server settings → Music data & lyrics" },
  },
  {
    id: "recognition",
    n: 18,
    name: "Song recognition (SoundHound / Shazam / AudD)",
    category: "Music",
    summary:
      "Identify what a station is actually playing by fingerprinting its own audio, instead of trusting the ICY title the source pushes — an untagged or mis-tagged stream still gets the right track.",
    hook:
      "An “Identify this track” card under the lyrics on every station page and the dashboard overview; the server samples ~12s of the station's stream and calls SoundHound, Shazam (RapidAPI) or AudD, cached for a minute per station.",
    envKeys: [
      "SOUNDHOUND_API_KEY",
      "SOUNDHOUND_API_URL",
      "SOUNDHOUND_CLIENT_ID",
      "SOUNDHOUND_CLIENT_KEY",
      "SHAZAM_API_KEY",
      "SHAZAM_API_HOST",
      "AUDD_API_TOKEN",
    ],
    requiredKeys: [],
    docsUrl: "https://www.soundhound.com/voice-ai-products/developer/",
    panelManaged: { href: "/admin/settings#metadata", label: "Server settings → Music data & lyrics" },
    // The saved keys live in the settings table, so this environment-only check
    // is only the fallback: the admin payload reports the provider the station
    // pages will actually use, including a key saved in Server settings.
    configured: () =>
      anyOf("SHAZAM_API_KEY", "RAPIDAPI_KEY", "AUDD_API_TOKEN") ||
      has("SOUNDHOUND_API_URL") &&
        (has("SOUNDHOUND_API_KEY") || has("SOUNDHOUND_CLIENT_ID", "SOUNDHOUND_CLIENT_KEY")),
  },
  {
    id: "cloudflare",
    n: 19,
    name: "Cloudflare proxy & DNS",
    category: "Network",
    summary:
      "Turn the orange cloud on and off, see the zone and its SSL mode, and let the panel answer a DNS-01 challenge from inside Server settings → SSL — all without opening Cloudflare.",
    hook:
      "Admin → Server settings → Cloudflare shows the zone and manages the proxy; the certificate tab uses the same token to create the acme-challenge TXT record.",
    envKeys: ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ZONE_ID"],
    requiredKeys: ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ZONE_ID"],
    docsUrl: "https://developers.cloudflare.com/fundamentals/api/get-started/create-token/",
    configured: () => has("CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ZONE_ID"),
  },
  {
    id: "payments",
    n: 20,
    name: "Payments (Stripe)",
    category: "Commerce",
    summary:
      "Listener tips and paid memberships, checked out on Stripe's hosted page and confirmed by a signed webhook.",
    hook:
      "Tips and membership buttons appear on station pages when a secret key is set; POST /api/webhooks/stripe refuses a body it cannot verify.",
    envKeys: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
    requiredKeys: ["STRIPE_SECRET_KEY"],
    docsUrl: "https://docs.stripe.com/keys",
    configured: () => has("STRIPE_SECRET_KEY"),
  },
  {
    id: "notifications",
    n: 21,
    name: "Listener notifications (Knock)",
    category: "Email",
    summary:
      "Tell a listener their request is playing, or mail them about a reply, through Knock's workflow API (email / SMS / in-app with preference handling).",
    hook:
      "Request and reply flows call notify(). With no API key every notification is recorded on the panel instead of sent, so the Debug tab still answers “what would we have sent”. Push to the listener app is a separate card: it does not go through here.",
    envKeys: ["KNOCK_API_KEY"],
    // No required key: the panel's own notification log works without an account
    // anywhere, which is the state every install starts in.
    requiredKeys: [],
    docsUrl: "https://docs.knock.app/",
    configured: () => has("KNOCK_API_KEY"),
  },
  {
    id: "mobilepush",
    n: 25,
    name: "Mobile push (APNs / FCM — no service in between)",
    category: "Mobile",
    summary:
      "The panel delivers the listener app's push notifications itself, straight to Apple and Google, authenticated by your own API key (Dashboard → API, “push” scope). No notification account, no per-notification vendor.",
    hook:
      "POST /api/v1/push/notifications sends to the phones the app registered; the panel's Mobile push console (Dashboard → API) lists them, delivers a test and shows every send. With no credentials here the sends are still recorded with their targets, so nothing is lost while you set this up.",
    envKeys: [
      "FCM_SERVICE_ACCOUNT",
      "FCM_PROJECT_ID",
      "APNS_KEY_ID",
      "APNS_TEAM_ID",
      "APNS_PRIVATE_KEY",
      "APNS_TOPIC",
      "APNS_ENVIRONMENT",
      "PUSH_PROVIDER",
    ],
    // Either service is enough on its own: FCM covers Android (and Firebase iOS),
    // APNs covers an app that talks to Apple directly. An install that uses one
    // of them must not be told it is missing the other.
    requiredKeys: [],
    docsUrl: "https://firebase.google.com/docs/cloud-messaging/send-message",
    configured: () => configuredProviders().length > 0,
  },
  {
    id: "transcription",
    n: 22,
    name: "Episode transcription",
    category: "Video",
    summary:
      "Transcribe a finished recording so the replay page can carry a readable transcript and searchable episode text.",
    hook: "Recordings gain a transcript action; without a key episodes still archive and play, they just have no transcript.",
    envKeys: ["ASSEMBLYAI_API_KEY"],
    requiredKeys: [],
    docsUrl: "https://www.assemblyai.com/docs",
    configured: () => has("ASSEMBLYAI_API_KEY"),
  },
  {
    id: "errors",
    n: 23,
    name: "Error reporting (Sentry)",
    category: "Monitoring",
    summary:
      "Send unhandled errors to Sentry with the route and release attached, so a bug a listener hit is visible instead of only in the server log.",
    hook: "src/lib/errors.ts reports through the DSN when one is set; every install keeps logging locally either way.",
    envKeys: ["SENTRY_DSN"],
    requiredKeys: [],
    docsUrl: "https://docs.sentry.io/platforms/javascript/guides/nextjs/",
    configured: () => has("SENTRY_DSN"),
  },
  {
    id: "ssl",
    n: 24,
    name: "TLS certificates (free ACME authorities)",
    category: "Network",
    summary:
      "Issue and renew the panel's own certificate through Let's Encrypt, ZeroSSL or Google Trust Services, validated over HTTP-01, Cloudflare DNS or a manual TXT record.",
    hook:
      "Admin → Server settings → SSL chooses the authority and the challenge. Let's Encrypt needs nothing at all; ZeroSSL needs only its API key (the panel fetches that account's EAB credentials with it); Google Trust Services needs EAB keys from a Google Cloud project.",
    envKeys: ["ZEROSSL_API_KEY", "ZEROSSL_EAB_KID", "ZEROSSL_EAB_HMAC_KEY", "GTS_EAB_KID", "GTS_EAB_HMAC_KEY"],
    requiredKeys: [],
    docsUrl: "https://datatracker.ietf.org/doc/html/rfc8555#section-7.3.4",
    // Let's Encrypt needs no credentials at all, so certificates are available
    // on every install; the fields below are what the other two authorities ask
    // for before they will register an account.
    configured: () => true,
    panelManaged: { href: "/admin/settings/ssl", label: "Server settings → SSL" },
  },
];

/** One integration by id (never throws — returns undefined when unknown). */
export function integration(id: IntegrationId): IntegrationDef | undefined {
  return INTEGRATIONS.find((i) => i.id === id);
}

/**
 * Configuration snapshot for the admin console: which integrations are live and
 * which keys are still missing. Never includes key values.
 */
export function integrationSnapshot(): {
  id: IntegrationId;
  n: number;
  name: string;
  category: string;
  configured: boolean;
  missing: string[];
  requiredKeys: string[];
  envKeys: string[];
  summary: string;
  hook: string;
  docsUrl: string;
  panelManaged?: { href: string; label: string };
}[] {
  return INTEGRATIONS.map((i) => ({
    id: i.id,
    n: i.n,
    name: i.name,
    category: i.category,
    configured: i.configured(),
    // A key saved in the panel is not a missing key: the same resolution the
    // integration itself uses decides, so the card cannot say "not configured"
    // about a value that is in force.
    missing: i.requiredKeys.filter((k) => integrationValue(k) === ""),
    requiredKeys: i.requiredKeys,
    envKeys: i.envKeys,
    summary: i.summary,
    hook: i.hook,
    docsUrl: i.docsUrl,
    panelManaged: i.panelManaged,
  }));
}

// ---------------------------------------------------------------------------
// Feature 1 — the control-plane database.
// ---------------------------------------------------------------------------

/**
 * Safe database facts for the admin console and the /status page: which host and
 * database the panel is using, and whether that came from DATABASE_URL (i.e. a
 * managed server) or the local default. Credentials are never included.
 */
export function databaseFacts(): {
  managed: boolean;
  host: string;
  database: string;
  /** True when the URL carried a password — reported as a boolean only. */
  passwordProtected: boolean;
} {
  const raw = (process.env.DATABASE_URL || "").trim();
  const fallback = "postgres://app@127.0.0.1:5432/letsstreamit";
  const url = raw || fallback;
  try {
    const parsed = new URL(url);
    return {
      managed: raw !== "",
      host: parsed.host || "unknown",
      database: parsed.pathname.replace(/^\//, "") || "unknown",
      passwordProtected: parsed.password !== "",
    };
  } catch {
    return { managed: raw !== "", host: "unparseable", database: "unparseable", passwordProtected: false };
  }
}
