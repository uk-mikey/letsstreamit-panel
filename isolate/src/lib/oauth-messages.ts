/**
 * What a failed social sign-in says to the visitor.
 *
 * Its own module, with no imports at all, because BOTH sides need it: the
 * callback route decides the code, and the sign-in form (a client component)
 * turns it into a sentence. Keeping it out of oauth-providers.ts is what stops
 * `node:crypto` — used there for PKCE and Apple's client secret — from being
 * pulled into the browser bundle.
 */

export const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  denied: "That sign-in was cancelled at the provider.",
  state: "That sign-in attempt expired or did not start on this browser. Please try again.",
  exchange: "The provider would not complete the sign-in. Please try again.",
  profile: "The provider did not return the account details needed to sign in.",
  not_configured: "That sign-in provider is not configured on this server.",
  provider: "Unknown sign-in provider.",
  no_email:
    "That account did not share an email address, and this panel needs one to create an account. Try another provider, or sign up with your email.",
  email_taken:
    "An account already uses that email address, and that provider does not confirm addresses, so it cannot be used to sign in. Sign in with your email and password instead.",
  suspended: "This account is suspended. Contact the administrator.",
  failed: "Sign-in with that provider failed. Please try again.",
};

export function oauthErrorMessage(code: string | null | undefined): string | null {
  if (!code) return null;
  return OAUTH_ERROR_MESSAGES[code] ?? OAUTH_ERROR_MESSAGES.failed;
}
