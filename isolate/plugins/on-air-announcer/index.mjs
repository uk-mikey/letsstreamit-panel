/**
 * On-Air Announcer — post what a station is playing to a chat webhook.
 *
 * The most common thing an operator asks a radio panel for: "tell Discord what
 * is playing". It is also the clearest example of a *store* plugin, so it is the
 * one to copy when writing another:
 *
 *   - **Settings come from the console, always through `panel.config`.** Nothing
 *     here reads a file or an environment variable, so an admin who changes the
 *     webhook URL in Admin → Plugins changes what happens on the next track.
 *   - **`event.panel` is the api; nothing is imported.** A plugin entry is a
 *     self-contained ES module loaded by plain Node at runtime, so an `import` of
 *     panel code would not resolve. Every capability arrives in the payload.
 *   - **A hook never throws at the panel.** Failures are caught, counted and
 *     logged, because a webhook that is down must not stop a broadcast.
 *   - **`request` is the console's handle on the plugin.** `GET …/status` says
 *     what is configured and what has happened; `GET …/test` does the real thing
 *     once, which is what the Test button in the console calls.
 *
 * ## Two rate budgets, on purpose
 *
 * Tracks are limited by `minSeconds` — a 30-second rotation would otherwise turn
 * a chat channel into a wall of text. Stream transitions ("on air", "off air")
 * get their own 60-second budget instead of sharing that one: a go-live is
 * always followed within seconds by the first track, and if they shared a budget
 * the announcement a listener just watched happen would be the one held back.
 *
 * @type {import("../../src/lib/plugins").PluginDefinition}
 */

/** The message a sample announcement uses — also the shape of a real one. */
const SAMPLE = { station: "Kiosk FM", artist: "The Meters", title: "Cissy Strut" };

/** Stream transitions are deduped on their own, fixed clock. */
const STREAM_MIN_SECONDS = 60;

/**
 * The body a webhook expects. Discord reads `content`, Slack reads `text`, and
 * both ignore fields they do not know — so `plain` (everything, for a script of
 * your own) is safe to point at either.
 */
function body(style, text, vars) {
  if (style === "discord") return { content: text };
  if (style === "slack") return { text };
  return { text, station: vars.station, artist: vars.artist, title: vars.title, at: vars.at };
}

/** What a settings summary may show of a webhook URL: never the secret tail. */
function maskUrl(url) {
  const text = String(url || "");
  if (text.length <= 14) return text ? "•".repeat(text.length) : "";
  return `${text.slice(0, 12)}…${text.slice(-4)}`;
}

/**
 * Render and post one announcement.
 *
 * Every failure is described rather than thrown: the caller (a hook or the test
 * endpoint) decides whether to log it, count it, or return it to the console.
 */
async function announce(panel, vars, { force = false, text: preset = "", budget = "track" } = {}) {
  const url = panel.config.get("webhookUrl", "");
  if (!url) return { ok: false, skipped: true, error: "No webhook URL is saved yet." };

  const style = panel.config.get("style", "discord");
  const now = Date.now();

  if (budget === "track" && !force) {
    const minSeconds = Number(panel.config.get("minSeconds", 30)) || 0;
    const last = Number((await panel.state.get("lastSentAt")) ?? 0);
    if (minSeconds > 0 && now - last < minSeconds * 1000) {
      await panel.state.set("skipped", Number((await panel.state.get("skipped")) ?? 0) + 1);
      return { ok: true, skipped: true, error: `Held back: less than ${minSeconds}s since the last post.` };
    }
  }
  if (budget === "stream" && !force) {
    const lastStream = Number((await panel.state.get("lastStreamAt")) ?? 0);
    if (now - lastStream < STREAM_MIN_SECONDS * 1000) {
      return { ok: true, skipped: true, error: "Held back: the stream changed less than a minute ago." };
    }
  }

  // {{artist}} for an untagged track is an empty string, so the template decides
  // how that reads — "🎵 — Title" would be this file's wording, not the author's.
  const text =
    preset ||
    panel.templates.render(panel.config.get("message", "🎵 {{artist}} — {{title}} on {{station}}"), {
      station: vars.station,
      artist: vars.artist || "",
      title: vars.title || "",
      at: vars.at,
    });

  try {
    const res = await panel.fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body(style, text, vars)),
    });
    if (res.ok) {
      await panel.state.set("posted", Number((await panel.state.get("posted")) ?? 0) + 1);
      await panel.state.set("lastSentAt", now);
      if (budget === "stream") await panel.state.set("lastStreamAt", now);
      await panel.state.set("lastText", text);
      return { ok: true, status: res.status, text };
    }
    await panel.state.set("failed", Number((await panel.state.get("failed")) ?? 0) + 1);
    await panel.state.set("lastError", `${res.status} ${res.statusText}`.trim());
    return { ok: false, status: res.status, error: `The endpoint answered ${res.status}.` };
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    await panel.state.set("failed", Number((await panel.state.get("failed")) ?? 0) + 1);
    await panel.state.set("lastError", message);
    return { ok: false, error: message };
  }
}

