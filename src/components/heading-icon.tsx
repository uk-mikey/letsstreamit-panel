/**
 * Decorative emoji that leads a section or card heading.
 *
 * The heading keeps its own text, so assistive technology reads the section
 * name without the emoji; the icon is the same pixel-ish treatment used by the
 * panel's navigation and stat tiles. Headings that use it are flex containers
 * with a small gap. The icon pins to the first line (with a quarter-em nudge
 * that centres it on that line's text) so a heading that wraps never leaves it
 * floating beside a lower line.
 */
export function HeadingIcon({
  icon,
  className = "text-base",
}: {
  icon: string;
  /** Text size for headings that are smaller or larger than the body copy. */
  className?: string;
}) {
  return (
    <span aria-hidden className={`${className} mt-[0.25em] self-start leading-none`}>
      {icon}
    </span>
  );
}
