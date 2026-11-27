/**
 * Bookmark chips for each section of Admin → System overview — a small icon
 * plus a label and an in-page anchor. Kept pixel-ish (font-inset emoji) so the
 * emoji reads as an icon inside the admin dark surface rather than a chat-emoji.
 *
 * A plain server component: an anchor needs no interactivity, so this ships no
 * JavaScript. The `scroll-mt-*` on each section is what keeps the sticky admin
 * header from covering the heading the chip jumps to.
 */
export function SectionBookmark({
  icon,
  label,
  href,
}: {
  icon: React.ReactNode;
  label: string;
  href: string;
}): React.ReactNode {
  return (
    <a
      href={href}
      className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-panel px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted transition-colors hover:bg-raised hover:text-foreground"
    >
      <span aria-hidden className="text-base leading-none -mt-0.5">{icon}</span>
      {label}
    </a>
  );
}

export function SectionIcon({ name }: { name: string }) {
  const cls =
    "inline-flex items-center justify-center rounded-lg border border-edge bg-raised p-2 text-lg";
  switch (name) {
    case "health":
      return <span aria-hidden className={cls}>🖥️</span>;
    case "hype":
      return <span aria-hidden className={cls}>🔥</span>;
    default:
      return <span aria-hidden className={cls}>📡</span>;
  }
}

