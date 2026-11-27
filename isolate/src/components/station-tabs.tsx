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

  const tabs: { label: string; href: string; owner?: boolean }[] = [
    { label: "Overview", href: base },
    { label: "Studio", href: `${base}/studio` },
    { label: "Health", href: `${base}/health` },
    { label: "Media", href: `${base}/media` },
    { label: "Playlists", href: `${base}/playlists` },
    { label: "Schedule", href: `${base}/schedule` },
    { label: "Rotation", href: `${base}/rotation` },
    { label: "Fans", href: `${base}/fans` },
    { label: "Analytics", href: `${base}/analytics` },
    ...(kind === "video" ? [{ label: "Video", href: `${base}/video` }] : []),
    { label: "Crew", href: `${base}/crew`, owner: true },
    { label: "Integrations", href: `${base}/integrations`, owner: true },
    // Mobile push: this station's own devices, sends and history — the account's
    // console pinned to the radio an operator is already looking at.
    { label: "Push", href: `${base}/push`, owner: true },
    { label: "Landing page", href: `${base}/branding`, owner: true },
    { label: "Website", href: `${base}/website`, owner: true },
    { label: "Downloads", href: `${base}/downloads`, owner: true },
    { label: "Settings", href: `${base}/settings`, owner: true },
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
