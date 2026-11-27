import type { SocialLink, SocialPlatform } from "@/lib/social";

/**
 * Inline brand glyphs on a 24×24 grid with a shared 1.8 stroke, so the row
 * reads as one coherent icon set instead of five mismatched logos. No icon
 * package and no third-party request — the icons ship with the app.
 */
export function SocialIcon({ platform, className }: { platform: SocialPlatform; className?: string }) {
  const common = {
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    className,
    "aria-hidden": true,
  };

  switch (platform) {
    case "x":
      return (
        <svg {...common}>
          <path d="M4 4 20 20" />
          <path d="M20 4 4 20" />
        </svg>
      );
    case "youtube":
      return (
        <svg {...common}>
          <rect x="2.5" y="5.5" width="19" height="13" rx="4" />
          <path d="M10.2 9.4 15 12l-4.8 2.6z" fill="currentColor" stroke="none" />
        </svg>
      );
    case "instagram":
      return (
        <svg {...common}>
          <rect x="3" y="3" width="18" height="18" rx="5.4" />
          <circle cx="12" cy="12" r="4.1" />
          <path d="M17.2 6.8h.01" strokeWidth={2.4} />
        </svg>
      );
    case "facebook":
      return (
        <svg {...common}>
          <path d="M16 8.2h-2.1a1.9 1.9 0 0 0-1.9 1.9v1.6H15.4v3H12V21H9v-6.3H6.6v-3H9V10a4.6 4.6 0 0 1 4.6-4.6H16z" />
        </svg>
      );
    case "website":
    default:
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M3.2 12h17.6" />
          <path d="M12 3c2.4 2.6 3.7 5.7 3.7 9s-1.3 6.4-3.7 9c-2.4-2.6-3.7-5.7-3.7-9S9.6 5.6 12 3z" />
        </svg>
      );
  }
}

/** A row of the station's configured social links. */
export function SocialLinks({ links, className }: { links: SocialLink[]; className?: string }) {
  if (links.length === 0) return null;
  return (
    <nav aria-label="Social links" className={className}>
      <ul className="flex flex-wrap items-center justify-center gap-2">
        {links.map((link) => (
          <li key={link.platform}>
            <a
              href={link.href}
              target="_blank"
              rel="noopener noreferrer nofollow"
              title={`${link.label} — ${link.href}`}
              aria-label={link.label}
              className="flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-black/40 text-white/70 transition hover:scale-105 hover:border-white/40 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              <SocialIcon platform={link.platform} className="h-[18px] w-[18px]" />
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
