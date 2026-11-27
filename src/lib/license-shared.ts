/**
 * Licence keys — the rules, with no database and no clock of their own.
 *
 * The panel is handed out "free, with a licence key": an operator is given a
 * key, and a host who runs an install issues keys to their own customers from
 * **Admin → Licence**. Until an account has activated one it cannot use the
 * panel at all — every `/dashboard` page redirects to the activation screen and
 * every station operation is refused — which is why the decision that arms that
 * gate lives here, as one pure function, rather than being spelled out again in
 * every page and route that has to respect it.
 *
 * Everything in this module is deterministic: the key text is built from bytes
 * the caller supplies, `licenseGate` is given the clock and the facts, and the
 * sentences are constants. `src/lib/license.ts` is the half that touches
 * Postgres, and `scripts/verify-license.ts` checks this half without a database.
 *
 * ## The key text
 *
 * `LSI-XXXXX-XXXXX-XXXXX-XXXXX` — four groups of five Crockford base32 digits
 * (the alphabet without I, L, O and U, so a key cannot be misread as a word and
 * the two classic typos are recoverable). Twenty digits is 100 bits, far beyond
 * guessing, and the grouping is what makes a key readable over the phone.
 *
 * The alphabet is built for transcription: `normalizeLicenseKey` upper-cases,
 * drops the separators people paste along with it, and maps the three digits a
 * human confuses back onto their real value — I and L onto 1, O onto 0 — so the
 * customer who reads a key off a screen and types `0` for `O` still activates.
 * Nothing is stored but a SHA-256 of the canonical text (src/lib/license.ts).
 */

/** Crockford base32: no I, L, O or U. */
export const LICENSE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** The three-character vendor prefix every key carries. */
export const LICENSE_KEY_PREFIX = "LSI";

/** Digits per group, and how many groups a key has. */
export const LICENSE_GROUP_SIZE = 5;
export const LICENSE_GROUPS = 4;

/** Digits of payload in one key (100 bits of entropy). */
export const LICENSE_DIGITS = LICENSE_GROUP_SIZE * LICENSE_GROUPS;

/** The most keys one "Generate" press may mint. */
export const MAX_LICENSE_BATCH = 50;

/** The most keys an install may hold — an unbounded list is a list nobody audits. */
export const MAX_LICENSE_KEYS = 5000;

/** What the admin can choose as the gate's mode. */
export const LICENSE_MODES = ["auto", "on", "off"] as const;
export type LicenseMode = (typeof LICENSE_MODES)[number];

/**
 * How the gate behaves, in one line each — rendered by Admin → Licence next to
 * the choice, so "why is this account blocked" is answered without guessing.
 */
export const LICENSE_MODE_HINT: Record<LicenseMode, string> = {
  auto: "Armed once a key exists: every account without an activated key is locked out, but an install that has never issued one is left alone.",
  on: "Always on: every non-admin account must activate a key, even before any has been issued.",
  off: "Off: keys can still be issued and activated, but nothing is refused while an account has none.",
};

export const LICENSE_MODE_LABEL: Record<LicenseMode, string> = {
  auto: "Automatic",
  on: "Always on",
  off: "Off",
};

/** Parse a stored value (or an environment variable) into a mode. */
export function parseLicenseMode(value: unknown): LicenseMode {
  const raw = String(value ?? "").trim().toLowerCase();
  if (raw === "on" || raw === "1" || raw === "true" || raw === "always") return "on";
  if (raw === "off" || raw === "0" || raw === "false" || raw === "never") return "off";
  return "auto";
}

/* ------------------------------------------------------------- the key text */

/** Map one character onto its alphabet digit, or -1. */
function digitFor(char: string): number {
  const upper = char.toUpperCase();
  // The three transcriptions a human gets wrong, recovered rather than refused.
  if (upper === "I" || upper === "L") return LICENSE_ALPHABET.indexOf("1");
  if (upper === "O") return LICENSE_ALPHABET.indexOf("0");
  return LICENSE_ALPHABET.indexOf(upper);
}

