/**
 * Repeat Alert — warn when the same track comes back too soon.
 *
 * The failure is quiet and familiar: a playlist repeats a folder, an AutoDJ
 * queue restarts, or a library holds the same file twice. Listeners hear it
 * immediately; nothing in the panel calls it a fault, because a repeat is a
 * perfectly valid track. This plugin is the missing opinion — "that is too
 * soon" — and it is deliberately narrow:
 *
 *   - **Track identity is artist + title, normalised.** Case and surrounding
 *     spaces are irrelevant, so "Artist - Song" and "artist - song " match.
 *     Nothing else is guessed: a remix with a different title is a different
 *     track, which is the honest answer.
 *   - **One cooldown across the panel.** A two-copy loop can produce dozens of
 *     repeats an hour; the cooldown means the first one is the message and the
 *     rest are counted in Status, not posted. Per-station cooldowns would let
 *     five broken stations flood the channel five times as fast.
 *   - **Bounded state.** Only the newest forty tracks per station are kept (and
 *     at most two hundred stations), because the panel rewrites the whole state
 *     document on every write. This is a memory of what just played, not a play
 *     archive — the play history is the panel's job.
 *   - **A test changes nothing.** The Test button posts the real sentence with
 *     sample facts and does not touch a station's memory, so pressing it twice
 *     is safe and the next real repeat still warns.
 *
 * Settings arrive through `panel.config`; everything a hook needs is in its
 * payload. A webhook that is down is a log line and a counter, never an
 * exception that reaches the dispatcher.
 *
 * @type {import("../../src/lib/plugins").PluginDefinition}
 */

/** Hard caps — see the "bounded state" note above. */
const MAX_STATIONS = 200;
const MAX_TRACKS_PER_STATION = 40;

/** What Test posts: plausible facts, clearly a sample in the response. */
const SAMPLE = { station: "Kiosk FM", artist: "The Midnight", title: "Signal", minutes: 4 };

/** The state key holding the per-station memory. */
const KEY = "stations";

/** What a status response may show of a webhook URL: never the secret tail. */
function maskUrl(url) {
  const text = String(url || "");
  if (text.length <= 14) return text ? "•".repeat(text.length) : "";
  return `${text.slice(0, 12)}…${text.slice(-4)}`;
}

/** Artist + title, normalised for comparison (null byte cannot appear in a title). */
function trackKey(artist, title) {
  const a = String(artist || "").trim().toLowerCase();
  const t = String(title || "").trim().toLowerCase();
  if (!t) return "";
  return `${a}\u0000${t}`;
}

/** How a track is shown to a person. */
function trackLabel(artist, title) {
  const a = String(artist || "").trim();
  const t = String(title || "").trim();
  return a ? `${a} — ${t}` : t;
}

/** The payload a webhook expects, as the rest of the store sends it. */
function body(style, text, detail) {
  if (style === "discord") return { content: text };
  if (style === "slack") return { text };
  return { text, station: detail.station, track: detail.track, minutes: detail.minutes, at: detail.at };
}

/** The remembered stations, defending against a state document of the wrong shape. */
async function loadWatch(panel) {
  const raw = await panel.state.get(KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw;
}

/** Save the memory, keeping the station map bounded by how recently we saw it. */
async function saveWatch(panel, watch) {
  const ids = Object.keys(watch);
  if (ids.length > MAX_STATIONS) {
    ids
      .sort((a, b) => Number(watch[a]?.seenAt || 0) - Number(watch[b]?.seenAt || 0))
      .slice(0, ids.length - MAX_STATIONS)
      .forEach((id) => delete watch[id]);
  }
  await panel.state.set(KEY, watch);
}

/** Log a line without letting logging be the thing that breaks a hook. */
async function note(panel, message, data) {
  try {
    await panel.log(message, data);
  } catch {
    /* the console's own line is the record */
  }
}

/**
 * Post one warning. `count` is false for Test: a test must not move the
 * counters or the cooldown, because those are what the next real repeat
 * depends on.
 */
async function post(panel, text, detail, { count = true } = {}) {
  const url = panel.config.get("webhookUrl", "");
  if (!url) return { ok: false, skipped: true, error: "No webhook URL is saved yet." };
  const style = panel.config.get("style", "discord");
  try {
    const res = await panel.fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body(style, text, detail)),
    });
    if (res.ok) {
      if (count) {
        await panel.state.set("warnings", Number((await panel.state.get("warnings")) ?? 0) + 1);
        await panel.state.set("lastWarnAt", Date.now());
        await panel.state.set("lastText", text);
        await panel.state.set("lastError", "");
      }
      return { ok: true, status: res.status, text };
    }
    if (count) {
      await panel.state.set("failed", Number((await panel.state.get("failed")) ?? 0) + 1);
      await panel.state.set("lastError", `${res.status} ${res.statusText}`.trim());
    }
    return { ok: false, status: res.status, error: `The endpoint answered ${res.status}.` };
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    if (count) {
      await panel.state.set("failed", Number((await panel.state.get("failed")) ?? 0) + 1);
      await panel.state.set("lastError", message);
    }
    return { ok: false, error: message };
  }
}

/** The warning sentence for a real repeat, through the host's own template. */
function warningText(panel, station, track, minutes) {
  return panel.templates.render(
    panel.config.get("message", "🔁 {{station}} played {{track}} again after only {{minutes}} minutes"),
    { station, track, minutes: String(minutes) }
  );
}

/** Keep a station's track memory to the newest `MAX_TRACKS_PER_STATION`. */
function trimTracks(tracks) {
  const keys = Object.keys(tracks);
  if (keys.length <= MAX_TRACKS_PER_STATION) return tracks;
  const keep = new Set(
    keys
      .sort((a, b) => Number(tracks[b]?.at || 0) - Number(tracks[a]?.at || 0))
      .slice(0, MAX_TRACKS_PER_STATION)
  );
  for (const key of keys) if (!keep.has(key)) delete tracks[key];
  return tracks;
}

