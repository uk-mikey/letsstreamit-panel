/**
 * Playout Log — what each station actually broadcast, kept and served as CSV.
 *
 * A royalty return wants a timestamp and a title per play, and the panel's own
 * history is per-station and UI-shaped. This plugin is the boring, dependable
 * half of that problem: append a row for every track, trim the log to something
 * a JSONB document can hold, and print the whole thing as CSV on demand.
 *
 * The design decisions worth knowing before you copy this file:
 *
 *   - **One state document, deliberately.** Every `panel.state.set` rewrites the
 *     plugin's whole JSONB row, so logging per-key would buy nothing and one
 *     document is easier to reason about: `{ "<stationId>": { name, plays } }`
 *     with `plays` capped at `keep`.
 *   - **No log line per play.** The state *is* the record; a plugin log line for
 *     every track would bury everything else in Admin → Plugins (it keeps the
 *     newest 200 lines per plugin). Only a test and a prune say anything.
 *   - **The CSV is quoted by hand.** `csvCell` quotes every value and doubles
 *     internal quotes, so a title with a comma — or a `"` — survives Excel,
 *     LibreOffice and Google Sheets without a column shifting.
 *   - **Both zones in every row.** `played_at_iso` is UTC; `played_at_local` is
 *     the server's clock with its offset spelled out. A return that has to line
 *     up with a schedule needs the second one, and a return that has to be
 *     unambiguous needs the first, so the file carries both and the setting only
 *     decides which is in the station's own time.
 *
 * @type {import("../../src/lib/plugins").PluginDefinition}
 */

/** The one state key: station id → { name, plays }. */
const STATE_KEY = "stations";

/** The same bounds the catalog declares — enforced here too, whatever is saved. */
const MIN_KEEP = 50;
const MAX_KEEP = 2000;
const DEFAULT_KEEP = 500;

/** A station that has not played anything for this long leaves the log. */
const PRUNE_DAYS = 30;

/** How many plays `GET /recent` hands back per station. */
const RECENT_LIMIT = 25;

/** How many rows one export may ever carry, whatever `?limit` asks for. */
const CSV_HEADER = "station_slug_or_id,played_at_iso,played_at_local,artist,title,raw";

/** The row `test` records, so an export can be looked at before going live. */
const SAMPLE = {
  stationId: "sample",
  stationName: "Sample playout (test)",
  artist: "The Meters",
  title: "Cissy Strut",
  raw: "The Meters - Cissy Strut",
};

/** Keep within the declared bounds even if the stored value is nonsense. */
function clampKeep(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_KEEP;
  return Math.min(MAX_KEEP, Math.max(MIN_KEEP, n));
}

/** One CSV field: always quoted, internal quotes doubled. */
function csvCell(value) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

