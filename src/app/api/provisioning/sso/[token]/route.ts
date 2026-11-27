import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/schema";
import { consumeToken, createSession } from "@/lib/auth";
import { panelOrigin } from "@/lib/panel-origin";

/**
 * The provisioning API's one-time sign-in link (`action: "sso"`).
 *
 * A billing panel's client area shows a "Log in to your radio panel" button
 * without ever handling the customer's password: the panel mints a single-use
 * token, and this route spends it. The token is stored hashed by
 * src/lib/auth.ts and is consumed atomically, so two tabs following the same
 * link result in exactly one session — the second sees the message below.
 *
 * The link is deliberately short-lived (30 minutes) and works once, which is
 * what makes it safe to put in a support ticket.
 */
export const dynamic = "force-dynamic";

function expired(origin: string, reason: string): NextResponse {
  // A small page rather than a redirect: somebody following a dead link from a
  // billing panel should be told why, not silently dumped on a sign-in form.
  const signIn = `${origin}/auth/sign-in`;
  return new NextResponse(
    `<!doctype html><meta charset="utf-8"><title>Sign-in link expired</title>` +
      `<body style="font-family:system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1.25rem;line-height:1.5">` +
      `<h1 style="font-size:1.4rem;margin:0 0 .5rem">This sign-in link has expired</h1>` +
      `<p style="color:#555;margin:0 0 1.25rem">${reason}</p>` +
      `<p><a href="${signIn}" style="font-weight:600">Sign in to the panel</a> ` +
      `or use “Forgot password” if you do not know your password yet.</p>` +
      `</body>`,
    { status: 410, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }
  );
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const origin = panelOrigin(req.headers.get("host"));

  const userId = await consumeToken(token, "sso");
  if (!userId) {
    return expired(
      origin,
      "It works once and lasts 30 minutes — it was either already used or has timed out."
    );
  }

  const rows = await db().select().from(users).where(eq(users.id, userId)).limit(1);
  const user = rows[0];
  if (!user) return expired(origin, "The account this link was created for no longer exists.");
  if (user.suspended) {
    return expired(origin, "This account is suspended on the panel.");
  }

  await createSession(
    {
      id: user.id,
      email: user.email,
      name: user.name,
      // A station DJ signs in as a plain user, exactly as the sign-in route does.
      role: user.role === "admin" ? "admin" : "user",
      suspended: user.suspended,
      emailVerified: user.emailVerified,
    },
    req.headers.get("user-agent")
  );

  // Straight to the workspace: the billing panel already authenticated them,
  // and a signed-in visitor has nothing to do on the marketing page.
  return NextResponse.redirect(new URL("/dashboard", origin), { status: 303 });
}
