"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";

export type MobileMenuItem = {
  href: string;
  label: string;
  /** Only highlight when the path matches exactly (e.g. /admin → Overview). */
  exact?: boolean;
  /** Sub-paths of href that belong to a different item. */
  exclude?: string[];
  /** Emoji shown beside the label. */
  icon?: string;
};

type Props = {
  items: MobileMenuItem[];
  /** Extra content under the links — e.g. the sign-out button or CTAs. */
  footer?: ReactNode;
  /** Trigger is hidden from this breakpoint up: "sm", "md" (default), "lg" or "xl". */
  below?: "sm" | "md" | "lg" | "xl";
  ariaLabel?: string;
};

/**
 * Hamburger dropdown for headers whose inline nav is hidden on small screens.
 * Closes on link click, route change, outside click and Escape.
 *
 * The responsive `hidden` class lives on a plain wrapper div: Tailwind's
 * `hidden` is a layered utility while `.btn`/`.badge` in globals.css are
 * unlayered, so `hidden` never sits on the same element as those classes.
 */
export function MobileMenu({
  items,
  footer,
  below = "md",
  ariaLabel = "Menu",
}: Props) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const hidden =
    below === "xl"
      ? "xl:hidden"
      : below === "lg"
        ? "lg:hidden"
        : below === "sm"
          ? "sm:hidden"
          : "md:hidden";

  // Close whenever the route changes — render-phase adjustment (React's
  // recommended pattern instead of a setState-in-effect).
  const [prevPath, setPrevPath] = useState(pathname);
  if (prevPath !== pathname) {
    setPrevPath(pathname);
    setOpen(false);
  }

  // Close on Escape or a click outside the button/panel.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (buttonRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className={hidden}>
      <button
        ref={buttonRef}
        type="button"
        aria-label={open ? `Close ${ariaLabel}` : `Open ${ariaLabel}`}
        aria-expanded={open}
        aria-haspopup="menu"
        className="btn btn-ghost !h-9 !w-9 !rounded-lg !p-0"
        onClick={() => setOpen((v) => !v)}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden
        >
          {open ? (
            <>
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </>
          ) : (
            <>
              <path d="M4 6h16" />
              <path d="M4 12h16" />
              <path d="M4 18h16" />
            </>
          )}
        </svg>
      </button>

      {open ? (
        <div
          ref={panelRef}
          className="absolute inset-x-0 top-full z-50 border-b border-edge bg-background/95 shadow-2xl backdrop-blur"
        >
          <nav className="flex flex-col gap-1 px-3 py-3">
            {items.map((it) => {
              const inSection =
                (pathname === it.href || pathname.startsWith(it.href + "/")) &&
                !(it.exclude ?? []).some(
                  (p) => pathname === p || pathname.startsWith(p + "/")
                );
              const active = it.exact ? pathname === it.href : inSection;
              return (
                <Link
                  key={it.href + it.label}
                  href={it.href}
                  aria-current={active ? "page" : undefined}
                  className={`flex items-center gap-2 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                    active
                      ? "bg-ember/15 text-ember"
                      : "text-foreground hover:bg-raised hover:text-ember"
                  }`}
                  onClick={() => setOpen(false)}
                >
                  {it.icon ? (
                    <span aria-hidden className="text-base leading-none">
                      {it.icon}
                    </span>
                  ) : null}
                  {it.label}
                </Link>
              );
            })}
          </nav>
          {footer ? (
            <div className="flex flex-wrap items-center gap-2 border-t border-edge px-3 py-3">
              {footer}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
