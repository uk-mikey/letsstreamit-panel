import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/**
 * Billing modules now live in Admin → Integrations, next to every other optional
 * service and the credential form that goes with them. This route stays so an
 * old bookmark, a README link or a support email still lands somewhere useful.
 */
export default function AdminBillingPage() {
  redirect("/admin/integrations#billing");
}
