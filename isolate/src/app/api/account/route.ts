import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { isResponse, issueToken, passwordIssues, requireUserApi, validEmail, verifyPassword } from "@/lib/auth";
import { db } from "@/lib/db";
import { users } from "@/lib/schema";
import { hashPassword } from "@/lib/auth";
import { sendVerificationEmail } from "@/lib/mailer";

/**
 * Session probe: the sign-in/sign-up forms call this after a successful login
 * to confirm the browser actually kept the cookie before they navigate into a
 * protected route (401 here = the cookie was refused/blocked).
 */
export async function GET() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  return Response.json({ ok: true, role: user.role, name: user.name, email: user.email });
}

export async function PATCH(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;

  let body: { name?: string; currentPassword?: string; newPassword?: string; newEmail?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    // ---- change name ----
    if (typeof body.name === "string") {
      const name = body.name.trim();
      if (!name || name.length > 80)
        return Response.json({ error: "Name must be 1-80 characters." }, { status: 400 });
      await db().update(users).set({ name }).where(eq(users.id, user.id));
      return Response.json({ ok: true, updated: "name" });
    }

    // ---- change password ----
    if (typeof body.newPassword === "string") {
      const issue = passwordIssues(body.newPassword);
      if (issue) return Response.json({ error: issue }, { status: 400 });
      const rows = await db().select().from(users).where(eq(users.id, user.id)).limit(1);
      const row = rows[0];
      if (!row) return Response.json({ error: "User not found." }, { status: 404 });
      if (!(await verifyPassword(body.currentPassword || "", row.passwordHash))) {
        return Response.json({ error: "Current password is incorrect." }, { status: 400 });
      }
      await db()
        .update(users)
        .set({ passwordHash: await hashPassword(body.newPassword) })
        .where(eq(users.id, user.id));
      return Response.json({ ok: true, updated: "password" });
    }

    // ---- change email (sends verification to the NEW address) ----
    if (typeof body.newEmail === "string") {
      const email = body.newEmail.trim().toLowerCase();
      if (!validEmail(email)) return Response.json({ error: "Enter a valid email address." }, { status: 400 });
      if (!body.currentPassword)
        return Response.json({ error: "Current password is required to change email." }, { status: 400 });
      const rows = await db().select().from(users).where(eq(users.id, user.id)).limit(1);
      const row = rows[0];
      if (!row || !(await verifyPassword(body.currentPassword, row.passwordHash))) {
        return Response.json({ error: "Current password is incorrect." }, { status: 400 });
      }
      const existing = await db().select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
      if (existing.length > 0 && existing[0].id !== user.id) {
        return Response.json({ error: "That email is already in use." }, { status: 409 });
      }
      await db()
        .update(users)
        .set({ email, emailVerified: false })
        .where(eq(users.id, user.id));
      const token = await issueToken(user.id, "verify", 24);
      await sendVerificationEmail(email, token, row.name);
      return Response.json({ ok: true, updated: "email" });
    }

    return Response.json({ error: "Nothing to update." }, { status: 400 });
  } catch (err) {
    console.error("[account] update failed:", err);
    return Response.json({ error: "Update failed." }, { status: 500 });
  }
}
