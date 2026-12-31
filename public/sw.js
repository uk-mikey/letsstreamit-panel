/**
 * LetsStreamIt service worker (feature 7; offline shell and web push added for
 * the installable app).
 *
 * Deliberately small and safe:
 *  - public pages and episode/clip audio: network-first, cached copy as fallback
 *  - the last visited /dashboard and /admin pages: network-first, kept in a
 *    separate bounded cache so the installed app opens to a read-only snapshot
 *    when the network is gone (never a stale write — only GET navigations are
 *    stored, and only same-origin ok HTML responses that were not redirects)
 *  - /api/*, /auth and every non-GET request are never cached
 *  - push notifications: shows the payload the panel encrypted to this browser
 */
const CACHE = "lsi-v2";
const OFFLINE_CACHE = "lsi-offline-v1";
const KEEP = new Set([CACHE, OFFLINE_CACHE]);
/** How many dashboard/admin pages are kept for offline reading. */
const MAX_OFFLINE_PAGES = 40;

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => !KEEP.has(k)).map((k) => caches.delete(k)));
      await self.clients.claim();
    })()
  );
});

function looksLikeHtml(res) {
  const type = res.headers.get("content-type") || "";
  return type.includes("text/html");
}

/**
 * Store one operator page for offline reading.
 * Runs after the response has been returned to the page: a cache failure must
 * never be the reason a live request fails.
 */
async function rememberPage(req, res) {
  const cache = await caches.open(OFFLINE_CACHE);
  await cache.put(req, res);
  const keys = await cache.keys();
  // Oldest first: drop the excess so the cache cannot grow without bound.
  for (let i = 0; i < keys.length - MAX_OFFLINE_PAGES; i++) await cache.delete(keys[i]);
}

async function serveOperatorPage(req) {
  try {
    const res = await fetch(req);
    if (res.ok && !res.redirected && looksLikeHtml(res)) {
      const copy = res.clone();
      rememberPage(req, copy).catch(() => {});
    }
    return res;
  } catch (err) {
    const hit = await caches.match(req);
    if (hit) return hit;
    if (req.mode === "navigate") {
      return new Response(
        "<!doctype html><meta charset=utf-8><meta name=viewport content=\"width=device-width,initial-scale=1\"><title>Offline · LetsStreamIt</title>" +
          "<body style=\"font-family:system-ui,sans-serif;background:#0c0c0e;color:#e7e7ea;display:grid;place-items:center;min-height:100vh;margin:0\">" +
          "<main style=\"max-width:26rem;padding:2rem;text-align:center\"><h1 style=\"font-size:1.25rem\">You are offline</h1>" +
          "<p style=\"color:#9b9ba3;line-height:1.5\">This page was not saved on this device. Reconnect to load it. Pages you opened before are still readable.</p></main>",
        { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } }
      );
    }
    throw err;
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache API traffic or sign-in flows.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth")) return;

  // Operator pages: live when online, last saved copy (read-only) offline.
  if (url.pathname.startsWith("/dashboard") || url.pathname.startsWith("/admin")) {
    event.respondWith(serveOperatorPage(req));
    return;
  }

  // Audio: keep the last played episode/clip for offline listening.
  if (url.pathname.includes("/audio/")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        try {
          const res = await fetch(req);
          if (res.ok) cache.put(req, res.clone());
          return res;
        } catch {
          const hit = await cache.match(req);
          if (hit) return hit;
          throw new Error("offline");
        }
      })()
    );
    return;
  }

  // Public pages: network-first with a cached fallback.
  event.respondWith(
    (async () => {
      try {
        const res = await fetch(req);
        if (res.ok && res.type === "basic") {
          const cache = await caches.open(CACHE);
          cache.put(req, res.clone());
        }
        return res;
      } catch {
        const hit = await caches.match(req);
        if (hit) return hit;
        throw new Error("offline");
      }
    })()
  );
});

/**
 * Push: the panel sends `{ title, body, url, tag }` encrypted to this browser's
 * subscription (src/lib/web-push.ts). `url` is only honoured when it is a path
 * on this panel, so a malformed payload cannot send someone to another site.
 */
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = typeof data.title === "string" && data.title ? data.title : "LetsStreamIt";
  const url = typeof data.url === "string" && data.url.startsWith("/") && !data.url.startsWith("//") ? data.url : "/dashboard";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === "string" ? data.body : "",
      icon: "/icon.svg",
      badge: "/icon.svg",
      tag: typeof data.tag === "string" ? data.tag : undefined,
      data: { url },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "/dashboard";
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of all) {
        try {
          if ("focus" in client) await client.focus();
          if ("navigate" in client) await client.navigate(target);
          return;
        } catch {
          /* try the next window, or open a new one */
        }
      }
      await self.clients.openWindow(target);
    })()
  );
});
