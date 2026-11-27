import { NextRequest } from "next/server";
import { asc, eq, sql } from "drizzle-orm";
import { createSession, verifyPassword } from "@/lib/auth";
import { db } from "@/lib/db";
import { users } from "@/lib/schema";
import { clientIp, verifyTurnstile } from "@/lib/turnstile";
import { describeError } from "@/lib/setup";
import { claimPendingInvites } from "@/lib/crew";
import { noteAuthAbuse, throttleAuth } from "@/lib/auth-throttle";
import { readJsonBody } from "@/lib/request-body";
import { setTotpChallenge, startTotpChallenge } from "@/lib/totp-auth";

export async function POST(req: NextRequest) {
  const read = await readJsonBody<{
    email?: string;
    username?: string;
    password?: string;
    turnstileToken?: string;
  }>(req, 4 * 1024);
  if (!read.ok) return read.response;
  const body = read.body;
  // The identifier may be an email address OR a display name (e.g. "Admin").
  const identifier = (body.username || body.email || "").trim();
  const password = body.password || "";
  if (!identifier || !password) {
    return Response.json(
      { error: "Email or username and password are required." },
      { status: 400 }
    );
  }

  // A caller who has already used up their failure budget gets nothing: no
  // Turnstile round-trip, no bcrypt, no database lookup. Password guessing is
  // therefore bounded even when Turnstile is unconfigured (the default).
  const gate = await throttleAuth("signin", req);
  if (!gate.allowed) {
    return Response.json({ error: gate.reason }, { status: 429 });
  }

  // Anti-bot check runs before any credential work so a rejected request costs
  // no bcrypt work and cannot be used to probe accounts.
  const turnstile = await verifyTurnstile(body.turnstileToken, clientIp(req.headers));
  if (!turnstile.ok) {
    return Response.json({ error: turnstile.error }, { status: 403 });
  }

  try {
    // Prefer the unique email match; fall back to a case-insensitive name
    // match (names are not unique — the oldest account wins).
    const byEmail = await db()
      .select()
      .from(users)
      .where(eq(users.email, identifier.toLowerCase()))
      .limit(1);
    let user = byEmail[0];
    if (!user) {
      const byName = await db()
        .select()
        .from(users)
        .where(sql`lower(${users.name}) = ${identifier.toLowerCase()}`)
        .orderBy(asc(users.createdAt))
        .limit(1);
      user = byName[0];
    }
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      // Count the failure, never the attempt: a normal sign-in leaves the
      // budget untouched, so this only ever slows down guessing.
      await noteAuthAbuse("signin", gate.visitorHash, "bad-credentials");
      return Response.json(
        { error: "Incorrect email, username or password." },
        { status: 401 }
      );
    }
    if (user.suspended) {
      return Response.json({ error: "This account is suspended. Contact the administrator." }, { status: 403 });
    }
    // Second factor owed: the password was right, but this is not a session
    // yet. Hand back a short-lived challenge and let `/api/auth/totp` finish the
    // job — the account is unreachable with the challenge alone.
    if (user.totpEnabled && user.totpSecret) {
      const challenge = await startTotpChallenge(user.id);
      await setTotpChallenge(challenge);
      return Response.json({ totpRequired: true });
    }

    const sessionUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role as "user" | "admin",
      suspended: user.suspended,
      emailVerified: user.emailVerified,
    };
    await createSession(sessionUser, req.headers.get("user-agent"));

    // A station invite sent to this address before the account existed is
    // claimed now, so the DJ sees the station on their dashboard immediately.
    try {
      await claimPendingInvites(sessionUser);
    } catch (err) {
      console.error("[crew] claiming invites failed:", (err as Error).message);
    }

    return Response.json({ ok: true, role: user.role });
  } catch (err) {
    console.error("[auth] sign-in failed:", err);
    // Database unreachable/misconfigured is an operator problem, not a bad
    // password — say so (503 + hint) instead of a generic 500. The detail is
    // logged, never returned, so connection details stay server-side.
    const detail = describeError(err);
    if (
      /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|timeout|Connection terminated|connect error/i.test(
        detail
      )
    ) {
      return Response.json(
        {
          error:
            "Cannot reach the database — check that PostgreSQL is running and that DATABASE_URL in this server's environment points at it. (The database connection is the one setting that has to be a server variable: the panel reads it before it can store anything.)",
        },
        { status: 503 }
      );
    }
    return Response.json({ error: "Could not sign in." }, { status: 500 });
  }
}