export default {
  events: {
    track: async ({ stationId, stationName, artist, title, panel }) => {
      try {
        if (!stationId) return;
        const key = trackKey(artist, title);
        if (!key) return; // an untitled play cannot be compared with anything

        const now = Date.now();
        const minMinutes = Math.max(1, Number(panel.config.get("minMinutes", 20)) || 20);
        const cooldownMinutes = Math.max(0, Number(panel.config.get("cooldownMinutes", 120)) || 0);
        const watch = await loadWatch(panel);
        const entry = watch[stationId] && typeof watch[stationId] === "object" ? watch[stationId] : {};
        const tracks =
          entry.tracks && typeof entry.tracks === "object" && !Array.isArray(entry.tracks)
            ? entry.tracks
            : {};
        const label = trackLabel(artist, title);
        const previous = tracks[key];

        if (previous && typeof previous.at === "number") {
          const gap = now - previous.at;
          const lastWarnAt = Number((await panel.state.get("lastWarnAt")) ?? 0) || 0;
          const cooling = lastWarnAt > 0 && now - lastWarnAt < cooldownMinutes * 60_000;
          if (gap > 0 && gap <= minMinutes * 60_000 && !cooling) {
            const minutes = Math.max(1, Math.round(gap / 60_000));
            const result = await post(
              panel,
              warningText(panel, stationName || entry.name || "Station", label, minutes),
              {
                station: stationName || entry.name || "Station",
                track: label,
                minutes,
                at: new Date(now).toISOString(),
              }
            );
            if (result.ok) {
              await note(panel, `${stationName}: ${label} returned after ${minutes} minutes — warning sent`);
            } else if (!result.skipped) {
              await note(panel, `${stationName}: repeat warning could not be posted — ${result.error}`);
            }
          }
        }

        tracks[key] = { at: now, label };
        entry.name = stationName || entry.name || "Station";
        entry.tracks = trimTracks(tracks);
        entry.seenAt = now;
        entry.lastTrackAt = now;
        entry.lastTrack = label;
        watch[stationId] = entry;
        await saveWatch(panel, watch);
      } catch (err) {
        await note(panel, `track handling failed: ${String(err && err.message ? err.message : err)}`);
      }
    },
  },

  request: async (req) => {
    const { panel } = req;

    if (req.path === "status") {
      if (req.userRole !== "admin") {
        return { status: 403, body: { error: "Admin access required." } };
      }
      const [watch, warnings, failed, lastWarnAt, lastError, lastText] = await Promise.all([
        loadWatch(panel),
        panel.state.get("warnings"),
        panel.state.get("failed"),
        panel.state.get("lastWarnAt"),
        panel.state.get("lastError"),
        panel.state.get("lastText"),
      ]);
      const url = panel.config.get("webhookUrl", "");
      const minMinutes = Math.max(1, Number(panel.config.get("minMinutes", 20)) || 20);
      const cooldownMinutes = Math.max(0, Number(panel.config.get("cooldownMinutes", 120)) || 0);
      const style = panel.config.get("style", "discord");
      const message = panel.config.get("message", "🔁 {{station}} played {{track}} again after only {{minutes}} minutes");
      const watched = Object.entries(watch)
        .map(([id, entry]) => ({
          stationId: id,
          station: entry?.name || id,
          lastTrack: entry?.lastTrack || null,
          lastTrackAt: entry?.lastTrackAt ? new Date(entry.lastTrackAt).toISOString() : null,
          tracksRemembered: entry?.tracks ? Object.keys(entry.tracks).length : 0,
        }))
        .sort((a, b) => String(b.lastTrackAt || "").localeCompare(String(a.lastTrackAt || "")))
        .slice(0, 25);

      return {
        status: 200,
        body: {
          ok: true,
          plugin: "repeat-alert",
          version: "1.0.0",
          message: url
            ? `Watching ${Object.keys(watch).length} station${Object.keys(watch).length === 1 ? "" : "s"}; a track that returns within ${minMinutes} minutes is posted to ${maskUrl(url)}, at most once every ${cooldownMinutes} minutes.`
            : "Not configured yet: save a webhook URL, then press Test.",
          armed: Boolean(url),
          config: {
            webhookUrl: maskUrl(url),
            style,
            minMinutes,
            cooldownMinutes,
            message,
            stations: panel.config.stations(),
          },
          watching: watched,
          sent: { warnings: warnings ?? 0, failed: failed ?? 0 },
          lastWarnAt: lastWarnAt ? new Date(Number(lastWarnAt)).toISOString() : null,
          lastText: lastText || null,
          lastError: lastError || null,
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
      const text = warningText(panel, SAMPLE.station, trackLabel(SAMPLE.artist, SAMPLE.title), SAMPLE.minutes);
      const result = await post(
        panel,
        text,
        {
          station: SAMPLE.station,
          track: trackLabel(SAMPLE.artist, SAMPLE.title),
          minutes: SAMPLE.minutes,
          at: new Date().toISOString(),
        },
        { count: false }
      );
      return {
        status: result.ok ? 200 : 502,
        body: {
          ok: result.ok,
          plugin: "repeat-alert",
          message: result.ok
            ? `Sent to the webhook (HTTP ${result.status}). It should be in your channel now.`
            : `The webhook refused it: ${result.error}`,
          sent: result.text ?? null,
          sample: SAMPLE,
          note: "A test does not remember the sample track or move the cooldown, so the next real repeat still warns.",
        },
      };
    }

    return { status: 404, body: { error: "Unknown path. Try GET /status or GET /test." } };
  },
};
