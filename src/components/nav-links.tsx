"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * Header tab that highlights itself when its section is the current page.
 * - `exact`: only match the path itself (e.g. /admin → Overview).
 * - `exclude`: sub-paths of href that belong to a different tab
 *   (e.g. Stations covers /dashboard + /dashboard/stations/* but not
 *   /dashboard/settings). Props stay serializable so server layouts can
 *   render this client component.
 */
export function NavItem({
  href,
  exact = false,
  exclude = [],
  children,
}: {
  href: string;
  exact?: boolean;
  exclude?: string[];
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const inSection =
    (pathname === href || pathname.startsWith(href + "/")) &&
    !exclude.some((p) => pathname === p || pathname.startsWith(p + "/"));
  const active = exact ? pathname === href : inSection;

  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={
        active
          ? "relative py-2 font-semibold text-foreground transition-colors after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-ember"
          : "relative py-2 text-muted transition-colors hover:text-foreground"
      }
    >
      {children}
    </Link>
  );
}
