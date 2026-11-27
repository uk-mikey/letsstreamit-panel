/**
 * Every credential the panel can hold for an optional service, in one list.
 *
 * This is the single source of truth for "what can be configured in Admin →
 * Integrations": src/lib/integration-env.ts stores and resolves the values,
 * src/lib/integrations.ts renders one card per integration, and each client
 * module reads its own keys through `integrationValue(env)`.
 *
 * Two rules keep it honest:
 *
 *   * `env` is the environment variable name, and it stays the identity of a
 *     value everywhere — in the stored file, in the admin API and in the
 *     modules. A host that would rather keep a secret in its own environment
 *     (systemd, Docker, a secret manager) still can: a variable that is present
 *     in the process environment always wins over the value saved here, and the
 *     admin tab says so per field instead of letting a save look ignored.
 *   * nothing in this file is a value. It is the catalogue of names, labels and
 *     hints — safe to ship to the browser, which is exactly what the admin form
 *     needs.
 *
 * `serverOnly` marks the few settings that cannot live here: the panel's own
 * database connection is needed *before* any storage exists, so it has to be in
 * the process environment. Those are listed so the admin tab can explain the
 * gap rather than hide it.
 */

export type IntegrationKey = {
  /** Environment variable name — the stable id of this credential. */
  env: string;
  /** Integration id from src/lib/integrations.ts. */
  integration: string;
  /** Field label in the admin form. */
  label: string;
  /** Never echoed back to a browser; the form shows "set"/"not set" instead. */
  secret: boolean;
  /** One sentence: where to get it, or what it needs to be. */
  hint: string;
  /** Example value, shown as the input's placeholder. Never a real secret. */
  example?: string;
  /**
   * True for values that must come from the server's own environment because
   * they are needed before the panel can read anything — DATABASE_URL today.
   */
  serverOnly?: boolean;
};

