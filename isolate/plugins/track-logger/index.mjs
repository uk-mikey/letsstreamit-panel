/**
 * Track Logger — the smallest complete plugin.
 *
 * A plugin entry is a self-contained ES module with a **default export**: the
 * definition object. It must not import anything — not even a node built-in —
 * because the loader imports it with plain Node, outside Next's bundle graph;
 * the panel hands each hook its `panel` api in the payload instead.
 *
 * Logs every broadcast track and every stream start/stop, and keeps counters in
 * namespaced state. Demonstrates the event hooks (`track`, `stream`, `tick`) and
 * the `panel` api (`log`, `state`).
 *
 * Files: plugin.json (identity and permissions), catalog.json (how the store
 * describes it), index.mjs (this file). Copy the folder, rename the id in both
 * manifests, and you have a new plugin.
 *
 * ## Why the counters and not a log of tracks
 *
 * `panel.state.set` rewrites this plugin's whole JSONB document, so state is for
 * counters and small summaries. A per-station tally is exactly that; keeping the
 * tracks themselves would grow the document with every song, which is why the
 * shipped `playout-log` plugin keeps only a bounded rolling window and says so.
 *
 * @type {import("../../src/lib/plugins").PluginDefinition}
 */

/** Read one counter, tolerating the `null` a key that was never written gets. */
async function counter(panel, key) {
  return Number((await panel.state.get(key)) ?? 0) || 0;
}

export default {
  events: {
    track: async ({ stationName, artist, title, panel }) => {
      await panel.log(`[${stationName}] now playing: ${artist ? `${artist} — ` : ""}${title}`);

      // State is namespaced to this plugin and survives restarts (JSONB row).
      await panel.state.set("tracks_seen", (await counter(panel, "tracks_seen")) + 1);

      // Which station the count came from is the part that makes a log usable on
      // a panel with more than one station, so it is kept per station as well.
      const byStation = (await panel.state.get("by_station")) ?? {};
      byStation[stationName] = Number(byStation[stationName] ?? 0) + 1;
      await panel.state.set("by_station", byStation);
      await panel.state.set("last_track_at", new Date().toISOString());
    },

    stream: async ({ stationName, onAir, at, panel }) => {
      await panel.state.set("stream_events", (await counter(panel, "stream_events")) + 1);
      await panel.log(`[${stationName}] stream ${onAir ? "started" : "stopped"} at ${at}`);
    },

    tick: async ({ at, panel }) => {
      // Keep the heartbeat light: one log line per hour, not per minute.
      const minute = new Date(at).getUTCMinutes();
      if (minute === 0) await panel.log(`hourly tick at ${at}`);
    },
  },

  /**
   * The console's two calls. A Developer example has no settings, so `status`
   * has nothing to configure and says so, and `test` writes the one log line an
   * author needs to see to know the plugin is loaded and its state works.
   */
  request: async (req) => {
    const { panel } = req;

    if (req.path === "status") {
      const [tracks, streams, byStation, lastTrackAt] = await Promise.all([
        counter(panel, "tracks_seen"),
        counter(panel, "stream_events"),
        panel.state.get("by_station"),
        panel.state.get("last_track_at"),
      ]);
      return {
        status: 200,
        body: {
          ok: true,
          plugin: "track-logger",
          version: "1.0.0",
          message: `Logging tracks and stream changes. ${tracks} track${tracks === 1 ? "" : "s"} seen so far.`,
          // No settings on purpose: this plugin demonstrates the hooks, and a
          // form here would suggest it does something for listeners.
          config: {},
          settings: "This example declares no settings — its catalog.json has an empty fields list.",
          counters: { tracks, streamEvents: streams },
          byStation: byStation ?? {},
          lastTrackAt: lastTrackAt ?? null,
        },
      };
    }

    if (req.path === "test") {
      if (req.userRole !== "admin") {
        return { status: 403, body: { error: "Admin access required." } };
      }
      const tests = (await counter(panel, "tests")) + 1;
      await panel.state.set("tests", tests);
      await panel.log(`test pressed in the console (run ${tests})`);
      return {
        status: 200,
        body: {
          ok: true,
          plugin: "track-logger",
          message: `Logged a test line and stored the counter — press Test again to watch it climb (${tests}).`,
          detail: { tests, where: "The newest log line is the one this test just wrote." },
        },
      };
    }

    return { status: 404, body: { error: "Unknown path. Try GET /status or GET /test." } };
  },
};
