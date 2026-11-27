import { NextRequest, NextResponse } from "next/server";
import { cookies, headers } from "next/headers";
import { createSession } from "@/lib/auth";
import { claimPendingInvites } from "@/lib/crew";
import { exchangeCode, fetchIdentity } from "@/lib/oauth-identity";
import {
  OAUTH_STATE_COOKIE,
  appleUserField,
  baseUrlFrom,
  isProviderId,
  providerCredentials,
  redirectUri,
  safeNextPath,
  sameState,
  type OauthProfile,
} from "@/lib/oauth-providers";
import { consumeOauthState, resolveOauthUser } from "@/lib/oauth-store";
import { setTotpChallenge, startTotpChallenge } from "@/lib/totp-auth";

export const dynamic = "force-dynamic";

/**
 * Step 2 of a social sign-in: the provider hands the browser back here.
 *
 * Every exit from this route is a redirect, and every failure is a *code* that
 * the sign-in page turns into a sentence — the provider's raw error, the
 * exchange response and anything the database said stay in the server log.
 *
 * The order of the checks matters: the state is compared to the cookie AND
 * spent in one statement, so a callback cannot be replayed, and the session is
 * only created after the identity resolved to a real, non-suspended account.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  return finish(req, provider);
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  return finish(req, provider);
}

async function finish(req: NextRequest, providerParam: string): Promise<NextResponse> {
  const jar = await cookies();
  const cookieState = jar.get(OAUTH_STATE_COOKIE)?.value || "";
  // One attempt, one state: the cookie is spent whatever the outcome, so a
  // back-button replay has nothing left to match.
  jar.delete(OAUTH_STATE_COOKIE);

  if (!isProviderId(providerParam) || !providerCredentials(providerParam)) {
    return backToSignIn(req, "provider", "/dashboard");
  }
  const provider = providerParam;

  const input = await readCallbackInput(req);

  // `access_denied` is somebody changing their mind; anything else is a real
  // failure and is worth saying so.
  if (input.error) {
    return backToSignIn(req, input.error === "access_denied" ? "denied" : "exchange", "/dashboard");
  }
  if (!input.code || !input.state || !cookieState || !sameState(input.state, cookieState)) {
    return backToSignIn(req, "state", "/dashboard");
  }

  let pending;
  try {
    pending = await consumeOauthState(input.state);
  } catch (err) {
    console.error("[oauth] could not spend the authorization:", err);
    return backToSignIn(req, "failed", "/dashboard");
  }
  // Wrong provider for this state, already used, or expired.
  if (!pending || pending.provider !== provider) return backToSignIn(req, "state", "/dashboard");

  const h = await headers();
  const base = baseUrlFrom({
    appUrl: process.env.APP_URL,
    proto: h.get("x-forwarded-proto"),
    host: h.get("x-forwarded-host") || h.get("host"),
  });

  const tokens = await exchangeCode(provider, {
    code: input.code,
    redirectUri: redirectUri(base, provider),
    codeVerifier: pending.codeVerifier,
  });
  if (!tokens) return backToSignIn(req, "exchange", pending.nextPath);

  const identity = await fetchIdentity(provider, tokens, pending.nonce);
  if (!identity) return backToSignIn(req, "profile", pending.nextPath);

  const profile = provider === "apple" ? withAppleUserField(identity, input.userField) : identity;

  let resolved;
  try {
    resolved = await resolveOauthUser(provider, profile);
  } catch (err) {
    console.error("[oauth] could not resolve the account:", err);
    return backToSignIn(req, "failed", pending.nextPath);
  }
  if (resolved.kind === "error") return backToSignIn(req, resolved.code, pending.nextPath);

  const user = resolved.user;
  const sessionUser = {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role as "user" | "admin",
    suspended: user.suspended,
    emailVerified: user.emailVerified,
  };

  // A provider proves one factor. An account that also carries a TOTP secret
  // still has to produce a code, through the same challenge the password flow
  // uses — otherwise "sign in with Google" would be a way around 2FA.
  if (user.totpEnabled && user.totpSecret) {
    const challenge = await startTotpChallenge(user.id);
    await setTotpChallenge(challenge);
    const url = new URL("/auth/sign-in", req.url);
    url.searchParams.set("totp", "1");
    if (pending.nextPath !== "/dashboard") url.searchParams.set("next", pending.nextPath);
    return NextResponse.redirect(url, 303);
  }

  await createSession(sessionUser, req.headers.get("user-agent"));

  // Same as a password sign-in: an invite that arrived before the account
  // existed is claimed now, so the station is on the dashboard immediately.
  try {
    await claimPendingInvites(sessionUser);
  } catch (err) {
    console.error("[crew] claiming invites failed:", (err as Error).message);
  }

  const dest = safeNextPath(pending.nextPath);
  const target = sessionUser.role === "admin" && dest === "/dashboard" ? "/admin" : dest;
  return NextResponse.redirect(new URL(target, req.url), 303);
}

type CallbackInput = { code: string; state: string; error: string; userField: string };

/**
 * The authorization response, from the query string (Google, Microsoft,
 * Facebook) or the form body (Apple, which is asked for `response_mode=form_post`).
 */
async function readCallbackInput(req: NextRequest): Promise<CallbackInput> {
  const params = req.nextUrl.searchParams;
  const fromQuery: CallbackInput = {
    code: params.get("code") || "",
    state: params.get("state") || "",
    error: params.get("error") || "",
    userField: params.get("user") || "",
  };
  if (fromQuery.code || fromQuery.error) return fromQuery;
  if (req.method !== "POST") return fromQuery;
  try {
    const form = await req.formData();
    const field = (key: string) => {
      const value = form.get(key);
      return typeof value === "string" ? value : "";
    };
    return {
      code: field("code"),
      state: field("state"),
      error: field("error"),
      userField: field("user"),
    };
  } catch {
    return fromQuery;
  }
}

/**
 * Apple sends the account holder's name exactly once — in the `user` field of
 * the first form_post response — and never again in the id_token. The address
 * and its verification still come from the token, so this only ever fills a gap.
 */
function withAppleUserField(profile: OauthProfile, raw: string): OauthProfile {
  const parsed = appleUserField(raw);
  if (!parsed) return profile;
  return {
    ...profile,
    name: profile.name || parsed.name,
    email: profile.email || parsed.email,
  };
}

function backToSignIn(req: NextRequest, code: string, next: string): NextResponse {
  const url = new URL("/auth/sign-in", req.url);
  url.searchParams.set("error", code);
  const dest = safeNextPath(next);
  if (dest !== "/dashboard") url.searchParams.set("next", dest);
  return NextResponse.redirect(url, 303);
}
