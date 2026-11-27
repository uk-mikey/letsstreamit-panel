/**
 * Uptime Heartbeat — a dead man's switch for the panel.
 *
 * An external monitor that polls this panel over HTTP learns one thing: whether
 * the web process answers. It cannot see the scheduler having stopped, the
 * database connection having gone, or the engine bookkeeping having wedged —
 * failures that leave a panel answering 200 while nothing on air happens. This
 * plugin is the other direction: the panel pings *out* on its own schedule, and
 * when the pings stop, the monitor alerts.
 *
 * Three deliberate limits:
 *
 *   - **It never alerts.** Alerting, escalation and on-call rotation are a
 *     service's job (Uptime Kuma, Healthchecks.io, a status page). All this needs
 *     from the operator is one URL.
 *   - **It never retries tightly.** A failed ping is counted and logged; the next
 *     attempt is the next interval, so a monitor that is down cannot become a
 *     load problem for the panel that is trying to tell it so.
 *   - **Its state stays small.** Counters plus a capped per-station map — the
 *     panel rewrites a plugin's whole state document on every write, so this
 *     stays a few kilobytes forever.
 *
 * @type {import("../../src/lib/plugins").PluginDefinition}
 */

/** Per-station counters are capped: the totals are what a monitor reads. */
const MAX_STATIONS = 50;

/** What a settings summary may show of a ping URL: never its secret tail. */
function maskUrl(url) {
  const text = String(url || "");
  if (text.length <= 14) return text ? "•".repeat(text.length) : "";
  return `${text.slice(0, 12)}…${text.slice(-4)}`;
}

/** Read a counter, tolerating a state document written by an older version. */
async function counter(panel, key) {
  return Number((await panel.state.get(key)) ?? 0) || 0;
}

/** The next ping is `everyMinutes` after the last one. */
function dueAt(lastPingAt, everyMinutes) {
  if (!lastPingAt) return null;
  return new Date(Number(lastPingAt) + everyMinutes * 60_000).toISOString();
}

/**
 * Send one heartbeat.
 *
 * Returns what happened rather than throwing: the tick hook logs it, and the
 * `test` endpoint hands the same answer to the console.
 */
async function ping(panel, { force = false } = {}) {
  const url = panel.config.get("pingUrl", "");
  if (!url) return { ok: false, skipped: true, error: "No ping URL is saved yet." };

  const everyMinutes = Math.max(5, Number(panel.config.get("everyMinutes", 60)) || 60);
  const lastPingAt = await counter(panel, "lastPingAt");
  const now = Date.now();

  if (!force && lastPingAt && now - lastPingAt < everyMinutes * 60_000) {
    return { ok: true, skipped: true, error: `Not due for another ${Math.ceil((lastPingAt + everyMinutes * 60_000 - now) / 60_000)} minutes.` };
  }

  const stations = (await panel.state.get("perStation")) || {};
  const body = panel.config.get("includeCounts", true)
    ? {
        at: new Date(now).toISOString(),
        source: "letsstreamit",
        playout: { plays: await counter(panel, "plays"), streams: await counter(panel, "streams") },
        stations: Object.values(stations).map((s) => ({ station: s.name, plays: s.plays })),
      }
    : { at: new Date(now).toISOString(), source: "letsstreamit" };

  try {
    const res = await panel.fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      await panel.state.set("pings", (await counter(panel, "pings")) + 1);
      await panel.state.set("lastPingAt", now);
      await panel.state.set("lastError", "");
      return { ok: true, status: res.status, body };
    }
    await panel.state.set("failures", (await counter(panel, "failures")) + 1);
    await panel.state.set("lastError", `${res.status} ${res.statusText}`.trim());
    return { ok: false, status: res.status, error: `The monitor answered ${res.status}.` };
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    await panel.state.set("failures", (await counter(panel, "failures")) + 1);
    await panel.state.set("lastError", message);
    return { ok: false, error: message };
  }
}