export default {
  events: {
    track: async ({ stationName, artist, title, panel }) => {
      const result = await announce(panel, {
        station: stationName,
        artist: artist || "",
        title: title || "",
        at: new Date().toISOString(),
      });
      if (result.skipped) return;
      if (result.ok) await panel.log(`announced on ${stationName}: ${result.text}`);
      else await panel.log(`could not announce on ${stationName}: ${result.error}`);
    },

    stream: async ({ stationName, onAir, panel }) => {
      if (!panel.config.get("announceStreams", true)) return;
      const result = await announce(
        panel,
        {
          station: stationName,
          artist: "",
          title: onAir ? "on air" : "off air",
          at: new Date().toISOString(),
        },
        {
          budget: "stream",
          text: onAir ? `🔴 ${stationName} is now on air` : `⚫ ${stationName} has gone off air`,
        }
      );
      if (result.skipped) return;
      if (result.ok) await panel.log(`${stationName} ${onAir ? "went on air" : "went off air"}`);
      else await panel.log(`stream announcement failed for ${stationName}: ${result.error}`);
    },
  },

  /**
   * The console's two calls. `status` sends nothing; `test` sends the real
   * payload once and reports exactly what came back — including the endpoint's
   * own status code, which is the difference between "a URL is saved" and "the
   * URL works".
   */
  request: async (req) => {
    const { panel } = req;

    if (req.path === "status") {
      const url = panel.config.get("webhookUrl", "");
      const [posted, failed, skipped, lastSentAt, lastError] = await Promise.all([
        panel.state.get("posted"),
        panel.state.get("failed"),
        panel.state.get("skipped"),
        panel.state.get("lastSentAt"),
        panel.state.get("lastError"),
      ]);
      return {
        status: 200,
        body: {
          ok: true,
          plugin: "on-air-announcer",
          version: "1.0.0",
          message: url
            ? `Announcing to ${maskUrl(url)}, at most once every ${Number(panel.config.get("minSeconds", 30)) || 0}s.`
            : "Not configured yet: save a webhook URL, then press Test.",
          armed: Boolean(url),
          config: {
            webhookUrl: maskUrl(url),
            style: panel.config.get("style", "discord"),
            minSeconds: Number(panel.config.get("minSeconds", 30)) || 0,
            announceStreams: panel.config.get("announceStreams", true),
            stations: panel.config.stations(),
          },
          sent: { posted: posted ?? 0, failed: failed ?? 0, skipped: skipped ?? 0 },
          lastSentAt: lastSentAt ? new Date(Number(lastSentAt)).toISOString() : null,
          lastError: lastError ?? null,
        },
      };
    }

    if (req.path === "test") {
      // A test posts to a real channel, so it is an admin action — the same
      // standard the console's own buttons keep.
      if (req.userRole !== "admin") {
        return { status: 403, body: { error: "Admin access required." } };
      }
      if (!panel.config.get("webhookUrl", "")) {
        return { status: 400, body: { ok: false, error: "Save a webhook URL first." } };
      }
      const vars = { ...SAMPLE, at: new Date().toISOString() };
      const result = await announce(panel, vars, { force: true });
      await panel.log(`test announcement ${result.ok ? "delivered" : "failed"}`, {
        status: result.status ?? null,
        error: result.error ?? null,
      });
      return {
        status: result.ok ? 200 : 502,
        body: {
          ok: result.ok,
          plugin: "on-air-announcer",
          message: result.ok
            ? `Sent to the webhook (HTTP ${result.status}). It should be in your channel now.`
            : `The webhook refused it: ${result.error}`,
          sent: result.text ?? null,
          sample: SAMPLE,
        },
      };
    }

    return {
      status: 404,
      body: { error: "Unknown path. Try GET /status or GET /test." },
    };
  },
};
