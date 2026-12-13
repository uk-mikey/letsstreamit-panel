/**
 * The licence server client (`license-s1`).
 *
 * This panel no longer mints licence keys itself: a host issues them on the
 * licence server, which keeps the customers, the keys and their activations and
 * emails the plaintext key to the customer. This module is the panel's
 * server-side half of that contract — the admin pages only ever call
 * `/api/admin/license`, so the write token never reaches a browser.
 *
 * The API, as the server's own client example documents it:
 *
 *   POST /licenses
 *     { product_id, customer_name, customer_email, duration_days,
 *       max_activations, entitlements: { tier }, send_email }
 *     -> { data: { key, license: { id }, email: { sent, to, message } } }
 *
 *   POST /licenses/<id>/suspend
 *
 * The issue call waits for SMTP delivery on the server's side, so its timeout is
 * deliberately longer than an ordinary call's.
 *
 * Everything is configured in Admin → Server settings and stored in this
 * panel's own `settings` table: no environment variable and no external control
 * plane is involved. The token is write-only here — no status document returns
 * it, and the settings form only ever sends a replacement (or an explicit
 * clear).
 */

import { getSetting, setSetting } from "./settings";
import { panelLicenseActive, panelLicenseState, panelLicenseTier } from "./panel-license";

/** Where a licence is issued when the install names no other server. */
export const LICENSE_SERVER_DEFAULT_URL = "https://license-s1.letsstreamit.com/api/v1";

/** The issue call waits for SMTP delivery; ordinary calls finish sooner. */
const ISSUE_TIMEOUT_MS = 65_000;
const CALL_TIMEOUT_MS = 20_000;

export type LicenseTokenSource = "settings" | "none";

/**
 * What an activated panel licence fixes for the customer-key form: the server
 * URL, the tier, and the licence holder's own details. Empty values mean the
 * panel licence fixes nothing and the administrator chooses.
 */
export type LicenseIssueDefaults = {
  /** True when an active panel licence fixes the server URL. */
  urlLocked: boolean;
  /** The tier an active panel licence fixes for new keys, or null. */
  tier: string | null;
  /** The API base URL keys are issued from. */
  server: string;
  customerName: string | null;
  customerEmail: string | null;
};

const NO_ISSUE_DEFAULTS: LicenseIssueDefaults = {
  urlLocked: false,
  tier: null,
  server: "",
  customerName: null,
  customerEmail: null,
};

/**
 * The facts an activated panel licence gives the customer-key form. A licence
 * that is missing, locked or unreachable gives none, so the administrator can
 * still fill the form in.
 */export async function licenseIssueDefaults(): Promise<LicenseIssueDefaults> {
  try {
    const state = await panelLicenseState();
    if (!state.active) return NO_ISSUE_DEFAULTS;
    const name = state.info?.customerName ?? null;
    const email = state.info?.customerEmail ?? null;
    const server = state.info?.server
      ? `${state.info.server.replace(/\/+$/, "")}/api/v1`
      : LICENSE_SERVER_DEFAULT_URL;
    return {
      urlLocked: true,
      tier: panelLicenseTier(state.plan) || null,
      server,
      customerName: name,
      customerEmail: email,
    };
  } catch {
    return NO_ISSUE_DEFAULTS;
  }
}

/**
 * What the admin pages are allowed to know about the connection. There is no
 * token field on purpose — the browser is never sent one.
 */
export type LicenseServerStatus = {
  /** The URL in force (the saved value, or the default). */
  url: string;
  /** Just the saved override, so the form can show and clear it. */
  savedUrl: string;
  /** The URL used when nothing is configured. */
  defaultUrl: string;
  productId: number;
  tokenSet: boolean;
  tokenSource: LicenseTokenSource;
  /** True when a token is available, so issuing can work. */
  configured: boolean;
};

export class LicenseInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LicenseInputError";
  }
}

export class LicenseServerError extends Error {
  readonly code: "not-configured" | "timeout" | "upstream" | "bad-response";

  constructor(
    message: string,
    code: "not-configured" | "timeout" | "upstream" | "bad-response" = "upstream"
  ) {
    super(message);
    this.name = "LicenseServerError";
    this.code = code;
  }
}

/**
 * An absolute http(s) base URL without a trailing slash. Empty means "use the
 * default". The token rides in an Authorization header, so a URL that could
 * carry credentials of its own, a query or a fragment is refused rather than
 * quietly normalised.
 */
