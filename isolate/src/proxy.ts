import { NextRequest, NextResponse } from "next/server";

/**
 * Two cheap gates, both of which run before anything that costs the server work.
 *
 * 1. **The dashboard and admin pages** — a cookie-presence check. The
 *    authoritative per-request role/suspension check happens server-side in
 *    layouts/helpers (they hit Postgres).
 *
 * 2. **State-changing API requests that carry the session cookie** — a
 *    cross-site check. The session cookie is the panel's whole authority, and
 *    `authCookieAttributes()` hands it out as `SameSite=None` when the panel is
 *    embedded over HTTPS (so an iframe's own requests keep working), which is
 *    the one configuration where a browser will attach it to a request another
 *    site started. Nothing else in the panel validates the origin of a POST, so
 *    this is where that happens — for every `/api` route at once rather than in
 *    120 handlers that each have to remember.
 *
 * A request is refused only when all three of these are true, so an ordinary
 * client is never touched:
 *
 *   - it changes state (`POST`/`PUT`/`PATCH`/`DELETE`),
 *   - it presents the session cookie (without one there is nothing to borrow),
 *   - and it is *not* aimed at one of the paths that authenticate with a
 *     credential of their own.
 *
 * The last point matters: a request that carries an API key or a provider's own
 * signature is authenticated by that credential, not by a cookie a browser
 * attaches automatically, so there is no cross-site request to forge. A native
 * app or a billing platform's server sends no browser headers at all and is
 * likewise untouched — the check needs a browser to say "this is cross-site".
 *
 * Note: `proxy.ts` is the Next.js 16 replacement for the deprecated
 * `middleware.ts` convention — same behavior, new file/export name.
 */

/** Methods that can change something. */
const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Paths whose state-changing requests authenticate with something other than the
 * session cookie, and which therefore own their own protection:
 *
 *   - `webhooks` — a provider's signature (Stripe) or token (call-in).
 *   - `provisioning` — the billing platform's Bearer key.
 *   - `auth/oauth` — a callback, including Apple's `form_post`, which arrives as
 *     a cross-site POST from appleid.apple.com and is verified against the
 *     `state` row instead.
 *   - `v1` — the read/write API, keyed by `Authorization: Bearer lsi_…`.
 *   - `transfer` — the station package another panel pulls with its own token.
 *   - `plugins` — an operator's plugin endpoint, keyed by its own token.
 */
const CREDENTIAL_PATHS = [
  "/api/webhooks/",
  "/api/provisioning",
  "/api/auth/oauth/",
  "/api/v1/",
  "/api/transfer/",
  "/api/plugins/",
];

/**
 * The origin the browser used to reach us, as this install's own proxy reports
 * it. Compared host-first and case-insensitively, so a request that reached the
 * panel through the reverse proxy install.sh writes (`X-Forwarded-Host`/`Host`
 * plus `X-Forwarded-Proto`) is recognised even though Next's own `nextUrl`
 * describes the loopback hop behind it.
 */
function ownOrigins(req: NextRequest): Set<string> {
  const origins = new Set<string>();
  const add = (scheme: string, host: string | null) => {
    if (host) origins.add(`${scheme}://${host.trim().toLowerCase().replace(/\/$/, "")}`);
  };
  const forwardedProto = (req.headers.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
  const scheme = forwardedProto === "http" || forwardedProto === "https" ? forwardedProto : "https";
  add(scheme, req.headers.get("x-forwarded-host") || req.headers.get("host"));
  // The hop Next itself resolved (scheme included), for a panel spoken to
  // directly on its own port.
  add(req.nextUrl.protocol.replace(":", ""), req.nextUrl.host);
  return origins;
}

/** True when a URL's host is one this request could have been addressed as. */
function originMatches(value: string, req: NextRequest): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false; // "null", "" or junk is not an origin we recognise
  }
  const origins = ownOrigins(req);
  if (origins.has(`${url.protocol.replace(":", "")}://${url.host.toLowerCase()}`)) return true;
  // The same name reached over the other scheme (a LAN install behind a proxy
  // that terminates TLS): the host is what identifies the site.
  const host = url.host.toLowerCase();
  for (const origin of origins) {
    if (origin.replace(/^https?:\/\//, "") === host) return true;
  }
  return false;
}

/**
 * Is this a cross-site browser request that would be carried by the session
 * cookie? Only the browser can tell us: `Sec-Fetch-Site` is set by the browser
 * itself and cannot be forged by page script, and `Origin` is sent on every
 * cross-site POST/form. `same-site` counts as cross-site here because a sibling
 * subdomain is a different origin and is not trusted to write to this one.
 */
function isCrossSiteCookieRequest(req: NextRequest, pathname: string): boolean {
  if (!STATE_CHANGING.has(req.method)) return false;
  if (!req.cookies.get("lss_session")?.value) return false;
  // A key, a provider's signature or a forward from a proxy is not a cookie
  // request: it cannot be replayed by a page the visitor happens to open.
  if (req.headers.get("authorization")) return false;
  if (CREDENTIAL_PATHS.some((prefix) => pathname === prefix || pathname.startsWith(prefix))) return false;

  const site = (req.headers.get("sec-fetch-site") || "").toLowerCase();
  if (site === "same-origin" || site === "none") return false;
  // No browser signal at all (curl, a server-to-server call, an old client):
  // nothing to refuse on.
  if (site !== "cross-site" && site !== "same-site") return false;

  const origin = req.headers.get("origin");
  // The browser says cross-site: the Origin must agree with the site we were
  // addressed as. A cross-site POST that names no origin at all (the shape a
  // legacy browser sends) is refused rather than guessed at.
  return !origin || !originMatches(origin, req);
}

export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;

  if (pathname.startsWith("/api")) {
    if (isCrossSiteCookieRequest(req, pathname)) {
      return NextResponse.json(
        {
          error:
            "This request came from another site with your session, so it was refused. Open the panel directly and try again.",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }
    return NextResponse.next();
  }

  const hasSession = Boolean(req.cookies.get("lss_session")?.value);
  if (!hasSession) {
    const url = new URL("/auth/sign-in", req.url);
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    "/dashboard/:path*",
    "/dashboard",
    "/admin/:path*",
    "/admin",
    // State-changing API requests are checked for a cross-site origin here
    // (see isCrossSiteCookieRequest); reads pass straight through.
    "/api/:path*",
  ],
};