/**
 * The canonical text of a key, or null when the input cannot be one.
 *
 * Accepts what people actually paste: lower case, missing or extra separators,
 * a space-separated key, or one that still carries the `LSI` prefix. Returns
 * null for anything whose digits do not add up, so a typo is refused as a typo
 * instead of being looked up as a key that happens not to exist.
 */
export function normalizeLicenseKey(input: unknown): string | null {
  const raw = String(input ?? "");
  // Letters and digits only: separators, spaces and the prefix are dropped, and
  // so is anything else a paste might carry.
  const compact = raw.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const digits = compact.startsWith(LICENSE_KEY_PREFIX)
    ? compact.slice(LICENSE_KEY_PREFIX.length)
    : compact;
  if (digits.length !== LICENSE_DIGITS) return null;
  const values: number[] = [];
  for (const char of digits) {
    const digit = digitFor(char);
    if (digit < 0) return null;
    values.push(digit);
  }
  return formatLicenseDigits(values.map((v) => LICENSE_ALPHABET[v]).join(""));
}

/** Group a string of alphabet digits as `LSI-XXXXX-XXXXX-XXXXX-XXXXX`. */
export function formatLicenseDigits(digits: string): string {
  const groups: string[] = [];
  for (let i = 0; i < digits.length; i += LICENSE_GROUP_SIZE) {
    groups.push(digits.slice(i, i + LICENSE_GROUP_SIZE));
  }
  return `${LICENSE_KEY_PREFIX}-${groups.join("-")}`;
}

/**
 * Turn random bytes into a key. Pure on purpose: the caller supplies the entropy
 * (`randomBytes` in src/lib/license.ts), so a test can pin the exact bytes and
 * assert the exact key.
 */
export function licenseKeyFromBytes(bytes: Uint8Array): string {
  let digits = "";
  for (let i = 0; i < LICENSE_DIGITS; i++) {
    // Each digit reads one byte, modulo the alphabet size — rejection-free and
    // unbiased enough for a key that is hashed at rest: the only thing an
    // attacker can do with a key is use it, and 100 bits is 100 bits.
    digits += LICENSE_ALPHABET[bytes[i % bytes.length] % LICENSE_ALPHABET.length];
  }
  return formatLicenseDigits(digits);
}

/** How many random bytes `licenseKeyFromBytes` wants for one key. */
export function licenseKeyByteLength(): number {
  return LICENSE_DIGITS;
}

/** The first group, as the admin list and an activation name a key: `LSI-7K3M9`. */
export function licenseKeyPrefix(canonical: string): string {
  return canonical.slice(0, LICENSE_KEY_PREFIX.length + LICENSE_GROUP_SIZE + 1);
}

/** What a support conversation may show of a key it is talking about. */
export function maskedLicenseKey(prefix: string): string {
  return `${prefix}…`;
}

/** The sentence for a key that cannot be a key, or null when the shape is fine. */
export function licenseKeyIssue(input: unknown): string | null {
  const text = String(input ?? "").trim();
  if (!text) return "Enter the licence key you were given.";
  if (normalizeLicenseKey(text)) return null;
  return `That does not look like a licence key. They are ${LICENSE_DIGITS} characters in ${LICENSE_GROUPS} groups after the LSI prefix, like LSI-7K3M9-QP4TV-8XW2N-5HJ6R.`;
}

/* ------------------------------------------------------------ key lifecycle */

export type LicenseKeyState = "unused" | "active" | "exhausted" | "expired" | "revoked";

export const LICENSE_KEY_STATE_LABEL: Record<LicenseKeyState, string> = {
  unused: "Unused",
  active: "In use",
  exhausted: "Used up",
  expired: "Expired",
  revoked: "Revoked",
};

/**
 * What a key is, now. Order matters: a revoked key is revoked whatever its
 * expiry says, and an expired key is expired even with seats left — the state is
 * the first true thing about it.
 */