export function normalizeLicenseApiUrl(value: string): string {
  const text = value.trim();
  if (!text) return "";
  if (/\s/.test(text)) {
    throw new LicenseInputError("The licence server URL cannot contain spaces.");
  }
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw new LicenseInputError(
      "The licence server URL must be absolute, such as https://license-s1.letsstreamit.com/api/v1."
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new LicenseInputError("The licence server URL must start with http:// or https://.");
  }
  if (parsed.username || parsed.password) {
    throw new LicenseInputError("The licence server URL cannot contain a username or password.");
  }
  if (parsed.search || parsed.hash) {
    throw new LicenseInputError("The licence server URL cannot contain a query string or fragment.");
  }
  return text.replace(/\/+$/, "");
}

function safeApiUrl(value: string): string | null {
  try {
    return normalizeLicenseApiUrl(value) || null;
  } catch {
    return null;
  }
}

function productIdFrom(value: unknown): number {
  const id = Math.floor(Number(value));
  if (!Number.isFinite(id) || id < 1 || id > 1_000_000) {
    throw new LicenseInputError("The product id must be a whole number between 1 and 1000000.");
  }
  return id;
}

/** What the settings form and the licence card load. */
export async function licenseServerStatus(): Promise<LicenseServerStatus> {
  const [savedUrlRaw, savedProductRaw, savedToken] = await Promise.all([
    getSetting("license_api_url"),
    getSetting("license_product_id"),
    getSetting("license_api_token"),
  ]);

  const savedUrl = safeApiUrl(savedUrlRaw) ?? "";
  const url = savedUrl || LICENSE_SERVER_DEFAULT_URL;

  const savedProduct = Number(savedProductRaw);
  const productId =
    Number.isInteger(savedProduct) && savedProduct > 0 ? savedProduct : 1;

  const tokenSource: LicenseTokenSource = savedToken.trim() ? "settings" : "none";

  return {
    url,
    savedUrl,
    defaultUrl: LICENSE_SERVER_DEFAULT_URL,
    productId,
    tokenSet: tokenSource !== "none",
    tokenSource,
    configured: tokenSource !== "none",
  };
}

/**
 * Save the connection fields. An absent or blank token keeps the stored one —
 * the field starts empty every time because the value is never sent back — and
 * `clearToken` is the deliberate removal.
 */
export async function saveLicenseServerSettings(input: {
  url?: unknown;
  productId?: unknown;
  token?: unknown;
  clearToken?: unknown;
}): Promise<LicenseServerStatus> {
  if (input.url !== undefined) {
    if (typeof input.url !== "string") {
      throw new LicenseInputError("The licence server URL must be text.");
    }
    const requested = normalizeLicenseApiUrl(input.url);
    // An activated panel licence fixes its server: saving a different URL
    // would break the issue form's promise that the tier and URL cannot move.
    if (requested !== (safeApiUrl(await getSetting("license_api_url")) ?? "")) {
      if (await panelLicenseActive()) {
        throw new LicenseInputError(
          "The licence server URL is fixed while this panel's licence is active. Remove the licence on the Licence page to change it."
        );
      }
    }
    await setSetting("license_api_url", requested);
  }

  if (input.productId !== undefined) {
    await setSetting("license_product_id", String(productIdFrom(input.productId)));
  }

  if (input.clearToken === true) {
    await setSetting("license_api_token", "");
  } else if (typeof input.token === "string" && input.token.trim() !== "") {
    const token = input.token.trim();
    if (!/^[A-Za-z0-9._~-]{8,200}$/.test(token)) {
      throw new LicenseInputError(
        "The licence server token should be 8-200 letters, digits or . _ ~ - characters, with no spaces."
      );
    }
    await setSetting("license_api_token", token);
  }

  return licenseServerStatus();
}

async function licenseToken(): Promise<string> {
  return (await getSetting("license_api_token")).trim();
}

function errorMessage(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const error = (value as { error?: unknown }).error;
  if (error && typeof error === "object") {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  return "";
}

/**
 * One JSON call to the licence server.
 *
 * `redirect: "error"` matters: the request carries a write token, and following
 * a redirect could hand it to a host the operator did not configure.
 */
async function call<T>(
  baseUrl: string,
  token: string,
  path: string,
  body: Record<string, unknown>,
  timeoutMs: number
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(baseUrl + path, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(body),
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    });

    const text = await res.text();
    if (!res.ok) {
      let parsed: unknown = null;
      if (text.trim()) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
      }
      throw new LicenseServerError(
        errorMessage(parsed) || `The licence server answered HTTP ${res.status}.`,
        "upstream"
      );
    }

    // A 204/empty body is a successful answer (the suspend call may use one).
    if (!text.trim()) return null as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new LicenseServerError(
        "The licence server answered with something that is not JSON.",
        "bad-response"
      );
    }
  } catch (err) {
    if (err instanceof LicenseServerError || err instanceof LicenseInputError) throw err;
    if ((err as Error).name === "AbortError") {
      throw new LicenseServerError(
        `The licence server did not answer within ${Math.round(timeoutMs / 1000)} seconds. Check that ${baseUrl} is reachable from this server, then try again.`,
        "timeout"
      );
    }
    throw new LicenseServerError(
      `Could not reach the licence server at ${baseUrl}: ${(err as Error).message}`,
      "upstream"
    );
  } finally {
    clearTimeout(timer);
  }
}

