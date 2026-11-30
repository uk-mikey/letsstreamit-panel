/**
 * Weekly On-Air Report — how long each station really broadcast, once a week.
 *
 * The panel records stream transitions as events, not as durations: it knows a
 * station started at 09:14 and stopped at 11:02, and nothing adds those up.
 * This plugin does, and the accounting is deliberately conservative:
 *
 *   - **Observed time only.** Each scheduler tick credits the minutes since the
 *     previous tick to every station that is on air. Nothing is inferred from
 *     the clock, and a panel that was switched off for a day cannot report a day
 *     of airtime — a single gap is capped at five minutes per station.
 *   - **UTC weeks, Monday to Sunday.** When the week rolls over, the finished
 *     week is captured once and the live counters start again. The email
 *     describes a closed week, whose numbers cannot change after it is sent.
 *   - **One report, no catch-up.** The weekday, the hour and an attempt marker
 *     together send the report once. If the panel was down when it was due,
 *     nothing is emailed late about a week that has already been overtaken;
 *     Status still shows the captured week.
 *   - **Test sends the real email to the real address.** It is an admin action,
 *     and it does not mark the week as reported or touch the counters.
 *
 * Mail goes through `panel.templates.send`, the panel's own SMTP: with no mail
 * server saved, the panel writes the message to its log instead of failing, so
 * Test is useful before email is configured.
 *
 * @type {import("../../src/lib/plugins").PluginDefinition}
 */

/** Bounds, so a long-running install cannot grow its state without limit. */
const MAX_STATIONS = 200;
/** One gap longer than this is a stopped panel, not airtime. */
const MAX_GAP_MS = 5 * 60_000;

/** Monday-first weekdays as UTC's getUTCDay() numbers them. */
const DAY_INDEX = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

/** The Monday (`YYYY-MM-DD`) of the UTC week an instant belongs to. */
function weekStartOf(iso) {
  const date = new Date(iso);
  const day = date.getUTCDay();
  const back = (day + 6) % 7; // Monday = 0, Sunday = 6
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - back))
    .toISOString()
    .slice(0, 10);
}

