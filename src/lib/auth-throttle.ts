/**
 * Throttling for the authentication endpoints.
 *
 * Song requests, tips, the message forms and newsletter signups were already rate-limited
 * through `guardAbuse`; the routes that hand out *sessions* were not, so with
 * Turnstile unconfigured (the default) `POST /api/auth/sign-in` accepted
 * password guesses as fast as the network allowed. The built-in FTP server has
 * had a per-address lockout all along — this gives the web door the same
 * treatment, through the same `abuse_flags` table, so both are visible in one
 * place in Admin → Integrations.
 *
 * Two design choices worth keeping:
 *
 *   - **Failures are counted, not attempts.** A failed credential check records
 *     a flag; signing in successfully never consumes budget, so a person who
 *     typos a password is not punished for it.
 *   - **Per visitor, never per account.** The key is the same hash `guardAbuse`
 *     already uses (IP + user agent, or the device id when Fingerprint is
 *     configured). Locking an account by name would hand anyone who knows an
 *     email address a way to lock its owner out.
 *
 * The check is deliberately cheap and runs before any bcrypt hash, Turnstile
 * round-trip or outbound email, so a flood cannot burn CPU or a mail quota.
 */
import { flag, guardAbuse } from "./fingerprint";
import { clientIp } from "./turnstile";

export type AuthThrottleKind = "signin" | "signup" | "password_reset" | "verify_email" | "totp";

const LIMITS: Record<AuthThrottleKind, { limit: number; windowMs: number; label: string }> = {
  // Ten wrong passwords from one source per ten minutes.
  signin: { limit: 10, windowMs: 10 * 60_000, label: "sign-in attempts" },
  // A six-digit code is only a million possibilities, so a wrong second factor
  // has to be bounded much harder than a wrong password — and the challenge it
  // is being checked against expires in five minutes anyway.
  totp: { limit: 6, windowMs: 10 * 60_000, label: "two-factor codes" },
  // Creating an account costs a bcrypt hash and an email; keep it slow.
  signup: { limit: 5, windowMs: 60 * 60_000, label: "sign-ups" },
  // Each accepted request sends mail, so this is an anti-mail-bomb limit too.
  password_reset: { limit: 5, windowMs: 15 * 60_000, label: "password-reset emails" },
  verify_email: { limit: 3, windowMs: 15 * 60_000, label: "verification emails" },
};

export type AuthGate = { allowed: boolean; reason?: string; visitorHash: string };

/**
 * Check the caller *before* any credential, hashing or mail work. Returns the
 * visitor hash so a later failure can be recorded against the same identity.
 */
export async function throttleAuth(
  kind: AuthThrottleKind,
  req: { headers: Headers }
): Promise<AuthGate> {
  const cfg = LIMITS[kind];
  try {
    const guard = await guardAbuse({
      kind,
      ip: clientIp(req.headers),
      userAgent: req.headers.get("user-agent"),
      limit: cfg.limit,
      windowMs: cfg.windowMs,
      label: cfg.label,
    });
    return { allowed: guard.allowed, reason: guard.reason, visitorHash: guard.visitorHash };
  } catch (err) {
    // A guard that cannot read its own table must not lock everyone out of the
    // panel; the endpoint's own checks still apply.
    console.error(`[auth] ${kind} throttle unavailable:`, (err as Error).message);
    return { allowed: true, visitorHash: "" };
  }
}

/** Record one abusive event: a failed credential check, or an accepted mail send. */
export async function noteAuthAbuse(kind: AuthThrottleKind, visitorHash: string, reason: string): Promise<void> {
  if (!visitorHash) return;
  try {
    await flag({ kind, hash: visitorHash, reason });
  } catch (err) {
    console.error(`[auth] recording ${kind} abuse failed:`, (err as Error).message);
  }
}
