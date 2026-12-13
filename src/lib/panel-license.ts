/**
 * The panel's own licence.
 *
 * An install is locked until an administrator enters a key that a licence
 * server reports as active. The servers are hardcoded, the key is kept in this
 * panel's `settings` table, and only an admin can set or replace it.
 *
 * The check uses the licence servers' JSON API:
 *
 *   POST /api/v1/license/activate   { license_key, instance_id, device_name }
 *   POST /api/v1/license/validate   { license_key, instance_id }
 *   POST /api/v1/license/deactivate { license_key, instance_id }
 *
 * Activation takes a seat once, when the key is entered. A re-check validates
 * the saved key against the same install id. Validation runs at start-up and
 * once a day; an unreachable server keeps the last good facts, while a positive
 * refusal locks the panel. The id that identifies this installation is random
 * and stable, stored beside the key.
 *
 * The first server is asked first. The second one is asked when the first does
 * not know the key, answers a temporary error, or cannot be reached.
 */

import { getSettings, setSetting } from "./settings";

/** The primary licence server. Hardcoded, not configurable from the browser. */
export const PANEL_LICENSE_HOME_URL = "https://license-s1.letsstreamit.com";

/** The second licence server, asked when the primary one cannot confirm a key. */
export const PANEL_LICENSE_SECONDARY_HOME_URL = "https://license-s2.letsstreamit.com";

/** Every licence server, in the order the panel asks them. */
export const PANEL_LICENSE_SERVERS: readonly string[] = [
  PANEL_LICENSE_HOME_URL,
  PANEL_LICENSE_SECONDARY_HOME_URL,
];

/** The servers' JSON API bases, in the same order. */
export const PANEL_LICENSE_API_BASES: readonly string[] = [
  `${PANEL_LICENSE_HOME_URL}/api/v1`,
  `${PANEL_LICENSE_SECONDARY_HOME_URL}/api/v1`,
];

/** The public, read-only status form on the primary server. */
export const PANEL_LICENSE_STATUS_URL = `${PANEL_LICENSE_HOME_URL}/license-status`;

/** The status form on the server that answered, or on the primary one. */
export function panelLicenseStatusUrl(server?: string | null): string {
  const base =
    server && PANEL_LICENSE_SERVERS.includes(server)
      ? server
      : PANEL_LICENSE_HOME_URL;
  return `${base}/license-status`;
}

/** The product name the licence page shows for this panel. */
export const PANEL_LICENSE_PRODUCT = "LetsStreamIt Panel";

/**
 * The licence server's product names for this panel. It issues the Free and
 * Pro keys as "LetStreamIt Free License" and "LetStreamIt Pro License";
 * "LetsStreamIt Panel" is the name older keys carry. Any of them unlocks the
 * panel, and the key's plan decides whether AI and Red5 Pro come too.
 */
export const PANEL_LICENSE_PRODUCTS: readonly string[] = [
  PANEL_LICENSE_PRODUCT,
  "LetStreamIt Free License",
  "LetStreamIt Pro License",
];

/** Settings rows (src/lib/settings.ts). */
export const PANEL_LICENSE_KEY_SETTING = "panel_license_key";
export const PANEL_LICENSE_INFO_SETTING = "panel_license_info";
export const PANEL_LICENSE_INSTANCE_SETTING = "panel_license_instance";
/** The licence server the key was activated on, and its write token. */
export const PANEL_LICENSE_API_URL_SETTING = "license_api_url";
export const PANEL_LICENSE_WRITE_TOKEN_SETTING = "license_api_token";

/** The sentence the guards use when the panel is locked. */
export const PANEL_LICENSE_MESSAGE =
  "This panel is locked until an administrator enters a licence key.";

/** A typed refusal so callers do not have to compare the message string. */
export type PanelLicenseRefusal = { error: string; code: "license_required" };

export function panelLicenseRefusal(): PanelLicenseRefusal {
  return { error: PANEL_LICENSE_MESSAGE, code: "license_required" };
}

const API_TIMEOUT_MS = 5_000;
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** After a failed check, do not retry on every request for this long. */
const RETRY_AFTER_FAILURE_MS = 15 * 60 * 1000;
const MAX_KEY_LENGTH = 80;

/** Words that mean the licence is active. A negation in front is still refused. */
const ACTIVE_STATUS = /\b(active|valid|enabled|licensed|in use|in-use|ok)\b/i;

/** Words that lock the panel whatever else the record says. */
const BAD_STATUS = /\b(expired|revoked|suspended|inactive|disabled|invalid|blocked|pending)\b/i;

/** "not valid", "no active licence", "isn't active" … must never pass. */
const NEGATED_STATUS = /\b(?:not|never|no|none|cannot|without)\b|n't\b/i;

function statusActive(value: string): boolean {
  const text = value.trim().replace(/\s+/g, " ");
  return !NEGATED_STATUS.test(text) && !BAD_STATUS.test(text) && ACTIVE_STATUS.test(text);
}

