"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * Tab bar for the server settings area — Server, Update, SSL, Cloudflare,
 * Turnstile, Email, Debug and Backups each live on their own route
 * (/admin/settings/…). Plugins is a top-level Admin section, so it stays in the
 * main navigation; provisioning and the billing modules moved to Admin →
 * Integrations, where every credential the panel holds is edited.
 */
export function SettingsTabs() {
  const pathname = usePathname();

  const tabs: { label: string; href: string; icon: string }[] = [
    { label: "Server", href: "/admin/settings", icon: "🖥️" },
    { label: "Update", href: "/admin/settings/update", icon: "⬆️" },
    { label: "SSL", href: "/admin/settings/ssl", icon: "🔒" },
    { label: "Cloudflare", href: "/admin/settings/cloudflare", icon: "☁️" },
    { label: "Turnstile", href: "/admin/settings/turnstile", icon: "🛡️" },
    { label: "Email", href: "/admin/settings/email", icon: "✉️" },
    { label: "Debug", href: "/admin/settings/debug", icon: "🐞" },
    { label: "Backups", href: "/admin/settings/backups", icon: "🗄️" },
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
            className={`relative inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-semibold transition-colors ${
              active
                ? "bg-panel text-foreground after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-ember"
                : "text-muted hover:bg-panel/60 hover:text-foreground"
            }`}
          >
            <span aria-hidden className="text-sm leading-none">{t.icon}</span>
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
