/**
 * DJ-website vocabulary and validation, shared by the server storage layer
 * (src/lib/site.ts) and the client editor (src/components/website-editor.tsx).
 *
 * Like src/lib/webhook-shared.ts, this module must stay free of any import that
 * reaches the database — a client component pulling in `pg` breaks the browser
 * bundle for the whole panel.
 *
 * The public landing page is *derived* from the station row; this is the
 * authored half (a headline, a bio, links and custom pages) served at
 * /s/<slug>/site. Everything here treats input as untrusted:
 *   * a link must parse as http(s) — `javascript:`/`data:` on a public page is
 *     an XSS vector, so the scheme is checked rather than the string;
 *   * page slugs must be URL-safe and must not shadow a sibling route;
 *   * text is capped, so a paste-bomb cannot bloat the DB or the page.
 *
 * The slug rule is implemented here rather than reused from src/lib/slug.ts:
 * that module queries the database, so importing it would drag `pg` (and
 * `node:dns`) into the browser bundle of the editor and break the whole panel.
 */

// Field caps. Kept here (not in the editor component) so the API, the harness
// and the form all enforce the same numbers.
export const MAX_HEADLINE = 80;
export const MAX_INTRO = 240;
export const MAX_ABOUT = 8000;
export const MAX_GENRE = 30;
export const MAX_GENRES = 10;
export const MAX_LABEL = 40;
export const MAX_URL = 300;
export const MAX_LINKS = 12;
export const MAX_EMAIL = 160;
export const MAX_BOOKING_NOTE = 600;
export const MAX_PAGES = 8;
export const MAX_PAGE_TITLE = 80;
export const MAX_PAGE_BODY = 20000;

// How much of the station's own data the automatic sections show. Fixed rather
// than configurable: the DJ website is a preview, and the station's schedule and
// episode pages are the full lists.
export const SCHEDULE_PREVIEW = 6;
export const EPISODE_PREVIEW = 4;

// Listener mix uploads (src/lib/downloads.ts). The size cap is enforced by the
// upload route; the text caps are shared with the form so the browser and the
// server agree on what fits.
export const MAX_DOWNLOAD_TITLE = 120;
export const MAX_DOWNLOAD_DESC = 500;
export const MAX_DOWNLOAD_BYTES = 128 * 1024 * 1024;
/** One account may hold this many uploads per station, before the owner looks. */
export const MAX_DOWNLOADS_PER_USER = 3;
/** The whole section is capped too — it is a public upload endpoint. */
export const MAX_DOWNLOADS_PER_STATION = 60;
/** How many are listed on the DJ website (the dashboard shows them all). */
export const DOWNLOAD_PREVIEW = 6;

/**
 * Slugs a custom page may not take. They shadow nothing today — custom pages
 * live under /s/<slug>/site/<page> — but reserving them keeps the site's own
 * future routes (and the editor's own actions) from becoming unreachable, and
 * stops a page from being called "admin" on a public site.
 */
export const RESERVED_PAGE_SLUGS = new Set([
  "index",
  "home",
  "site",
  "new",
  "edit",
  "delete",
  "admin",
  "api",
  "assets",
]);

export type SiteLink = { label: string; url: string };

export type SiteContent = {
  enabled: boolean;
  headline: string;
  intro: string;
  about: string;
  /** Comma-separated styles, as stored and edited. */
  genres: string;
  contactEmail: string;
  bookingNote: string;
  /**
   * Automatic sections: the station's upcoming shows and its latest episodes,
   * pulled from the panel's own data rather than typed in. On by default, so a
   * site gains them the moment the owner publishes it; each renders only when
   * there is actually something to show.
   */
  showSchedule: boolean;
  showEpisodes: boolean;
  /** The listener mix downloads. */
  showDownloads: boolean;
  links: SiteLink[];
  /** ISO timestamp of the last save, or null when the site was never saved. */
  updatedAt: string | null;
};

export type SitePage = {
  id: string;
  slug: string;
  title: string;
  body: string;
  position: number;
};

/** What the editor posts for a page: the id and position are the server's. */
export type SitePageDraft = { slug: string; title: string; body: string };

export type SiteDoc = { site: SiteContent; pages: SitePage[] };

// ------------------------------------------------------------------ text

/** Trim, normalise line endings and cap. Non-strings become "". */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n?/g, "\n").trim().slice(0, max);
}

/**
 * An http(s) URL, or null. A bare host ("mixcloud.com/you") is read as https,
 * and credentials are stripped — a link on a public page should not be able to
 * carry a password. Anything else (javascript:, data:, mailto:) is rejected.
 */
