import type { NextConfig } from "next";

/**
 * Security headers, applied centrally so every response carries them — pages,
 * route handlers and static assets alike.
 *
 * The policy is written against what this panel actually loads:
 *
 *   - `script-src` needs `'unsafe-inline'`: Next inlines the hydration payload
 *     into every page, and this app inlines two small scripts of its own (the
 *     theme boot script in the root layout and the OBS overlay's refresh loop).
 *     Inline scripts cannot be nonced from next.config, so a nonce-based policy
 *     would have to move to middleware; `'unsafe-inline'` still blocks *remote*
 *     script injection, which is the practical risk here.
 *   - Cloudflare Turnstile (abuse protection) loads a script, renders an iframe
 *     and posts back — hence the `challenges.cloudflare.com` entries.
 *   - PostHog (feature 7) is optional; its hosts are added only so a configured
 *     deployment keeps working, including a self-hosted PostHog via
 *     `POSTHOG_HOST` / `NEXT_PUBLIC_POSTHOG_HOST`.
 *   - `img-src https:` because station artwork is served from our own origin but
 *     Last.fm artist images, Mux thumbnails and admin-set background URLs are
 *     remote.
 *   - `media-src`/`worker-src` allow `blob:` for hls.js (MSE segments and its
 *     worker).
 *   - `frame-src` lists the two music widgets (features 14/15) plus Turnstile.
 *   - No `upgrade-insecure-requests`: the panel is routinely deployed on plain
 *     HTTP inside a LAN, and that directive would break it.
 *
 * Two routes are meant to be consumed somewhere other than the panel itself:
 * `/embed/<id>` (the player a station drops into its own site) and
 * `/overlay/<id>` (the OBS browser source). Both are read-only — no forms, no
 * actions a clickjacker could borrow — so they get `frame-ancestors *` and no
 * `X-Frame-Options`, while everything else keeps `frame-ancestors 'self'`.
 * The strict rule *excludes* those two paths via a negative lookahead rather
 * than being overridden by a later rule, so the two never both apply and no
 * browser has to arbitrate between them. The lookahead matches `embed/`
 * (not `embed`), so an unrelated path that merely starts with those words
 * still gets the strict set instead of falling through with no headers at all.
 */

const isDev = process.env.NODE_ENV !== "production";

/** PostHog origins for the optional browser snippet (feature 7). */
function posthogOrigins(): string[] {
  const origins = ["https://*.posthog.com"];
  const configured = (process.env.NEXT_PUBLIC_POSTHOG_HOST || process.env.POSTHOG_HOST || "").trim();
  if (configured) {
    try {
      const url = new URL(configured);
      if (url.protocol === "https:" && !origins.includes(url.origin)) origins.push(url.origin);
    } catch {
      /* an unparseable host is the analytics module's problem, not a header's */
    }
  }
  return origins;
}

/** Third-party frames the panel legitimately shows. */
const EMBED_FRAMES = [
  "https://w.soundcloud.com", // SoundCloud player (feature 14)
  "https://www.mixcloud.com", // Mixcloud widget (feature 15)
  "https://challenges.cloudflare.com", // Turnstile
];

function contentSecurityPolicy(frameAncestors: string): string {
  const posthog = posthogOrigins().join(" ");
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""} https://challenges.cloudflare.com ${posthog}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    `connect-src 'self' https://challenges.cloudflare.com ${posthog}`,
    `frame-src 'self' ${EMBED_FRAMES.join(" ")}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${frameAncestors}`,
  ].join("; ");
}

/**
 * Shared by every route. HSTS deliberately has no `includeSubDomains`/`preload`:
 * a self-hosted panel usually sits on one subdomain and its siblings may still
 * be served over plain HTTP. Browsers ignore HSTS on HTTP anyway, so leaving it
 * on in development costs nothing.
 */
const COMMON_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

