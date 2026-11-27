/**
 * Cloudflare Turnstile — the pure half: key shape, where a key came from, and
 * what Cloudflare's `siteverify` answer actually means.
 *
 * Kept apart from src/lib/turnstile.ts (which owns the network and the database)
 * because the admin panel needs the same vocabulary as the server: whether a
 * pasted key looks like a Turnstile key, which value is in force when both an
 * environment variable and an admin value exist, and — the interesting one —
 * whether the secret key is *wrong* or merely the probe token.
 *
 * That last distinction is what makes a "Test keys" button possible. Sending a
 * deliberately bogus token to Cloudflare cannot succeed, but the *reason* it
 * fails tells the operator everything:
 *
 *   invalid-input-secret  → the secret key is wrong
 *   invalid-input-response → the secret key was accepted; Cloudflare simply
 *                            refused the dummy token, which is the healthy
 *                            answer for this probe
 *
 * Getting that backwards would tell an operator with working keys to go and fix
 * them, so the mapping is written down once and checked.
 */

export type KeySource = "env" | "admin" | "none";

export type TurnstileKeyInput = { siteKey: string; secretKey: string };

export type ResolvedTurnstile = {
  siteKey: string;
  secretKey: string;
  source: { siteKey: KeySource; secretKey: KeySource };
  /** A site key is present, so the widget can be rendered. */
  enabled: boolean;
  /** Both halves are present, so the check can actually be enforced. */
  configured: boolean;
  /**
   * True when an environment variable is overriding the value saved in the
   * admin panel. The panel has to say so — editing a field that cannot take
   * effect looks like the save silently failed.
   */
  envLocked: boolean;
  /** A site key with no secret renders a widget nothing verifies. */
  halfConfigured: boolean;
};

function clean(value: string | null | undefined): string {
  return String(value ?? "").trim();
}

export function resolveKey(
  envValue: string | null | undefined,
  storedValue: string | null | undefined
): { value: string; source: KeySource } {
  const env = clean(envValue);
  if (env) return { value: env, source: "env" };
  const stored = clean(storedValue);
  if (stored) return { value: stored, source: "admin" };
  return { value: "", source: "none" };
}

/**
 * Which keys are actually in force. The environment wins per field, because a
 * container or a systemd unit is the better place for a secret than a database
 * row — and because that is what this install already documented.
 */
export function resolveTurnstile(
  env: Partial<TurnstileKeyInput>,
  stored: Partial<TurnstileKeyInput>
): ResolvedTurnstile {
  const siteKey = resolveKey(env.siteKey, stored.siteKey);
  const secretKey = resolveKey(env.secretKey, stored.secretKey);
  const enabled = siteKey.value !== "";
  const configured = enabled && secretKey.value !== "";
  return {
    siteKey: siteKey.value,
    secretKey: secretKey.value,
    source: { siteKey: siteKey.source, secretKey: secretKey.source },
    enabled,
    configured,
    // Only a *stored* value that is being overridden counts as locked.
    envLocked:
      (siteKey.source === "env" && clean(stored.siteKey) !== "") ||
      (secretKey.source === "env" && clean(stored.secretKey) !== ""),
    halfConfigured: enabled && !configured,
  };
}

/* --------------------------------------------------------------------------- *
 * Key shape
 * ------------------------------------------------------------------------ */

/**
 * Structural check for a pasted key: printable, no spaces, and long enough that
 * a truncated paste is caught. Deliberately NOT a format match — Cloudflare has
 * changed key formats before (`0x…`, then `1x…`/`2x…`/`3x…` for the test keys)
 * and refuses to let a working key be rejected by our own guess.
 */
export function validTurnstileKey(value: string | null | undefined, kind: "site" | "secret"): boolean {
  const key = clean(value);
  const max = kind === "site" ? 64 : 80;
  if (key.length < 20 || key.length > max) return false;
  // Printable ASCII only, and no whitespace anywhere (a pasted key that wrapped
  // over two lines is the classic failure).
  return /^[\x21-\x7e]+$/.test(key);
}

export function validKeyReason(value: string | null | undefined, kind: "site" | "secret"): string | null {
  const key = clean(value);
  const what = kind === "site" ? "Site key" : "Secret key";
  if (!key) return `${what} is required.`;
  if (/\s/.test(key)) return `${what} must not contain spaces — check for a line break in the paste.`;
  if (key.length < 20) {
    return `${what} looks too short to be a Turnstile key (${key.length} characters).`;
  }
  if (key.length > (kind === "site" ? 64 : 80)) return `${what} is too long.`;
  if (!/^[\x21-\x7e]+$/.test(key)) return `${what} contains characters that are not printable ASCII.`;
  return null;
}

/**
 * A hint, never a rejection: Turnstile keys begin `0x` (live) or `1x`/`2x`/`3x`
 * (Cloudflare's published test keys). Anything else is probably a copy of the
 * wrong value — but it is the operator's call.
 */
export function keyShapeHint(value: string | null | undefined): string | null {
  const key = clean(value);
  if (!key) return null;
  if (/^[0-3]x[0-9A-Za-z_-]{16,}$/.test(key)) return null;
  return "That does not look like a Turnstile key — they start with “0x” (Cloudflare's published test keys start with 1x, 2x or 3x).";
}

