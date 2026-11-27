import { NextRequest } from "next/server";
import { getCurrentUser, issueToken } from "@/lib/auth";
import { sendVerificationEmail } from "@/lib/mailer";
import { noteAuthAbuse, throttleAuth } from "@/lib/auth-throttle";

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Unauthorized." }, { status: 401 });
  if (user.emailVerified)
    return Response.json({ message: "Email is already verified." });

  // Signed in already, but each call sends mail to one address, so the same
  // anti-mail-bomb limit as a reset request applies.
  const gate = await throttleAuth("verify_email", req);
  if (!gate.allowed) {
    return Response.json({ error: gate.reason }, { status: 429 });
  }

  try {
    const token = await issueToken(user.id, "verify", 24);
    await sendVerificationEmail(user.email, token, user.name);
    await noteAuthAbuse("verify_email", gate.visitorHash, "sent");
    return Response.json({ ok: true, message: "Verification email sent." });
  } catch (err) {
    console.error("[auth] resend verification failed:", err);
    return Response.json({ error: "Could not send the email." }, { status: 500 });
  }
}
