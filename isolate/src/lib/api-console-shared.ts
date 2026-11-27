/**
 * The account-level API console (`/dashboard/api`), shared by the server and
 * the browser.
 *
 * This product has had a public JSON API for a while — `GET /api/v1/stations/<id>`
 * answers now-playing to anyone and history/stats to a key — but nothing ever
 * *handed anyone a key*: the only screen that minted one threw the plaintext
 * away, and no page said what URL to call. Everything that decides what a key
 * means to an account therefore lives here as plain functions, so the rules can
 * be checked (`scripts/verify-api.ts`) instead of discovered by a customer whose
 * snippet 404s.
 *
 * Three things it owns:
 *
 *   * **The base URL.** A key is useless without one, and the right one is not
 *     always the panel's own origin: behind a reverse proxy the browser's
 *     address and the app's differ. {@link normalizeApiBaseUrl} accepts what a
 *     human types (with or without a trailing slash, with the `/api/v1` path or
 *     without it) and stores one canonical form.
 *   * **The scopes.** A key carries `read`, `stats`, `history` and `push`. `read`
 *     is not optional — a key that cannot even look at a station is not a key —
 *     so {@link parseScopes} always includes it and drops anything it does not
 *     recognise rather than minting a key with a scope no route reads. `push` is
 *     the one scope that writes: it registers the listener app's devices and
 *     sends them notifications (`src/lib/push-shared.ts`).
 *   * **The catalogue.** {@link API_FUNCTIONS} is the list of calls the console
 *     documents and lets you try. It is the same list the UI renders and the
 *     tests assert against, so a route cannot quietly stop being offered.
 *
 * No imports on purpose: this module is safe in a client component.
 */

/** Every key begins with this and a six-character prefix, then the secret. */
export const API_KEY_PREFIX = "lsi";

/** The path every endpoint in {@link API_FUNCTIONS} hangs off. */
export const API_PATH = "/api/v1";

/** Keys one account may hold. A person needs a handful; a runaway script does not. */
export const MAX_API_KEYS_PER_ACCOUNT = 25;

/** Longest base URL that can be stored. Comfortably more than any real address. */
export const API_BASE_URL_MAX = 200;

export type ApiScope = "read" | "stats" | "history" | "push";

/**
 * The scopes, in the order the UI lists them and the order they are stored in.
 * `read` is first because it is the one every key has.
 */
export const API_SCOPES: { id: ApiScope; label: string; hint: string }[] = [
  {
    id: "read",
    label: "Now playing & schedule",
    hint: "The song on air, the shows and the station's own details. Included with every key.",
  },
  {
    id: "stats",
    label: "Listener statistics",
    hint: "Listener samples over time and the all-time peak.",
  },
  {
    id: "history",
    label: "Track history",
    hint: "Recently played tracks and the most played ones.",
  },
  {
    id: "push",
    label: "Mobile push notifications",
    hint: "Register the app's devices and send them a notification, and read what was sent. The only scope that can write.",
  },
];

export function isApiScope(value: unknown): value is ApiScope {
  return value === "read" || value === "stats" || value === "history" || value === "push";
}

/**
 * Turn whatever a form or an API caller sent into a storable scope list.
 *
 * Accepts an array or a comma-separated string, keeps only scopes this panel
 * knows, de-duplicates, and always includes `read`. An unknown scope is dropped
 * rather than stored: a key that says it may do something no route implements is
 * a promise the panel cannot keep, and it would show up in the console as a
 * permission the customer then asks about.
 */
export function parseScopes(input: unknown): ApiScope[] {
  const raw = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(",")
      : [];
  const wanted = new Set(
    raw.map((v) => String(v).trim().toLowerCase()).filter(isApiScope)
  );
  wanted.add("read");
  return API_SCOPES.map((s) => s.id).filter((id) => wanted.has(id));
}

/** Stored form: the canonical comma-separated CSV (`read,stats,history`). */
export function serializeScopes(scopes: unknown): string {
  return parseScopes(scopes).join(",");
}

/**
 * One sentence naming what a key may do, for the console's table.
 *
 * Takes the stored CSV as readily as an array — the row a caller has in hand is
 * usually the `scopes` column, so parsing it is this function's job rather than
 * every caller's.
 */
export function scopesLabel(scopes: unknown): string {
  const parsed = parseScopes(scopes);
  return API_SCOPES.filter((s) => parsed.includes(s.id))
    .map((s) => s.label)
    .join(" · ");
}

/**
 * How a stored key is shown after the one time it is displayed in full: the
 * prefix is enough to tell two keys apart in a list, and nothing more.
 */
export function maskedApiKey(prefix: string): string {
  return `${API_KEY_PREFIX}_${String(prefix ?? "").trim()}_…`;
}

/** The panel's own API base — the default when an account has set nothing. */
export function defaultApiBaseUrl(origin: string): string {
  return `${String(origin ?? "").replace(/\/+$/, "")}${API_PATH}`;
}

