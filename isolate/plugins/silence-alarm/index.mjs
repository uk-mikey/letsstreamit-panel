/**
 * Silence Alarm — tell somebody when an on-air station stops playing.
 *
 * The failure this exists for is the one nobody sees: the engine is running, the
 * stream answers, the panel shows the station as live, and nothing is playing —
 * or one stuck file loops until a listener writes in. Nothing in the panel
 * notices, because nothing is *broken*; the station simply went quiet.
 *
 * The only honest signal is the play history, so that is what this watches:
 * every track updates a station's last-seen time, the stream events say whether
 * it is meant to be on the air at all, and one 60-second check decides whether a
 * warning is due.
 *
 * Three things it deliberately does **not** do:
 *
 *   - **It does not warn every minute.** A fault that lasts six hours is one
 *     warning, not three hundred and sixty: `warnedAt` is set when the alarm
 *     fires and stays set while the station is quiet.
 *   - **It does not cry wolf about a station that was never on.** A station it
 *     has never seen play anything is not "silent" — there is nothing to judge.
 *   - **It does not decide for a station outside its scope.** A plugin installed
 *     for some accounts only hears about those stations' events, and the tick
 *     check filters by the same list, so narrowing the scope later cannot leave a
 *     forgotten station producing alarms.
 *
 * Settings come from Admin → Plugins through `panel.config` (nothing is read
 * from disk or the environment), the api arrives in every payload, and every
 * hook is wrapped so that a webhook that is down is a log line rather than a
 * broken broadcast.
 *
 * @type {import("../../src/lib/plugins").PluginDefinition}
 */

/** What the Test button sends — the shape of a real warning, with invented facts. */
const SAMPLE = { station: "Kiosk FM", minutes: 12 };

const MINUTE = 60_000;
/** A station nobody has heard from in a week is not being watched, it is residue. */
const PRUNE_AFTER_MS = 7 * 24 * 60 * MINUTE;
/** The watch list is bounded: a panel with thousands of stations still fits. */
const MAX_STATIONS = 200;

/** The body a webhook expects, as everywhere else: Discord `content`, Slack `text`. */
function body(style, text, detail) {
  if (style === "discord") return { content: text };
  if (style === "slack") return { text };
  return { text, station: detail.station, minutes: detail.minutes, kind: detail.kind, at: detail.at };
}

/** What a status response may show of a webhook URL: never the secret tail. */
function maskUrl(url) {
  const text = String(url || "");
  if (text.length <= 14) return text ? "•".repeat(text.length) : "";
  return `${text.slice(0, 12)}…${text.slice(-4)}`;
}

/**
 * Log a line, and never let logging be the thing that breaks a hook — a plugin
 * that throws into the dispatcher is a plugin the panel has to work around.
 */
async function note(panel, message, data) {
  try {
    await panel.log(message, data);
  } catch {
    /* the log is a courtesy; the panel's own console line is the record */
  }
}

/**
 * The watch list. State is JSONB written by the panel, so its shape is checked
 * rather than trusted: a list that has been edited, restored from an old backup
 * or opened by hand becomes an empty list, not a crash on the next tick.
 */
async function loadWatch(panel) {
  const raw = await panel.state.get("stations");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw;
}

async function saveWatch(panel, watch) {
  await panel.state.set("stations", watch);
}

function minutesSince(from, now) {
  return Math.max(0, Math.round((now - from) / MINUTE));
}

/** A fresh entry for a station we have just met. */
function entryFor(name, now) {
  return { name, lastTrackAt: null, onAir: null, offSince: null, warnedAt: null, warnedKind: null, lastSeenAt: now };
}

