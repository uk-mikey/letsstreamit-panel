/**
 * Now Playing Widget — publish what is playing as public JSON.
 *
 * The panel already answers "what is playing" for anyone who can reach a
 * station's tune-in document, but a station's *own* site usually wants one small
 * poll-able JSON blob it can drop into a footer, an overlay or a bot. This
 * plugin is that blob, and it is deliberately the simplest possible shape:
 *
 *   - **Public, no key.** `GET …/now` is readable by a browser with no session,
 *     which is the whole point — a static site cannot keep a secret. The origin
 *     setting narrows the CORS header, and the answer carries a 15-second cache
 *     header so a CDN absorbs the polling instead of this process.
 *   - **Bounded on purpose.** The panel stores plugin state as one JSON document
 *     that is rewritten on every write, so this keeps the *last few* tracks per
 *     station and a hard cap on how many stations it remembers — never a play
 *     archive. An archive is a database table's job, not a JSON blob's.
 *   - **A station it has not seen is not invented.** The document describes only
 *     stations that have played something (or gone on air) since the plugin was
 *     installed, and says so in `status` rather than presenting an empty list as
 *     if the panel had no stations.
 *
 * @type {import("../../src/lib/plugins").PluginDefinition}
 */

/** Hard caps — see the "bounded on purpose" note above. */
const MAX_STATIONS = 50;
const MAX_HISTORY = 20;

/** How long a reader (or a CDN) may reuse the document. */
const CACHE_SECONDS = 15;

/** The state document's one key: stationId → what we know about it. */
const KEY = "stations";

/** Read the whole map, defending against a state document that is not an object. */
async function readStations(panel) {
  const raw = await panel.state.get(KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw;
}

/**
 * Write one station's entry, keeping the map and each history bounded.
 *
 * The whole document is written on every track event, which is why the caps
 * exist: fifty stations with twenty tracks each is a few tens of kilobytes, and
 * that stays a cheap write forever.
 */
async function writeStation(panel, stationId, stationName, patch) {
  const stations = await readStations(panel);
  const previous = stations[stationId] || {};
  // `patch` may be a function of what was there before, so a track event does not
  // have to read the document twice to prepend to its own history.
  const merged = typeof patch === "function" ? patch(previous) : patch;
  stations[stationId] = {
    id: stationId,
    name: stationName || previous.name || "Station",
    artist: previous.artist || "",
    title: previous.title || "",
    raw: previous.raw || "",
    at: previous.at || null,
    onAir: Boolean(previous.onAir),
    history: Array.isArray(previous.history) ? previous.history.slice(0, MAX_HISTORY) : [],
    ...merged,
  };

  const ids = Object.keys(stations);
  if (ids.length > MAX_STATIONS) {
    // Least recently updated goes first: a station that stopped broadcasting
    // days ago is the one whose widget nobody is looking at.
    ids
      .sort((a, b) => String(stations[a].at || "").localeCompare(String(stations[b].at || "")))
      .slice(0, ids.length - MAX_STATIONS)
      .forEach((id) => delete stations[id]);
  }

  await panel.state.set(KEY, stations);
}

/** The CORS + cache headers every public answer carries. */
function publicHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": String(origin || "").trim() || "*",
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": `public, max-age=${CACHE_SECONDS}`,
  };
}

/** One station's entry, trimmed to what the widget promises a reader. */
function view(station, historySize) {
  const history = (Array.isArray(station.history) ? station.history : []).slice(0, historySize);
  return {
    stationId: station.id,
    station: station.name,
    onAir: Boolean(station.onAir),
    updatedAt: station.at || null,
    current:
      station.title || station.artist
        ? { artist: station.artist || null, title: station.title || "", raw: station.raw || "", playedAt: station.at || null }
        : null,
    history: history.map((row) => ({
      artist: row.artist || null,
      title: row.title || "",
      raw: row.raw || "",
      playedAt: row.at || null,
    })),
  };
}

/**
 * The document, narrowed by an optional `?station=` — an exact id, or a station
 * name compared case-insensitively, because a host writing a footer by hand will
 * type the name far more often than an id.
 */
