/**
 * The panel's own licence.
 *
 * An install is locked until an administrator enters a key that the licence
 * server reports as active. The server is hardcoded (its public read-only status
 * form), the key is kept in this panel's `settings` table, and only an admin can
 * set or replace it. The check fails closed: a page that does not positively say
 * the licence is active never unlocks the panel.
 */

import { getSettings, setSetting } from "./settings";

/** The licence server. Hardcoded, not configurable from the browser. */
export const PANEL_LICENSE_HOME_URL = "https://license-s1.letsstreamit.com";

/** The public, read-only status form (`license_key` is the only field). */
export const PANEL_LICENSE_STATUS_URL = `${PANEL_LICENSE_HOME_URL}/license-status`;

/** The product this panel's keys must belong to, exactly as the status page names it. */
export const PANEL_LICENSE_PRODUCT = "LetsStreamIt Panel";

/** Settings rows (src/lib/settings.ts). */
export const PANEL_LICENSE_KEY_SETTING = "panel_license_key";
export const PANEL_LICENSE_INFO_SETTING = "panel_license_info";

/** The sentence the guards use when the panel is locked. */
export const PANEL_LICENSE_MESSAGE =
  "This panel is locked until an administrator enters a licence key.";

/** A typed refusal so callers do not have to compare the message string. */
export type PanelLicenseRefusal = { error: string; code: "license_required" };

export function panelLicenseRefusal(): PanelLicenseRefusal {
  return { error: PANEL_LICENSE_MESSAGE, code: "license_required" };
}

const CHECK_TIMEOUT_MS = 15_000;
const MAX_KEY_LENGTH = 80;

/** Words that mean the licence is active. A negation in front is still refused. */
const ACTIVE_STATUS = /\b(active|valid|enabled|licensed|in use|in-use|ok)\b/i;

/** Words that lock the panel whatever else the page says. */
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
  /** The status word the page showed; the panel only unlocks on an active one. */
  status: string;
  /** The expiry instant when the page's expiry text could be read. */
  expiresAt: string | null;
  /** Every label/value pair the page exposed, minus the full key. */
  fields: PanelLicenseField[];
  checkedAt: string;
};

export type PanelLicenseState = {
  active: boolean;
  /** A key has been saved, even when its info is missing or no longer valid. */
  saved: boolean;
  info: PanelLicenseInfo | null;
};

export type PanelLicenseErrorCode = "input" | "rejected" | "unreachable" | "unverified";

export class PanelLicenseError extends Error {
  readonly code: PanelLicenseErrorCode;

  constructor(message: string, code: PanelLicenseErrorCode = "rejected") {
    super(message);
    this.name = "PanelLicenseError";
    this.code = code;
  }
}

/** The one form of a key a page or API response is allowed to show. */
export function maskPanelLicenseKey(key: string): string {
  const clean = key.trim().toUpperCase();
  if (clean.length <= 10) return clean;
  return `${clean.slice(0, 9)}…`;
}

/** The product the status page named, or "" when it did not. */
function productFromFields(fields: PanelLicenseField[]): string {
  const exact = fields.find((field) => /^product$/i.test(field.label));
  return (
    exact ?? fields.find((field) => /^product\b/i.test(field.label))
  )?.value.trim() ?? "";
}

/** Compare the page's product with this panel's, ignoring case and extra spaces. */
function sameProduct(value: string): boolean {
  const normalize = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
  return normalize(value) === normalize(PANEL_LICENSE_PRODUCT);
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_match, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

/** Visible text of a fragment, with scripts, styles and tags removed. */
function plainText(value: string): string {
  return decodeEntities(
    value
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]*>/g, " ")
  )
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The status page's label/value pairs. The page uses `.kv-label`/`.kv-value`
 * cards for the headline facts and a table for seat/activation history; both are
 * read. If the real page changes shape the check fails closed and logs the labels
 * it did find, so the parser can be adjusted without guessing.
 */
function collectFields(html: string): PanelLicenseField[] {
  const fields: PanelLicenseField[] = [];
  const seen = new Set<string>();

  const push = (labelHtml: string, valueHtml: string) => {
    const label = plainText(labelHtml).replace(/:$/, "").trim();
    const value = plainText(valueHtml).trim();
    if (!label || !value) return;
    if (label.length > 60 || value.length > 300) return;
    const key = label.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    fields.push({ label, value });
  };

  for (const match of html.matchAll(
    /<([a-z]+)[^>]*class="[^"]*kv-label[^"]*"[^>]*>([\s\S]*?)<\/\1>\s*<([a-z]+)[^>]*class="[^"]*kv-value[^"]*"[^>]*>([\s\S]*?)<\/\3>/gi
  )) {
    push(match[2], match[4]);
  }

  for (const row of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map(
      (cell) => cell[1]
    );
    if (cells.length >= 2) push(cells[0], cells.slice(1).join(" "));
  }

  return fields.slice(0, 16);
}