export type PanelLicenseField = { label: string; value: string };

export type PanelLicenseInfo = {
  /** `LSI-XXXXX…` — enough to identify a key, never the whole thing. */
  keyMasked: string;
  /** The licence server that answered this check. */
  server: string;
  /** The status word the server gave; the panel only unlocks on an active one. */
  status: string;
  /** The plan/tier the server named (`Pro`, `Free`, …), when it named one. */
  plan: string | null;
  /** The licence holder's name, when the server named one. */
  customerName: string | null;
  /** The licence holder's email address, when the server named one. */
  customerEmail: string | null;
  /** The feature names the licence carries (`ai`, `red5`, …). */
  features: string[];
  /** The expiry instant, when the licence has one. */
  expiresAt: string | null;
  /** Every label/value pair shown on the licence page, minus the full key. */
  fields: PanelLicenseField[];
  checkedAt: string;
};

export type PanelLicenseState = {
  active: boolean;
  /** A key has been saved, even when its info is missing or no longer valid. */
  saved: boolean;
  /** The plan/tier the licence server reported, when it reported one. */
  plan: string | null;
  /**
   * True when the panel may use the Pro features: active on a Pro (or
   * Professional) plan, or on a licence that reports no plan at all.
   */
  pro: boolean;
  info: PanelLicenseInfo | null;
};

export type PanelLicenseErrorCode = "input" | "rejected" | "unreachable" | "unverified";

export class PanelLicenseError extends Error {
  readonly code: PanelLicenseErrorCode;
  /** The server's machine-readable reason (`license_not_found`, …), if it gave one. */
  readonly reason: string | null;

  constructor(
    message: string,
    code: PanelLicenseErrorCode = "rejected",
    reason: string | null = null
  ) {
    super(message);
    this.name = "PanelLicenseError";
    this.code = code;
    this.reason = reason;
  }
}

/** The one form of a key a page or API response is allowed to show. */
export function maskPanelLicenseKey(key: string): string {
  const clean = key.trim().toUpperCase();
  if (clean.length <= 10) return clean;
  return `${clean.slice(0, 9)}…`;
}

/** The product the details named, or "" when they did not. */
function productFromFields(fields: PanelLicenseField[]): string {
  const exact = fields.find((field) => /^product$/i.test(field.label));
  return (
    exact ?? fields.find((field) => /^product\b/i.test(field.label))
  )?.value.trim() ?? "";
}

/**
 * Compare the licence's product with the products this panel accepts, ignoring
 * case, spaces and the brand's `LetStreamIt`/`LetsStreamIt` spelling.
 */
function sameProduct(value: string): boolean {
  const normalize = (text: string) =>
    text
      .trim()
      .replace(/\s+/g, " ")
      .toLowerCase()
      .replace(/lets?streamit/g, "letsstreamit")
      .replace(/licence/g, "license");
  const product = normalize(value);
  return PANEL_LICENSE_PRODUCTS.some((known) => normalize(known) === product);
}

/**
 * The customer one object names, beside the licence (`customer_name`) or in a
 * `customer` object (`customer.name`). A server that names none gives "".
 */
function customerOf(value: unknown): { name: string; email: string } {
  if (!value || typeof value !== "object") return { name: "", email: "" };
  const record = value as Record<string, unknown>;
  const nested =
    record.customer && typeof record.customer === "object"
      ? (record.customer as Record<string, unknown>)
      : {};
  return {
    name: firstText(
      record.customer_name,
      record.customerName,
      nested.name,
      nested.full_name,
      nested.fullName
    ),
    email: firstText(record.customer_email, record.customerEmail, nested.email),
  };
}

/** The customer an activation or validation reply names, or "" for each part. */
export function panelLicenseCustomer(data: ApiActivation): {
  name: string;
  email: string;
} {
  const root = customerOf(data);
  const license = customerOf(data.license);
  return { name: root.name || license.name, email: root.email || license.email };
}

/**
 * The tier a licence plan fixes for the keys this panel issues: `Pro` → `pro`,
 * `Pro Annual` → `pro-annual`. "" means the licence names no plan, so the
 * administrator still picks the tier.
 */
