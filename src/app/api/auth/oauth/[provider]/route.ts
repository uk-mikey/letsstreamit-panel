import { NextRequest, NextResponse } from "next/server";
import { cookies, headers } from "next/headers";
import { authCookieAttributes } from "@/lib/auth";
import {
  OAUTH_STATE_COOKIE,
  OAUTH_STATE_MINUTES,
  baseUrlFrom,
  buildAuthorizeUrl,
  isProviderId,
  pkcePair,
  providerCredentials,
  redirectUri,
  safeNextPath,
} from "@/lib/oauth-providers";
import { createOauthState } from "@/lib/oauth-store";

export const dynamic = "force-dynamic";

/**
 * Step 1 of a social sign-in: hand the browser to the provider.
 *
 * Nothing about the visitor is trusted here — this route only records an
 * authorization (state, PKCE verifier, nonce) and builds the URL. A provider
 * that is not configured, or that the caller invented, goes straight back to
 * the sign-in page with an explanation rather than a broken redirect.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  const wanted = safeNextPath(req.nextUrl.searchParams.get("next"));

  if (!isProviderId(provider) || !providerCredentials(provider)) {
    return backToSignIn(req, isProviderId(provider) ? "not_configured" : "provider", wanted);
  }

  const h = await headers();
  const base = baseUrlFrom({
    appUrl: process.env.APP_URL,
    proto: h.get("x-forwarded-proto"),
    host: h.get("x-forwarded-host") || h.get("host"),
  });
  if (!base) return backToSignIn(req, "failed", wanted);

  const pkce = pkcePair();
  let pending;
  try {
    pending = await createOauthState(provider, wanted, pkce);
  } catch (err) {
    console.error("[oauth] could not record an authorization:", err);
    return backToSignIn(req, "failed", wanted);
  }

  const authorizeUrl = buildAuthorizeUrl(provider, {
    redirectUri: redirectUri(base, provider),
    state: pending.state,
    codeChallenge: pkce.challenge,
    nonce: pending.nonce,
  });

  // The cookie carries only the opaque state — the verifier and nonce stay in
  // the database, so a cookie somebody else can write still cannot pick its own
  // PKCE verifier. Attributes come from the shared helper so this cookie can
  // never drift from the session cookie's security flags.
  const jar = await cookies();
  jar.set(OAUTH_STATE_COOKIE, pending.state, {
    ...(await authCookieAttributes()),
    maxAge: OAUTH_STATE_MINUTES * 60,
  });

  return NextResponse.redirect(authorizeUrl, 303);
}

/**
 * 303 rather than 307: the callback can arrive as a POST (Apple posts the
 * authorization response back as a form), and a 307 would replay that POST at
 * the sign-in page instead of turning it into a GET.
 */
function backToSignIn(req: NextRequest, code: string, next: string): NextResponse {
  const url = new URL("/auth/sign-in", req.url);
  url.searchParams.set("error", code);
  if (next && next !== "/dashboard") url.searchParams.set("next", next);
  return NextResponse.redirect(url, 303);
}
