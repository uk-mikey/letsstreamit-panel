import { NextRequest, NextResponse } from "next/server";
import { isCrossSiteCookieRequest, crossSiteRefusal } from "./lib/api-origin";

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

export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;

  if (pathname.startsWith("/api")) {
    if (isCrossSiteCookieRequest(req, pathname)) return crossSiteRefusal();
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
    // (see isCrossSiteCookieRequest); reads pass straight through. The media
    // upload route is excluded so Next does not clone its body into memory: a
    // matched non-GET request is buffered for the proxy, and a 1 GB upload must
    // stream to disk. That route runs the same check itself before reading.
    "/api/((?!stations/[^/]+/media$).*)",
  ],
};
