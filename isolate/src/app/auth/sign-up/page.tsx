import { SignUpForm } from "@/components/sign-up-form";
import { turnstileSiteKey } from "@/lib/turnstile";
import { enabledProviderOptions } from "@/lib/oauth-providers";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Create an account — LetsStreamIt",
  description: "Create a LetsStreamIt account and start broadcasting.",
};

/**
 * The site key is read on the server at request time (not inlined at build
 * time) so a self-hosted install can add Turnstile after its first build — and
 * it is stored per install, so an operator can turn the check on from
 * Admin → Server settings → Turnstile with no rebuild and no restart.
 */
export default async function SignUpPage() {
  return <SignUpForm siteKey={await turnstileSiteKey()} providers={enabledProviderOptions()} />;
}