/** The red error banner the status page shows for a bad or unknown key. */
function errorFromPage(html: string): string {
  const alert = html.match(
    /<[^>]*class="[^"]*alert-error[^"]*"[^>]*>([\s\S]*?)<\/[^>]+>/i
  );
  return alert ? plainText(alert[1]) : "";
}

/** The status badge (`badge-active`, `badge-expired`, …), if the page has one. */
function badgeStatus(html: string): string {
  const match = html.match(
    /<[^>]*class="[^"]*badge-(active|suspended|revoked|expired)[^"]*"[^>]*>([\s\S]*?)<\/[^>]+>/i
  );
  if (!match) return "";
  return plainText(match[2]) || match[1];
}

function fieldValue(fields: PanelLicenseField[], pattern: RegExp): string {
  return fields.find((field) => pattern.test(field.label))?.value ?? "";
}

/** Mask the submitted key wherever the page echoes it. */
function redactKey(value: string, submittedKey: string, keyMasked: string): string {
  return value
    .split(submittedKey)
    .join(keyMasked)
    .replace(/\bLSI[\s-]*[A-Z0-9]{4,}(?:[\s-]+[A-Z0-9]{4,}){3,}\b/gi, keyMasked);
}

/**
 * Turn the status page into the facts the panel shows. Exported so the markup can
 * be tested without a database or a real key. A page without a positive active
 * status is refused with `unverified`; nothing is saved or unlocked.
 */