export function panelLicenseTier(plan: string | null | undefined): string {
  const text = String(plan ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return /^[a-z0-9._-]{1,40}$/.test(text) ? text : "";
}

/** The plan/tier named in a set of details, or "" when none is. */
export function panelLicensePlan(fields: PanelLicenseField[]): string {
  return (
    fields.find((field) => /plan|tier|entitlement|edition|level/i.test(field.label))?.value ??
    ""
  ).trim();
}

/**
 * True when a plan name carries Pro as a word: `Pro`, `PRO`, `Professional`,
 * `tier=pro`. Free, Growth and every other plan is not Pro.
 */
export function isProPanelLicensePlan(value: unknown): boolean {
  const words = String(value ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  return words.includes("pro") || words.includes("professional");
}

/**
 * The gate's plan rule. A licence that reports no plan is treated as Pro
 * rather than locked out of AI and Red5 Pro. A plan the licence does name must
 * still be Pro: Free, Growth and every other named plan stays locked.
 */
export function panelPlanUnlocksPro(value: unknown): boolean {
  const plan = String(value ?? "").trim();
  if (!plan) return true;
  return isProPanelLicensePlan(plan);
}

/* ---------------------------------------------------------- the JSON API */

type ApiError = {
  code?: unknown;
  message?: unknown;
  details?: { errors?: Array<{ field?: unknown; message?: unknown }> };
};

type ApiPayload<T> = { data?: T; error?: ApiError };

type ApiProduct = { name?: unknown } | string | null;

type ApiEntitlements =
  | { tier?: unknown; plan?: unknown; features?: unknown }
  | string
  | null;

export type ApiLicense = {
  product?: ApiProduct;
  plan?: unknown;
  tier?: unknown;
  edition?: unknown;
  entitlements?: ApiEntitlements;
  features?: unknown;
  expires_at?: unknown;
  expiresAt?: unknown;
  expiry?: unknown;
  valid_until?: unknown;
  status?: unknown;
  activations_used?: unknown;
  activation_limit?: unknown;
};

export type ApiActivation = {
  license?: ApiLicense;
  product?: ApiProduct;
  activations_used?: unknown;
  activation_limit?: unknown;
  /** A write token the server may hand back with the activation. */
  write_token?: unknown;
  writeToken?: unknown;
  api_key?: unknown;
  apiKey?: unknown;
  api_token?: unknown;
  apiToken?: unknown;
  token?: unknown;
};

export type ApiValidation = ApiActivation & {
  valid?: unknown;
  reason?: unknown;
};

/** The home URL for an API base (`…/api/v1` → `https://host`). */
function homeForApiBase(base: string): string {
  return base.replace(/\/api\/v1\/?$/, "");
}

/** The human message inside an error body, including field errors. */
function apiErrorMessage(payload: ApiPayload<unknown> | null): string {
  const error = payload?.error;
  const details = error?.details?.errors;
  if (Array.isArray(details)) {
    const parts = details
      .map((detail) =>
        typeof detail?.message === "string" ? detail.message.trim() : ""
      )
      .filter(Boolean);
    if (parts.length > 0) return parts.join(" ");
  }
  return typeof error?.message === "string" ? error.message.trim() : "";
}

/**
 * One POST to the licence API. A 404, 429, 5xx, timeout or network failure
 * moves on to the next server; a definitive refusal stops there. A validation
 * that answers 200 with `valid:false, reason:"license_not_found"` is also
 * retried, because the key can belong to the other server.
 *
 * Exported so the check script can exercise the retry rules without a key.
 */
export async function licensePost<T>(
  path: string,
  body: Record<string, unknown>,
  retryNotFound = false,
  emptyOk = false
): Promise<{ data: T; server: string }> {
  let lastError: PanelLicenseError | null = null;

  for (const base of PANEL_LICENSE_API_BASES) {
    const home = homeForApiBase(base);
    let res: Response;
    try {
      res = await fetch(base + path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "user-agent": "LetsStreamIt-Panel/1.0",
        },
        body: JSON.stringify(body),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      });
    } catch (error) {
      const name = (error as Error)?.name;
      if (error instanceof TypeError || name === "TimeoutError" || name === "AbortError") {
        lastError = new PanelLicenseError(
          name === "TimeoutError" || name === "AbortError"
            ? `The licence server at ${home} did not answer in time. Check that this server can reach it, then try again.`
            : `Could not reach the licence server at ${home}. Check that this server can reach it, then try again.`,
          "unreachable"
        );
        continue;
      }
      throw error;
    }

    if (res.status === 204 && emptyOk) {
      return { data: undefined as T, server: home };
    }

    const payload = (await res.json().catch(() => null)) as ApiPayload<T> | null;
    const message = apiErrorMessage(payload);

    if (res.status === 404) {
      lastError = new PanelLicenseError(
        message || "No licence matches that key.",
        "rejected",
        "license_not_found"
      );
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      lastError = new PanelLicenseError(
        message || `The licence server at ${home} answered HTTP ${res.status}. Try again.`,
        "unreachable"
      );
      continue;
    }
    if (!res.ok) {
      throw new PanelLicenseError(
        message || `The licence server at ${home} answered HTTP ${res.status}.`,
        res.status === 400 || res.status === 422 ? "input" : "rejected"
      );
    }

    const data = payload?.data;
    if (!data || typeof data !== "object") {
      lastError = new PanelLicenseError(
        "The licence server answered without licence details.",
        "unverified"
      );
      continue;
    }

    const check = data as T & { valid?: unknown; reason?: unknown };
    const reason = typeof check.reason === "string" ? check.reason : "";
    if (retryNotFound && check.valid === false && reason === "license_not_found") {
      lastError = new PanelLicenseError(
        message || "No licence matches that key.",
        "rejected",
        reason
      );
      continue;
    }

    return { data, server: home };
  }

  throw (
    lastError ??
    new PanelLicenseError("No licence server could check this key.", "unreachable")
  );
}

