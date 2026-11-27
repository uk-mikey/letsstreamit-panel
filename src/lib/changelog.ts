/**
 * The release history this panel publishes, and the feed letsstreamit.com's
 * changelog page reads.
 *
 * The changelog is a page on a different site (a different codebase), but the
 * panel is the thing that knows releases: which one it is running, and what the
 * release document said about the ones it has seen. So rather than keeping a
 * second hand-written list somewhere else, the site reads a feed served here
 * (`/api/changelog`), and a new release appears on it without anyone editing
 * the site.
 *
 * Entries come from three places and are merged newest-first:
 *
 *  - the history a release document carries (`extra.changelog`, a list of
 *    `{version, notes, publishedAt, url}`) — authoritative, because the release
 *    itself wrote it, and the only source that knows releases this panel never
 *    ran;
 *  - the release the feed currently announces, so a panel that has not updated
 *    yet still publishes what the newer version says it changed;
 *  - the running build, always: a feed that cannot be read still describes the
 *    release this server is, instead of returning an empty page.
 *
 * Pure (no network, no clock): the caller passes what the check found, which is
 * what scripts/verify-update.ts asserts.
 */
import { APP_NAME, APP_VERSION, defaultReleaseNote, normalizeHttpUrl } from "./hosted-manifest";
import { compareVersions } from "./version";

export type ChangelogEntry = {
  version: string;
  /** ISO date of the release, when the release knew one. */
  publishedAt: string | null;
  notes: string;
  /** The release's own page, when it has one. */
  url: string | null;
};

export type ChangelogFeed = {
  name: string;
  currentVersion: string;
  /** The newest release date in the feed, or null when no entry carries one. */
  updatedAt: string | null;
  count: number;
  entries: ChangelogEntry[];
};

/** The release check's facts, as ./auto-update.ts reports them. */
export type ChangelogRelease = {
  version: string | null;
  notes: string | null;
  publishedAt: string | null;
  url: string | null;
};

export type ChangelogInput = {
  currentVersion?: string;
  /** The release the feed announces (newest, whether or not it is installed). */
  latest?: ChangelogRelease | null;
  /** `extra.changelog` from that release's document, as received. */
  history?: unknown;
};

/** How far back the feed goes — a release list, not an archive of everything. */
export const CHANGELOG_LIMIT = 100;

function isoDate(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/**
 * One entry, or nothing. A release document is written by hand as often as by
 * a script, so a half-formed entry is dropped rather than published with a
 * blank version or an `undefined` in it.
 */
function normalizeEntry(raw: unknown): ChangelogEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const doc = raw as Record<string, unknown>;
  const version = typeof doc.version === "string" ? doc.version.trim() : "";
  if (!/^[0-9A-Za-z.+-]{1,40}$/.test(version)) return null;
  const notes = [doc.notes, doc.summary, doc.body].find((value) => typeof value === "string" && value.trim());
  return {
    version,
    publishedAt: isoDate(doc.publishedAt ?? doc.date),
    notes: typeof notes === "string" ? notes.trim() : "",
    url: normalizeHttpUrl(doc.url) || null,
  };
}

/** The history a document carries — a list, or the single entry some write. */
function historyEntries(history: unknown): ChangelogEntry[] {
  const list = Array.isArray(history) ? history : history ? [history] : [];
  return list.map(normalizeEntry).filter((entry): entry is ChangelogEntry => entry !== null);
}

/**
 * The merged, de-duplicated, newest-first entry list.
 *
 * One entry per version: the history wins when it has one (it was written by
 * the release), then the feed's announcement, then the fallback for the running
 * build. The running version's entry always has notes, so the feed never shows
 * a release with an empty description.
 */
export function changelogEntries(input: ChangelogInput = {}): ChangelogEntry[] {
  const currentVersion = (input.currentVersion ?? APP_VERSION).trim() || APP_VERSION;
  const candidates: ChangelogEntry[] = [];

  const announced = normalizeEntry(
    input.latest
      ? {
          version: input.latest.version,
          notes: input.latest.notes,
          publishedAt: input.latest.publishedAt,
          url: input.latest.url,
        }
      : null
  );
  candidates.push(...historyEntries(input.history));
  if (announced) candidates.push(announced);
  candidates.push({
    version: currentVersion,
    publishedAt: null,
    notes: defaultReleaseNote(currentVersion),
    url: null,
  });

  const byVersion = new Map<string, ChangelogEntry>();
  for (const entry of candidates) {
    const seen = byVersion.get(entry.version);
    if (!seen) {
      byVersion.set(entry.version, entry);
      continue;
    }
    // A later source fills in what an earlier one left blank; it never
    // overwrites a note that was written.
    byVersion.set(entry.version, {
      ...seen,
      publishedAt: seen.publishedAt ?? entry.publishedAt,
      notes: seen.notes || entry.notes,
      url: seen.url ?? entry.url,
    });
  }

  const entries = [...byVersion.values()].sort((a, b) => compareVersions(b.version, a.version));
  if (!entries.some((entry) => entry.version === currentVersion)) {
    entries.unshift({
      version: currentVersion,
      publishedAt: null,
      notes: defaultReleaseNote(currentVersion),
      url: null,
    });
  }
  return entries.slice(0, CHANGELOG_LIMIT);
}

/** The document `/api/changelog` serves, and the site's changelog page reads. */
export function buildChangelogFeed(input: ChangelogInput = {}): ChangelogFeed {
  const currentVersion = (input.currentVersion ?? APP_VERSION).trim() || APP_VERSION;
  const entries = changelogEntries({ ...input, currentVersion });
  return {
    name: APP_NAME,
    currentVersion,
    updatedAt: entries.find((entry) => entry.publishedAt)?.publishedAt ?? null,
    count: entries.length,
    entries,
  };
}
