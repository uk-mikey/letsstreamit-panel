/**
 * Webhook Relay — the panel's events as one JSON stream you own.
 *
 * Where the other store plugins each solve one job, this is the general-purpose
 * pipe: an event per broadcast track, stream transition and listener contact,
 * delivered to a URL the operator controls. Three decisions make it useful as
 * plumbing rather than a demo:
 *
 *   - **A stable envelope.** `plugin`, `version`, `event`, `at` and the payload
 *     are always the same names; `event` is `track`, `stream`, `contact` or
 *     `test`. An automation can switch on one field without parsing prose.
 *   - **Optional authenticity.** With a signing secret saved, every request
 *     carries `X-LetsStreamIt-Signature: sha256=<hex>` — an HMAC-SHA256 over the
 *     exact bytes of the body, using Web Crypto (no imports). The receiver
 *     recomputes it with the same secret; a request that does not match did not
 *     come from this panel.
 *   - **No queue.** A failed delivery is counted, logged and forgotten; the next
 *     event is the retry. Replaying a track an hour late would make an
 *     automation act on stale facts, which is worse than a gap the receiver can
 *     see in the timestamps.
 *
 * The event hooks do only the cheap toggle check; the delivery itself never
 * throws, so a webhook that is down cannot interrupt a broadcast.
 *
 * @type {import("../../src/lib/plugins").PluginDefinition}
 */

/** What a status response may show of a webhook URL: never the secret tail. */
function maskUrl(url) {
  const text = String(url || "");
  if (text.length <= 14) return text ? "•".repeat(text.length) : "";
  return `${text.slice(0, 12)}…${text.slice(-4)}`;
}

/** The event kinds this plugin relays; the catalog offers one switch each. */
const EVENT_KINDS = ["track", "stream", "contact"];

/** Log a line without letting logging break the hook that is writing it. */
async function note(panel, message, data) {
  try {
    await panel.log(message, data);
  } catch {
    /* the panel's own line is the record */
  }
}

/**
 * HMAC-SHA256 over the exact body, as Web Crypto exposes it in Node. Returns ""
 * when the runtime has no Web Crypto — the caller then sends unsigned and says
 * so in the log, rather than pretending a signature was attached.
 */
