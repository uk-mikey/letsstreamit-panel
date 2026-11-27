/**
 * Webhook Echo — a plugin that adds its own HTTP endpoint.
 *
 * A plugin entry is a self-contained ES module with a **default export**: the
 * definition object. It must not import anything — the `panel` api arrives
 * inside every request payload.
 *
 * The panel routes every request under /api/plugins/webhook-echo/… into the
 * `request` handler below, which receives a clean request object (method, path,
 * query, JSON body ≤ 200 KB, caller identity when signed in) and returns a plain
 * { status, body, contentType } — no Next.js internals.
 *
 * Two calls are the console's handle on any plugin and are documented in
 * `plugins/README.md`: `GET …/status` describes what the plugin is doing, and
 * `GET …/test` does its real work once so the Test button in Admin → Plugins can
 * prove the path end to end. `test` is admin-only here, because it writes to
 * this plugin's log exactly as an outside caller would; `status` is readable by
 * anyone signed in, and `notify` and `ping` stay open on purpose — they are the
 * template for receiving calls from a service that has no panel account.
 *
 * Try it (from the panel origin):
 *   curl -X POST https://<panel>/api/plugins/webhook-echo/notify \
 *        -H 'content-type: application/json' -d '{"hello":"world"}'
 *   curl https://<panel>/api/plugins/webhook-echo/ping
 * @type {import("../../src/lib/plugins").PluginDefinition}
 */

/** The payload the console's Test button posts, through the same path /notify uses. */
const SAMPLE = { hello: "world", source: "Admin → Plugins → Test" };

export default {
  events: {
    // A plugin may mix hooks freely — this one also reacts to track events.
    track: async ({ stationName, title, panel }) => {
      await panel.log(`echo saw a track on ${stationName}: ${title}`);
    },
  },

  request: async (req) => {
    if (req.path === "notify" && req.method === "POST") {
      if (req.json === undefined) {
        return { status: 400, body: { error: "Send a JSON body." } };
      }
      await req.panel.log(`echo notified by ${req.userEmail ?? "anonymous"}`, req.json);
      const seen = ((await req.panel.state.get("notifications")) ?? 0) + 1;
      await req.panel.state.set("notifications", seen); // persisted via panel.state
      await req.panel.state.set("last_from", req.userEmail ?? "anonymous");
      await req.panel.state.set("last_at", new Date().toISOString());
      return {
        status: 200,
        body: { ok: true, received: req.json, from: req.userEmail, seen },
      };
    }

    if (req.path === "ping") {
      return { status: 200, body: { pong: true, at: new Date().toISOString() } };
    }

    if (req.path === "status") {
      const [seen, from, at] = await Promise.all([
        req.panel.state.get("notifications"),
        req.panel.state.get("last_from"),
        req.panel.state.get("last_at"),
      ]);
      const count = Number(seen ?? 0) || 0;
      return {
        status: 200,
        body: {
          ok: true,
          plugin: "webhook-echo",
          version: "1.0.0",
          message: count
            ? `${count} payload${count === 1 ? "" : "s"} received; the newest was ${at}.`
            : "No payload has arrived yet. POST one to /notify, or press Test.",
          config: {},
          limits: {
            body: "200 KB",
            contentTypes: "application/json is parsed; anything else arrives as rawBody",
            authentication: "none — the path is the secret",
          },
          calls: { notifications: count, lastFrom: from ?? null, lastAt: at ?? null },
        },
      };
    }

    if (req.path === "test") {
      if (req.userRole !== "admin") {
        return { status: 403, body: { error: "Admin access required." } };
      }
      // Deliberately the same work /notify does, not a shortcut: a test that
      // takes a different route proves nothing about the route callers use.
      const seen = Number((await req.panel.state.get("notifications")) ?? 0) + 1;
      await req.panel.state.set("notifications", seen);
      await req.panel.state.set("last_from", "Admin → Plugins → Test");
      await req.panel.state.set("last_at", new Date().toISOString());
      await req.panel.log("test payload received by the echo endpoint", SAMPLE);
      return {
        status: 200,
        body: {
          ok: true,
          plugin: "webhook-echo",
          message: `The endpoint logged a sample payload through the same path POST /notify uses (${seen} received in total).`,
          detail: { received: SAMPLE, seen },
        },
      };
    }

    return { status: 404, body: { error: "Unknown path. Try POST /notify or GET /ping." } };
  },
};
