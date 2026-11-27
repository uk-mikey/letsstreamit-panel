import { APP_VERSION } from "@/lib/version";

/**
 * Where this panel's hosting is bought. The affiliate id is the whole point of
 * the link — a bare vpsforlife.com would land visitors on the vendor's front
 * page and credit nobody — so it travels with the URL as one constant rather
 * than being typed out at the anchor.
 */
export const HOSTING_URL = "https://vpsforlife.com/client/aff.php?aff=3";

/** Shared by both credits, so the two links cannot drift apart visually. */
const LINK_CLASS =
  "rounded-sm underline decoration-edge-strong underline-offset-4 transition-colors hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ember";

export function FooterCredit() {
  return (
    <span className="inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs text-muted">
      <span>Release v{APP_VERSION}</span>
      <span aria-hidden="true">·</span>
      <a href="https://letsstreamit.com" className={LINK_CLASS}>
        Powered by LetsStreamIt
      </a>
      <span aria-hidden="true">·</span>
      <a href={HOSTING_URL} className={LINK_CLASS}>
        Hosting powered by VPS For Life
      </a>
    </span>
  );
}