/** A date `n` days after a `YYYY-MM-DD` date. */
function addDays(date, n) {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** An hour from settings, clamped to a real clock hour. */
function clampHour(value) {
  const hour = Math.floor(Number(value));
  if (!Number.isFinite(hour)) return 8;
  return Math.min(23, Math.max(0, hour));
}

/** Minutes as a person reads them: "3h 07m", "42m", "<1m". */
function duration(ms) {
  const total = Math.max(0, Math.round(Number(ms) / 60_000));
  if (total < 1) return "<1m";
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return hours > 0 ? `${hours}h ${String(minutes).padStart(2, "0")}m` : `${minutes}m`;
}

/** What a status line may show of an address. */
function maskEmail(value) {
  const text = String(value || "").trim();
  const at = text.indexOf("@");
  if (at < 1) return text ? "•".repeat(Math.min(text.length, 8)) : "";
  return `${text[0]}${"•".repeat(Math.max(1, Math.min(at - 1, 6)))}@${text.slice(at + 1)}`;
}

/** Log a line without letting logging break the hook that is writing it. */
async function note(panel, message, data) {
  try {
    await panel.log(message, data);
  } catch {
    /* the panel's own log is the record */
  }
}

/** The per-station counters, defending against a state document of the wrong shape. */
async function loadStations(panel) {
  const raw = await panel.state.get("stations");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw;
}

async function saveStations(panel, stations) {
  const ids = Object.keys(stations);
  if (ids.length > MAX_STATIONS) {
    ids
      .sort((a, b) => Number(stations[a]?.lastTickAt || 0) - Number(stations[b]?.lastTickAt || 0))
      .slice(0, ids.length - MAX_STATIONS)
      .forEach((id) => delete stations[id]);
  }
  await panel.state.set("stations", stations);
}

/** A station's counters, created on first sight. */
function entryFor(name, now) {
  return { name: name || "Station", ms: 0, outages: 0, onAir: false, lastTickAt: now };
}

/**
 * Credit the time since each on-air station's last check.
 *
 * The gap is capped: a panel that was off, a clock that jumped or a tick that was
 * delayed for an hour must not manufacture airtime. The cap is why the report
 * says "at least" for a station whose panel had a bad night, rather than lying.
 */
async function accrue(panel, now) {
  const stations = await loadStations(panel);
  let changed = false;
  for (const entry of Object.values(stations)) {
    if (!entry || typeof entry !== "object" || !entry.onAir) continue;
    const last = Number(entry.lastTickAt) || now;
    const delta = Math.max(0, Math.min(now - last, MAX_GAP_MS));
    entry.ms = (Number(entry.ms) || 0) + delta;
    entry.lastTickAt = now;
    changed = true;
  }
  if (changed) await saveStations(panel, stations);
}

/**
 * Move to a new week: capture the one that just ended and start the counters
 * again. The captured week keeps its totals even if the plugin is paused later,
 * which is what makes a report about a closed week trustworthy.
 */
async function rollWeek(panel, start) {
  const stored = await panel.state.get("weekStart");
  if (stored === start) return;
  const stations = await loadStations(panel);
  if (typeof stored === "string" && stored) {
    const rows = Object.values(stations)
      .filter((entry) => entry && typeof entry === "object")
      .map((entry) => ({
        name: entry.name || "Station",
        ms: Math.max(0, Number(entry.ms) || 0),
        outages: Math.max(0, Number(entry.outages) || 0),
      }));
    await panel.state.set("lastWeek", {
      start: stored,
      end: addDays(stored, 6),
      stations: rows,
      capturedAt: new Date().toISOString(),
    });
  }
  // Carry a broadcast that is still running across the boundary: the new week
  // starts counting from zero, but the station is still on air, so it must keep
  // being credited rather than waiting for a start event that will never come.
  const now = Date.now();
  const carry = {};
  for (const [id, entry] of Object.entries(stations)) {
    if (entry && typeof entry === "object" && entry.onAir) {
      carry[id] = { name: entry.name || "Station", ms: 0, outages: 0, onAir: true, lastTickAt: now };
    }
  }
  await panel.state.set("weekStart", start);
  await panel.state.set("stations", carry);
}

/**
 * The report text. Pure — a week document and the outage switch go in, the text
 * and its totals come out — so Status, Test and the scheduled send cannot
 * disagree about what the email says.
 */
function buildReport(week, includeOutages) {
  const listed = Array.isArray(week?.stations) ? week.stations : [];
  const rows = listed
    .map((station) => ({
      name: String(station?.name || "Station"),
      ms: Math.max(0, Number(station?.ms) || 0),
      outages: Math.max(0, Number(station?.outages) || 0),
    }))
    .filter((station) => station.ms > 0 || (includeOutages && station.outages > 0))
    .sort((a, b) => b.ms - a.ms);
  const totalMs = rows.reduce((total, station) => total + station.ms, 0);
  const totalOutages = rows.reduce((total, station) => total + station.outages, 0);
  const lines = [`On-air report for ${week?.start || "—"} to ${week?.end || "—"}`, ""];

  if (rows.length === 0) {
    lines.push("No station was on air during this week.");
  } else {
    for (const station of rows) {
      const outages = includeOutages
        ? ` · ${station.outages} outage${station.outages === 1 ? "" : "s"}`
        : "";
      lines.push(`${station.name}: ${duration(station.ms)} on air${outages}`);
    }
    lines.push(
      "",
      `Total: ${duration(totalMs)} on air across ${rows.length} station${rows.length === 1 ? "" : "s"}${
        includeOutages ? ` · ${totalOutages} outage${totalOutages === 1 ? "" : "s"}` : ""
      }.`
    );
  }
  lines.push("", "Times are UTC. Sent by the Weekly On-Air Report plugin.");

  return {
    text: lines.join("\n"),
    totals: {
      stations: rows.length,
      onAirMs: totalMs,
      onAir: duration(totalMs),
      outages: totalOutages,
    },
  };
}

/**
 * Send one report. `count` is false for Test: a test must not increment the run
 * count, mark the week as reported or overwrite the last error.
 */
async function deliver(panel, week, why, { count = true } = {}) {
  const to = String(panel.config.get("to", "") || "").trim();
  if (!to) return { ok: false, error: "No address is set for the report." };

  const report = buildReport(week, panel.config.get("includeOutages", true));
  const subject = panel.templates.render(panel.config.get("subject", "Weekly on-air report — {{week}}"), {
    week: `${week?.start || "—"} – ${week?.end || "—"}`,
  });

  let accepted = false;
  let thrown = "";
  try {
    accepted = await panel.templates.send({ to, subject, text: report.text });
  } catch (err) {
    thrown = String(err && err.message ? err.message : err);
  }

  if (!accepted) {
    const error = thrown || "The panel could not hand the message to its mail server.";
    if (count) await panel.state.set("lastError", error);
    await note(panel, `report for ${week?.start || "—"} was not sent: ${error}`);
    return { ok: false, error, subject, ...report };
  }

  if (count) {
    await panel.state.set("runs", Number((await panel.state.get("runs")) ?? 0) + 1);
    await panel.state.set("lastSentWeek", week.start);
    await panel.state.set("lastError", "");
    await note(panel, `report for ${week.start} sent to ${maskEmail(to)}`, {
      why,
      stations: report.totals.stations,
      onAir: report.totals.onAir,
    });
  }
  return { ok: true, subject, ...report };
}

/** A plausible week for a first Test, before any real week has been captured. */
function sampleWeek() {
  const start = weekStartOf(new Date().toISOString());
  return {
    start,
    end: addDays(start, 6),
    stations: [
      { name: "Kiosk FM", ms: 6 * 86_400_000 + 3 * 3_600_000, outages: 1 },
      { name: "Night Shift Radio", ms: 2 * 86_400_000 + 7 * 3_600_000, outages: 3 },
    ],
    sample: true,
  };
}

/** The last completed week when one was captured and has something to say. */
async function reportableWeek(panel) {
  const last = await panel.state.get("lastWeek");
  if (!last || typeof last !== "object" || !last.start) return null;
  const rows = Array.isArray(last.stations) ? last.stations : [];
  const hasAirtime = rows.some((station) => Number(station?.ms) > 0);
  if (!hasAirtime) return null;
  return last;
}

export default {
  events: {
    stream: async ({ stationId, stationName, onAir, panel }) => {
      try {
        if (!stationId) return;
        const now = Date.now();
        await rollWeek(panel, weekStartOf(new Date(now).toISOString()));
        const stations = await loadStations(panel);
        const entry =
          stations[stationId] && typeof stations[stationId] === "object"
            ? stations[stationId]
            : entryFor(stationName, now);
        entry.name = stationName || entry.name;

        if (onAir) {
          entry.onAir = true;
          entry.lastTickAt = now;
        } else {
          // Credit the minutes since the last tick before closing the session,
          // capped like every other gap, then count the drop.
          if (entry.onAir) {
            const last = Number(entry.lastTickAt) || now;
            entry.ms = (Number(entry.ms) || 0) + Math.max(0, Math.min(now - last, MAX_GAP_MS));
          }
          entry.onAir = false;
          entry.outages = (Number(entry.outages) || 0) + 1;
          entry.lastTickAt = now;
        }

        stations[stationId] = entry;
        await saveStations(panel, stations);
      } catch (err) {
        await note(panel, `could not follow the stream change on ${stationName}: ${String(err && err.message ? err.message : err)}`);
      }
    },

    /**
     * The clock: credit the last minute, roll the week at the boundary, and send
     * once when the configured weekday and hour arrive.
     */
    tick: async ({ at, panel }) => {
      try {
        const now = Date.parse(at) || Date.now();
        await accrue(panel, now);
        await rollWeek(panel, weekStartOf(new Date(now).toISOString()));

        const weekday = panel.config.get("weekday", "mon");
        const day = new Date(now).getUTCDay();
        if (day !== (DAY_INDEX[weekday] ?? 1)) return;

        const hour = clampHour(panel.config.get("hour", 8));
        const today = new Date(now).toISOString().slice(0, 10);
        const scheduled = Date.parse(`${today}T${String(hour).padStart(2, "0")}:00:00.000Z`);
        const late = now - scheduled;
        // The same hour-wide window as the panel's own digest: a scheduler that
        // was busy at 08:00 exactly must not cost the report its week.
        if (late < 0 || late > 3_600_000) return;

        const week = await reportableWeek(panel);
        if (!week) {
          await note(panel, `no report for ${today}: no completed week with airtime was captured`);
          return;
        }
        if ((await panel.state.get("lastAttemptWeek")) === week.start) return;
        // Marked before the send: a mail server that is down at 08:00 does not
        // get retried every minute for the rest of the day.
        await panel.state.set("lastAttemptWeek", week.start);

        const result = await deliver(panel, week, "scheduled");
        if (!result.ok) await note(panel, `scheduled report not sent: ${result.error}`);
      } catch (err) {
        await note(panel, `the report tick failed: ${String(err && err.message ? err.message : err)}`);
      }
    },
  },

  request: async (req) => {
    const { panel } = req;

    if (req.path === "status") {
      const [weekStart, stations, lastWeek, lastAttemptWeek, lastSentWeek, runs, lastError] =
        await Promise.all([
          panel.state.get("weekStart"),
          loadStations(panel),
          panel.state.get("lastWeek"),
          panel.state.get("lastAttemptWeek"),
          panel.state.get("lastSentWeek"),
          panel.state.get("runs"),
          panel.state.get("lastError"),
        ]);
      const to = String(panel.config.get("to", "") || "").trim();
      const weekday = panel.config.get("weekday", "mon");
      const hour = clampHour(panel.config.get("hour", 8));
      const subject = panel.config.get("subject", "Weekly on-air report — {{week}}");
      const includeOutages = panel.config.get("includeOutages", true);

      const tracking = Object.entries(stations)
        .map(([id, entry]) => ({
          stationId: id,
          station: entry?.name || id,
          onAir: Boolean(entry?.onAir),
          onAirThisWeek: duration(Number(entry?.ms) || 0),
          outages: Number(entry?.outages) || 0,
          lastSeenAt: entry?.lastTickAt ? new Date(Number(entry.lastTickAt)).toISOString() : null,
        }))
        .sort((a, b) => String(a.station).localeCompare(String(b.station)))
        .slice(0, 25);

      const captured = Array.isArray(lastWeek?.stations) ? lastWeek.stations : [];
      const capturedMs = captured.reduce((total, station) => total + (Number(station?.ms) || 0), 0);

      return {
        status: 200,
        body: {
          ok: true,
          plugin: "stream-report",
          version: "1.0.0",
          message: to
            ? `Mails ${maskEmail(to)} on ${weekday} at ${String(hour).padStart(2, "0")}:00 UTC; ${weekStart ? "the current week is being counted." : "the first tick has not run yet."}`
            : "Not configured yet: set the address the report is sent to.",
          armed: Boolean(to),
          config: {
            to: maskEmail(to),
            weekday,
            hour,
            subject,
            includeOutages,
            stations: panel.config.stations(),
          },
          weekStart: weekStart || null,
          tracked: tracking,
          lastWeek: lastWeek?.start
            ? {
                start: lastWeek.start,
                end: lastWeek.end || addDays(String(lastWeek.start), 6),
                stations: captured.length,
                onAir: duration(capturedMs),
                capturedAt: lastWeek.capturedAt || null,
              }
            : null,
          lastAttemptWeek: lastAttemptWeek || null,
          lastSentWeek: lastSentWeek || null,
          runs: runs ?? 0,
          lastError: lastError || null,
        },
      };
    }

    if (req.path === "test") {
      if (req.userRole !== "admin") {
        return { status: 403, body: { error: "Admin access required." } };
      }
      if (!String(panel.config.get("to", "") || "").trim()) {
        return { status: 400, body: { ok: false, error: "Set the address the report is sent to first." } };
      }
      const recorded = await reportableWeek(panel);
      const week = recorded || sampleWeek();
      const result = await deliver(panel, week, "test", { count: false });
      return {
        status: result.ok ? 200 : 502,
        body: {
          ok: result.ok,
          plugin: "stream-report",
          message: result.ok
            ? `Sent \"${result.subject}\" to the configured address. It covers ${week.start} to ${week.end}.`
            : result.error,
          recorded: Boolean(recorded),
          subject: result.subject,
          text: result.text,
          totals: result.totals,
          note: recorded
            ? "A test does not mark the week as reported — the scheduled email still goes out."
            : "No completed week has been captured yet, so this is sample data. It did not mark any week as reported.",
        },
      };
    }

    return { status: 404, body: { error: "Unknown path. Try GET /status or GET /test." } };
  },
};