export const INTEGRATION_KEYS: IntegrationKey[] = [
  /* ---------------------------------------------------------------- 1 database */
  {
    env: "DATABASE_URL",
    integration: "database",
    label: "Postgres connection URL",
    secret: true,
    hint:
      "The panel reads its own database before it can store anything, so this one lives in the server's environment (a systemd unit, a Docker environment or install.sh) and not in the panel.",
    example: "postgres://user:password@db.example.com:5432/letsstreamit",
    serverOnly: true,
  },

  /* ---------------------------------------------------------------- 2 uptime */
  {
    env: "UPTIMEROBOT_API_KEY",
    integration: "uptime",
    label: "UptimeRobot API key",
    secret: true,
    hint:
      "UptimeRobot → My Settings → API Settings → Main API key. The panel creates one HTTP monitor per station and one for the panel itself.",
    example: "u1234567-abcdef1234567890abcdef12",
  },

  /* ------------------------------------------------------------- 3 heartbeat */
  {
    env: "CRONITOR_PING_KEY",
    integration: "heartbeat",
    label: "Cronitor ping key",
    secret: true,
    hint:
      "Cronitor → a monitor of type “Heartbeat” → its ping key. The 60-second scheduler pings it every tick, so a stalled scheduler is visible from outside.",
    example: "PING_KEY_FROM_CRONITOR",
  },
  {
    env: "CRONITOR_MONITOR",
    integration: "heartbeat",
    label: "Cronitor monitor code",
    secret: false,
    hint: "Optional. The monitor's code or key from its URL, sent as the ping's identifier.",
    example: "scheduler-loop",
  },

  /* ----------------------------------------------------------------- 4 video */
  {
    env: "MUX_TOKEN_ID",
    integration: "video",
    label: "Mux token ID",
    secret: false,
    hint: "Mux → Settings → Access Tokens → create a token with Mux Video read/write. The ID is the username half.",
    example: "your-mux-token-id",
  },
  {
    env: "MUX_TOKEN_SECRET",
    integration: "video",
    label: "Mux token secret",
    secret: true,
    hint: "The secret half of the same Mux access token. Recordings upload to it and play back as HLS from Mux's CDN.",
  },

  /* ---------------------------------------------------------------- 5 search */
  {
    env: "MEILI_HOST",
    integration: "search",
    label: "Meilisearch URL",
    secret: false,
    hint: "Your Meilisearch instance's base URL. Directory and library search use it when it answers, and fall back to Postgres when it does not.",
    example: "http://127.0.0.1:7700",
  },
  {
    env: "MEILI_API_KEY",
    integration: "search",
    label: "Meilisearch API key",
    secret: true,
    hint: "A key with search and documents permissions (the admin/master key works too, but a scoped key is better).",
  },

  /* --------------------------------------------------------------- 6 support */
  {
    env: "CHATWOOT_URL",
    integration: "support",
    label: "Chatwoot URL",
    secret: false,
    hint: "Your Chatwoot installation's base URL — self-hosted or cloud.",
    example: "https://app.chatwoot.com",
  },
  {
    env: "CHATWOOT_WEBSITE_TOKEN",
    integration: "support",
    label: "Chatwoot website token",
    secret: true,
    hint: "Chatwoot → Inboxes → your website inbox → Configuration → website token. This is what draws the help widget.",
  },
  {
    env: "CHATWOOT_API_ACCESS_TOKEN",
    integration: "support",
    label: "Chatwoot API access token",
    secret: true,
    hint:
      "Chatwoot → Profile settings → Access token. Lets the panel file a conversation for a listener instead of only drawing the widget.",
  },
  {
    env: "CHATWOOT_ACCOUNT_ID",
    integration: "support",
    label: "Chatwoot account id",
    secret: false,
    hint: "The number in your Chatwoot URL after /app/accounts/.",
    example: "1",
  },
  {
    env: "CHATWOOT_INBOX_ID",
    integration: "support",
    label: "Chatwoot inbox id",
    secret: false,
    hint: "Optional. The inbox conversations should be raised in; Chatwoot's default inbox is used when this is blank.",
    example: "7",
  },

  /* ------------------------------------------------------------ 7 analytics */
  {
    env: "POSTHOG_API_KEY",
    integration: "analytics",
    label: "PostHog project API key (server)",
    secret: true,
    hint: "PostHog → Project settings → Project API key. Server-side events (signups, stations, tune-ins) are captured with it.",
    example: "phc_xxxxxxxxxxxxxxxx",
  },
  {
    env: "POSTHOG_PROJECT_KEY",
    integration: "analytics",
    label: "PostHog project key (alias)",
    secret: true,
    hint:
      "Optional. Only for a PostHog instance that issues a separate “project API key”: it is read as an alternative to the server key above.",
  },
  {
    env: "POSTHOG_HOST",
    integration: "analytics",
    label: "PostHog host",
    secret: false,
    hint: "Optional. Your PostHog instance, for EU cloud or self-hosting. Defaults to https://us.i.posthog.com.",
    example: "https://eu.i.posthog.com",
  },
  {
    env: "NEXT_PUBLIC_POSTHOG_KEY",
    integration: "analytics",
    label: "PostHog browser key",
    secret: false,
    hint:
      "Public by design: the browser snippet captures pageviews with it. Usually the same project key as the server one.",
  },
  {
    env: "NEXT_PUBLIC_POSTHOG_HOST",
    integration: "analytics",
    label: "PostHog browser host",
    secret: false,
    hint: "Optional — only needed when the browser should send to a host other than the server one.",
  },

  /* ----------------------------------------------------------- 8 newsletter */
  {
    env: "BEEHIIV_API_KEY",
    integration: "newsletter",
    label: "beehiiv API key",
    secret: true,
    hint: "beehiiv → Settings → API → create an API key. Listener signups on station pages are added to the publication.",
  },
  {
    env: "BEEHIIV_PUBLICATION_ID",
    integration: "newsletter",
    label: "beehiiv publication id",
    secret: false,
    hint: "beehiiv → Settings → Publication → the id (starts with pub_).",
    example: "pub_00000000-0000-0000-0000-000000000000",
  },
  {
    env: "BUTTONDOWN_API_KEY",
    integration: "newsletter",
    label: "Buttondown API key",
    secret: true,
    hint: "Optional alternative to beehiiv: Buttondown → Settings → Programming → API key.",
  },
  {
    env: "NEWSLETTER_FROM_NAME",
    integration: "newsletter",
    label: "Newsletter from name",
    secret: false,
    hint: "Optional. The name subscribers see as the sender.",
    example: "Kiosk FM",
  },

  /* ---------------------------------------------------------------- 9 voice */
  {
    env: "ELEVENLABS_API_KEY",
    integration: "voice",
    label: "ElevenLabs API key",
    secret: true,
    hint: "ElevenLabs → Profile → API key. Liner Studio generates station voice tracks with it.",
  },
  {
    env: "ELEVENLABS_VOICE_ID",
    integration: "voice",
    label: "ElevenLabs voice id",
    secret: false,
    hint: "Optional. The voice to use when the request itself does not name one.",
  },
  {
    env: "CARTESIA_API_KEY",
    integration: "voice",
    label: "Cartesia API key",
    secret: true,
    hint: "Cartesia → API keys. The preferred engine when it is configured.",
  },
  {
    env: "PLAYHT_USER_ID",
    integration: "voice",
    label: "PlayHT user id",
    secret: false,
    hint: "PlayHT → API access → the user id. PlayHT needs this and the secret key together.",
  },
  {
    env: "PLAYHT_SECRET_KEY",
    integration: "voice",
    label: "PlayHT secret key",
    secret: true,
    hint: "The secret half of the same PlayHT API credentials.",
  },
  {
    env: "RESEMBLE_API_KEY",
    integration: "voice",
    label: "Resemble AI API key",
    secret: true,
    hint: "Resemble AI → Settings → API keys.",
  },
  {
    env: "ELEVENLABS_MODEL_ID",
    integration: "voice",
    label: "ElevenLabs model id",
    secret: false,
    hint: "Optional. Defaults to eleven_multilingual_v2.",
    example: "eleven_multilingual_v2",
  },
  {
    env: "CARTESIA_VOICE_ID",
    integration: "voice",
    label: "Cartesia voice id",
    secret: false,
    hint: "Optional. The voice Cartesia speaks the liner in when the request does not name one.",
  },
  {
    env: "CARTESIA_MODEL_ID",
    integration: "voice",
    label: "Cartesia model id",
    secret: false,
    hint: "Optional. Defaults to sonic-2.",
    example: "sonic-2",
  },
  {
    env: "CARTESIA_VERSION",
    integration: "voice",
    label: "Cartesia API version",
    secret: false,
    hint: "Optional. The Cartesia-Version header; defaults to 2024-06-10.",
    example: "2024-06-10",
  },
  {
    env: "PLAYHT_VOICE_ID",
    integration: "voice",
    label: "PlayHT voice",
    secret: false,
    hint: "Optional. A PlayHT voice manifest URL or id.",
  },
  {
    env: "PLAYHT_ENGINE",
    integration: "voice",
    label: "PlayHT engine",
    secret: false,
    hint: "Optional. Defaults to PlayHT2.0-turbo.",
    example: "PlayHT2.0-turbo",
  },
  {
    env: "RESEMBLE_VOICE_ID",
    integration: "voice",
    label: "Resemble voice id",
    secret: false,
    hint: "Optional. The Resemble AI voice to synthesize with.",
  },

  /* --------------------------------------------------------------- 9 callin */
  {
    env: "VAPI_API_KEY",
    integration: "callin",
    label: "Vapi API key",
    secret: true,
    hint: "Vapi → API keys. The voice agent that answers the call-in line.",
  },
  {
    env: "RETELL_API_KEY",
    integration: "callin",
    label: "Retell API key",
    secret: true,
    hint: "Alternative to Vapi: Retell AI → API keys.",
  },
  {
    env: "BLAND_API_KEY",
    integration: "callin",
    label: "Bland AI API key",
    secret: true,
    hint: "Alternative to Vapi and Retell: Bland → API keys.",
  },
  {
    env: "CALLIN_WEBHOOK_TOKEN",
    integration: "callin",
    label: "Call-in webhook token",
    secret: true,
    hint:
      "A secret you invent, pasted into the provider so only it can post calls to this panel. The webhook route refuses anything else.",
    example: "a-long-random-string",
  },
  {
    env: "CALLIN_PHONE_NUMBER",
    integration: "callin",
    label: "Call-in phone number",
    secret: false,
    hint: "Optional. Shown to listeners as the number to call.",
    example: "+15550100",
  },

  /* ---------------------------------------------------------------- 10 merch */
  {
    env: "SHOPIFY_STORE_DOMAIN",
    integration: "merch",
    label: "Shopify store domain",
    secret: false,
    hint: "The *.myshopify.com domain of the store selling your merch.",
    example: "kiosk-fm.myshopify.com",
  },
  {
    env: "SHOPIFY_STOREFRONT_TOKEN",
    integration: "merch",
    label: "Shopify Storefront API token",
    secret: true,
    hint: "Shopify → Apps → develop an app → Storefront API access token (public). Products render on the station page.",
  },
  {
    env: "MEDUSA_BACKEND_URL",
    integration: "merch",
    label: "Medusa backend URL",
    secret: false,
    hint: "Alternative to Shopify: your Medusa server's URL.",
    example: "https://medusa.example.com",
  },
  {
    env: "MEDUSA_PUBLISHABLE_KEY",
    integration: "merch",
    label: "Medusa publishable key",
    secret: false,
    hint: "The pk_ key from your Medusa backend. Not secret — it is meant for storefronts.",
  },
  {
    env: "MERCH_URL",
    integration: "merch",
    label: "External shop link",
    secret: false,
    hint: "The fallback: if this is set the station page links straight to your shop instead of listing products.",
    example: "https://shop.example.com",
  },

  /* ----------------------------------------------------------- 11 enrichment */
  {
    env: "EXA_API_KEY",
    integration: "enrichment",
    label: "Exa API key",
    secret: true,
    hint: "exa.ai → Dashboard → API keys. Adds artist news and tour dates beside the now-playing card.",
  },

  /* -------------------------------------------------------------- 12 archive */
  {
    env: "S3_ENDPOINT",
    integration: "archive",
    label: "S3 endpoint",
    secret: false,
    hint:
      "Your object store's S3 endpoint — Backblaze B2 (https://s3.us-west-004.backblazeb2.com), Wasabi, Cloudflare R2 or AWS.",
    example: "https://s3.us-west-004.backblazeb2.com",
  },
  {
    env: "S3_BUCKET",
    integration: "archive",
    label: "S3 bucket",
    secret: false,
    hint: "The bucket recordings and backups are copied to.",
    example: "kiosk-fm-archive",
  },
  {
    env: "S3_REGION",
    integration: "archive",
    label: "S3 region",
    secret: false,
    hint: "Optional for most providers; required by AWS. Defaults to us-east-1.",
    example: "us-west-004",
  },
  {
    env: "S3_ACCESS_KEY_ID",
    integration: "archive",
    label: "S3 access key id",
    secret: false,
    hint: "An application key with write access to that bucket.",
  },
  {
    env: "S3_SECRET_ACCESS_KEY",
    integration: "archive",
    label: "S3 secret access key",
    secret: true,
    hint: "The secret half of the same application key.",
  },
  {
    env: "TRANSLOADIT_AUTH_KEY",
    integration: "archive",
    label: "Transloadit auth key",
    secret: false,
    hint: "Optional: Transloadit normalises uploads (loudness, format) before they reach the library.",
  },
  {
    env: "TRANSLOADIT_AUTH_SECRET",
    integration: "archive",
    label: "Transloadit auth secret",
    secret: true,
    hint: "The secret half of the same Transloadit account.",
  },

  /* ---------------------------------------------------------------- 13 abuse */
  {
    env: "FINGERPRINT_API_KEY",
    integration: "abuse",
    label: "Fingerprint secret API key",
    secret: true,
    hint: "Fingerprint → Dashboard → API keys → secret key. Repeat abusers are fingerprinted server-side.",
  },
  {
    env: "FINGERPRINT_REGION",
    integration: "abuse",
    label: "Fingerprint region",
    secret: false,
    hint: "Optional. eu or ap, when your Fingerprint workspace is in another region.",
    example: "eu",
  },
  {
    env: "NEXT_PUBLIC_FINGERPRINT_PUBLIC_KEY",
    integration: "abuse",
    label: "Fingerprint public key",
    secret: false,
    hint: "Optional, public by design: the browser half of the same workspace, used only if you load their JS agent yourself.",
  },

  /* ----------------------------------------------------------- 14 SoundCloud */
  {
    env: "SOUNDCLOUD_CLIENT_ID",
    integration: "soundcloud",
    label: "SoundCloud client id",
    secret: false,
    hint: "SoundCloud → Your apps → the app's client id. Lookups (track and playlist metadata) need only this.",
  },
  {
    env: "SOUNDCLOUD_CLIENT_SECRET",
    integration: "soundcloud",
    label: "SoundCloud client secret",
    secret: true,
    hint: "The same app's client secret, needed to exchange tokens for uploads.",
  },
  {
    env: "SOUNDCLOUD_ACCESS_TOKEN",
    integration: "soundcloud",
    label: "SoundCloud access token",
    secret: true,
    hint: "The OAuth token of the account finished recordings are published to.",
  },

  /* ------------------------------------------------------------- 15 Mixcloud */
  {
    env: "MIXCLOUD_CLIENT_ID",
    integration: "mixcloud",
    label: "Mixcloud client id",
    secret: false,
    hint: "Mixcloud → Developers → your app's client id.",
  },
  {
    env: "MIXCLOUD_CLIENT_SECRET",
    integration: "mixcloud",
    label: "Mixcloud client secret",
    secret: true,
    hint: "The same app's client secret.",
  },
  {
    env: "MIXCLOUD_ACCESS_TOKEN",
    integration: "mixcloud",
    label: "Mixcloud access token",
    secret: true,
    hint: "The OAuth token of the account mixes are published to.",
  },

  /* --------------------------------------------------- 19 Cloudflare (proxy) */
  {
    env: "CLOUDFLARE_API_TOKEN",
    integration: "cloudflare",
    label: "Cloudflare API token",
    secret: true,
    hint:
      "Cloudflare → My Profile → API Tokens → create a token with Zone → DNS → Edit and Zone → Zone Settings → Edit (add Zone → Zone → Read to see the zone here).",
  },
  {
    env: "CLOUDFLARE_ZONE_ID",
    integration: "cloudflare",
    label: "Cloudflare zone id",
    secret: false,
    hint: "Cloudflare → your domain → Overview → the hex Zone ID in the right-hand column. It is not the domain name.",
    example: "023e105f4ecef8ad9ca31a8372d0c353",
  },

  /* ---------------------------------------------------------- 20 payments */
  {
    env: "STRIPE_SECRET_KEY",
    integration: "payments",
    label: "Stripe secret key",
    secret: true,
    hint: "Stripe → Developers → API keys → secret key (sk_…). Tips and memberships are created with it.",
  },
  {
    env: "STRIPE_WEBHOOK_SECRET",
    integration: "payments",
    label: "Stripe webhook secret",
    secret: true,
    hint:
      "Stripe → Developers → Webhooks → your endpoint → signing secret (whsec_…). /api/webhooks/stripe refuses an unsigned body without it.",
  },

  /* ----------------------------------------------------- 22 notifications */
  {
    env: "KNOCK_API_KEY",
    integration: "notifications",
    label: "Knock API key",
    secret: true,
    hint:
      "Optional. Knock → Developers → API keys, for “your request is playing” style notifications by email or SMS. Push to the listener app does not use this — it is delivered by the panel itself, through the mobile push fields on their own card.",
  },

  /* --------------------------------------------------------- 26 mobile push */
  {
    env: "FCM_SERVICE_ACCOUNT",
    integration: "mobilepush",
    label: "FCM service account (JSON)",
    secret: true,
    hint:
      "Firebase console → Project settings → Service accounts → Generate new private key. Paste the whole downloaded JSON on one line: the panel reads client_email, private_key and project_id out of it. Needed for Android (and for an iOS app built on Firebase).",
  },
  {
    env: "FCM_PROJECT_ID",
    integration: "mobilepush",
    label: "FCM project id (optional)",
    secret: false,
    hint:
      "Only if it is not inside the service account JSON — the panel normally takes project_id from that file. Set it to override.",
    example: "my-radio-app-1a2b3",
  },
  {
    env: "APNS_KEY_ID",
    integration: "mobilepush",
    label: "APNs key id",
    secret: false,
    hint:
      "Apple Developer → Certificates, Identifiers & Profiles → Keys → the key you made for APNs (10 characters). It is the `kid` in the token the panel signs.",
    example: "ABC123DEFG",
  },
  {
    env: "APNS_TEAM_ID",
    integration: "mobilepush",
    label: "Apple team id",
    secret: false,
    hint:
      "Apple Developer → Membership details → Team ID (10 characters). Together with the key id it identifies you to Apple.",
    example: "9A8B7C6D5E",
  },
  {
    env: "APNS_PRIVATE_KEY",
    integration: "mobilepush",
    label: "APNs private key (.p8)",
    secret: true,
    hint:
      "The .p8 file you downloaded when you created the key — paste its whole contents, BEGIN PRIVATE KEY line and all. It can only be downloaded once; make a new key if you no longer have it.",
  },
  {
    env: "APNS_TOPIC",
    integration: "mobilepush",
    label: "App bundle id (APNs topic)",
    secret: false,
    hint:
      "Your iOS app's bundle id (com.example.radio), from Xcode or Apple Developer → Identifiers. Optional if the app sends its own bundle id as `app` when it registers the device.",
    example: "com.example.radio",
  },
  {
    env: "APNS_ENVIRONMENT",
    integration: "mobilepush",
    label: "APNs environment",
    secret: false,
    hint:
      "`production` (App Store and TestFlight builds, the default) or `sandbox` (a debug build run from Xcode). Tokens from one are refused by the other.",
    example: "production",
  },
  {
    env: "PUSH_PROVIDER",
    integration: "mobilepush",
    label: "Pin one provider (optional)",
    secret: false,
    hint:
      "`fcm` or `apns` to send everything through that one service. Leave empty to use every service you have credentials for — each device is delivered through the one it registered with.",
    example: "fcm",
  },

  /* ----------------------------------------------------- 23 transcription */
  {
    env: "ASSEMBLYAI_API_KEY",
    integration: "transcription",
    label: "AssemblyAI API key",
    secret: true,
    hint: "Optional. AssemblyAI → Dashboard → API key, to transcribe finished recordings into episode transcripts.",
  },

  /* ------------------------------------------- 25 TLS certificates (ACME) */
  {
    env: "ZEROSSL_API_KEY",
    integration: "ssl",
    label: "ZeroSSL API key",
    secret: true,
    hint:
      "ZeroSSL → Developer → API key. With this saved the panel fetches this account's ACME EAB credentials itself — the EAB pair below is then optional.",
  },
  {
    env: "ZEROSSL_EAB_KID",
    integration: "ssl",
    label: "ZeroSSL EAB key id",
    secret: false,
    hint:
      "Optional with the API key above. ZeroSSL → Developer → EAB credentials, only when you would rather paste the pair the panel otherwise fetches for you.",
  },
  {
    env: "ZEROSSL_EAB_HMAC_KEY",
    integration: "ssl",
    label: "ZeroSSL EAB HMAC key",
    secret: true,
    hint:
      "The HMAC half of the same ZeroSSL pair (base64 — paste it exactly as ZeroSSL shows it). Optional when the API key above is saved.",
  },
  {
    env: "GTS_EAB_KID",
    integration: "ssl",
    label: "Google Trust Services EAB key id",
    secret: false,
    hint:
      "From `gcloud publicca external-account-keys create` in a Google Cloud project — a plain Google API key cannot create one. One key registers exactly one ACME account and is consumed doing it.",
  },
  {
    env: "GTS_EAB_HMAC_KEY",
    integration: "ssl",
    label: "Google Trust Services EAB HMAC key",
    secret: true,
    hint: "The HMAC half of the same Google Trust Services pair.",
  },

  /* --------------------------------------------------- 24 error reporting */
  {
    env: "SENTRY_DSN",
    integration: "errors",
    label: "Sentry DSN",
    secret: true,
    hint:
      "Optional. Sentry → your project → Settings → Client Keys → the DSN. Errors are still logged locally when this is blank.",
    example: "https://examplePublicKey@o0.ingest.sentry.io/0",
  },
];

/** One catalogue entry by environment-variable name. */
export function integrationKey(env: string): IntegrationKey | undefined {
  return INTEGRATION_KEYS.find((k) => k.env === env);
}

/** The catalogue entries belonging to one integration id, in listed order. */
export function keysForIntegration(id: string): IntegrationKey[] {
  return INTEGRATION_KEYS.filter((k) => k.integration === id);
}

/** Names only — what the admin API is allowed to accept a value for. */
export function integrationKeyNames(): string[] {
  return INTEGRATION_KEYS.map((k) => k.env);
}
