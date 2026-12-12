import Link from "next/link";
import { Logo } from "@/components/ui";
import { SignOutButton } from "@/components/sign-out";
import { PanelLicenseDetails, PanelLicenseForm } from "@/components/panel-license";
import { getCurrentUser } from "@/lib/auth";
import { panelLicenseState, panelLicenseStatusUrl } from "@/lib/panel-license";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Licence",
  description: "The licence key that unlocks this panel.",
};

/** Only same-site paths are honoured after unlocking. */
function safeNext(value: string | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return "/dashboard";
  return value;
}

/**
 * The panel's licence screen.
 *
 * Only a signed-in administrator can set the first key or replace a saved one,
 * here and in `/api/license`. Everyone else sees where the panel stands and how
 * to get an administrator to unlock it.
 */
export default async function LicensePage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;
  const [state, user] = await Promise.all([panelLicenseState(), getCurrentUser()]);
  const nextPath = safeNext(next);
  const isAdmin = user?.role === "admin";

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-lg flex-col justify-center gap-6 px-5 py-14">
      <Logo />

      {isAdmin ? (
        state.active && state.info ? (
          <PanelLicenseDetails
            info={state.info}
            nextPath={nextPath}
            statusUrl={panelLicenseStatusUrl(state.info.server)}
            pro={state.pro}
            plan={state.plan}
          />
        ) : (
          <PanelLicenseForm replacing={state.saved} />
        )
      ) : (
        <section className="card p-6">
          <h1 className="text-2xl font-bold tracking-tight">Licence</h1>
          <p className="mt-2 text-sm text-muted">
            {state.active
              ? "This panel is licensed. Only an administrator can view the licence details."
              : state.saved
                ? "The saved licence is no longer valid. An administrator must enter a replacement key."
                : "This panel is locked. An administrator must enter the licence key."}
          </p>
          {user ? (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              {state.active ? (
                <Link href={nextPath} className="btn btn-primary">
                  Continue to panel
                </Link>
              ) : null}
              <span className="text-sm text-muted">
                {state.active
                  ? "Ask an administrator if you need the licence details."
                  : "Ask an administrator to unlock the panel."}
              </span>
              <SignOutButton />
            </div>
          ) : (
            <Link
              href="/auth/sign-in?next=/license"
              className="btn btn-primary mt-4 inline-flex"
            >
              Sign in as an administrator
            </Link>
          )}
        </section>
      )}
    </div>
  );
}