export default {
  events: {
    tick: async ({ panel }) => {
      const result = await ping(panel);
      // The quiet case is the normal case: a tick that is not due says nothing,
      // and logging "not due" every minute would bury the lines that matter.
      if (result.skipped) return;
      if (result.ok) await panel.log(`heartbeat delivered (HTTP ${result.status})`);
      else await panel.log(`heartbeat failed: ${result.error}`);
    },

    stream: async ({ stationName, onAir, panel }) => {
      // Not a heartbeat: this is what gives the ping body something real to say.
      try {
        await panel.state.set("streams", (await counter(panel, "streams")) + 1);
        await panel.state.set("lastTransition", { station: stationName, onAir, at: new Date().toISOString() });
      } catch (err) {
        await panel.log(`could not count the stream change on ${stationName}: ${String(err && err.message ? err.message : err)}`);
      }
    },

    track: async ({ stationId, stationName, panel }) => {
      // Per-station play counts, so a monitor can see one station go quiet while
      // the panel as a whole is clearly alive.
      try {
        await panel.state.set("plays", (await counter(panel, "plays")) + 1);
        const stations = (await panel.state.get("perStation")) || {};
        const previous = stations[stationId] || { name: stationName, plays: 0 };
        stations[stationId] = { name: stationName || previous.name, plays: (previous.plays || 0) + 1 };
        const ids = Object.keys(stations);
        if (ids.length > MAX_STATIONS) {
          // Oldest station names go first — the totals above keep counting either way.
          Object.keys(stations)
            .slice(0, ids.length - MAX_STATIONS)
            .forEach((id) => delete stations[id]);
        }
        await panel.state.set("perStation", stations);
      } catch (err) {
        await panel.log(`could not count the track on ${stationName}: ${String(err && err.message ? err.message : err)}`);
      }
    },
  },

  request: async (req) => {
    const { panel } = req;
    const url = panel.config.get("pingUrl", "");
    const everyMinutes = Math.max(5, Number(panel.config.get("everyMinutes", 60)) || 60);

    if (req.path === "status") {
      if (req.userRole !== "admin") {
        return { status: 403, body: { error: "Admin access required." } };
      }
      const [pings, failures, lastPingAt, lastError, plays, streams] = await Promise.all([
        panel.state.get("pings"),
        panel.state.get("failures"),
        panel.state.get("lastPingAt"),
        panel.state.get("lastError"),
        panel.state.get("plays"),
        panel.state.get("streams"),
      ]);
      const due = dueAt(lastPingAt, everyMinutes);
      return {
        status: 200,
        body: {
          ok: true,
          plugin: "uptime-heartbeat",
          version: "1.0.0",
          message: url
            ? `Pinging ${maskUrl(url)} every ${everyMinutes} minutes.${due ? ` Next due ${new Date(due).toLocaleString()}.` : " No ping has been sent yet — press Test to send the first one."}`
            : "Not configured yet: save the URL your monitor gave you, then press Test.",
          armed: Boolean(url),
          config: {
            pingUrl: maskUrl(url),
            everyMinutes,
            includeCounts: panel.config.get("includeCounts", true),
            stations: panel.config.stations(),
          },
          sent: { pings: pings ?? 0, failures: failures ?? 0 },
          playout: { plays: plays ?? 0, streams: streams ?? 0 },
          lastPingAt: lastPingAt ? new Date(Number(lastPingAt)).toISOString() : null,
          nextPingAt: due,
          lastError: lastError || null,
        },
      };
    }

    if (req.path === "test") {
      // A test pings a real monitor, which may page somebody — admin only.
      if (req.userRole !== "admin") {
        return { status: 403, body: { error: "Admin access required." } };
      }
      if (!url) {
        return { status: 400, body: { ok: false, error: "Save a ping URL first." } };
      }
      const result = await ping(panel, { force: true });
      await panel.log(`test heartbeat ${result.ok ? "delivered" : "failed"}`, {
        status: result.status ?? null,
        error: result.error ?? null,
      });
      return {
        status: result.ok ? 200 : 502,
        body: {
          ok: result.ok,
          plugin: "uptime-heartbeat",
          message: result.ok
            ? `The monitor accepted the heartbeat (HTTP ${result.status}). It should have logged the check just now.`
            : `The monitor refused the heartbeat: ${result.error}`,
          sent: result.body ?? null,
        },
      };
    }

    return { status: 404, body: { error: "Unknown path. Try GET /status or GET /test." } };
  },
};