export function licenseKeyState(
  key: { seats: number; activations: number; expiresAt: Date | string | null; revokedAt: Date | string | null },
  now: number
): LicenseKeyState {
  if (key.revokedAt) return "revoked";
  const expiry = key.expiresAt ? new Date(key.expiresAt).getTime() : null;
  if (expiry !== null && Number.isFinite(expiry) && expiry <= now) return "expired";
  if (key.activations >= key.seats) return key.activations > 0 ? "active" : "exhausted";
  return key.activations > 0 ? "active" : "unused";
}



/* ------------------------------------------------------------------- the gate */

/**
 * Why an account is allowed or refused, and the sentence the panel shows.
 *
 * The codes are the vocabulary every caller switches on:
 *
 *   - `admin`      — an admin is never gated. Admins are the ones who issue the
 *                    keys; gating them would make a fresh install's own admin
 *                    panel unreachable, and there would be nothing to unlock it
 *                    with.
 *   - `mode_off`   — the host turned the gate off.
 *   - `no_keys`    — nothing has ever been issued, so there is nothing to
 *                    activate and nothing is refused (`auto` mode).
 *   - `activated`  — an active activation with a key that is still good.
 *   - `required`   — no activation: the account must activate a key.
 *   - `expired`    — an activation whose key has since expired.
 *   - `revoked`    — an activation whose key has since been revoked.
 */
export type LicenseCode =
  | "admin"
  | "mode_off"
  | "no_keys"
  | "activated"
  | "required"
  | "expired"
  | "revoked";

/**
 * Does this account have a key that is still good? `activation` is the live row
 * (src/lib/license.ts resolves it), with its key's expiry and revocation.
 */
export function activationState(
  activation: { expiresAt: Date | string | null; revokedAt: Date | string | null } | null,
  now: number
): "activated" | "required" | "expired" | "revoked" {
  if (!activation) return "required";
  if (activation.revokedAt) return "revoked";
  const expiry = activation.expiresAt ? new Date(activation.expiresAt).getTime() : null;
  if (expiry !== null && Number.isFinite(expiry) && expiry <= now) return "expired";
  return "activated";
}

/** The sentence for each refusal — one per code, so no caller invents its own. */
export const LICENSE_MESSAGES: Record<LicenseCode, string> = {
  admin: "",
  mode_off: "",
  no_keys: "",
  activated: "",
  required:
    "This account has no activated licence key, so the panel is locked. Activate the key the host gave you to continue.",
  expired:
    "The licence key on this account has expired, so the panel is locked. Activate a current key to continue.",
  revoked:
    "The licence key on this account was revoked by the host, so the panel is locked. Activate a current key to continue.",
};

export type LicenseGateInput = {
  role: string;
  mode: LicenseMode;
  /** Has any key ever been issued on this install? */
  keysIssued: number;
  /** The account's live activation, if any, with its key's expiry/revocation. */
  activation: { expiresAt: Date | string | null; revokedAt: Date | string | null } | null;
  now: number;
};

export type LicenseGateResult = {
  allowed: boolean;
  code: LicenseCode;
  /** Empty when allowed; the sentence to show (and to log) when not. */
  message: string;
};

/**
 * The one decision. `allowed` is what every caller acts on; `code` is what the
 * tests assert, and `message` is what the customer reads.
 */
export function licenseGate(input: LicenseGateInput): LicenseGateResult {
  const allow = (code: LicenseCode): LicenseGateResult => ({ allowed: true, code, message: "" });
  const refuse = (code: LicenseCode): LicenseGateResult => ({
    allowed: false,
    code,
    message: LICENSE_MESSAGES[code] || LICENSE_MESSAGES.required,
  });

  if (input.role === "admin") return allow("admin");
  if (input.mode === "off") return allow("mode_off");
  if (input.mode === "auto" && input.keysIssued <= 0) return allow("no_keys");

  const state = activationState(input.activation, input.now);
  if (state === "activated") return allow("activated");
  return refuse(state);
}

/* ------------------------------------------------------------- admin wording */

/** Where an operator goes to issue keys — used in the refusals the panel writes. */
export const LICENSE_ADMIN_HINT = "Admin → Licence";

/**
 * How long an expiry date is described in the admin list and on the activation
 * screen. Kept here (not in the components) because the same sentence appears in
 * two places and a test asserts both.
 */
