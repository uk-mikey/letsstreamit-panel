import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
export const dynamic = "force-dynamic";

/**
 // Admin → Licence — removed.
 *
 * The Licence feature was removed from this panel, so this route now drops admins
 * back to the admin overview. The page file is kept briefly so any stale bookmarks
 * land somewhere sensible rather than a raw 404, then it can be removed once
 * nothing points at `/admin/license`.
 */
export default async function AdminLicensePage() {
  await requireAdmin();
  redirect("/admin");
}
