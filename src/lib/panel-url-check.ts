/**
 * Loads the panel's public URL from this server and reports what answered.
 *
 * The problem this exists for: after a certificate is issued, the domain can
 * still be answered by the distribution's stock nginx site — its "Welcome to
 * nginx!" page — while the panel itself runs on another port. An operator
 * logged in through the panel's own port has no easy way to see that the
 * public address is still showing a different server. This module asks the
 * public URL the way a visitor would and says whether it reached the panel,
 * nginx's welcome page, something else, or nothing at all.
 *
 * Server-only, admin-only caller (src/app/api/admin/panel-check/route.ts). The
 * fetch has a short timeout and reads only a bounded preview of the response so
 * a slow or huge page cannot hold the Admin request open.
 */
import { certMeta } from "./nginx";
import { getSettings } from "./settings";

/** How long the public URL has to answer before the check gives up. */
export const PANEL_CHECK_TIMEOUT_MS = 8000;

/** How much of the response body is read to recognise the page. */
const PREVIEW_LIMIT = 256 * 1024;

export type PanelUrlSource =
  | "APP_URL"
  | "panel address"
  | "domain name"
  | "certificate"
  | "this Admin page"
  | "local host";

export type PanelUrlState =
  | "panel"
  | "nginx-welcome"
  | "other"
  | "http-error"
  | "unreachable"
  | "no-url";

export type PanelUrlCheckResult = {
  state: PanelUrlState;
  /** The URL the check started at, or null when no URL could be found. */
  url: string | null;
  /** Where redirects ended up, or null when nothing answered. */
  finalUrl: string | null;
  source: PanelUrlSource | null;
  status: number | null;
  detail: string;
  checkedAt: string;
};

/**
 * True only for the stock nginx welcome page. A panel page can mention nginx
 * (the landing page lists the NGINX RTMP ingest), so this must not match on
 * the word alone.
 */
export function isNginxWelcomePage(html: string): boolean {
  return (
    /welcome to nginx/i.test(html) ||
    /nginx web server is successfully installed and working/i.test(html)
  );
}

/** True when the HTML looks like this Next.js panel rather than a default page. */
export function looksLikePanelPage(html: string): boolean {
  return /LetsStreamIt/i.test(html) || /\/_next\/static\//i.test(html);
}

/** An http(s) base URL without credentials, query or fragment, or null. */
function normalizePublicUrl(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    const pathname = url.pathname.replace(/\/+$/, "");
    return `${url.origin}${pathname}`;
  } catch {
    return null;
  }
}

type RequestInfo = {
  origin: string | null;
  hostname: string;
  scheme: "http" | "https" | null;
  isLocal: boolean;
};

function firstHeader(headers: Headers, name: string): string {
  return (headers.get(name) || "").split(",")[0].trim();
}

/** The public origin as this Admin request saw it (honouring proxy headers). */
function requestInfo(request?: Request): RequestInfo {
  if (!request) return { origin: null, hostname: "", scheme: null, isLocal: false };
  const headers = request.headers;
  const host = firstHeader(headers, "x-forwarded-host") || firstHeader(headers, "host");
  const forwardedProto = firstHeader(headers, "x-forwarded-proto").toLowerCase();
  let scheme: "http" | "https" | null =
    forwardedProto === "http" || forwardedProto === "https" ? forwardedProto : null;
  if (!scheme) {
    const forwarded = /(?:^|[;,\s])proto=(https?)/i.exec(headers.get("forwarded") || "");
    if (forwarded) scheme = forwarded[1].toLowerCase() as "http" | "https";
  }
  if (!scheme) {
    try {
      const fromUrl = new URL(request.url).protocol.replace(":", "").toLowerCase();
      if (fromUrl === "http" || fromUrl === "https") scheme = fromUrl;
    } catch {
      /* no usable request URL */
    }
  }
  let hostname = "";
  try {
    hostname = host ? new URL(`${scheme ?? "http"}://${host}`).hostname.toLowerCase() : "";
  } catch {
    hostname = "";
  }
  const isLocal =
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]";
  const origin = host ? normalizePublicUrl(`${scheme ?? "http"}://${host}`) : null;
  return { origin, hostname, scheme, isLocal };
}