export function licenseExpiryLabel(expiresAt: Date | string | null): string {
  if (!expiresAt) return "No expiry";
  const time = new Date(expiresAt).getTime();
  if (!Number.isFinite(time)) return "No expiry";
  // The instant is compared before the day arithmetic: rounding an expiry that
  // passed an hour ago up to "in 0 days" would read as "Expires today" on the
  // admin page for a key that is already dead.
  if (time <= Date.now()) return `Expired ${new Date(time).toISOString().slice(0, 10)}`;
  const days = Math.ceil((time - Date.now()) / (24 * 60 * 60 * 1000));
  if (days === 0) return "Expires today";
  if (days === 1) return "Expires tomorrow";
  if (days <= 45) return `Expires in ${days} days`;
  return `Expires ${new Date(time).toISOString().slice(0, 10)}`;
}

/** A licence key as every screen describes it. Nothing here is secret. */
export type LicenseKeyView = {
  id: string;
  masked: string;
  prefix: string;
  label: string;
  plan: string;
  seats: number;
  activations: number;
  state: LicenseKeyState;
  stateLabel: string;
  expiresAt: string | null;
  expiryLabel: string;
  revokedAt: string | null;
  createdAt: string;
  createdBy: string;
  activatedBy: string[];
};

/**
 * A key row as the admin page renders it. One function so the API response, the
 * tests and the component cannot disagree about a state word.
 */
export function licenseKeyView(
  row: {
    id: string;
    prefix: string;
    label: string;
    plan: string;
    seats: number;
    activations: number;
    expiresAt: Date | string | null;
    revokedAt: Date | string | null;
    createdAt: Date | string;
    createdByEmail?: string | null;
    activatedBy?: string[];
  },
  now: number
): LicenseKeyView {
  const state = licenseKeyState(row, now);
  return {
    id: row.id,
    masked: maskedLicenseKey(row.prefix),
    prefix: row.prefix,
    label: row.label,
    plan: row.plan,
    seats: row.seats,
    activations: row.activations,
    state,
    stateLabel: LICENSE_KEY_STATE_LABEL[state],
    expiresAt: row.expiresAt ? new Date(row.expiresAt).toISOString() : null,
    expiryLabel: licenseExpiryLabel(row.expiresAt),
    revokedAt: row.revokedAt ? new Date(row.revokedAt).toISOString() : null,
    createdAt: new Date(row.createdAt).toISOString(),
    createdBy: row.createdByEmail ?? "",
    activatedBy: row.activatedBy ?? [],
  };
}

/* ------------------------------------------------------------ the admin view */

/**
 * One account as Admin → Licence lists it. `blocked`, `code` and `message` all
 * come from `licenseGate`, so the host reads the very sentence the account
 * itself is shown — which is the whole answer to "why can't they get in?".
 */
export type LicenseRosterRow = {
  id: string;
  email: string;
  name: string;
  role: string;
  createdAt: string;
  keyPrefix: string;
  plan: string;
  activatedAt: string | null;
  expiresAt: string | null;
  blocked: boolean;
  code: string;
  message: string;
};

/** The counts the admin page puts above its tables. */
export type LicenseSummary = {
  mode: LicenseMode;
  enforced: boolean;
  keysIssued: number;
  keysLive: number;
  keysRevoked: number;
  activated: number;
  blocked: number;
};

/**
 * The whole Admin → Licence document: the mode and the counts, every key ever
 * issued, every customer account and whether the gate would let it in, and the
 * three modes there are to choose from.
 *
 * One shape in one place, because three callers hand it around — the API
 * (`/api/admin/license`), the page that renders it on the server, and the client
 * component that redraws itself from each reply. `src/lib/license.ts` builds it
 * (`licenseDocument()`), so the page a host opens and the JSON it refreshes from
 * cannot describe the install differently.
 */
export type LicenseDocument = {
  summary: LicenseSummary;
  keys: LicenseKeyView[];
  roster: LicenseRosterRow[];
  modes: { mode: LicenseMode; label: string; hint: string }[];
  maxBatch: number;
};