/** `+02:00` for a date's own zone. */
function offsetLabel(date) {
  const minutes = -date.getTimezoneOffset();
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

/**
 * The two time columns for one play: the instant in UTC, and the same instant on
 * the server's clock with its offset attached, so neither can be misread.
 */
function stamps(ms, zone) {
  const date = new Date(ms);
  const iso = date.toISOString();
  if (zone === "local") {
    // Shifting by the offset and reading the UTC fields is how a server-side
    // wall clock is rendered without a locale database.
    const shifted = new Date(ms - date.getTimezoneOffset() * 60_000);
    const clock = shifted.toISOString().slice(0, 19).replace("T", " ");
    return { iso, local: `${clock} ${offsetLabel(date)}` };
  }
  return { iso, local: `${iso.slice(0, 19).replace("T", " ")} +00:00` };
}

/** The zone in force: the query's `?zone=` if it is one of the two, else the setting. */
function zoneFor(panel, query) {
  const asked = String(query?.get("zone") ?? "").toLowerCase();
  if (asked === "local" || asked === "utc") return asked;
  return panel.config.get("defaultZone", "utc") === "local" ? "local" : "utc";
}

/** The log document, defended against a row that was hand-edited into nonsense. */
async function readLog(panel) {
  const doc = await panel.state.get(STATE_KEY);
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return {};
  return doc;
}

/** The plays a station's entry holds, oldest first. */
function playsOf(doc, stationId) {
  const entry = doc[stationId];
  const plays = entry && typeof entry === "object" && Array.isArray(entry.plays) ? entry.plays : [];
  return plays.filter((p) => p && typeof p === "object" && typeof p.at === "string");
}

/**
 * Append one play and trim the station to `keep`. The oldest rows go first: a
 * return is filed for the period just gone, not for last year.
 */
async function addPlay(panel, station, play, keep) {
  const doc = await readLog(panel);
  const entry = doc[station.id] && typeof doc[station.id] === "object" ? doc[station.id] : { name: "", plays: [] };
  const plays = Array.isArray(entry.plays) ? entry.plays : [];
  plays.push(play);
  entry.name = station.name || entry.name || "";
  entry.plays = plays.slice(-keep);
  doc[station.id] = entry;
  await panel.state.set(STATE_KEY, doc);
  return entry.plays.length;
}

/** Every row an export would contain, newest first. */
function exportRows(doc, { stationId, limit, zone }) {
  const rows = [];
  const max = Number.isFinite(limit) && limit > 0 ? limit : Number.MAX_SAFE_INTEGER;
  for (const [id, entry] of Object.entries(doc)) {
    if (stationId && id !== stationId) continue;
    for (const play of playsOf(doc, id)) {
      const ms = Date.parse(play.at);
      if (!Number.isFinite(ms)) continue;
      rows.push({
        id,
        ms,
        artist: typeof play.artist === "string" ? play.artist : "",
        title: typeof play.title === "string" ? play.title : "",
        raw: typeof play.raw === "string" ? play.raw : "",
        zone,
      });
    }
  }
  rows.sort((a, b) => b.ms - a.ms);
  return rows.slice(0, max);
}

/** One CSV line for a row. */
function csvLine(row) {
  const time = stamps(row.ms, row.zone);
  return [
    csvCell(row.id),
    csvCell(time.iso),
    csvCell(time.local),
    csvCell(row.artist),
    csvCell(row.title),
    csvCell(row.raw),
  ].join(",");
}

/** What the console's status panel reads, so the wording lives in one place. */
function stationCounts(doc) {
  return Object.entries(doc)
    .map(([id, entry]) => {
      const plays = playsOf(doc, id);
      return {
        id,
        name: entry && typeof entry.name === "string" ? entry.name : "",
        plays: plays.length,
        oldest: plays.length ? plays[0].at : null,
        newest: plays.length ? plays[plays.length - 1].at : null,
      };
    })
    .sort((a, b) => b.plays - a.plays);
}

export default {
  events: {
    track: async ({ stationId, stationName, artist, title, raw, panel }) => {
      if (!stationId) return;
      try {
        // A stream that reports no tags at all is a live show or a jingle; an
        // operator filing a return may not want those rows, and this is the
        // switch that decides it.
        if (!panel.config.get("includeUntagged", true) && !artist && !title) return;
        const keep = clampKeep(panel.config.get("keep", DEFAULT_KEEP));
        await addPlay(
          panel,
          { id: stationId, name: stationName },
          {
            at: new Date().toISOString(),
            artist: String(artist ?? "").slice(0, 200),
            title: String(title ?? "").slice(0, 200),
            raw: String(raw ?? "").slice(0, 300),
          },
          keep
        );
      } catch (err) {
        // A log that cannot be written must not stop a broadcast.
        await panel.log(`could not record a play on ${stationName}: ${String(err && err.message ? err.message : err)}`);
      }
    },

    /**
     * Housekeeping, once a minute. Two jobs, one write: drop stations that have
     * been quiet for a month (they are in the log because they once played
     * something, not because anybody is reporting on them), and re-trim any
     * station whose entry is longer than the configured `keep` — which is what
     * happens when an admin lowers the setting.
     */
    tick: async ({ at, panel }) => {
      try {
        const keep = clampKeep(panel.config.get("keep", DEFAULT_KEEP));
        const doc = await readLog(panel);
        const cutoff = Date.parse(at) - PRUNE_DAYS * 24 * 60 * 60 * 1000;
        let dropped = 0;
        let trimmed = 0;
        for (const [id, entry] of Object.entries(doc)) {
          const plays = playsOf(doc, id);
          const newest = plays.length ? Date.parse(plays[plays.length - 1].at) : NaN;
          if (!Number.isFinite(newest) || newest < cutoff) {
            delete doc[id];
            dropped += 1;
            continue;
          }
          if (plays.length > keep) {
            doc[id] = { ...(entry && typeof entry === "object" ? entry : {}), plays: plays.slice(-keep) };
            trimmed += 1;
          }
        }
        if (dropped || trimmed) {
          await panel.state.set(STATE_KEY, doc);
          if (dropped) await panel.log(`${dropped} station(s) quiet for ${PRUNE_DAYS} days left the playout log`);
        }
      } catch (err) {
        await panel.log(`log housekeeping failed: ${String(err && err.message ? err.message : err)}`);
      }
    },
  },

  /**
   * The console's handle on the log: an export you can download, a peek at what
   * is held, and a test that writes one visible sample row.
   */
  request: async (req) => {
    const { panel } = req;

    if (req.path === "export.csv" || req.path === "export") {
      const stationId = String(req.query.get("station") ?? "").trim();
      const keep = clampKeep(panel.config.get("keep", DEFAULT_KEEP));
      const asked = Math.floor(Number(req.query.get("limit")));
      const limit = Number.isFinite(asked) && asked > 0 ? Math.min(asked, keep) : keep;
      const zone = zoneFor(panel, req.query);
      const doc = await readLog(panel);
      const rows = exportRows(doc, { stationId, limit, zone });
      const filename = stationId ? `playout-${stationId.slice(0, 8)}.csv` : "playout-log.csv";
      return {
        status: 200,
        contentType: "text/csv; charset=utf-8",
        headers: {
          "Content-Disposition": `attachment; filename="${filename}"`,
          // A log is a report, and a cached report is a wrong report.
          "Cache-Control": "no-store",
        },
        body: [CSV_HEADER, ...rows.map(csvLine)].join("\n") + "\n",
      };
    }

    if (req.path === "recent") {
      const doc = await readLog(panel);
      const zone = zoneFor(panel, req.query);
      const stations = stationCounts(doc).map((station) => ({
        id: station.id,
        name: station.name,
        plays: station.plays,
        recent: playsOf(doc, station.id)
          .slice(-RECENT_LIMIT)
          .reverse()
          .map((play) => {
            const ms = Date.parse(play.at);
            const time = stamps(ms, zone);
            return {
              at: play.at,
              at_local: time.local,
              artist: play.artist ?? "",
              title: play.title ?? "",
              raw: play.raw ?? "",
            };
          }),
      }));
      return {
        status: 200,
        body: {
          ok: true,
          plugin: "playout-log",
          version: "1.0.0",
          message: stations.length
            ? `The newest ${RECENT_LIMIT} plays on each of ${stations.length} station(s).`
            : "Nothing has been logged yet.",
          zone,
          stations,
        },
      };
    }

    if (req.path === "status") {
      const keep = clampKeep(panel.config.get("keep", DEFAULT_KEEP));
      const doc = await readLog(panel);
      const stations = stationCounts(doc);
      const held = stations.reduce((total, station) => total + station.plays, 0);
      const fileName = "playout-log.csv";
      return {
        status: 200,
        body: {
          ok: true,
          plugin: "playout-log",
          version: "1.0.0",
          message: held
            ? `Holding ${held} play(s) across ${stations.length} station(s); an export is ${fileName} with ${held} row(s).`
            : "Nothing logged yet — the log fills as stations broadcast.",
          armed: true,
          config: {
            keep,
            includeUntagged: panel.config.get("includeUntagged", true),
            defaultZone: panel.config.get("defaultZone", "utc") === "local" ? "local" : "utc",
          },
          csv: { file: fileName, header: CSV_HEADER, rows: held },
          totals: {
            stations: stations.length,
            plays: held,
            oldest: stations.reduce((oldest, station) => {
              if (!station.oldest) return oldest;
              return !oldest || station.oldest < oldest ? station.oldest : oldest;
            }, null),
          },
          stations,
        },
      };
    }

    if (req.path === "test") {
      // Recording a sample row is harmless, but it changes a report — and every
      // other action in this console is an admin action, so this one is too.
      if (req.userRole !== "admin") {
        return { status: 403, body: { error: "Admin access required." } };
      }
      const keep = clampKeep(panel.config.get("keep", DEFAULT_KEEP));
      const now = Date.now();
      // The sample station holds exactly one row, replaced on every test, so
      // pressing Test five times does not put five fake plays in the export.
      const doc = await readLog(panel);
      doc[SAMPLE.stationId] = {
        name: SAMPLE.stationName,
        plays: [
          {
            at: new Date(now).toISOString(),
            artist: SAMPLE.artist,
            title: SAMPLE.title,
            raw: SAMPLE.raw,
          },
        ],
      };
      await panel.state.set(STATE_KEY, doc);

      const zone = zoneFor(panel, req.query);
      const rows = exportRows(doc, { stationId: "", limit: keep, zone });
      const sampleRow = csvLine({
        id: SAMPLE.stationId,
        ms: now,
        zone,
        artist: SAMPLE.artist,
        title: SAMPLE.title,
        raw: SAMPLE.raw,
      });
      await panel.log(`sample play recorded for ${SAMPLE.stationName}`);
      return {
        status: 200,
        body: {
          ok: true,
          plugin: "playout-log",
          message: `Recorded one sample play. An export would now hold ${rows.length} row(s) — including this one, filed under the station "${SAMPLE.stationId}".`,
          detail: { header: CSV_HEADER, row: sampleRow, rows: rows.length, zone, keep },
        },
      };
    }

    return {
      status: 404,
      body: {
        error: "Unknown path. Try GET /status, GET /export.csv, GET /recent or GET /test.",
      },
    };
  },
};