/** The shape every write token keeps: 8-200 digits, letters or . _ ~ -. */
const WRITE_TOKEN_PATTERN = /^[A-Za-z0-9._~-]{8,200}$/;

/**
 * A write token the licence server returned with an activation or validation,
 * when it returned one. The server names it `write_token` or `api_key`; a bare
 * `token` is accepted only with the `lsk_` prefix a write key carries, so a
 * licence token or the key itself is never mistaken for a write token.
 */
export function panelLicenseWriteToken(data: ApiActivation): string {
  const sources: Record<string, unknown>[] = [
    data as unknown as Record<string, unknown>,
    (data.license ?? {}) as Record<string, unknown>,
  ];
  const named = ["write_token", "writeToken", "api_key", "apiKey", "api_token", "apiToken"];
  for (const source of sources) {
    for (const name of named) {
      const value = source[name];
      if (typeof value === "string") {
        const token = value.trim();
        if (WRITE_TOKEN_PATTERN.test(token)) return token;
      }
    }
  }
  for (const source of sources) {
    const value = source.token;
    if (typeof value !== "string") continue;
    const token = value.trim();
    if (/^lsk_/i.test(token) && WRITE_TOKEN_PATTERN.test(token)) return token;
  }
  return "";
}

/**
 * Remember the server that answered and any write token it sent back. Only an
 * activation writes the URL: a daily check must never undo a URL the
 * administrator set in Server settings.
 */
async function rememberLicenseServer(
  data: ApiActivation,
  server: string,
  withUrl: boolean
): Promise<void> {
  try {
    if (withUrl) {
      await setSetting(
        PANEL_LICENSE_API_URL_SETTING,
        `${server.replace(/\/+$/, "")}/api/v1`
      );
    }
    const token = panelLicenseWriteToken(data);
    if (token) await setSetting(PANEL_LICENSE_WRITE_TOKEN_SETTING, token);
  } catch (err) {
    // Saving these must never turn a good activation into a failure.
    console.error(
      "[panel/license] could not save the licence server details:",
      (err as Error).message
    );
  }
}

/** The first non-empty text among the values. */
function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/** True when the object itself carries one of these fields. */
function hasOwn(value: unknown, ...names: string[]): boolean {
  if (!value || typeof value !== "object") return false;
  return names.some((name) => Object.prototype.hasOwnProperty.call(value, name));
}

function productName(value: ApiProduct | undefined): string {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object") {
    return typeof value.name === "string" ? value.name.trim() : "";
  }
  return "";
}

/** A tier/plan/features object, whether given as JSON or already parsed. */
function entitlementsOf(license: ApiLicense | undefined): {
  plan: string;
  features: unknown;
  hasPlan: boolean;
  hasFeatures: boolean;
} {
  const raw = license?.entitlements;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return { plan: "", features: undefined, hasPlan: false, hasFeatures: false };
    try {
      const parsed = JSON.parse(text) as unknown;
      if (typeof parsed === "string") {
        return { plan: parsed.trim(), features: undefined, hasPlan: true, hasFeatures: false };
      }
      if (parsed && typeof parsed === "object") {
        const obj = parsed as { tier?: unknown; plan?: unknown; features?: unknown };
        return {
          plan: firstText(obj.tier, obj.plan),
          features: obj.features,
          hasPlan: hasOwn(obj, "tier", "plan"),
          hasFeatures: hasOwn(obj, "features"),
        };
      }
    } catch {
      return { plan: text, features: undefined, hasPlan: true, hasFeatures: false };
    }
    return { plan: "", features: undefined, hasPlan: false, hasFeatures: false };
  }
  if (raw && typeof raw === "object") {
    return {
      plan: firstText(raw.tier, raw.plan),
      features: raw.features,
      hasPlan: hasOwn(raw, "tier", "plan"),
      hasFeatures: hasOwn(raw, "features"),
    };
  }
  return { plan: "", features: undefined, hasPlan: false, hasFeatures: false };
}

/** Feature names from a list, a comma/space string, or a boolean map. */
function featureNames(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter(Boolean);
  }
  if (typeof value === "string") {
    return value
      .split(/[,\s]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .filter(([, on]) => on === true)
      .map(([name]) => name);
  }
  return [];
}

/** A parseable expiry as an ISO instant, or null when there is none. */
function expiryIso(license: ApiLicense | undefined): string | null {
  for (const value of [
    license?.expires_at,
    license?.expiresAt,
    license?.expiry,
    license?.valid_until,
  ]) {
    if (typeof value !== "string" || !value.trim()) continue;
    const time = Date.parse(value);
    if (Number.isFinite(time)) return new Date(time).toISOString();
  }
  return null;
}

