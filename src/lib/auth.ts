import { createHash, randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { and, eq, gt, isNull } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { db } from "./db";
import { sessions, tokens, users } from "./schema";
import { ensureMigrations } from "./migrate";

export const SESSION_COOKIE = "lss_session";
const SESSION_DAYS = 30;

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  role: "user" | "admin";
  suspended: boolean;
  emailVerified: boolean;
  /**
   * Streaming server an administrator assigned to this account ("" = the
   * account chooses per station). Optional because the auth routes build a
   * session user while signing somebody in, where the assignment is only read
   * later from the request that creates a station.
   */
  streamingEngine?: string;
  /** Present when the user came from a session (not when one is being created). */
  sessionId?: string;
};

export function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 12);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

export function passwordIssues(password: string): string | null {
  if (password.length < 10) return "Password must be at least 10 characters.";
  if (!/[a-zA-Z]/.test(password)) return "Password must contain a letter.";
  if (!/[0-9]/.test(password)) return "Password must contain a number.";
  return null;
}

export function validEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

/** Creates a session row and sets the cookie. Call from a route handler/server action. */
export async function createSession(user: SessionUser, userAgent?: string | null): Promise<void> {
  await ensureMigrations();
  const raw = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await db().insert(sessions).values({
    userId: user.id,
    tokenHash: sha256(raw),
    expiresAt,
    userAgent: userAgent ?? null,
  });
  const jar = await cookies();
  jar.set(SESSION_COOKIE, raw, { ...(await authCookieAttributes()), maxAge: SESSION_DAYS * 24 * 60 * 60 });
}

export type AuthCookieAttributes = {
  httpOnly: boolean;
  sameSite: "lax" | "none";
  secure: boolean;
  path: string;
  partitioned?: boolean;
};

/**
 * Attributes shared by every cookie this module sets, so the session cookie and
 * the pending-second-factor cookie can never drift apart on security flags.
 *
 * Decided from the REQUEST, not NODE_ENV: behind the HTTPS preview/hosting proxy
 * the app itself speaks plain HTTP upstream, while a LAN install over http://
 * must not get a Secure cookie (the browser would silently drop it).
 * x-forwarded-proto is authoritative behind a proxy; the page's own Origin
 * covers direct browser POSTs.
 *
 * Embedded (cross-site) previews: a SameSite=Lax cookie is never sent back on
 * the iframe's own requests, so the auth gate bounces the user to the sign-in
 * page forever. Cross-site requests therefore get SameSite=None + Partitioned
 * (CHIPS), which survives third-party-cookie blocking; normal same-origin
 * traffic keeps the safer Lax default.
 */
export async function authCookieAttributes(): Promise<AuthCookieAttributes> {
  const h = await headers();
  const proto = (h.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
  const secure = proto === "https" || (h.get("origin") || "").startsWith("https://");
  const crossSite = h.get("sec-fetch-site") === "cross-site";
  return {
    httpOnly: true,
    sameSite: secure && crossSite ? "none" : "lax",
    secure,
    path: "/",
    ...(secure && crossSite ? { partitioned: true } : {}),
  };
}

export async function destroySession(): Promise<void> {
  const jar = await cookies();
  const raw = jar.get(SESSION_COOKIE)?.value;
  if (raw) {
    try {
      await db().delete(sessions).where(eq(sessions.tokenHash, sha256(raw)));
    } catch {
      /* db may be down; still clear cookie */
    }
  }
  jar.delete(SESSION_COOKIE);
}

/**
 * Resolves the current user from the session cookie, with sliding expiry.
 * Returns null when not authenticated (including suspended users).
 */
export async function getCurrentUser(): Promise<SessionUser | null> {
  try {
    await ensureMigrations();
    const jar = await cookies();
    const raw = jar.get(SESSION_COOKIE)?.value;
    if (!raw) return null;
    const tokenHash = sha256(raw);
    const rows = await db()
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
        suspended: users.suspended,
        emailVerified: users.emailVerified,
        streamingEngine: users.streamingEngine,
        expiresAt: sessions.expiresAt,
        lastSeenAt: sessions.lastSeenAt,
        sessionId: sessions.id,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, new Date())))
      .limit(1);
    const row = rows[0];
    if (!row || row.suspended) return null;

    // Sliding expiry: refresh at most once per day
    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    if (row.lastSeenAt < dayAgo) {
      const newExpiry = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
      await db()
        .update(sessions)
        .set({ lastSeenAt: new Date(), expiresAt: newExpiry })
        .where(eq(sessions.id, row.sessionId));
    }
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role as "user" | "admin",
      suspended: row.suspended,
      emailVerified: row.emailVerified,
      streamingEngine: row.streamingEngine,
      sessionId: row.sessionId,
    };
  } catch (err) {
    // Never fail a page render because the session lookup broke — but DO log
    // it: a silent null here is exactly what sends a signed-in user back to
    // the sign-in page with no explanation.
    console.error("[auth] session lookup failed:", err);
    return null;
  }
}

/**
 * Guard for server components: returns user or redirects.
 */
export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/auth/sign-in");
  return user;
}

export async function requireAdmin(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/auth/sign-in");
  if (user.role !== "admin") redirect("/dashboard");
  return user;
}

/** Guard for route handlers: returns user or a 401 Response. */
export async function requireUserApi(): Promise<SessionUser | Response> {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return user;
}

export function isResponse(v: unknown): v is Response {
  return v instanceof Response;
}

// ---- email verification + password reset tokens ----

/**
 * What a single-use token is for.
 *
 * `sso` is the provisioning API's one-time sign-in link (src/lib/provisioning.ts):
 * a billing platform's client area hands the customer a link instead of a
 * password, and the token is spent the moment it is followed.
 */
export type TokenPurpose = "verify" | "reset" | "sso";

export async function issueToken(
  userId: string,
  purpose: TokenPurpose,
  ttlHours: number
): Promise<string> {
  await ensureMigrations();
  const raw = randomBytes(32).toString("base64url");
  await db().insert(tokens).values({
    userId,
    purpose,
    tokenHash: sha256(raw),
    expiresAt: new Date(Date.now() + ttlHours * 60 * 60 * 1000),
  });
  return raw;
}

export async function consumeToken(
  raw: string,
  purpose: TokenPurpose
): Promise<string | null> {
  await ensureMigrations();
  const rows = await db()
    .select()
    .from(tokens)
    .where(
      and(
        eq(tokens.tokenHash, sha256(raw)),
        eq(tokens.purpose, purpose),
        gt(tokens.expiresAt, new Date()),
        // usedAt is null
      )
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  // Single-use: the UPDATE only matches while the token is still unused, so two
  // concurrent requests cannot both consume it. `used_at IS NULL` is the only
  // correct predicate here — a fresh token has no timestamp to compare against,
  // so `used_at < now()` matches nothing and every link would be rejected.
  const updated = await db()
    .update(tokens)
    .set({ usedAt: new Date() })
    .where(and(eq(tokens.id, row.id), isNull(tokens.usedAt)))
    .returning({ id: tokens.id });
  if (updated.length === 0) return null; // already consumed
  return row.userId;
}
