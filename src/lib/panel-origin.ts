/**
 * This panel's public origin, used for links that leave the server — uptime
 * monitor URLs (src/lib/status.ts), publish links (src/lib/transfer.ts) and the
 * `{{appUrl}}` placeholder in mail.
 *
 * Its own module on purpose: it is the one thing an API route needs from the
 * status layer, and that layer drags in the mailer and the uptime client. Keeping
 * it dependency-free keeps a route's module graph (and, in dev, Turbopack's
 * compile of it) small and free of cycles.
 */
export function panelOrigin(requestHost?: string | null): string {
  const configured = process.env.APP_URL;
  if (configured) return configured.replace(/\/+$/, "");
  if (requestHost) {
    // A plain-HTTP install on a LAN or a test box: the request's own host, with
    // the scheme a browser would have used for it.
    const proto = requestHost.startsWith("localhost") || requestHost.startsWith("127.") ? "http" : "https";
    return `${proto}://${requestHost}`;
  }
  const port = process.env.PORT || "3000";
  return `http://localhost:${port}`;
}