function seatText(used: unknown, limit: unknown): string {
  const count = Number(used);
  if (!Number.isFinite(count)) return "";
  const cap =
    limit === null || limit === undefined || limit === "" ? null : Number(limit);
  return `${count} of ${Number.isFinite(cap) && cap !== null ? cap : "∞"} in use`;
}

/** Facts from the last good check, used when a validation reply omits them. */
type LicenseInfoFallback = {
  product?: string;
  plan?: string | null;
  expiresAt?: string | null;
  features?: string[];
  customerName?: string | null;
  customerEmail?: string | null;
};

/** Turn one successful API answer into the facts the panel shows. */
function infoFromApi(
  data: ApiActivation,
  key: string,
  server: string,
  fallback?: LicenseInfoFallback
): PanelLicenseInfo {
  const license = data.license;
  const product = productName(license?.product ?? data.product) || fallback?.product || "";
  if (!product) {
    throw new PanelLicenseError(
      `The licence server did not say which product this key belongs to, so the panel cannot confirm it is a ${PANEL_LICENSE_PRODUCT} key.`,
      "unverified"
    );
  }
  if (!sameProduct(product)) {
    throw new PanelLicenseError(
      `This key belongs to ${product}, not ${PANEL_LICENSE_PRODUCT}. Enter a ${PANEL_LICENSE_PRODUCT} licence key.`,
      "rejected"
    );
  }

  const entitlements = entitlementsOf(license);
  const namedPlan = firstText(
    entitlements.plan,
    license?.tier,
    license?.plan,
    license?.edition
  );
  // A plan the reply names is authoritative. A reply that leaves the plan
  // fields out keeps the last known plan; one that says `null` means no plan.
  const saysPlan =
    entitlements.hasPlan || hasOwn(license, "plan", "tier", "edition");
  const plan = namedPlan || (saysPlan ? null : fallback?.plan ?? null);

  const saysExpiry = hasOwn(license, "expires_at", "expiresAt", "expiry", "valid_until");
  const expiresAt = saysExpiry
    ? expiryIso(license)
    : fallback?.expiresAt ?? null;
  if (expiresAt && Date.parse(expiresAt) <= Date.now()) {
    throw new PanelLicenseError(
      "This licence has expired. Ask the host for a current key.",
      "rejected",
      "license_expired"
    );
  }

  const namedFeatures = featureNames(license?.features ?? entitlements.features);
  const saysFeatures = hasOwn(license, "features") || entitlements.hasFeatures;
  const features = saysFeatures ? namedFeatures : fallback?.features ?? [];
  const seats = seatText(
    data.activations_used ?? license?.activations_used,
    data.activation_limit ?? license?.activation_limit
  );

  // A validation reply may leave the customer out; the last good one stays.
  const named = panelLicenseCustomer(data);
  const customerName = named.name || fallback?.customerName || null;
  const customerEmail = named.email || fallback?.customerEmail || null;

  const fields: PanelLicenseField[] = [{ label: "Product", value: product }];
  if (plan) fields.push({ label: "Plan", value: plan });
  if (customerName) fields.push({ label: "Customer", value: customerName });
  if (customerEmail) fields.push({ label: "Customer email", value: customerEmail });
  if (seats) fields.push({ label: "Seats", value: seats });
  if (expiresAt) {
    fields.push({ label: "Expires", value: expiresAt.slice(0, 10) });
  }
  if (features.length > 0) {
    fields.push({ label: "Features", value: features.join(", ") });
  }

  return {
    keyMasked: maskPanelLicenseKey(key),
    server,
    status: "Active",
    plan,
    customerName,
    customerEmail,
    features,
    expiresAt,
    fields,
    checkedAt: new Date().toISOString(),
  };
}

/** The facts from a successful activation. */
export function panelLicenseInfoFromActivation(
  data: ApiActivation,
  key: string,
  server: string = PANEL_LICENSE_HOME_URL
): PanelLicenseInfo {
  return infoFromApi(data, key, server);
}

/** A human sentence for the machine reason a validation gave. */
export function panelLicenseReasonMessage(reason: string): string {
  const text = reason.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (text === "license_not_found" || text === "not_found") {
    return "No licence matches that key.";
  }
  if (text.includes("expired")) {
    return "This licence has expired. Ask the host for a current key.";
  }
  if (
    text.includes("revoked") ||
    text.includes("suspended") ||
    text.includes("disabled") ||
    text.includes("inactive")
  ) {
    return "This licence is no longer active. Ask the host for a current key.";
  }
  if (text.includes("not_activated") || text === "instance_not_found" || text.includes("deactivated")) {
    return "This licence is not active on this panel. Enter the key again to activate this install.";
  }
  if (text.includes("limit") || text.includes("seat")) {
    return "This licence has no free seats. Release a seat, then try again.";
  }
  return reason
    ? `The licence server says this key is not valid (${reason.replace(/_/g, " ")}).`
    : "The licence server says this key is not valid.";
}