export function normalizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (!value) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) value = `https://${value}`;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  // A bare word ("myspace") parses as a host with no dot and is not a website.
  if (!url.hostname.includes(".") && url.hostname !== "localhost") return null;
  url.username = "";
  url.password = "";
  return url.toString();
}

/** The display form of a URL: its host, without the www. */
export function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function validEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// ----------------------------------------------------------------- links

/**
 * The hero's link rows: valid http(s) only, deduplicated by URL, capped. A row
 * with no label falls back to its hostname, so a pasted URL is still readable.
 */
export function parseLinks(input: unknown, max = MAX_LINKS): SiteLink[] {
  if (!Array.isArray(input)) return [];
  const out: SiteLink[] = [];
  const seen = new Set<string>();
  for (const row of input) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const url = normalizeHttpUrl(cleanText(rec.url, MAX_URL));
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({ label: cleanText(rec.label, MAX_LABEL) || hostnameOf(url), url });
    if (out.length >= max) break;
  }
  return out;
}

/** The stored `links` column back to rows. A malformed column renders as none. */
export function parseLinksJson(raw: string | null | undefined): SiteLink[] {
  if (!raw) return [];
  try {
    return parseLinks(JSON.parse(raw));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- genres

/** Comma-separated styles → chips: trimmed, case-insensitively deduped, capped. */
export function parseGenres(csv: unknown): string[] {
  const text = Array.isArray(csv) ? csv.join(",") : typeof csv === "string" ? csv : "";
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of text.split(",")) {
    const genre = part.trim().slice(0, MAX_GENRE);
    if (!genre) continue;
    const key = genre.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(genre);
    if (out.length >= MAX_GENRES) break;
  }
  return out;
}

export function genresToCsv(list: string[]): string {
  return list.join(", ");
}

// ------------------------------------------------------ about / page text

/**
 * Blank-line separated paragraphs — the whole markup a page body has (no HTML
 * is ever rendered from user copy).
 */
export function paragraphs(body: string): string[] {
  return body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** Rough reading time for the page footer; 0 when there is nothing to read. */
export function readingMinutes(body: string): number {
  const words = body.trim().split(/\s+/).filter(Boolean).length;
  return words === 0 ? 0 : Math.max(1, Math.round(words / 200));
}

// --------------------------------------------------------------- pages

/** A URL-safe slug for a page title; "" when the title has no usable characters. */
export function pageSlug(title: string): string {
  return title.trim() ? slugBase(title) : "";
}

/**
 * Valid as a custom page slug? URL-safe and not reserved. The shape matches
 * the station slugs in src/lib/slug.ts (lower-case, dashes, ≤48 chars) so a
 * page URL cannot look like a station URL that the parser would reject.
 */
export function validPageSlug(slug: string): boolean {
  if (RESERVED_PAGE_SLUGS.has(slug)) return false;
  return /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/.test(slug);
}

function slugBase(input: string): string {
  const s = fold(input)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  // 40 leaves room for a duplicate suffix inside the 48-char limit.
  return s.slice(0, 40).replace(/-+$/g, "");
}

/** Strip accents so "Über" and "Uber" are the same slug. */
function fold(input: string): string {
  return input.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
}

/**
 * Editor pages → storable drafts: the slug comes from the typed value or the
 * title, reserved and duplicate slugs are resolved (never silently dropped —
 * two pages titled "Mixes" become `mixes` and `mixes-2`), and the authored
 * order is the array order.
 */
export function sanitizePages(input: unknown, max = MAX_PAGES): SitePageDraft[] {
  if (!Array.isArray(input)) return [];
  const out: SitePageDraft[] = [];
  const used = new Set<string>();
  for (const row of input) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const title = cleanText(rec.title, MAX_PAGE_TITLE);
    if (!title) continue;
    const base = slugBase(cleanText(rec.slug, 48)) || pageSlug(title);
    if (!base) continue;
    // Reserve-shadow first, then de-duplicate the *result*: two pages titled
    // "Admin" must not collide on the adjusted slug either.
    let slug = RESERVED_PAGE_SLUGS.has(base) ? `page-${base}` : base;
    if (used.has(slug)) {
      let n = 2;
      while (used.has(`${slug}-${n}`)) n++;
      slug = `${slug}-${n}`;
    }
    used.add(slug);
    out.push({ slug, title, body: cleanText(rec.body, MAX_PAGE_BODY) });
    if (out.length >= max) break;
  }
  return out;
}

// ------------------------------------------------------------ documents

/** A station with no site yet: every field blank and unpublished. */
export function emptySite(): SiteContent {
  return {
    enabled: false,
    headline: "",
    intro: "",
    about: "",
    genres: "",
    contactEmail: "",
    bookingNote: "",
    showSchedule: true,
    showEpisodes: true,
    showDownloads: true,
    links: [],
    updatedAt: null,
  };
}

/**
 * A checkbox that is on unless it was explicitly turned off — so an automatic
 * section appears on sites saved before the switch existed, and a payload that
 * simply omits the field does not silently hide it.
 */
function flag(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "boolean") return value;
  if (value === 0) return false;
  if (value === 1) return true;
  if (value === "false" || value === "off" || value === "0") return false;
  if (value === "true" || value === "on" || value === "1") return true;
  return fallback;
}

