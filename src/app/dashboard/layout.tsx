import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { panelLicenseActive } from "@/lib/panel-license";
import { Logo } from "@/components/ui";
import { NavItem } from "@/components/nav-links";
import { MobileMenu } from "@/components/mobile-menu";
import { SignOutButton } from "@/components/sign-out";
import { FooterCredit } from "@/components/footer-credit";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/auth/sign-in?next=/dashboard");
  if (!(await panelLicenseActive())) redirect("/license?next=/dashboard");

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-40 border-b border-edge bg-background/85 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3">
          <div className="flex min-w-0 flex-wrap items-center gap-4 md:gap-6">
            <Link href="/dashboard" className="shrink-0">
              <Logo />
            </Link>
            <nav className="hidden items-center gap-6 text-sm md:flex">
              <NavItem
                href="/dashboard"
                exclude={["/dashboard/settings", "/dashboard/api", "/dashboard/ai"]}
                icon="📻"
              >
                Stations
              </NavItem>
              <NavItem href="/dashboard/network" icon="🌐">Network</NavItem>
              <NavItem href="/dashboard/mobile" icon="🎙️">Live console</NavItem>
              <NavItem href="/dashboard/listen-later" icon="🔖">Listen later</NavItem>
              <NavItem href="/dashboard/ai" icon="✨">AI</NavItem>
              <NavItem href="/dashboard/api" icon="🔑">API</NavItem>
              <NavItem href="/dashboard/settings" icon="👤">Account</NavItem>
              <NavItem href="/license" icon="🔑">Licence</NavItem>
              {user.role === "admin" ? (
                <NavItem href="/admin" icon="🛡️">Admin console</NavItem>
              ) : null}
            </nav>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <span className="hidden max-w-[40vw] truncate text-sm text-muted sm:block">
              {user.name || user.email}
              {user.role === "admin" ? <span className="badge badge-ember ml-2">admin</span> : null}
            </span>
            <span className="hidden md:block">
              <SignOutButton />
            </span>
            <MobileMenu
              below="md"
              ariaLabel="navigation"
              items={[
                { href: "/dashboard", label: "Stations", exclude: ["/dashboard/settings", "/dashboard/api", "/dashboard/network", "/dashboard/mobile", "/dashboard/listen-later", "/dashboard/ai"], icon: "📻" },
                { href: "/dashboard/network", label: "Network", icon: "🌐" },
                { href: "/dashboard/mobile", label: "Live console", icon: "🎙️" },
                { href: "/dashboard/listen-later", label: "Listen later", icon: "🔖" },
                { href: "/dashboard/ai", label: "AI", icon: "✨" },
                { href: "/dashboard/api", label: "API", icon: "🔑" },
                { href: "/dashboard/settings", label: "Account", icon: "👤" },
                { href: "/license", label: "Licence", icon: "🔑" },
                ...(user.role === "admin"
                  ? [{ href: "/admin", label: "Admin console", icon: "🛡️" }]
                  : []),
              ]}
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