/** Post one line. Every failure is described, never thrown at the caller. */
async function post(panel, text, detail) {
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
      await panel.state.set("posted", Number((await panel.state.get("posted")) ?? 0) + 1);
      await panel.state.set("lastPostedAt", Date.now());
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

/** The warning sentence for a station that is on the air but quiet. */
function silenceText(panel, entry, minutes, at) {
  return panel.templates.render(
    panel.config.get("message", "⚠️ {{station}} has been silent for {{minutes}} minutes"),
    { station: entry.name, minutes: String(minutes), at }
  );
}

/**
 * What is due for one station right now, or nothing.
 *
 * `onAir === null` means the plugin has never seen this station's engine start
 * or stop — it was installed while the station was already up. Tracks are then
 * the only evidence, and a station that has played and gone quiet is exactly
 * what a watchdog should report.
 */
function verdict(entry, { quietMinutes, alertOnOffAir, now }) {
  const quietMs = Math.max(1, Number(quietMinutes) || 10) * MINUTE;
  if (entry.onAir === false) {
    if (!alertOnOffAir) return null;
    const since = entry.offSince ?? entry.lastTrackAt ?? null;
    if (since && now - since >= quietMs) return { kind: "off-air", minutes: minutesSince(since, now) };
    return null;
  }
  if (!entry.lastTrackAt) return null; // never played since it was installed: nothing to judge
  if (now - entry.lastTrackAt >= quietMs) return { kind: "silence", minutes: minutesSince(entry.lastTrackAt, now) };
  return null;
}

/** The warning line for a verdict: the host's template for silence, ours for off air. */
function warningText(panel, entry, action, at) {
  if (action.kind === "silence") return silenceText(panel, entry, action.minutes, at);
  return `🔌 ${entry.name} has been off air for ${action.minutes} minutes`;
}

export default {
  events: {
    track: async ({ stationId, stationName, title, panel }) => {
      try {
        if (!stationId) return;
        const now = Date.now();
        const watch = await loadWatch(panel);
        const entry = watch[stationId] ?? entryFor(stationName, now);
        entry.name = stationName || entry.name;
        entry.lastTrackAt = now;
        entry.lastSeenAt = now;

        // A track is the end of a silence, whichever kind of warning was standing.
        if (entry.warnedAt) {
          const stood = minutesSince(entry.warnedAt, now);
          const kind = entry.warnedKind ?? "silence";
          entry.warnedAt = null;
          entry.warnedKind = null;
          const template = String(panel.config.get("recoveryMessage", "")).trim();
          if (template) {
            const text = panel.templates.render(template, {
              station: entry.name,
              minutes: String(stood),
              at: new Date(now).toISOString(),
            });
            const result = await post(panel, text, {
              station: entry.name,
              minutes: stood,
              kind: "recovery",
              at: new Date(now).toISOString(),
            });
            if (!result.ok && !result.skipped) {
              await note(panel, `recovery line for ${entry.name} could not be posted: ${result.error}`);
            }
          }
          await note(panel, `${entry.name} is playing again after ${stood} minutes (${kind} warning ended)`, {
            title: title || null,
          });
        }

        watch[stationId] = entry;
        await saveWatch(panel, watch);
      } catch (err) {
        await note(panel, `track handling failed: ${String(err && err.message ? err.message : err)}`);
      }
    },

    stream: async ({ stationId, stationName, onAir, at, panel }) => {
      try {
        if (!stationId) return;
        const now = Date.now();
        const watch = await loadWatch(panel);
        const entry = watch[stationId] ?? entryFor(stationName, now);
        entry.name = stationName || entry.name;
        entry.lastSeenAt = now;
        entry.onAir = Boolean(onAir);

        if (onAir) {
          entry.offSince = null;
          // Only an off-air warning is closed by the engine coming back; a
          // silence warning waits for the first track, because a running engine
          // with nothing playing is the fault itself.
          if (entry.warnedAt && entry.warnedKind === "off-air") {
            const stood = minutesSince(entry.warnedAt, now);
            entry.warnedAt = null;
            entry.warnedKind = null;
            const template = String(panel.config.get("recoveryMessage", "")).trim();
            if (template) {
              const text = panel.templates.render(template, {
                station: entry.name,
                minutes: String(stood),
                at,
              });
              const result = await post(panel, text, { station: entry.name, minutes: stood, kind: "recovery", at });
              if (!result.ok && !result.skipped) {
                await note(panel, `recovery line for ${entry.name} could not be posted: ${result.error}`);
              }
            }
            await note(panel, `${entry.name} is back on the air after ${stood} minutes off`);
          }
        } else if (!entry.offSince) {
          entry.offSince = now;
        }

        watch[stationId] = entry;
        await saveWatch(panel, watch);
      } catch (err) {
        await note(panel, `stream event handling failed: ${String(err && err.message ? err.message : err)}`);
      }
    },

    /**
     * The check itself. One pass a minute: prune what nobody has heard from, then
     * ask each station whether a warning is due. The watch list is written once,
     * after every station has been considered, so a minute's work is one write.
     */
    tick: async ({ at, panel }) => {
      try {
        const now = Date.now();
        const watch = await loadWatch(panel);
        const quietMinutes = Number(panel.config.get("quietMinutes", 10)) || 10;
        const alertOnOffAir = panel.config.get("alertOnOffAir", true);
        const scoped = panel.config.stations();

        let changed = false;
        for (const [id, entry] of Object.entries(watch)) {
          if (!entry || typeof entry !== "object") {
            delete watch[id];
            changed = true;
            continue;
          }
          // Residue: a station that left the install, or that nobody has heard
          // from in a week, is not being monitored any more.
          if (typeof entry.lastSeenAt === "number" && now - entry.lastSeenAt > PRUNE_AFTER_MS) {
            delete watch[id];
            changed = true;
            continue;
          }
          // The scope is applied here as well as by the dispatcher: narrowing a
          // plugin's stations must also narrow what its own timer reports.
          if (scoped.length > 0 && !scoped.includes(id)) continue;
          if (entry.warnedAt) continue; // one warning per quiet spell

          const action = verdict(entry, { quietMinutes, alertOnOffAir, now });
          if (!action) continue;
          const result = await post(panel, warningText(panel, entry, action, at), {
            station: entry.name,
            minutes: action.minutes,
            kind: action.kind,
            at,
          });
          if (result.skipped) continue; // no webhook saved yet — nothing to alarm
          entry.warnedAt = now;
          entry.warnedKind = action.kind;
          changed = true;
          await note(
            panel,
            result.ok
              ? `${entry.name}: ${action.kind} warning sent (${action.minutes} minutes)`
              : `${entry.name}: ${action.kind} warning could not be posted — ${result.error}`
          );
        }

        const ids = Object.keys(watch);
        if (ids.length > MAX_STATIONS) {
          ids
            .sort((a, b) => (watch[a]?.lastSeenAt ?? 0) - (watch[b]?.lastSeenAt ?? 0))
            .slice(0, ids.length - MAX_STATIONS)
            .forEach((id) => delete watch[id]);
          changed = true;
        }

        if (changed) await saveWatch(panel, watch);
      } catch (err) {
        await note(panel, `silence check failed: ${String(err && err.message ? err.message : err)}`);
      }
    },
  },

  /**
   * The console's two calls: `status` reports, `test` really sends. Test is
   * admin-only because it posts into a channel real people read.
   */
  request: async (req) => {
    const { panel } = req;

    if (req.path === "status") {
      const url = panel.config.get("webhookUrl", "");
      const watch = await loadWatch(panel);
      const now = Date.now();
      const scoped = panel.config.stations();
      const inScope = Object.entries(watch).filter(([id]) => scoped.length === 0 || scoped.includes(id));
      // The count is of everything being watched; the list is capped, because a
      // status response is read by a human and not exported anywhere.
      const watching = inScope
        .map(([id, entry]) => ({
          stationId: id,
          station: entry?.name || id,
          onAir: entry?.onAir ?? null,
          silentMinutes: entry?.lastTrackAt ? minutesSince(entry.lastTrackAt, now) : null,
          warned: Boolean(entry?.warnedAt),
          warnedFor: entry?.warnedAt ? minutesSince(entry.warnedAt, now) : null,
        }))
        .sort((a, b) => (b.silentMinutes ?? -1) - (a.silentMinutes ?? -1))
        .slice(0, 25);

      const [posted, failed, lastError, lastPostedAt] = await Promise.all([
        panel.state.get("posted"),
        panel.state.get("failed"),
        panel.state.get("lastError"),
        panel.state.get("lastPostedAt"),
      ]);

      return {
        status: 200,
        body: {
          ok: true,
          plugin: "silence-alarm",
          version: "1.0.0",
          message: url
            ? `Watching ${inScope.length} station${inScope.length === 1 ? "" : "s"}; warnings go to ${maskUrl(url)} after ${Number(panel.config.get("quietMinutes", 10)) || 10} minutes of silence.`
            : "Not configured yet: save a webhook URL, then press Test.",
          armed: Boolean(url),
          config: {
            webhookUrl: maskUrl(url),
            style: panel.config.get("style", "discord"),
            quietMinutes: Number(panel.config.get("quietMinutes", 10)) || 10,
            alertOnOffAir: panel.config.get("alertOnOffAir", true),
            recovery: Boolean(String(panel.config.get("recoveryMessage", "")).trim()),
            stations: scoped,
          },
          watching,
          sent: { posted: posted ?? 0, failed: failed ?? 0 },
          lastPostedAt: lastPostedAt ? new Date(Number(lastPostedAt)).toISOString() : null,
          lastError: lastError ?? null,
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
      const at = new Date().toISOString();
      // The sample is rendered through the host's own template, so the test shows
      // exactly the sentence a real silence would send — not a developer's idea
      // of it.
      const text = panel.templates.render(
        panel.config.get("message", "⚠️ {{station}} has been silent for {{minutes}} minutes"),
        { station: SAMPLE.station, minutes: String(SAMPLE.minutes), at }
      );
      const result = await post(panel, text, {
        station: SAMPLE.station,
        minutes: SAMPLE.minutes,
        kind: "silence",
        at,
      });
      await note(panel, `test warning ${result.ok ? "delivered" : "failed"}`, {
        status: result.status ?? null,
        error: result.error ?? null,
      });
      return {
        status: result.ok ? 200 : 502,
        body: {
          ok: result.ok,
          plugin: "silence-alarm",
          message: result.ok
            ? `Sent to the webhook (HTTP ${result.status}). It should be in your channel now.`
            : `The webhook refused it: ${result.error}`,
          sent: result.text ?? null,
          sample: SAMPLE,
          note: "A test does not mark any station as warned — the next real silence still alarms.",
        },
      };
    }

    return { status: 404, body: { error: "Unknown path. Try GET /status or GET /test." } };
  },
};