/**
 * The facts from a successful validation. A 200 that says `valid:false` is a
 * refusal: it never unlocks the panel.
 */
export function panelLicenseInfoFromValidation(
  data: ApiValidation,
  key: string,
  server: string = PANEL_LICENSE_HOME_URL,
  fallback?: LicenseInfoFallback
): PanelLicenseInfo {
  if (data.valid !== true) {
    const reason = typeof data.reason === "string" ? data.reason : "";
    throw new PanelLicenseError(
      panelLicenseReasonMessage(reason),
      "rejected",
      reason || null
    );
  }
  return infoFromApi(data, key, server, fallback);
}

/** The saved facts, as a fallback for a validation reply that omits them. */
function fallbackFromInfo(info: PanelLicenseInfo | null): LicenseInfoFallback | undefined {
  if (!info) return undefined;
  return {
    product: productFromFields(info.fields),
    plan: info.plan,
    expiresAt: info.expiresAt,
    features: info.features,
    customerName: info.customerName,
    customerEmail: info.customerEmail,
  };
}

/* --------------------------------------------------------- the saved state */

function cleanPanelLicenseKey(key: string): string {
  const clean = key.trim();
  if (!clean) throw new PanelLicenseError("Enter the licence key you were given.", "input");
  if (clean.length > MAX_KEY_LENGTH) {
    throw new PanelLicenseError(
      `That key is longer than ${MAX_KEY_LENGTH} characters. Check that the whole key was pasted once.`,
      "input"
    );
  }
  return clean;
}

