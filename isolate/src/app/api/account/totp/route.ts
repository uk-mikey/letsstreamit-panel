import { createRequire } from "node:module";
import { NextRequest } from "next/server";
import { and, eq, ne } from "drizzle-orm";
import { isResponse, requireUserApi, verifyPassword } from "@/lib/auth";
import { db } from "@/lib/db";
import { sessions, users } from "@/lib/schema";
import { beginTotpSetup, confirmTotpSetup, disableTotp, totpStatus } from "@/lib/totp-auth";

// Loaded the same way as the station QR route: the CommonJS build of `qrcode`
// does not survive being bundled into a route handler.
const nodeRequire = createRequire(import.meta.url);
const QRCode = nodeRequire("qrcode") as typeof import("qrcode");

/** Current state of the account's second factor. Never returns the secret. */
export async function GET() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  return Response.json(await totpStatus(user.id));
}

/**
 * begin   — mint a secret (held *unconfirmed*) and return it once, with a QR.
 * confirm — verify a code against that secret and switch 2FA on; replies with
 *           the recovery codes, which are shown exactly once.
 * disable — switch it back off, which requires the account password so a
 *           borrowed session cannot quietly remove the second factor.
 */
export async function POST(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;

  let body: { action?: string; code?: string; password?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    if (body.action === "begin") {
      const status = await totpStatus(user.id);
      // Rotating a live secret has to go through disable first: otherwise a
      // stolen session could slip a second factor the owner does not hold.
      if (status.enabled) {
        return Response.json(
          { error: "Two-factor authentication is already on. Turn it off first to set it up again." },
          { status: 400 }
        );
      }
      const { secret, uri } = await beginTotpSetup(user.id, user.email);
      const qr = await QRCode.toDataURL(uri, { margin: 1, width: 220 });
      return Response.json({ ok: true, secret, uri, qr });
    }

    if (body.action === "confirm") {
      const result = await confirmTotpSetup(user.id, String(body.code || ""));
      if (!result.ok) {
        return Response.json(
          { error: "That code is not valid yet. Check your authenticator app and try the current one." },
          { status: 400 }
        );
      }
      // The account just became harder to enter, so every *other* session is
      // dropped: if someone else was signed in, this is what ends it.
      if (user.sessionId) {
        await db()
          .delete(sessions)
          .where(and(eq(sessions.userId, user.id), ne(sessions.id, user.sessionId)));
      }
      return Response.json({ ok: true, codes: result.codes });
    }

    if (body.action === "disable") {
      if (!body.password) {
        return Response.json({ error: "Your current password is required to turn two-factor off." }, { status: 400 });
      }
      const rows = await db().select({ hash: users.passwordHash }).from(users).where(eq(users.id, user.id)).limit(1);
      const hash = rows[0]?.hash;
      if (!hash || !(await verifyPassword(body.password, hash))) {
        return Response.json({ error: "Current password is incorrect." }, { status: 400 });
      }
      await disableTotp(user.id);
      return Response.json({ ok: true });
    }

    return Response.json({ error: "Unknown action." }, { status: 400 });
  } catch (err) {
    console.error("[account] totp update failed:", err);
    return Response.json({ error: "Could not update two-factor authentication." }, { status: 500 });
  }
}
