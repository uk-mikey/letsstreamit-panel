import { Suspense } from "react";
import { SignInForm } from "@/components/sign-in-form";
import { turnstileSiteKey } from "@/lib/turnstile";
import { enabledProviderOptions } from "@/lib/oauth-providers";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Sign in — LetsStreamIt",
  description: "Sign in to manage your radio stations.",
};

/**
 * The site key is read on the server at request time (not inlined at build
 * time) so a self-hosted install can add Turnstile after its first build — and
 * it is stored per install, so an operator can turn the check on from
 * Admin → Server settings → Turnstile with no rebuild and no restart.
 *
 * The social providers are resolved the same way and for the same reason: an
 * operator who adds Google credentials later gets the button on the next page
 * load, with no rebuild — and a provider with no credentials gets no button.
 */
export default async function SignInPage() {
  return (
    <Suspense>
      <SignInForm siteKey={await turnstileSiteKey()} providers={enabledProviderOptions()} />
    </Suspense>
  );
}
