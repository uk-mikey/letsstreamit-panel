import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { panelLicenseActive } from "@/lib/panel-license";
import { Logo } from "@/components/ui";
import { NavItem } from "@/components/nav-links";
import { MobileMenu } from "@/components/mobile-menu";
import { SignOutButton } from "@/components/sign-out";
import { FooterCredit } from "@/components/footer-credit";

const ADMIN_NAV: { href: string; label: string; exact?: boolean; icon: string }[] = [
  { href: "/admin", label: "Overview", exact: true, icon: "🖥️" },
  { href: "/admin/users", label: "Users", icon: "👥" },
  { href: "/admin/stations", label: "Stations", icon: "📡" },
  { href: "/admin/plugins", label: "Plugins", icon: "🧩" },
  { href: "/admin/ai", label: "AI", icon: "✨" },
  { href: "/admin/audit", label: "Audit", icon: "📋" },
  { href: "/admin/landing", label: "Landing", icon: "🎨" },
  { href: "/admin/settings", label: "Server settings", icon: "⚙️" },
  { href: "/admin/integrations", label: "Integrations", icon: "🔌" },
  { href: "/dashboard", label: "My dashboard", icon: "🎛️" },
];

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/auth/sign-in?next=/admin");
  if (user.role !== "admin") redirect("/dashboard");
  if (!(await panelLicenseActive())) redirect("/license?next=/admin");

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-40 border-b border-edge bg-background/85 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-3 gap-y-2 px-5 py-3">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <Link href="/admin" className="shrink-0">
              <Logo />
            </Link>
            {/* No "Admin console" chip here any more: the uppercase ADMIN badge
                beside the operator's name already says whose console this is, and
                two of them in one header read like a mistake. */}
            <nav className="hidden items-center gap-3 text-sm md:flex xl:gap-2.5">
              {ADMIN_NAV.map((n) => (
                <NavItem key={n.href} href={n.href} exact={n.exact} icon={n.icon} iconFrom="xl">
                  {n.label}
                </NavItem>
              ))}
            </nav>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            {/* The release number is not here: it belongs with the facts about
                this server, so it lives in Admin → System overview → Server
                (src/components/release-check.tsx), with the update check. */}
            <span className="hidden max-w-[34vw] truncate text-sm text-muted sm:block">
              {/* The operator's own name, not the account's email address — the
                  same thing the dashboard header shows, with the role badged
                  next to it. Falls back to the email only when no name is set,
                  so a fresh admin account is never shown as blank. */}
              {user.name || user.email}
              {user.role === "admin" ? <span className="badge badge-ember ml-2">admin</span> : null}
            </span>
            <span className="hidden md:block">
              <SignOutButton />
            </span>
            <MobileMenu
              below="md"
              ariaLabel="admin navigation"
              items={ADMIN_NAV}
              footer={<SignOutButton />}
            />
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-7xl flex-1 px-5 py-8">{children}</main>
      <footer className="border-t border-edge py-4 text-center text-xs text-muted">
        <FooterCredit />
      </footer>
    </div>
  );
}
