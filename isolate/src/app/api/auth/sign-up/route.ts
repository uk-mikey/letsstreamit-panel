import { NextRequest } from "next/server";
import {
  createSession,
  hashPassword,
  passwordIssues,
  validEmail,
  issueToken,
} from "@/lib/auth";
import { db } from "@/lib/db";
import { users } from "@/lib/schema";
import { eq } from "drizzle-orm";
import { sendVerificationEmail } from "@/lib/mailer";
import { readJsonBody } from "@/lib/request-body";
import { clientIp, verifyTurnstile } from "@/lib/turnstile";
import { noteAuthAbuse, throttleAuth } from "@/lib/auth-throttle";

export async function POST(req: NextRequest) {
  const read = await readJsonBody<{
    email?: string;
    password?: string;
    name?: string;
    turnstileToken?: string;
  }>(req, 4 * 1024);
  if (!read.ok) return read.response;
  const body = read.body;
  const email = (body.email || "").trim().toLowerCase();
  const name = (body.name || "").trim();
  const password = body.password || "";

  // Mass account creation is expensive (a bcrypt hash plus a verification
  // email) and Turnstile is optional, so the source is metered first.
  const gate = await throttleAuth("signup", req);
  if (!gate.allowed) {
    return Response.json({ error: gate.reason }, { status: 429 });
  }

  // Anti-bot check runs before validation, the existing-user lookup and the
  // password hash, so a rejected request cannot be used to enumerate which
  // emails are registered.
  const turnstile = await verifyTurnstile(body.turnstileToken, clientIp(req.headers));
  if (!turnstile.ok) {
    return Response.json({ error: turnstile.error }, { status: 403 });
  }

  if (!validEmail(email)) return Response.json({ error: "Enter a valid email address." }, { status: 400 });
  const pwIssue = passwordIssues(password);
  if (pwIssue) return Response.json({ error: pwIssue }, { status: 400 });
  if (name.length > 80) return Response.json({ error: "Name is too long." }, { status: 400 });

  try {
    const existing = await db().select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (existing.length > 0) {
      return Response.json({ error: "An account with that email already exists." }, { status: 409 });
    }
    const [row] = await db()
      .insert(users)
      .values({ email, name: name || email.split("@")[0], passwordHash: await hashPassword(password) })
      .returning({ id: users.id, email: users.email, name: users.name, role: users.role });

    // verification email (best effort)
    try {
      const token = await issueToken(row.id, "verify", 24);
      await sendVerificationEmail(row.email, token, row.name);
    } catch (e) {
      console.error("[auth] verification email failed:", (e as Error).message);
    }

    await createSession(
      { id: row.id, email: row.email, name: row.name, role: row.role as "user" | "admin", suspended: false, emailVerified: false },
      req.headers.get("user-agent")
    );
    await noteAuthAbuse("signup", gate.visitorHash, "account-created");
    return Response.json({ ok: true });
  } catch (err) {
    console.error("[auth] sign-up failed:", err);
    return Response.json({ error: "Could not create the account." }, { status: 500 });
  }
}
