import { APP_VERSION } from "./hosted-manifest";
import { checkForUpdates, type UpdateCheck } from "./version";

/**
 * The release feed this build checks on its own — embedded here so an install
 * needs no configuration at all, and deliberately never returned to the browser
 * or rendered anywhere: the panel reports *what* it found, not where it looked.
 *
 * Every panel already serves the same document at /hosted.manifest.json (see
 * ./hosted-manifest.ts); this is the project's own one that this build reads, so
 * a released build announces itself with no operator action. The FreeBuff-hosted
 * copy is read only when the first feed cannot answer: one host being down or
 * behind a provider incident should not silence the update notice everywhere.
 */
const UPDATE_FEED_URL = "https://onair.letsstreamit.com/api/version";
// The backup feed is the same `{version, notes, url}` document, published beside
// the installer and the source tarball on Google Drive; the FreeBuff host is a
// deleted deployment, so the mirror is the one that answers.
const UPDATE_FEED_FALLBACK_URL =
  "https://drive.usercontent.google.com/download?id=1Idb67ezFbWLSiQTWF-9tTvuELt8hJ-Pt&export=download&confirm=t";

/** How long a finished check is reused before another one is made. */
const CHECK_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * How long a request waits for a first-ever check before answering with what it
 * has. The check itself keeps running, so the next request (or the badge's own
 * retry) picks the answer up — a slow feed never holds a page render hostage.
 */
const FIRST_WAIT_MS = 3000;

/**
 * What the panel says about newer releases. Deliberately narrower than
 * `UpdateCheck` in ./version.ts: the feed's address, its source tarball and its
 * install/update commands stay on the server.
 */
export type AutoUpdateReport = {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  notes: string | null;
  publishedAt: string | null;
  checkedAt: string | null;
  error: string | null;
};

// The server keeps the whole check, the browser gets the narrow report: the
// update endpoint needs the release's own update line (./panel-update.ts) and
// the changelog feed needs the release history the document carries
// (./changelog.ts), and neither may reach a page.
type CacheEntry = { report: AutoUpdateReport; detail: UpdateCheck; at: number };

let cached: CacheEntry | null = null;
let inflight: Promise<void> | null = null;

/** Read through a function so the compiler does not freeze a stale null. */
function current(): AutoUpdateReport | null {
  return cached ? cached.report : null;
}

function currentDetail(): UpdateCheck | null {
  return cached ? cached.detail : null;
}

/** Nothing known yet — the version is still correct, so it is still reported. */
function unknownReport(): AutoUpdateReport {
  return {
    currentVersion: APP_VERSION,
    latestVersion: null,
    updateAvailable: false,
    notes: null,
    publishedAt: null,
    checkedAt: null,
    error: null,
  };
}

async function runCheck(): Promise<{ report: AutoUpdateReport; detail: UpdateCheck }> {
  let result = await checkForUpdates(UPDATE_FEED_URL);
  if (result.error) {
    // Only a failed read falls through: a feed that answers with a version is the
    // answer, even when it is the same as ours. When both fail the first one's
    // error is what gets reported, so the message names the source we prefer.
    const fallback = await checkForUpdates(UPDATE_FEED_FALLBACK_URL);
    if (!fallback.error) result = fallback;
  }
  return {
    report: {
      currentVersion: APP_VERSION,
      latestVersion: result.latestVersion,
      updateAvailable: result.updateAvailable,
      notes: result.notes,
      publishedAt: result.publishedAt,
      checkedAt: result.checkedAt,
      error: result.error,
    },
    detail: result,
  };
}

/** Start a check unless one is already running; never throws. */
function refresh(): Promise<void> {
  if (inflight) return inflight;
  inflight = runCheck()
    .then(({ report, detail }) => {
      cached = { report, detail, at: Date.now() };
    })
    .catch(() => {
      // A check that could not even be attempted keeps the last answer, so an
      // offline host shows the version rather than an invented "update".
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/**
 * The current report, refreshed at most once per TTL.
 *
 * A stale answer is served immediately while the refresh continues in the
 * background — only a first-ever check is waited for, and only briefly — so the
 * automatic check costs a page nothing after the first visit.
 */
export async function getAutoUpdateReport(): Promise<AutoUpdateReport> {
  if (cached && Date.now() - cached.at < CHECK_TTL_MS) return cached.report;

  const pending = refresh();
  const stale = current();
  if (stale) return stale;

  await Promise.race([
    pending,
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, FIRST_WAIT_MS);
      // Do not keep a serverless invocation alive just for this timer.
      (timer as { unref?: () => void }).unref?.();
    }),
  ]);
  return current() ?? unknownReport();
}

/**
 * The same check with its server-side facts intact: the release's own update
 * line and any changelog history its manifest carries. `null` when no check has
 * ever finished — a caller uses the running version rather than inventing one.
 */
export async function getAutoUpdateDetail(): Promise<UpdateCheck | null> {
  if (cached) {
    if (Date.now() - cached.at >= CHECK_TTL_MS) void refresh();
    return cached.detail;
  }
  const pending = refresh();
  await Promise.race([
    pending,
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, FIRST_WAIT_MS);
      // Do not keep a serverless invocation alive just for this timer.
      (timer as { unref?: () => void }).unref?.();
    }),
  ]);
  return currentDetail();
}

/**
 * Check again now, ignoring the reuse window — the "Check again" button and the
 * start of an update both want the current answer, not a six-hour-old one.
 */
export async function refreshAutoUpdate(): Promise<void> {
  await refresh();
}