/** Scheme to try first for a bare domain. */
function preferredScheme(domainText: string, info: RequestInfo): "http" | "https" {
  if (/^http:\/\//i.test(domainText)) return "http";
  if (/^https:\/\//i.test(domainText)) return "https";
  const hostname = domainText
    .replace(/^[a-z]+:\/\//i, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "")
    .toLowerCase();
  if (hostname && hostname === info.hostname && info.scheme) return info.scheme;
  return "https";
}

/** A bare domain gets https first, then http if the first attempt could not connect. */
function domainCandidates(text: string, first: "http" | "https"): string[] {
  if (/^https?:\/\//i.test(text)) {
    const url = normalizePublicUrl(text);
    return url ? [url] : [];
  }
  const host = text.trim().replace(/^\/+/, "");
  if (!host) return [];
  const a = normalizePublicUrl(`${first}://${host}`);
  const b = normalizePublicUrl(`${first === "https" ? "http" : "https"}://${host}`);
  return [a, b].filter((url, index, all): url is string => !!url && all.indexOf(url) === index);
}

async function resolveTargets(
  request?: Request
): Promise<{ urls: string[]; source: PanelUrlSource } | null> {
  const envUrl = normalizePublicUrl(process.env.APP_URL || "");
  if (envUrl) return { urls: [envUrl], source: "APP_URL" };

  let saved: { app_url?: string; domain_name?: string } = {};
  try {
    saved = await getSettings(["app_url", "domain_name"]);
  } catch {
    saved = {};
  }
  const savedUrl = normalizePublicUrl(saved.app_url || "");
  if (savedUrl) return { urls: [savedUrl], source: "panel address" };

  const info = requestInfo(request);
  const domain = (saved.domain_name || "").trim();
  if (domain) {
    const urls = domainCandidates(domain, preferredScheme(domain, info));
    if (urls.length > 0) return { urls, source: "domain name" };
  }

  // No configured domain yet: a certificate issued in Admin → SSL names the
  // public domain, so the check can still look at the address an operator's
  // visitors use.
  const certDomain = (certMeta()?.domain || "").trim();
  if (certDomain) {
    const urls = domainCandidates(certDomain, "https");
    if (urls.length > 0) return { urls, source: "certificate" };
  }

  if (info.origin) {
    return { urls: [info.origin], source: info.isLocal ? "local host" : "this Admin page" };
  }
  const port = process.env.PORT || "3000";
  return { urls: [`http://localhost:${port}`], source: "local host" };
}

/** Read at most PREVIEW_LIMIT bytes/characters from the response. */
async function readPreview(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let read = 0;
  try {
    while (read < PREVIEW_LIMIT) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      read += value.byteLength;
      text += decoder.decode(value, { stream: true });
      if (text.length >= PREVIEW_LIMIT) break;
    }
    text += decoder.decode();
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* the stream is already closed */
    }
  }
  return text.slice(0, PREVIEW_LIMIT);
}

function fetchFailure(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.name === "AbortError") {
      return `the request timed out after ${PANEL_CHECK_TIMEOUT_MS / 1000} seconds`;
    }
    const cause = (err as { cause?: { code?: string } }).cause;
    if (cause?.code) return `${err.message} (${cause.code})`;
    return err.message || "unknown error";
  }
  return String(err);
}

/**
 * Fetch the public panel URL and classify the page it returns. Never throws:
 * an unreachable URL, timeout or invalid configuration is a result too.
 */
export async function checkPublicPanelUrl(request?: Request): Promise<PanelUrlCheckResult> {
  const checkedAt = new Date().toISOString();
  let target: { urls: string[]; source: PanelUrlSource } | null = null;
  try {
    target = await resolveTargets(request);
  } catch {
    target = null;
  }
  if (!target || target.urls.length === 0) {
    return {
      state: "no-url",
      url: null,
      finalUrl: null,
      source: null,
      status: null,
      detail:
        "No public panel URL could be found. Set the Panel address in Admin → Server settings → Email, or set APP_URL on this server.",
      checkedAt,
    };
  }

  let lastUrl = target.urls[0];
  let lastError = "unknown error";
  for (const candidate of target.urls) {
    lastUrl = candidate;
    let res: Response;
    try {
      res = await fetch(candidate, {
        method: "GET",
        redirect: "follow",
        cache: "no-store",
        signal: AbortSignal.timeout(PANEL_CHECK_TIMEOUT_MS),
        headers: {
          accept: "text/html,application/xhtml+xml,*/*;q=0.8",
          "user-agent": "LetsStreamIt-panel-check",
        },
      });
    } catch (err) {
      lastError = fetchFailure(err);
      continue;
    }

    let html = "";
    try {
      html = await readPreview(res);
    } catch (err) {
      lastError = fetchFailure(err);
      continue;
    }
    const finalUrl = res.url || candidate;
    const base = { url: candidate, finalUrl, source: target.source, checkedAt, status: res.status };
    if (isNginxWelcomePage(html)) {
      return {
        ...base,
        state: "nginx-welcome",
        detail: "The address returned nginx's default “Welcome to nginx!” page.",
      };
    }
    if (!res.ok) {
      return {
        ...base,
        state: "http-error",
        detail: `The public panel URL answered with HTTP ${res.status}.`,
      };
    }
    if (looksLikePanelPage(html)) {
      return { ...base, state: "panel", detail: "The public panel URL loads the panel." };
    }
    return {
      ...base,
      state: "other",
      detail: "The public panel URL answered, but the page does not look like this panel.",
    };
  }

  return {
    state: "unreachable",
    url: lastUrl,
    finalUrl: null,
    source: target.source,
    status: null,
    detail: `Could not load the public panel URL: ${lastError}.`,
    checkedAt,
  };
}
