/**
 * LetsStreamIt service worker (feature 7).
 *
 * Deliberately small and safe:
 *  - pages: network-first, cached copy as the offline fallback
 *  - episode/clip audio: network-first with the last played episode kept for
 *    offline listening
 *  - the live stream and everything under /api, /dashboard and /admin is never
 *    cached (streams never end, and operator data must not be stale)
 */
const CACHE = "lsi-v1";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache API traffic, the live stream, or operator pages.
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/dashboard") ||
    url.pathname.startsWith("/admin") ||
    url.pathname.startsWith("/auth")
  ) {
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

  // Pages: network-first with a cached fallback.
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
