import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { Logo } from "@/components/ui";
import { SignOutButton } from "@/components/sign-out";
import { FooterCredit } from "@/components/footer-credit";

export const dynamic = "force-dynamic";

/**
 // The activation screen — the one page a licensed-out account can reach.
 *
 * The Licence feature was removed from this panel, so this route no longer
 * exists. Keep this file briefly as a placeholder so any stale links or saved
 * bookmarks return a friendlier message than a generic 404, then remove it once
 * nothing points at `/activate` anymore.
 */
export default async function ActivatePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/auth/sign-in?next=/activate");

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-2xl flex-col justify-center gap-6 px-5 py-14">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Logo />
        <div className="flex items-center gap-3 text-sm text-muted">
          <span className="max-w-[45vw] truncate">{user.email}</span>
          <SignOutButton />
        </div>
      </div>
      <div className="max-w-xl text-center">
        <h1 className="text-3xl font-bold tracking-tight">This panel no longer uses licence keys</h1>
        <p className="mt-2 text-sm text-muted">
          The Licence feature was removed from this install. If you were asked to activate a key, that
          instruction is out of date — sign back in and continue from your dashboard.
        </p>
      </div>
      <p className="text-center text-xs text-muted">
        <FooterCredit />
      </p>
    </div>
  );
}
