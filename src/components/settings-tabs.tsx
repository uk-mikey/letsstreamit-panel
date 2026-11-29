"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * Tab bar for the server settings area — Server, Update, SSL, Cloudflare,
 * Turnstile, Email, Debug and Backups each live on their own route
 * (/admin/settings/…). Provisioning and the billing modules moved to Admin →
 * Integrations, where every credential the panel holds is edited.
 */
export function SettingsTabs() {
  const pathname = usePathname();

  const tabs: { label: string; href: string }[] = [
    { label: "Server", href: "/admin/settings" },
    { label: "Update", href: "/admin/settings/update" },
    { label: "SSL", href: "/admin/settings/ssl" },
    { label: "Cloudflare", href: "/admin/settings/cloudflare" },
    { label: "Turnstile", href: "/admin/settings/turnstile" },
    { label: "Email", href: "/admin/settings/email" },
    { label: "Debug", href: "/admin/settings/debug" },
    { label: "Backups", href: "/admin/settings/backups" },
    { label: "Plugins", href: "/admin/plugins" },
  ];

  return (
    <nav
      aria-label="Server settings sections"
      className="-mx-1 flex gap-1 overflow-x-auto rounded-xl border border-edge bg-raised p-1"
    >
      {tabs.map((t) => {
        const active = pathname === t.href;
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
            className={`relative whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-semibold transition-colors ${
              active
                ? "bg-panel text-foreground after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-ember"
                : "text-muted hover:bg-panel/60 hover:text-foreground"
            }`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