/* --------------------------------------------------------------------------- *
 * siteverify
 * ------------------------------------------------------------------------ */

/**
 * Cloudflare's documented `error-codes`. Kept as a list rather than a switch so
 * an unknown code falls through to `unknown` instead of being mistaken for one
 * of these.
 */
export const SITEVERIFY_CODES = {
  missingSecret: "missing-input-secret",
  invalidSecret: "invalid-input-secret",
  missingResponse: "missing-input-response",
  invalidResponse: "invalid-input-response",
  badRequest: "bad-request",
  timeoutOrDuplicate: "timeout-or-duplicate",
  internalError: "internal-error",
} as const;

export type SiteverifyOutcome =
  /** Cloudflare accepted the token. */
  | "passed"
  /** The secret key is wrong or missing — an operator problem, not a visitor one. */
  | "bad-secret"
  /** The token was already spent, or sat unused until it expired. */
  | "duplicate"
  /** The challenge response was refused, or was not supplied. */
  | "rejected"
  /** Malformed request — the widget sent something siteverify could not read. */
  | "malformed"
  /** Cloudflare's side failed. Retryable. */
  | "server-error"
  | "unknown";

export type SiteverifyPayload = {
  success?: boolean;
  "error-codes"?: string[];
  hostname?: string;
  action?: string;
};

export function siteverifyCodes(payload: SiteverifyPayload | null | undefined): string[] {
  const codes = payload?.["error-codes"];
  return Array.isArray(codes) ? codes.filter((c): c is string => typeof c === "string") : [];
}

export function classifySiteverify(payload: SiteverifyPayload | null | undefined): SiteverifyOutcome {
  if (payload?.success === true) return "passed";
  const codes = siteverifyCodes(payload);
  if (codes.length === 0) return "unknown";
  if (codes.includes(SITEVERIFY_CODES.missingSecret) || codes.includes(SITEVERIFY_CODES.invalidSecret)) {
    return "bad-secret";
  }
  if (codes.includes(SITEVERIFY_CODES.timeoutOrDuplicate)) return "duplicate";
  if (codes.includes(SITEVERIFY_CODES.badRequest)) return "malformed";
  if (codes.includes(SITEVERIFY_CODES.internalError)) return "server-error";
  if (
    codes.includes(SITEVERIFY_CODES.invalidResponse) ||
    codes.includes(SITEVERIFY_CODES.missingResponse)
  ) {
    return "rejected";
  }
  return "unknown";
}

/**
 * The token the "Test keys" button sends.
 *
 * Cloudflare's own dummy value. It is *meant* to be refused, so a refusal that
 * is about the token rather than the secret is the pass condition.
 */
export const PROBE_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";

export type KeyTestVerdict = {
  ok: boolean;
  /** Short badge text. */
  status: "working" | "bad-secret" | "unreachable" | "refused";
  message: string;
  codes: string[];
};

/**
 * Turn Cloudflare's answer to the probe into something an operator can act on.
 *
 * `passed` and `rejected` both mean the *secret key is good* — with the probe
 * token, `rejected` is the expected healthy answer, and it is only `passed` when
 * the operator is using one of Cloudflare's always-pass test secrets.
 */
export function keyTestVerdict(
  outcome: SiteverifyOutcome | "unreachable",
  codes: string[] = []
): KeyTestVerdict {
  switch (outcome) {
    case "passed":
      return {
        ok: true,
        status: "working",
        message:
          "Cloudflare accepted the probe. That means these are one of Cloudflare's test keys (which always pass) — switch to your real keys before going live.",
        codes,
      };
    case "rejected":
      return {
        ok: true,
        status: "working",
        message:
          "The secret key was accepted. Cloudflare refused the probe token, which is the expected answer for a real key.",
        codes,
      };
    case "duplicate":
      return {
        ok: true,
        status: "working",
        message:
          "The secret key was accepted, but this connect attempt looked like a replayed token. Try again, and if it repeats check which widget the site key belongs to.",
        codes,
      };
    case "bad-secret":
      return {
        ok: false,
        status: "bad-secret",
        message:
          "Cloudflare rejected the secret key. Copy it again from the widget's settings (it is the “Secret Key”, not the site key) and save it.",
        codes,
      };
    case "malformed":
      return {
        ok: false,
        status: "refused",
        message: `Cloudflare could not read the request (${codes.join(", ") || "bad-request"}). Save the keys again and retry.`,
        codes,
      };
    case "server-error":
      return {
        ok: false,
        status: "unreachable",
        message: "Cloudflare reported an internal error. This is on their side — try again shortly.",
        codes,
      };
    case "unreachable":
      return {
        ok: false,
        status: "unreachable",
        message:
          "The panel could not reach challenges.cloudflare.com. Check the server's outbound network, then test again.",
        codes,
      };
    default:
      return {
        ok: false,
        status: "refused",
        message: `Cloudflare gave an unexpected answer${codes.length ? ` (${codes.join(", ")})` : ""}.`,
        codes,
      };
  }
}

/** Where a key came from, phrased for the panel. */
export function sourceLabel(source: KeySource): string {
  if (source === "env") return "environment variable";
  if (source === "admin") return "saved here";
  return "not set";
}