export type BaseUrlResult = { ok: true; value: string } | { ok: false; error: string };

/**
 * Normalise a base URL a person typed, or say why it cannot be used.
 *
 * The accepted shapes are the ones people actually type: a bare origin
 * (`https://radio.example.com` — the `/api/v1` path is appended, because that is
 * what they mean by "my API URL"), an origin with the path (`…/api/v1`), and a
 * deeper prefix for an install served under a sub-path
 * (`https://host/radio/api/v1`). Trailing slashes are dropped so the stored
 * value and every snippet built from it agree.
 *
 * Refused, each with a sentence rather than a generic rejection: anything that
 * is not http/https (a `javascript:` or `ftp:` value here would end up inside a
 * URL a customer pastes into their own code), a credential embedded in the URL
 * (it would be written into every snippet), and a query string or fragment
 * (this is a base, not an endpoint — silently dropping them would hide a
 * misunderstanding).
 */
export function normalizeApiBaseUrl(input: string): BaseUrlResult {
  const raw = String(input ?? "").trim();
  if (!raw) return { ok: false, error: "Enter a URL, or clear the field to use this panel's own address." };
  if (raw.length > API_BASE_URL_MAX) {
    return { ok: false, error: `Keep the URL under ${API_BASE_URL_MAX} characters.` };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return {
      ok: false,
      error: "That is not a URL — include the scheme, for example https://radio.example.com.",
    };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "Only http:// and https:// addresses work — other schemes are not callable over the network." };
  }
  if (url.username || url.password) {
    return { ok: false, error: "Remove the username and password from the address." };
  }
  if (url.search || url.hash) {
    return { ok: false, error: "Drop the query string and the #fragment — this is a base URL, not one call." };
  }
  let path = url.pathname.replace(/\/+$/, "");
  if (path === "") path = API_PATH;
  return { ok: true, value: `${url.origin}${path}` };
}

/**
 * The base URL to use for an account: its own value when valid, the panel's
 * origin otherwise.
 *
 * Defensive about the stored value because it is read on every console render
 * and on every snippet: a value that was written before a rule existed (or by
 * hand in psql) falls back to the default instead of producing a broken call.
 */
export function resolveApiBaseUrl(custom: string | null | undefined, origin: string): string {
  const raw = String(custom ?? "").trim();
  if (!raw) return defaultApiBaseUrl(origin);
  const normalized = normalizeApiBaseUrl(raw);
  return normalized.ok ? normalized.value : defaultApiBaseUrl(origin);
}