/** A random id that names this install; it never changes once stored. */
function newPanelLicenseInstanceId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `panel-${uuid}`;
  return `panel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

async function ensurePanelLicenseInstanceId(): Promise<string> {
  const stored = await getSettings([PANEL_LICENSE_INSTANCE_SETTING]);
  const existing = (stored[PANEL_LICENSE_INSTANCE_SETTING] ?? "").trim();
  if (existing) return existing;
  const created = newPanelLicenseInstanceId();
  await setSetting(PANEL_LICENSE_INSTANCE_SETTING, created);
  return created;
}

/** Take a seat for this install. */
async function activatePanelLicense(
  key: string,
  instance: string
): Promise<PanelLicenseInfo> {
  const { data, server } = await licensePost<ApiActivation>("/license/activate", {
    license_key: key,
    instance_id: instance,
    device_name: "LetsStreamIt Panel",
  });
  const info = panelLicenseInfoFromActivation(data, key, server);
  await rememberLicenseServer(data, server, true);
  return info;
}

/** Ask the servers whether the seat is still good. */
async function validatePanelLicense(
  key: string,
  instance: string,
  previous?: PanelLicenseInfo | null
): Promise<PanelLicenseInfo> {
  const { data, server } = await licensePost<ApiValidation>(
    "/license/validate",
    { license_key: key, instance_id: instance },
    true
  );
  const info = panelLicenseInfoFromValidation(data, key, server, fallbackFromInfo(previous ?? null));
  await rememberLicenseServer(data, server, false);
  return info;
}

async function clearPanelLicense(): Promise<void> {
  await setSetting(PANEL_LICENSE_KEY_SETTING, "");
  await setSetting(PANEL_LICENSE_INFO_SETTING, "");
}

function savedInfo(raw: string, key: string): PanelLicenseInfo | null {
  try {
    const parsed = JSON.parse(raw) as Partial<PanelLicenseInfo>;
    if (!parsed || typeof parsed !== "object" || typeof parsed.checkedAt !== "string") {
      return null;
    }
    return {
      keyMasked:
        typeof parsed.keyMasked === "string" ? parsed.keyMasked : maskPanelLicenseKey(key),
      server:
        typeof parsed.server === "string" && parsed.server.trim()
          ? parsed.server
          : PANEL_LICENSE_HOME_URL,
      status: typeof parsed.status === "string" ? parsed.status : "",
      plan: typeof parsed.plan === "string" && parsed.plan.trim() ? parsed.plan : null,
      customerName:
        typeof parsed.customerName === "string" && parsed.customerName.trim()
          ? parsed.customerName
          : null,
      customerEmail:
        typeof parsed.customerEmail === "string" && parsed.customerEmail.trim()
          ? parsed.customerEmail
          : null,
      features: Array.isArray(parsed.features)
        ? parsed.features.filter((item): item is string => typeof item === "string")
        : [],
      expiresAt: typeof parsed.expiresAt === "string" ? parsed.expiresAt : null,
      fields: Array.isArray(parsed.fields)
        ? parsed.fields.filter(
            (field): field is PanelLicenseField =>
              Boolean(field) &&
              typeof field.label === "string" &&
              typeof field.value === "string"
          )
        : [],
      checkedAt: parsed.checkedAt,
    };
  } catch {
    return null;
  }
}

let lastCheckAttempt = 0;
let checkInFlight: Promise<PanelLicenseInfo> | null = null;

/**
 * Validate the saved key when its last check is a day old. An unreachable
 * server keeps the last good facts; a refusal clears the key so the panel
 * locks. The attempt is throttled in memory, so an outage does not add a
 * network wait to every request.
 */
async function revalidateIfDue(
  key: string,
  info: PanelLicenseInfo | null
): Promise<PanelLicenseInfo | null> {
  if (!info) return null;
  const checkedAt = Date.parse(info.checkedAt);
  const due = !Number.isFinite(checkedAt) || Date.now() - checkedAt >= CHECK_INTERVAL_MS;
  if (!due) return info;
  if (Date.now() - lastCheckAttempt < RETRY_AFTER_FAILURE_MS) return info;
  lastCheckAttempt = Date.now();

  if (!checkInFlight) {
    checkInFlight = (async () => {
      const instance = await ensurePanelLicenseInstanceId();
      return validatePanelLicense(key, instance, info);
    })().finally(() => {
      checkInFlight = null;
    });
  }

  try {
    const fresh = await checkInFlight;
    await setSetting(PANEL_LICENSE_INFO_SETTING, JSON.stringify(fresh));
    return fresh;
  } catch (err) {
    if (err instanceof PanelLicenseError && err.code !== "unreachable") {
      await clearPanelLicense().catch(() => {});
      return null;
    }
    return info;
  }
}

/**
 * Validate the saved licence at start-up when its last check is a day old.
 * Best effort: this is called from the instrumentation hook.
 */
export async function refreshPanelLicenseIfDue(): Promise<void> {
  const stored = await getSettings([
    PANEL_LICENSE_KEY_SETTING,
    PANEL_LICENSE_INFO_SETTING,
  ]);
  const key = (stored[PANEL_LICENSE_KEY_SETTING] ?? "").trim();
  if (!key) return;
  const info = savedInfo(stored[PANEL_LICENSE_INFO_SETTING] ?? "", key);
  await revalidateIfDue(key, info);
}

/** Check a key and remember it only after the server accepted it. */
export async function savePanelLicense(key: string): Promise<PanelLicenseInfo> {
  const clean = cleanPanelLicenseKey(key);
  const stored = await getSettings([
    PANEL_LICENSE_KEY_SETTING,
    PANEL_LICENSE_INSTANCE_SETTING,
    PANEL_LICENSE_INFO_SETTING,
  ]);
  const savedKey = (stored[PANEL_LICENSE_KEY_SETTING] ?? "").trim();
  const instance = await ensurePanelLicenseInstanceId();

  let info: PanelLicenseInfo;
  if (savedKey === clean) {
    try {
      info = await validatePanelLicense(
        clean,
        instance,
        savedInfo(stored[PANEL_LICENSE_INFO_SETTING] ?? "", clean)
      );
    } catch (err) {
      // The key is the one this panel already holds, but the server does not
      // know this instance (for example after a restore). Activating again
      // restores the seat; a genuinely dead key fails here too.
      if (!(err instanceof PanelLicenseError) || err.code === "unreachable") throw err;
      info = await activatePanelLicense(clean, instance);
    }
  } else {
    info = await activatePanelLicense(clean, instance);
  }

  await setSetting(PANEL_LICENSE_KEY_SETTING, clean);
  await setSetting(PANEL_LICENSE_INFO_SETTING, JSON.stringify(info));
  return info;
}

/** Re-check the saved key (the admin's "Check again" button). */
export async function refreshPanelLicense(): Promise<PanelLicenseInfo> {
  const stored = await getSettings([
    PANEL_LICENSE_KEY_SETTING,
    PANEL_LICENSE_INSTANCE_SETTING,
    PANEL_LICENSE_INFO_SETTING,
  ]);
  const key = (stored[PANEL_LICENSE_KEY_SETTING] ?? "").trim();
  if (!key) throw new PanelLicenseError("No licence key is saved on this panel.", "input");

  const instance = (stored[PANEL_LICENSE_INSTANCE_SETTING] ?? "").trim();
  const previous = savedInfo(stored[PANEL_LICENSE_INFO_SETTING] ?? "", key);
  try {
    const info = instance
      ? await validatePanelLicense(key, instance, previous)
      : await activatePanelLicense(key, await ensurePanelLicenseInstanceId());
    await setSetting(PANEL_LICENSE_INFO_SETTING, JSON.stringify(info));
    return info;
  } catch (err) {
    // An explicit rejection means the saved key cannot be trusted. Clear it so
    // the next page load is locked. A network failure keeps the last good
    // facts: an unreachable licence server must not take a licensed panel
    // offline.
    if (err instanceof PanelLicenseError && err.code !== "unreachable") {
      await clearPanelLicense();
    }
    throw err;
  }
}

/**
 * Release this install's seat and forget the key. An unreachable server keeps
 * the key and the seat, because a release that did not reach the server must
 * not look like one that did.
 */
export async function deactivatePanelLicense(): Promise<void> {
  const stored = await getSettings([
    PANEL_LICENSE_KEY_SETTING,
    PANEL_LICENSE_INSTANCE_SETTING,
  ]);
  const key = (stored[PANEL_LICENSE_KEY_SETTING] ?? "").trim();
  const instance = (stored[PANEL_LICENSE_INSTANCE_SETTING] ?? "").trim();
  if (!key) return;
  if (!instance) {
    await clearPanelLicense();
    return;
  }

  try {
    await licensePost<unknown>(
      "/license/deactivate",
      { license_key: key, instance_id: instance },
      false,
      true
    );
    await clearPanelLicense();
  } catch (err) {
    // A key the server no longer knows has no seat to release: clearing the
    // local copy is the correct end state.
    if (err instanceof PanelLicenseError && err.code !== "unreachable") {
      await clearPanelLicense();
      return;
    }
    throw err;
  }
}

/**
 * The gate every panel page asks. A key only counts when the last check said
 * the licence was active; an expiry that has passed since then locks the panel
 * again without another network call.
 */
export async function panelLicenseState(): Promise<PanelLicenseState> {
  const stored = await getSettings([
    PANEL_LICENSE_KEY_SETTING,
    PANEL_LICENSE_INFO_SETTING,
  ]);
  const key = (stored[PANEL_LICENSE_KEY_SETTING] ?? "").trim();
  if (!key) return { active: false, saved: false, plan: null, pro: false, info: null };

  const info = await revalidateIfDue(
    key,
    savedInfo(stored[PANEL_LICENSE_INFO_SETTING] ?? "", key)
  );
  if (!info) return { active: false, saved: true, plan: null, pro: false, info: null };

  const product = productFromFields(info.fields);
  const expiry = info.expiresAt ? Date.parse(info.expiresAt) : NaN;
  const expired = Number.isFinite(expiry) && expiry <= Date.now();
  const active = !expired && sameProduct(product) && statusActive(info.status);
  // A saved row from before plans existed has no `plan`; its fields still do.
  const plan = info.plan || panelLicensePlan(info.fields);
  // No plan row is the normal case for the API: panelPlanUnlocksPro counts an
  // active key as Pro then, so a valid Pro key is never locked out.
  const pro = active && panelPlanUnlocksPro(plan);
  return { active, saved: true, plan: plan || null, pro, info };
}

/** Cheap boolean form for layouts and API guards. */
export async function panelLicenseActive(): Promise<boolean> {
  try {
    return (await panelLicenseState()).active;
  } catch (err) {
    // A database that cannot answer must not unlock the panel.
    console.error("[panel/license] state unreadable:", (err as Error).message);
    return false;
  }
}

/** The 402 every station API sends while the panel is locked. */
export function panelLicenseLockedResponse(): Response {
  return Response.json(panelLicenseRefusal(), {
    status: 402,
    headers: { "Cache-Control": "no-store" },
  });
}

/* ----------------------------------------------------------- Pro features */

/**
 * AI and Red5 Pro are Pro features. A Free (or any other) plan unlocks the
 * panel but not these two, so their endpoints ask `panelLicenseFeatureGate`
 * rather than `panelLicenseActive`.
 */
export type PanelLicenseFeature = "ai" | "red5";

export const PANEL_LICENSE_PRO_MESSAGES: Record<PanelLicenseFeature, string> = {
  ai: "AI is a Pro feature. Enter a Pro licence key on the Licence page to use it.",
  red5: "Red5 Pro is a Pro feature. Enter a Pro licence key on the Licence page to use it.",
};

export type PanelLicenseProRefusal = { error: string; code: "license_pro_required" };

export function panelLicenseProRefusal(feature: PanelLicenseFeature): PanelLicenseProRefusal {
  return { error: PANEL_LICENSE_PRO_MESSAGES[feature], code: "license_pro_required" };
}

/** The 402 an AI or Red5 Pro endpoint sends when the plan is not Pro. */
export function panelLicenseProLockedResponse(feature: PanelLicenseFeature): Response {
  return Response.json(panelLicenseProRefusal(feature), {
    status: 402,
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * The one check the Pro endpoints make. Null means the feature may run. A
 * locked panel keeps the panel-locked sentence; an active Free plan answers
 * with the feature's own Pro sentence. A database error fails closed.
 */
export async function panelLicenseFeatureGate(
  feature: PanelLicenseFeature
): Promise<Response | null> {
  const state = await panelLicenseState().catch(() => null);
  if (!state || !state.active) return panelLicenseLockedResponse();
  if (!state.pro) return panelLicenseProLockedResponse(feature);
  return null;
}

/** Cheap Pro check for background callers (the Red5 start and scheduler paths). */
export async function panelLicensePro(): Promise<boolean> {
  try {
    return (await panelLicenseState()).pro;
  } catch (err) {
    console.error("[panel/license] Pro state unreadable:", (err as Error).message);
    return false;
  }
}