async function document(panel, wanted) {
  const stations = await readStations(panel);
  const historySize = Math.max(0, Math.min(MAX_HISTORY, Number(panel.config.get("historySize", 5)) || 0));
  const all = Object.values(stations);
  const filter = String(wanted || "").trim().toLowerCase();
  const chosen = filter
    ? all.filter((s) => s.id.toLowerCase() === filter || String(s.name || "").toLowerCase() === filter)
    : all;
  return {
    stations: chosen
      .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))
      .map((s) => view(s, historySize)),
    generatedAt: new Date().toISOString(),
  };
}

export default {
  events: {
    track: async ({ stationId, stationName, raw, artist, title, panel }) => {
      try {
        const at = new Date().toISOString();
        await writeStation(panel, stationId, stationName, (previous) => ({
          artist: artist || "",
          title: title || "",
          raw: raw || "",
          at,
          history: [
            { artist: artist || "", title: title || "", raw: raw || "", at },
            ...(Array.isArray(previous.history) ? previous.history : []),
          ].slice(0, MAX_HISTORY),
        }));
      } catch (err) {
        // The widget is a convenience: a state write that fails must never be the
        // reason a track is not recorded or a broadcast is interrupted.
        await panel.log(`could not remember the track on ${stationName}: ${String(err && err.message ? err.message : err)}`);
      }
    },

    stream: async ({ stationId, stationName, onAir, at, panel }) => {
      try {
        await writeStation(panel, stationId, stationName, { onAir, at: at || new Date().toISOString() });
      } catch (err) {
        await panel.log(`could not note the stream change on ${stationName}: ${String(err && err.message ? err.message : err)}`);
      }
    },
  },

  request: async (req) => {
    const { panel } = req;
    const origin = panel.config.get("corsOrigin", "*");

    // A browser sends OPTIONS before a cross-origin fetch; answering it here is
    // what makes "just fetch it from your website" actually work.
    if (req.method === "OPTIONS") {
      return { status: 204, headers: publicHeaders(origin) };
    }

    if (req.path === "now") {
      const body = await document(panel, req.query.get("station"));
      return { status: 200, headers: publicHeaders(origin), body };
    }

    if (req.path === "status") {
      if (req.userRole !== "admin") {
        return { status: 403, body: { error: "Admin access required." } };
      }
      const stations = await readStations(panel);
      const list = Object.values(stations);
      const newest = list
        .slice()
        .sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")))[0];
      return {
        status: 200,
        body: {
          ok: true,
          plugin: "now-playing-widget",
          version: "1.0.0",
          message: list.length
            ? `Serving ${list.length} station${list.length === 1 ? "" : "s"}; ${newest.name} was updated ${newest.at ? new Date(newest.at).toLocaleString() : "never"}.`
            : "Nothing yet: the widget has not seen a track since it was installed.",
          paths: {
            now: "/api/plugins/now-playing-widget/now",
            one: "/api/plugins/now-playing-widget/now?station=<id or name>",
          },
          config: {
            historySize: Number(panel.config.get("historySize", 5)) || 0,
            corsOrigin: origin,
            stations: panel.config.stations(),
          },
          known: list.map((s) => ({
            stationId: s.id,
            station: s.name,
            onAir: Boolean(s.onAir),
            updatedAt: s.at || null,
            title: s.title || null,
          })),
        },
      };
    }

    if (req.path === "test") {
      if (req.userRole !== "admin") {
        return { status: 403, body: { error: "Admin access required." } };
      }
      const body = await document(panel, null);
      const first = body.stations[0];
      return {
        status: 200,
        body: {
          ok: true,
          plugin: "now-playing-widget",
          message: first
            ? `The widget is serving ${body.stations.length} station${body.stations.length === 1 ? "" : "s"} right now; ${first.station} is playing ${first.current ? `"${first.current.title || first.current.raw}"` : "nothing it has been told about"}.`
            : "The widget answers, but every list is empty: nothing has played since it was installed, so there is nothing to show a website yet.",
          publicUrl: "/api/plugins/now-playing-widget/now",
          document: body,
        },
      };
    }

    return { status: 404, body: { error: "Unknown path. Try GET /now, GET /status or GET /test." } };
  },
};