/**
 * The episodes a listener can actually play: a recording whose broadcast is
 * still in progress has no finished file yet, so it is not an episode.
 */
export function playableEpisodes<T extends { status: string }>(rows: T[], limit: number): T[] {
  return rows.filter((r) => r.status !== "recording").slice(0, Math.max(0, limit));
}

/**
 * The download name a listener sees for an uploaded mix: the title, with the
 * extension of the uploaded file kept so their player knows what it is.
 * Anything filesystem- or header-hostile is stripped — a Content-Disposition
 * name is user input, so it must not be able to add a header of its own.
 */
export function downloadFileName(title: string, originalName: string): string {
  const ext = (originalName.match(/\.[A-Za-z0-9]{1,5}$/) || [""])[0].toLowerCase();
  const base =
    title
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^A-Za-z0-9 ._-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80)
      .replace(/^[.-]+/, "") || "mix";
  return `${base}${ext}`;
}

/** "3:07" / "1:02:30" for an episode length; "" when there is no duration. */
export function fmtDuration(secs: number | null | undefined): string {
  if (typeof secs !== "number" || !Number.isFinite(secs) || secs <= 0) return "";
  const total = Math.floor(secs);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

/** Untrusted editor input → a storable site (no `updatedAt`; the DB sets it). */
export function sanitizeSite(input: unknown): Omit<SiteContent, "updatedAt"> {
  const rec = (input ?? {}) as Record<string, unknown>;
  const email = cleanText(rec.contactEmail, MAX_EMAIL).toLowerCase();
  return {
    enabled: rec.enabled === true || rec.enabled === "true" || rec.enabled === "on",
    headline: cleanText(rec.headline, MAX_HEADLINE),
    intro: cleanText(rec.intro, MAX_INTRO),
    about: cleanText(rec.about, MAX_ABOUT),
    genres: genresToCsv(parseGenres(rec.genres)),
    contactEmail: validEmail(email) ? email : "",
    bookingNote: cleanText(rec.bookingNote, MAX_BOOKING_NOTE),
    showSchedule: flag(rec.showSchedule, true),
    showEpisodes: flag(rec.showEpisodes, true),
    showDownloads: flag(rec.showDownloads, true),
    links: parseLinks(rec.links),
  };
}

/** True when a published site would show nothing but the station's own name. */
export function siteIsEmpty(site: SiteContent, pages: SitePage[]): boolean {
  return (
    !site.headline &&
    !site.intro &&
    !site.about &&
    !site.contactEmail &&
    !site.bookingNote &&
    site.links.length === 0 &&
    pages.length === 0
  );
}

export type SiteNavItem = { label: string; href: string; active: boolean };

/**
 * The site's own navigation: Home plus every custom page, in authored order.
 * `root` is the site's path, so the nav is identical on the home and page views.
 */
export function siteNav(
  root: string,
  pages: { slug: string; title: string }[],
  activeSlug: string | null = null
): SiteNavItem[] {
  return [
    { label: "Home", href: root, active: activeSlug === null },
    ...pages.map((p) => ({
      label: p.title,
      href: `${root}/${p.slug}`,
      active: p.slug === activeSlug,
    })),
  ];
}

/** The public path of a station's DJ website (and of one of its pages). */
export function sitePath(st: { slug: string | null; id: string }, page?: string | null): string {
  const root = `/s/${st.slug || st.id}/site`;
  return page ? `${root}/${page}` : root;
}

/** The publish switch — the only thing the public route gates on. */
export function sitePublished(site: { enabled: boolean }): boolean {
  return site.enabled;
}

export function findSitePage(doc: SiteDoc, slug: string): SitePage | null {
  return doc.pages.find((p) => p.slug === slug) ?? null;
}