export function parsePanelLicensePage(html: string, submittedKey: string): PanelLicenseInfo {
  const error = errorFromPage(html);
  if (error) throw new PanelLicenseError(error, "rejected");

  const keyMasked = maskPanelLicenseKey(submittedKey);
  const redact = (value: string) => redactKey(value, submittedKey, keyMasked);

  const fields = collectFields(html).map((field) => ({
    label: field.label,
    value: /key/i.test(field.label) ? keyMasked : redact(field.value),
  }));

  const badge = badgeStatus(html);
  const status = badge || fieldValue(fields, /status|state/i);

  const refuse = (message: string): never => {
    throw new PanelLicenseError(message, "rejected");
  };

  if (BAD_STATUS.test(status) || NEGATED_STATUS.test(status)) {
    refuse(`This licence is ${status.toLowerCase()}. Ask the host for a current key.`);
  }

  if (!statusActive(status)) {
    // Fail closed: a 200 page that does not positively say the licence is active
    // must not unlock the panel. Only labels/status are logged, never the key or
    // the page body.
    console.warn("[panel/license] status page did not confirm an active licence", {
      labels: fields.map((field) => redact(field.label)).slice(0, 16),
      badge: badge ? redact(badge) : null,
      badgeClasses: [...html.matchAll(/class="[^"]*badge-([a-z-]+)/gi)]
        .map((match) => match[1])
        .slice(0, 8),
      kvCount: (html.match(/class="[^"]*kv-label/gi) || []).length,
      rowCount: (html.match(/<tr/gi) || []).length,
      status: status ? redact(status) : null,
    });
    throw new PanelLicenseError(
      "The licence server answered, but the panel could not confirm an active licence. Ask the host to check the licence server status page.",
      "unverified"
    );
  }

  const product = productFromFields(fields);
  if (!product) {
    console.warn("[panel/license] status page did not name the licensed product", {
      labels: fields.map((field) => redact(field.label)).slice(0, 16),
    });
    throw new PanelLicenseError(
      `The licence server did not say which product this key belongs to, so the panel cannot confirm it is a ${PANEL_LICENSE_PRODUCT} key.`,
      "unverified"
    );
  }
  if (!sameProduct(product)) {
    throw new PanelLicenseError(
      `This key belongs to ${redact(product)}, not ${PANEL_LICENSE_PRODUCT}. Enter a ${PANEL_LICENSE_PRODUCT} licence key.`,
      "rejected"
    );
  }

  const expiry = fieldValue(fields, /expir|valid until|renews/i);
  const expiryTime = expiry ? Date.parse(expiry) : NaN;
  if (Number.isFinite(expiryTime) && expiryTime <= Date.now()) {
    refuse("This licence has expired. Ask the host for a current key.");
  }

  return {
    keyMasked,
    status: status.trim(),
    expiresAt: Number.isFinite(expiryTime) ? new Date(expiryTime).toISOString() : null,
    fields,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Ask the hardcoded licence server about one key. Read-only: the status form
 * creates nothing, so a wrong key cannot leave a licence behind.
 */
export async function checkPanelLicense(key: string): Promise<PanelLicenseInfo> {
  const clean = key.trim();
  if (!clean) throw new PanelLicenseError("Enter the licence key you were given.", "input");
  if (clean.length > MAX_KEY_LENGTH) {
    throw new PanelLicenseError(
      `That key is longer than ${MAX_KEY_LENGTH} characters. Check that the whole key was pasted once.`,
      "input"
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
  try {
    const res = await fetch(PANEL_LICENSE_STATUS_URL, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "text/html",
        "user-agent": "LetsStreamIt-Panel/1.0",
      },
      body: new URLSearchParams({ license_key: clean }).toString(),
      cache: "no-store",
      redirect: "manual",
      signal: controller.signal,
    });

    if (res.status >= 300 && res.status < 400) {
      throw new PanelLicenseError(
        "The licence server redirected the check instead of answering it. Try again.",
        "unreachable"
      );
    }
    if (!res.ok) {
      throw new PanelLicenseError(
        `The licence server answered HTTP ${res.status}. Try again.`,
        "unreachable"
      );
    }

    return parsePanelLicensePage(await res.text(), clean);
  } catch (err) {
    if (err instanceof PanelLicenseError) throw err;
    if ((err as Error).name === "AbortError") {
      throw new PanelLicenseError(
        "The licence server did not answer in time. Check that this server can reach it, then try again.",
        "unreachable"
      );
    }
    throw new PanelLicenseError(
      `Could not reach the licence server at ${PANEL_LICENSE_HOME_URL}: ${(err as Error).message}`,
      "unreachable"
    );
  } finally {
    clearTimeout(timer);
  }
}

/** Check a key and remember it only after the server accepted it. */
export async function savePanelLicense(key: string): Promise<PanelLicenseInfo> {
  const clean = key.trim();
  const info = await checkPanelLicense(clean);
  await setSetting(PANEL_LICENSE_KEY_SETTING, clean);
  await setSetting(PANEL_LICENSE_INFO_SETTING, JSON.stringify(info));
  return info;
}

/** Re-check the saved key (the admin's "Check again" button). */
export async function refreshPanelLicense(): Promise<PanelLicenseInfo> {
  const stored = await getSettings([PANEL_LICENSE_KEY_SETTING]);
  const key = (stored[PANEL_LICENSE_KEY_SETTING] ?? "").trim();
  if (!key) throw new PanelLicenseError("No licence key is saved on this panel.", "input");

  try {
    const info = await checkPanelLicense(key);
    await setSetting(PANEL_LICENSE_INFO_SETTING, JSON.stringify(info));
    return info;
  } catch (err) {
    // An explicit rejection, or a page that no longer confirms an active
    // licence/product, means the saved key cannot be trusted. Clear it so the
    // next page load is locked. A network failure keeps the last good facts:
    // an unreachable licence server must not take a licensed panel offline.
    if (err instanceof PanelLicenseError && err.code !== "unreachable") {
      await setSetting(PANEL_LICENSE_KEY_SETTING, "");
      await setSetting(PANEL_LICENSE_INFO_SETTING, "");
    }
    throw err;
  }
}

/**
 * The gate every panel page asks. A key only counts when the last status check
 * said the licence was active; an expiry that has passed since then locks the
 * panel again without another network call.
 */
export async function panelLicenseState(): Promise<PanelLicenseState> {
  const stored = await getSettings([
    PANEL_LICENSE_KEY_SETTING,
    PANEL_LICENSE_INFO_SETTING,
  ]);
  const key = (stored[PANEL_LICENSE_KEY_SETTING] ?? "").trim();
  if (!key) return { active: false, saved: false, info: null };

  let info: PanelLicenseInfo | null = null;
  try {
    const parsed = JSON.parse(stored[PANEL_LICENSE_INFO_SETTING] ?? "") as Partial<PanelLicenseInfo>;
    if (parsed && typeof parsed === "object" && typeof parsed.checkedAt === "string") {
      info = {
        keyMasked:
          typeof parsed.keyMasked === "string" ? parsed.keyMasked : maskPanelLicenseKey(key),
        status: typeof parsed.status === "string" ? parsed.status : "",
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
    }
  } catch {
    info = null;
  }

  if (!info) return { active: false, saved: true, info: null };

  const product = productFromFields(info.fields);
  const expiry = info.expiresAt ? Date.parse(info.expiresAt) : NaN;
  const expired = Number.isFinite(expiry) && expiry <= Date.now();
  const active = !expired && sameProduct(product) && statusActive(info.status);
  return { active, saved: true, info };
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
