import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/**
 * Old activation links now point at the panel's licence page. The licence is
 * per install rather than per account, so there is nothing account-specific to
 * do before the redirect.
 */
export default function ActivatePage() {
  redirect("/license");
}