export type LicenseVerificationStatus = "verified" | "accepted" | "rejected" | "unverified";

export type LicenseVerification = {
  status: LicenseVerificationStatus;
  httpStatus: number | null;
  message: string;
};

/**
 * A GET where only the status matters. The body is cancelled rather than read:
 * proving a key works must not pull a customer list into the panel, and must
 * never write anything.
 */
async function probeGet(
  baseUrl: string,
  token: string,
  path: string,
  timeoutMs: number
): Promise<number> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(baseUrl + path, {
      method: "GET",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
      },
      cache: "no-store",
      redirect: "manual",
      signal: controller.signal,
    });
    try {
      await res.body?.cancel();
    } catch {
      // A body that is already closed changes nothing about the status.
    }
    return res.status;
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      throw new LicenseServerError(
        `The licence server did not answer within ${Math.round(timeoutMs / 1000)} seconds. The token was not checked.`,
        "timeout"
      );
    }
    throw new LicenseServerError(
      `Could not reach the licence server at ${baseUrl}: ${(err as Error).message}`,
      "upstream"
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Turn the read-only answer into something an operator can act on.
 *
 * The licence server validates the key before it routes (an unknown path with a
 * bad key answers 401, not 404 — checked against the live server), so any
 * answer other than 401 means the key was accepted. A 404 or 405 therefore is
 * not a bad key: it means this server has no read-only licence list, and the
 * first real issue is the test.
 */
export function licenseVerificationFromStatus(status: number): LicenseVerification {
  if (status === 200 || status === 204) {
    return {
      status: "verified",
      httpStatus: status,
      message: "Token verified — the server accepted it for a read-only licence request.",
    };
  }
  if (status === 401) {
    return {
      status: "rejected",
      httpStatus: status,
      message:
        "The licence server rejected the token. Save the current write key and try again.",
    };
  }
  if (status === 403) {
    return {
      status: "accepted",
      httpStatus: status,
      message:
        "The server accepted the token, but it is not allowed to read licences. The first issue is the real test.",
    };
  }
  if (status === 404 || status === 405) {
    return {
      status: "accepted",
      httpStatus: status,
      message:
        "The server accepted the token, but it has no read-only licence check to answer. The first issue is the real test.",
    };
  }
  if (status === 400 || status === 422) {
    return {
      status: "accepted",
      httpStatus: status,
      message:
        "The server accepted the token, but refused the read-only check. The first issue is the real test.",
    };
  }
  if (status >= 300 && status < 400) {
    return {
      status: "unverified",
      httpStatus: status,
      message:
        "The licence server URL redirected instead of answering the API. Check the base URL.",
    };
  }
  if (status >= 500) {
    return {
      status: "unverified",
      httpStatus: status,
      message: `The licence server answered HTTP ${status}, so the token was not checked. Try again.`,
    };
  }
  return {
    status: "accepted",
    httpStatus: status,
    message: `The server answered HTTP ${status}, so the token was accepted but the read-only check did not complete. The first issue is the real test.`,
  };
}

/**
 * Verify the saved token without creating anything: one authenticated GET. A
 * rejected key answers 401; if the server has no read-only endpoint, the first
 * real issue remains the test of write access.
 */
export async function verifyLicenseToken(): Promise<LicenseVerification> {
  const status = await licenseServerStatus();
  const token = await licenseToken();
  if (!token) {
    throw new LicenseServerError(
      "No licence server token is saved. Add one in Admin → Server settings → Licence server.",
      "not-configured"
    );
  }

  let httpStatus: number;
  try {
    httpStatus = await probeGet(status.url, token, "/licenses?limit=1", CALL_TIMEOUT_MS);
  } catch (err) {
    // A network problem is a verification result, not a failed admin action:
    // the settings page should say what happened and keep the form usable.
    if (err instanceof LicenseServerError) {
      return { status: "unverified", httpStatus: null, message: err.message };
    }
    throw err;
  }

  return licenseVerificationFromStatus(httpStatus);
}

export type IssueLicenseInput = {
  customerName?: unknown;
  customerEmail?: unknown;
  durationDays?: unknown;
  maxActivations?: unknown;
  /** Stored on the licence as `entitlements.tier`; `pro` when omitted. */
  tier?: unknown;
  sendEmail?: unknown;
};

export type IssuedLicense = {
  /** The only plaintext copy the panel will ever see. */
  key: string;
  licenseId: string | null;
  email: {
    requested: boolean;
    sent: boolean;
    to: string;
    message: string;
  };
};

type CreateLicenseReply = {
  data?: {
    key?: unknown;
    license?: { id?: unknown };
    email?: { sent?: unknown; to?: unknown; message?: unknown };
  };
};

/** Issue one key and ask the licence server to email it. */
export async function issueLicense(input: IssueLicenseInput): Promise<IssuedLicense> {
  const name = typeof input.customerName === "string" ? input.customerName.trim() : "";
  if (!name) throw new LicenseInputError("A customer name is required.");
  if (name.length > 120) {
    throw new LicenseInputError("The customer name must be 120 characters or fewer.");
  }

  const email = typeof input.customerEmail === "string" ? input.customerEmail.trim() : "";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    throw new LicenseInputError("A valid customer email address is required.");
  }
  if (email.length > 200) {
    throw new LicenseInputError("The customer email address must be 200 characters or fewer.");
  }

  const days = Math.floor(Number(input.durationDays));
  if (!Number.isFinite(days) || days < 1 || days > 3650) {
    throw new LicenseInputError("The duration must be between 1 and 3650 days.");
  }

  const activations = Math.floor(Number(input.maxActivations));
  if (!Number.isFinite(activations) || activations < 1 || activations > 100) {
    throw new LicenseInputError("Activations must be between 1 and 100.");
  }

  // The tier an activated panel licence fixes wins over the form's value, so a
  // caller cannot issue a key above the panel's own plan.
  const defaults = await licenseIssueDefaults();
  const tier =
    defaults.tier ||
    (typeof input.tier === "string" && input.tier.trim()
      ? input.tier.trim().toLowerCase()
      : "pro");
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(tier)) {
    throw new LicenseInputError(
      "The tier should be 1-40 letters, digits or . _ - characters (for example pro)."
    );
  }

  const sendEmail = input.sendEmail !== false;

  const status = await licenseServerStatus();
  // The panel licence's server is used while it is active, whatever a saved
  // override says.
  const baseUrl = defaults.urlLocked && defaults.server ? defaults.server : status.url;
  const token = await licenseToken();
  if (!token) {
    throw new LicenseServerError(
      "No licence server token is saved. Add one in Admin → Server settings → Licence server.",
      "not-configured"
    );
  }

  let reply: CreateLicenseReply;
  try {
    reply = await call<CreateLicenseReply>(
      baseUrl,
      token,
      "/licenses",
      {
        product_id: status.productId,
        customer_name: name,
        customer_email: email,
        duration_days: days,
        max_activations: activations,
        entitlements: { tier },
        send_email: sendEmail,
      },
      ISSUE_TIMEOUT_MS
    );
  } catch (err) {
    // The server may have created the key and then spent too long on SMTP;
    // saying so is what stops an operator from issuing a second one blindly.
    if (err instanceof LicenseServerError && err.code === "timeout") {
      throw new LicenseServerError(
        "The licence server did not answer in time. The key may already have been created — check the licence server before issuing another.",
        "timeout"
      );
    }
    throw err;
  }

  const data = reply?.data;
  const key = typeof data?.key === "string" ? data.key.trim() : "";
  if (!key) {
    throw new LicenseServerError(
      "The licence server created the licence but returned no key. Check its dashboard before issuing another.",
      "bad-response"
    );
  }

  const rawId = data?.license?.id;
  const licenseId =
    typeof rawId === "number" || typeof rawId === "string" ? String(rawId) : null;
  const rawEmail = data?.email;

  return {
    key,
    licenseId,
    email: {
      requested: sendEmail,
      sent: rawEmail?.sent === true,
      to: typeof rawEmail?.to === "string" && rawEmail.to.trim() ? rawEmail.to : email,
      message: typeof rawEmail?.message === "string" ? rawEmail.message : "",
    },
  };
}

/** Suspend a licence by the id the server returned when it was issued. */
export async function suspendLicense(licenseId: unknown): Promise<string> {
  const id =
    typeof licenseId === "string" || typeof licenseId === "number"
      ? String(licenseId).trim()
      : "";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    throw new LicenseInputError(
      "A licence id is required — the id the server returned when the licence was issued."
    );
  }

  const status = await licenseServerStatus();
  const token = await licenseToken();
  if (!token) {
    throw new LicenseServerError(
      "No licence server token is saved. Add one in Admin → Server settings → Licence server.",
      "not-configured"
    );
  }

  await call<unknown>(
    status.url,
    token,
    `/licenses/${encodeURIComponent(id)}/suspend`,
    {},
    CALL_TIMEOUT_MS
  );
  return id;
}
