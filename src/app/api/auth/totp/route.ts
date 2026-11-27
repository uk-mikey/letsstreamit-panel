import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { createSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { users } from "@/lib/schema";
import { claimPendingInvites } from "@/lib/crew";
import { noteAuthAbuse, throttleAuth } from "@/lib/auth-throttle";
import { readJsonBody } from "@/lib/request-body";
import { clearTotpChallenge, completeTotpChallenge, readTotpChallenge, verifySecondFactor } from "@/lib/totp-auth";

/**
 * Second step of sign-in: exchange the pending-2FA challenge (set by
 * `/api/auth/sign-in` after the password checked out) plus a valid code for a
 * real session.
 *
 * A wrong code is counted by the `totp` throttle and leaves the challenge alive
 * so the user can retry; a challenge that expires or is used up forces the
 * password step again. Recovery codes are accepted here too — that is the whole
 * point of them, and they are single-use.
 */
export async function POST(req: NextRequest) {
  const read = await readJsonBody<{ code?: string }>(req, 2 * 1024);
  if (!read.ok) return read.response;
  const body = read.body;

  // Bounded before any code is compared: six digits is a small enough space that
  // an unbounded endpoint would be guessable by brute force.
  const gate = await throttleAuth("totp", req);
  if (!gate.allowed) {
    return Response.json({ error: gate.reason }, { status: 429 });
  }

  // `expired` tells the form to go back to the password step rather than sit on
  // a code prompt that can no longer work.
  const challenge = await readTotpChallenge();
  if (!challenge) {
    return Response.json(
      { error: "That sign-in attempt expired. Enter your password again.", expired: true },
      { status: 401 }
    );
  }

  const code = String(body.code || "").trim();
  if (!code) return Response.json({ error: "Enter the code from your authenticator app." }, { status: 400 });

  const rows = await db().select().from(users).where(eq(users.id, challenge.userId)).limit(1);
  const user = rows[0];
  if (!user) {
    await clearTotpChallenge();
    return Response.json(
      { error: "That sign-in attempt expired. Enter your password again.", expired: true },
      { status: 401 }
    );
  }
  if (user.suspended) {
    await clearTotpChallenge();
    return Response.json({ error: "This account is suspended. Contact the administrator." }, { status: 403 });
  }

  const verdict = await verifySecondFactor(user.id, code);
  if (!verdict.ok) {
    await noteAuthAbuse("totp", gate.visitorHash, "bad-second-factor");
    return Response.json(
      { error: "That code is not valid. Check your authenticator app, or enter one of your recovery codes." },
      { status: 401 }
    );
  }

  await completeTotpChallenge(user.id, challenge.raw);
  await clearTotpChallenge();

  const sessionUser = {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role as "user" | "admin",
    suspended: user.suspended,
    emailVerified: user.emailVerified,
  };
  await createSession(sessionUser, req.headers.get("user-agent"));

  try {
    await claimPendingInvites(sessionUser);
  } catch (err) {
    console.error("[crew] claiming invites failed:", (err as Error).message);
  }

  return Response.json({ ok: true, role: user.role, via: verdict.via });
}