/** Everything except `/embed` and `/overlay`: framing is refused here. */
const STRICT_HEADERS = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy("'self'") },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  ...COMMON_HEADERS,
];

/** The externally-consumed pages (/embed, /overlay). No `X-Frame-Options`:
 * browsers check it before CSP, so sending it here would defeat
 * `frame-ancestors *`.
 */
const FRAMABLE_HEADERS = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy("*") },
  ...COMMON_HEADERS,
];

const nextConfig: NextConfig = {
  // Build with one page-data worker instead of the default four. The panel has
  // enough routes that the extra workers are the largest memory peak of a
  // production build, and a small build machine runs out of memory with them
  // ("production build failed … out of memory during 'next build'"). One worker
  // adds well under a second here and keeps the same output.
  // The in-build type check shares the compiler's memory. A 2 GB host runs
  // `tsc` as its own step instead (install.sh) and sets this, so the build
  // process stays under the box's RAM. Nothing else sets it: a normal build
  // still fails on a type error.
  typescript: {
    ignoreBuildErrors: process.env.LST_SKIP_BUILD_TYPECHECK === "1",
  },

  experimental: {
    cpus: 1,
    // proxy.ts matches /api/*, so Next buffers every API request body in memory
    // before the route handler reads it. The default cap is 10 MB: a bigger
    // music upload was cut at 10 MB, formData() then failed, and the browser
    // showed "Network error while uploading". The upload route accepts files up
    // to 100 MB plus multipart overhead, so the buffer limit must be above that.
    proxyClientMaxBodySize: "128mb",
    // Next 16.4 checks npm for security advisories during `next build`. When it
    // finds one it stops the build and offers an agent upgrade — in a piped
    // install that ends the build after the compile with no error and no
    // output, which is exactly how 1.1.12 failed on 2 GB servers. The panel is
    // updated by this installer, not by Next, so the reminder is off here.
    agentUpgrade: false,
    // Do not write Turbopack's build cache either. A cold build on a 2 GB
    // server peaked at 1978 MB with the cache on — the snapshot that is
    // written to .next/cache at the end is what pushed it over the box's RAM
    // and got the process killed. Measured without it: see the release note.
    turbopackFileSystemCacheForBuild: false,
  },

  // OpenNext only copies a package in full when it both appears here and
  // declares a `workerd` export condition. `pg` requires `pg-cloudflare`
  // under that condition; without this entry the server bundle receives the
  // traced `dist/empty.js` while esbuild resolves `dist/index.js`, and the
  // Workers build fails with `Could not resolve "pg-cloudflare"`.
  serverExternalPackages: ["pg-cloudflare"],

  // Don't advertise the framework in every response (`X-Powered-By`). It is a
  // free fingerprint for anyone scanning for a version-specific bug, and the
  // panel already says nothing else about itself to anonymous callers.
  poweredByHeader: false,

  // Allow the preview proxy origin to load dev assets (HMR/chunks).
  // Without this, Next blocks cross-origin dev resources and client pages
  // never hydrate (e.g. the sign-in form falls back to a native GET submit).
  // The two loopback spellings are here for the same reason: the verification
  // scripts drive the panel over `http://127.0.0.1:3000`, which Next does not
  // treat as the same origin as `localhost`, so a run without them sees an
  // unhydrated page and every client-rendered assertion fails.
  allowedDevOrigins: ["3000-iu4cq7pqxy8kdq6h0cuvm.e2b.app", "127.0.0.1", "localhost"],

  async headers() {
    return [
      // The lookahead keeps the rules disjoint: no path matches both, so a
      // response never carries two CSP headers (the browser would enforce the
      // intersection, which would break the very pages below).
      { source: "/((?!embed/|overlay/).*)", headers: STRICT_HEADERS },
      { source: "/embed/:path*", headers: FRAMABLE_HEADERS },
      { source: "/overlay/:path*", headers: FRAMABLE_HEADERS },
    ];
  },
};


export default nextConfig;