async function signature(secret, body) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) return "";
  try {
    const encoder = new TextEncoder();
    const key = await subtle.importKey(
      "raw",
      encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const digest = new Uint8Array(await subtle.sign("HMAC", key, encoder.encode(body)));
    return `sha256=${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  } catch {
    return "";
  }
}

/** Read the delivery counters, tolerating a state document of the wrong shape. */
async function readStats(panel) {
  const raw = await panel.state.get("stats");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw;
}

/**
 * POST one event. Everything is described rather than thrown, because a relay is
 * a convenience: a webhook that is down must not reach the dispatcher.
 */
async function send(panel, event, data) {
  const url = panel.config.get("webhookUrl", "");
  if (!url) return { ok: false, skipped: true, error: "No webhook URL is saved yet." };

  const secret = panel.config.get("secret", "");
  const payload = {
    plugin: "webhook-relay",
    version: "1.0.0",
    event,
    at: new Date().toISOString(),
    ...data,
  };
  const body = JSON.stringify(payload);
  const headers = { "Content-Type": "application/json", "X-LetsStreamIt-Event": event };
  if (secret) {
    const signed = await signature(secret, body);
    if (signed) headers["X-LetsStreamIt-Signature"] = signed;
    else await note(panel, "a signing secret is saved but Web Crypto is unavailable — this event was sent unsigned");
  }

  const stats = await readStats(panel);
  try {
    const res = await panel.fetch(url, { method: "POST", headers, body });
    if (res.ok) {
      stats.sent = (Number(stats.sent) || 0) + 1;
      stats.lastEvent = event;
      stats.lastAt = Date.now();
      stats.lastError = "";
      await panel.state.set("stats", stats);
      return { ok: true, status: res.status, event, payload };
    }
    stats.failed = (Number(stats.failed) || 0) + 1;
    stats.lastAt = Date.now();
    stats.lastError = `${res.status} ${res.statusText}`.trim();
    await panel.state.set("stats", stats);
    await note(panel, `event ${event} was refused by the webhook: ${stats.lastError}`);
    return { ok: false, status: res.status, error: `The endpoint answered ${res.status}.`, event };
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    stats.failed = (Number(stats.failed) || 0) + 1;
    stats.lastAt = Date.now();
    stats.lastError = message;
    await panel.state.set("stats", stats);
    await note(panel, `event ${event} could not be delivered: ${message}`);
    return { ok: false, error: message, event };
  }
}

export default {
  events: {
    track: async ({ stationId, stationName, raw, artist, title, panel }) => {
      if (!panel.config.get("includeTracks", true)) return;
      await send(panel, "track", {
        stationId: stationId ?? null,
        stationName: stationName || "",
        raw: raw || "",
        artist: artist || null,
        title: title || "",
      });
    },

    stream: async ({ stationId, stationName, onAir, at, panel }) => {
      if (!panel.config.get("includeStreams", true)) return;
      await send(panel, "stream", {
        stationId: stationId ?? null,
        stationName: stationName || "",
        onAir: Boolean(onAir),
        at: at || null,
      });
    },

    contact: async ({ kind, stationId, summary, panel }) => {
      if (!panel.config.get("includeContacts", true)) return;
      await send(panel, "contact", {
        kind: kind || "other",
        stationId: stationId ?? null,
        summary: summary || "",
      });
    },
  },

  request: async (req) => {
    const { panel } = req;

    if (req.path === "status") {
      if (req.userRole !== "admin") {
        return { status: 403, body: { error: "Admin access required." } };
      }
      const url = panel.config.get("webhookUrl", "");
      const secret = panel.config.get("secret", "");
      const includeTracks = panel.config.get("includeTracks", true);
      const includeStreams = panel.config.get("includeStreams", true);
      const includeContacts = panel.config.get("includeContacts", true);
      const stats = await readStats(panel);
      const kinds = [
        includeTracks ? "tracks" : "",
        includeStreams ? "stream changes" : "",
        includeContacts ? "contacts" : "",
      ].filter(Boolean);

      return {
        status: 200,
        body: {
          ok: true,
          plugin: "webhook-relay",
          version: "1.0.0",
          message: url
            ? `Forwarding ${kinds.length ? kinds.join(", ") : "nothing — every event kind is switched off"} to ${maskUrl(url)}${
                secret ? " with an HMAC-SHA256 signature." : " unsigned."
              }`
            : "Not configured yet: save the URL your automation listens on, then press Test.",
          armed: Boolean(url),
          config: {
            webhookUrl: maskUrl(url),
            secret: secret ? "set" : "not set",
            includeTracks,
            includeStreams,
            includeContacts,
            stations: panel.config.stations(),
          },
          eventKinds: EVENT_KINDS,
          sent: Number(stats.sent) || 0,
          failed: Number(stats.failed) || 0,
          lastEvent: stats.lastEvent || null,
          lastAt: stats.lastAt ? new Date(Number(stats.lastAt)).toISOString() : null,
          lastError: stats.lastError || null,
          headers: {
            event: "X-LetsStreamIt-Event",
            signature: secret ? "X-LetsStreamIt-Signature (sha256=<hex>)" : null,
          },
        },
      };
    }

    if (req.path === "test") {
      if (req.userRole !== "admin") {
        return { status: 403, body: { error: "Admin access required." } };
      }
      if (!panel.config.get("webhookUrl", "")) {
        return { status: 400, body: { ok: false, error: "Save a webhook URL first." } };
      }
      const example = {
        stationId: null,
        stationName: "Kiosk FM",
        raw: "The Midnight — Signal",
        artist: "The Midnight",
        title: "Signal",
        summary: "A sample event from the Test button; it is not a real broadcast.",
      };
      const result = await send(panel, "test", example);
      return {
        status: result.ok ? 200 : 502,
        body: {
          ok: result.ok,
          plugin: "webhook-relay",
          message: result.ok
            ? `The webhook accepted the test event (HTTP ${result.status}). Your automation should have it now.`
            : `The webhook refused the test event: ${result.error}`,
          event: result.event ?? "test",
          payload: result.payload ?? example,
          note: "A test event is named test, so an automation can ignore it. It is counted like any delivery, and no real event was replayed.",
        },
      };
    }

    return { status: 404, body: { error: "Unknown path. Try GET /status or GET /test." } };
  },
};
