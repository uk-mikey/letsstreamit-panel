import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { issueToken, validEmail } from "@/lib/auth";
import { db } from "@/lib/db";
import { users } from "@/lib/schema";
import { sendPasswordResetEmail } from "@/lib/mailer";
import { noteAuthAbuse, throttleAuth } from "@/lib/auth-throttle";
import { readJsonBody } from "@/lib/request-body";

/** Request a password reset email. Always 200 to avoid account enumeration. */
export async function POST(req: NextRequest) {
  const read = await readJsonBody<{ email?: string }>(req, 4 * 1024);
  if (!read.ok) return read.response;
  const body = read.body;
  const email = (body.email || "").trim().toLowerCase();
  if (!validEmail(email)) return Response.json({ ok: true });

  // This endpoint sends mail to an address chosen by the caller, so it is also
  // the panel's mail-bomb door. The limit is per source and independent of the
  // address, so tripping it says nothing about which accounts exist.
  const gate = await throttleAuth("password_reset", req);
  if (!gate.allowed) {
    return Response.json({ error: gate.reason }, { status: 429 });
  }

  try {
    const rows = await db().select().from(users).where(eq(users.email, email)).limit(1);
    if (rows[0]) {
      const token = await issueToken(rows[0].id, "reset", 1);
      await sendPasswordResetEmail(rows[0].email, token, rows[0].name);
      // Counted only when a message actually left the building.
      await noteAuthAbuse("password_reset", gate.visitorHash, "sent");
    }
  } catch (err) {
    console.error("[auth] forgot-password failed:", err);
  }
  return Response.json({ ok: true });
}

/** Resend verification email for the signed-in user. */
export async function PUT() {
  return Response.json({ error: "Not implemented" }, { status: 501 });
}