/** Join a base URL and an endpoint path, tolerating either side's slashes. */
export function apiUrl(base: string, path: string): string {
  const b = String(base ?? "").replace(/\/+$/, "");
  const p = String(path ?? "");
  if (/^https?:\/\//i.test(p)) return p;
  return `${b}${p.startsWith("/") ? p : `/${p}`}`;
}

/** Fill `{id}` in a catalogue path with a real station id (or leave it). */
export function fillStationId(path: string, stationId?: string | null): string {
  return stationId ? path.replace("{id}", stationId) : path;
}

export type ApiFunctionDef = {
  /** Stable key, used by the UI and the tests. */
  id: string;
  method: "GET" | "POST";
  /** Path relative to the API base; `{id}` is a station id. */
  path: string;
  title: string;
  detail: string;
  /**
   * The scope the call needs, or null when a valid key is all it takes or when
   * it needs no key at all (`keyRequired` distinguishes those two).
   */
  scope: ApiScope | null;
  /** True when an anonymous caller is refused at the door. */
  keyRequired: boolean;
  /**
   * True when the console must have a station selected for this call — because
   * the path carries an `{id}`, or (the push send) because the body names one.
   */
  needsStation: boolean;
  /**
   * A body to send, and to show in the snippets, for the write calls. A function
   * because the same call has to be filled in for the station the console's
   * picker currently names — a hard-coded id would be a snippet that cannot
   * work on any install but the one it was written on.
   */
  sampleBody?: (ctx: { stationId?: string | null }) => Record<string, unknown>;
};

/**
 * Every call the console offers, in the order it lists them: the two that need
 * no station first, then the three per-station views.
 *
 * The `detail` sentences are what a customer reads before copying a snippet, so
 * they say what comes back rather than naming the route again.
 */
export const API_FUNCTIONS: ApiFunctionDef[] = [
  {
    id: "me",
    method: "GET",
    path: "/me",
    title: "The key itself",
    detail: "The account behind the key, the scopes it carries, and the stations it may read. The first call to make when a key is not doing what you expect.",
    scope: null,
    keyRequired: true,
    needsStation: false,
  },
  {
    id: "stations",
    method: "GET",
    path: "/stations",
    title: "Your stations",
    detail: "Every station this key can read, with its live status, listener count and the API URL of its own detail document.",
    scope: null,
    keyRequired: true,
    needsStation: false,
  },
  {
    id: "nowplaying",
    method: "GET",
    path: "/stations/{id}",
    title: "Now playing",
    detail: "The current track, the recent one before it, the next shows and the station's details. Open — no key needed, so a now-playing widget on your own site can just poll it.",
    scope: null,
    keyRequired: false,
    needsStation: true,
  },
  {
    id: "history",
    method: "GET",
    path: "/stations/{id}?view=history",
    title: "Track history",
    detail: "The last 50 tracks and the 20 most played, newest first. This is the call a “recently played” page is built from.",
    scope: "history",
    keyRequired: false,
    needsStation: true,
  },
  {
    id: "stats",
    method: "GET",
    path: "/stations/{id}?view=stats&hours=24",
    title: "Listener statistics",
    detail: "Listener samples over the last 24 hours (1–168 via `hours`) plus the all-time peak.",
    scope: "stats",
    keyRequired: false,
    needsStation: true,
  },
  {
    id: "push-events",
    method: "GET",
    path: "/push/events",
    title: "What the app can subscribe to",
    detail:
      "The notification types, their labels and the platform ids the app sends. Open — an app draws its settings screen before anybody signs in.",
    scope: null,
    keyRequired: false,
    needsStation: false,
  },
  {
    id: "push-devices",
    method: "GET",
    path: "/push/devices",
    title: "The app's registered devices",
    detail:
      "Every install registered for push on this account, with its platform, its own subscriptions and a masked token. Never the token itself.",
    scope: null,
    keyRequired: true,
    needsStation: false,
  },
  {
    id: "push-register",
    method: "POST",
    path: "/push/devices",
    title: "Register a device",
    detail:
      "What the app calls on launch with the token its push library returned. Repeat it freely: a token updates its own row instead of piling up.",
    scope: null,
    keyRequired: true,
    needsStation: false,
    sampleBody: () => ({
      token: "<the token your push library returned>",
      platform: "android",
      deviceName: "Pixel 8",
      events: ["station_live", "show_reminder"],
      stations: ["*"],
    }),
  },
  {
    id: "push-send",
    method: "POST",
    path: "/push/notifications",
    title: "Send a push",
    detail:
      "One notification to the devices subscribed to a station and event. `audience: \"test\"` sends it to your own devices only.",
    scope: "push",
    keyRequired: true,
    needsStation: true,
    sampleBody: (ctx) => ({
      stationId: ctx.stationId ?? "<station id>",
      event: "announcement",
      title: "Live in ten minutes",
      body: "The morning show is about to start.",
      audience: "test",
    }),
  },
  {
    id: "push-log",
    method: "GET",
    path: "/push/notifications?stationId={id}",
    title: "What was pushed",
    detail:
      "The newest sends for a station with how many devices each targeted and reached — the answer to “the app says it got nothing”.",
    scope: "push",
    keyRequired: true,
    needsStation: true,
  },
];

/** The placeholder a snippet uses when no key has just been minted. */
export const API_KEY_PLACEHOLDER = "<YOUR_API_KEY>";

function snippetKey(key: string | null | undefined): string {
  return String(key ?? "").trim() || API_KEY_PLACEHOLDER;
}

/**
 * A `curl` line for one call, with the account's own base URL and key already
 * substituted — the console's whole point is that nothing has to be assembled
 * by hand.
 *
 * A body turns it into a POST with a `Content-Type` and an inline `-d`, which is
 * what the push calls need; without one the line stays a plain GET, unaltered.
 */
export function curlExample(input: {
  base: string;
  key?: string | null;
  path: string;
  stationId?: string | null;
  body?: Record<string, unknown> | null;
}): string {
  const lines = [
    `curl -H "Authorization: Bearer ${snippetKey(input.key)}" \\`,
  ];
  if (input.body) {
    lines.push(`  -H "Content-Type: application/json" \\`);
    lines.push(`  -d '${JSON.stringify(input.body)}' \\`);
  }
  lines.push(`  "${apiUrl(input.base, fillStationId(input.path, input.stationId))}"`);
  return lines.join("\n");
}

/** The same call in JavaScript, for the customers who paste into a site. */
export function jsExample(input: {
  base: string;
  key?: string | null;
  path: string;
  stationId?: string | null;
  body?: Record<string, unknown> | null;
}): string {
  const url = apiUrl(input.base, fillStationId(input.path, input.stationId));
  if (input.body) {
    return [
      `const res = await fetch("${url}", {`,
      `  method: "POST",`,
      `  headers: {`,
      `    Authorization: \`Bearer ${snippetKey(input.key)}\`,`,
      `    "Content-Type": "application/json",`,
      `  },`,
      `  body: JSON.stringify(${JSON.stringify(input.body, null, 2).replace(/\n/g, "\n  ")}),`,
      `});`,
      `const data = await res.json();`,
    ].join("\n");
  }
  return [
    `const res = await fetch("${url}", {`,
    `  headers: { Authorization: \`Bearer ${snippetKey(input.key)}\` },`,
    `});`,
    `const data = await res.json();`,
  ].join("\n");
}
