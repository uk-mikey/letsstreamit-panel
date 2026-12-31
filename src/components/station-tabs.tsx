"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * Tab bar for a station's own routes — every feature lives on its own page
 * (/dashboard/stations/<id>/media, /playlists, …) instead of one long page.
 * The Overview tab must match exactly: its href is a prefix of the others.
 */
export function StationTabs({
  id,
  kind,
  canManage,
}: {
  id: string;
  kind: string;
  /** Owner/admin only: crew members get the operational tabs alone. */
  canManage: boolean;
}) {
  const pathname = usePathname();
  const base = `/dashboard/stations/${id}`;

  const tabs: { label: string; href: string; owner?: boolean; icon: string }[] = [
    { label: "Overview", href: base, icon: "🏠" },
    { label: "Studio", href: `${base}/studio`, icon: "🎙️" },
    { label: "Health", href: `${base}/health`, icon: "🩺" },
    { label: "Media", href: `${base}/media`, icon: "🎵" },
    { label: "Playlists", href: `${base}/playlists`, icon: "📝" },
    { label: "Schedule", href: `${base}/schedule`, icon: "🗓️" },
    { label: "Rotation", href: `${base}/rotation`, icon: "🔁" },
    { label: "Automations", href: `${base}/automations`, owner: true, icon: "⏰" },
    { label: "Fans", href: `${base}/fans`, icon: "❤️" },
    { label: "Analytics", href: `${base}/analytics`, icon: "📈" },
    ...(kind === "video" ? [{ label: "Video", href: `${base}/video`, icon: "🎥" }] : []),
    { label: "Crew", href: `${base}/crew`, owner: true, icon: "👥" },
    { label: "Integrations", href: `${base}/integrations`, owner: true, icon: "🔌" },
    // Mobile push: this station's own devices, sends and history — the account's
    // console pinned to the radio an operator is already looking at.
    { label: "Push", href: `${base}/push`, owner: true, icon: "🔔" },
    { label: "Landing page", href: `${base}/branding`, owner: true, icon: "🎨" },
    { label: "Website", href: `${base}/website`, owner: true, icon: "🌐" },
    { label: "Downloads", href: `${base}/downloads`, owner: true, icon: "⬇️" },
    { label: "Settings", href: `${base}/settings`, owner: true, icon: "⚙️" },
  ].filter((t) => canManage || !t.owner);

  return (
    <nav
      aria-label="Station sections"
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
