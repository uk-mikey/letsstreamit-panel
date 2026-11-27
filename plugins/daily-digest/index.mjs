/**
 * Daily Digest — one email a day about the day that just ended.
 *
 * A station's day is invisible unless somebody is watching the panel, so this
 * plugin counts what happens and mails the summary once. Three decisions are
 * worth knowing about, because they are what make it trustworthy rather than
 * merely chatty:
 *
 *   1. **It reports a finished day, not a running total.** Counters follow the
 *      UTC calendar day; when the clock crosses midnight the day that just ended
 *      is stashed as `lastDay` and the counters start again. The digest at 08:00
 *      therefore describes a closed day whose numbers cannot change afterwards.
 *   2. **It fires once, and does not catch up.** The run is guarded twice: by the
 *      clock (never before the configured UTC hour, and never more than an hour
 *      after it — a panel that was down at 08:00 does not email at 14:00) and by
 *      the date it last attempted (`lastAttemptDate`), which no number of ticks
 *      can defeat. Within that hour the delay does not matter, so a scheduler
 *      that was busy at 08:00 exactly still sends the digest.
 *   3. **Nothing is claimed that was not recorded.** These are the panel's own
 *      play-history events, so the digest says what played — it is not a royalty
 *      statement.
 *
 * Mail goes through `panel.templates.send`, which is the panel's own SMTP: on an
 * install with no SMTP saved yet the panel writes the message to its log instead
 * of failing, which is why Test can be pressed before a mail server exists.
 *
 * @type {import("../../src/lib/plugins").PluginDefinition}
 */

/** Bounds, so a long-running install cannot grow its state without limit. */
const MAX_STATIONS = 50;
const MAX_ARTISTS = 20;

/** The contact kinds the panel fires; anything else is counted as `other`. */
const CONTACT_KINDS = ["request", "tip", "signup", "chat"];

/** The UTC date (`YYYY-MM-DD`) an instant belongs to. */
function dayOf(iso) {
  return new Date(iso).toISOString().slice(0, 10);
}

/** The day before a `YYYY-MM-DD` date. */
function dayBefore(date) {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) - 86400000).toISOString().slice(0, 10);
}

/** A day with nothing in it — the shape the digest reads. */
function emptyDay(date) {
  return { date, plays: {}, artists: {}, contacts: {}, streams: { up: 0, down: 0 } };
}

/** Was anything recorded at all? A day of silence is not worth an email. */
function hasData(day) {
  if (!day) return false;
  const streams = day.streams ?? {};
  return (
    Object.keys(day.plays ?? {}).length > 0 ||
    Object.keys(day.artists ?? {}).length > 0 ||
    Object.keys(day.contacts ?? {}).length > 0 ||
    Number(streams.up) > 0 ||
    Number(streams.down) > 0
  );
}

/** Keep the largest `max` entries of a counter map. */
function trimTop(map, max) {
  const entries = Object.entries(map ?? {}).map(([name, n]) => [name, Number(n) || 0]);
  if (entries.length <= max) return Object.fromEntries(entries);
  entries.sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(entries.slice(0, max));
}

/** Keep the first `max` keys of a counter map (used for station names). */
function capKeys(map, max) {
  const entries = Object.entries(map ?? {});
  return Object.fromEntries(entries.length <= max ? entries : entries.slice(0, max));
}

/** What a status line may show of an address. */
function maskEmail(value) {
  const text = String(value || "").trim();
  const at = text.indexOf("@");
  if (at < 1) return text ? "•".repeat(Math.min(text.length, 8)) : "";
  return `${text[0]}${"•".repeat(Math.max(1, Math.min(at - 1, 6)))}@${text.slice(at + 1)}`;
}

function sumCounts(map) {
  return Object.values(map ?? {}).reduce((total, n) => total + (Number(n) || 0), 0);
}

/**
 * Follow the calendar: when the date changes, the day that just ended becomes
 * `lastDay` (if it recorded anything) and the live counters start empty.
 *
 * Every hook calls this before counting, so a station that plays its first track
 * at 00:02 has already rolled the day over.
 */
async function rollDay(panel, date) {
  const current = await panel.state.get("day");
  if (current === date) return;
  const finished = {
    date: typeof current === "string" && current ? current : null,
    plays: (await panel.state.get("plays")) ?? {},
    artists: (await panel.state.get("artists")) ?? {},
    contacts: (await panel.state.get("contacts")) ?? {},
    streams: (await panel.state.get("streams")) ?? { up: 0, down: 0 },
  };
  if (finished.date && hasData(finished)) await panel.state.set("lastDay", finished);
  await panel.state.set("day", date);
  await panel.state.set("plays", {});
  await panel.state.set("artists", {});
  await panel.state.set("contacts", {});
  await panel.state.set("streams", { up: 0, down: 0 });
}

async function countPlay(panel, stationName) {
  const plays = (await panel.state.get("plays")) ?? {};
  plays[stationName] = (Number(plays[stationName]) || 0) + 1;
  await panel.state.set("plays", capKeys(plays, MAX_STATIONS));
}

async function countArtist(panel, artist) {
  const name = String(artist || "").trim();
  // An untagged track has no artist to count — the play is still counted above.
  if (!name) return;
  const artists = (await panel.state.get("artists")) ?? {};
  artists[name] = (Number(artists[name]) || 0) + 1;
  await panel.state.set("artists", trimTop(artists, MAX_ARTISTS));
}

async function countContact(panel, kind) {
  const key = CONTACT_KINDS.includes(kind) ? kind : "other";
  const contacts = (await panel.state.get("contacts")) ?? {};
  contacts[key] = (Number(contacts[key]) || 0) + 1;
  await panel.state.set("contacts", contacts);
}

async function countStream(panel, onAir) {
  const streams = (await panel.state.get("streams")) ?? { up: 0, down: 0 };
  const next = { up: Number(streams.up) || 0, down: Number(streams.down) || 0 };
  if (onAir) next.up += 1;
  else next.down += 1;
  await panel.state.set("streams", next);
}

/**
 * The digest itself. Pure: a day and the settings go in, the text and its totals
 * come out, so Preview, Test and the real send cannot disagree about what the
 * report says.
 */
function buildDigest(day, { topArtists, includeContacts, includeStreams }) {
  const date = day?.date ?? "—";
  const rows = Object.entries(day?.plays ?? {})
    .map(([name, n]) => [name, Number(n) || 0])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
  const totalPlays = rows.reduce((total, [, n]) => total + n, 0);

  const lines = [`Digest for ${date}`, ""];
  if (totalPlays === 0) {
    lines.push(`No plays were recorded on ${date}.`);
  } else {
    lines.push(`Plays: ${totalPlays} across ${rows.length} station${rows.length === 1 ? "" : "s"}`);
    lines.push("");
    for (const [name, n] of rows) lines.push(`${n} × ${name}`);
  }

  const artists =
    topArtists > 0
      ? Object.entries(day?.artists ?? {})
          .map(([name, n]) => [name, Number(n) || 0])
          .sort((a, b) => b[1] - a[1])
          .slice(0, topArtists)
      : [];
  if (artists.length > 0) {
    lines.push("", "Most played");
    artists.forEach(([name, n], index) => lines.push(`  ${index + 1}. ${name} — ${n}`));
  }

  const contacts = Object.entries(day?.contacts ?? {})
    .map(([kind, n]) => [kind, Number(n) || 0])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
  if (includeContacts && contacts.length > 0) {
    lines.push("", "Listener contact");
    for (const [kind, n] of contacts) lines.push(`  ${kind[0].toUpperCase()}${kind.slice(1)}: ${n}`);
  }

  const streams = day?.streams ?? { up: 0, down: 0 };
  const up = Number(streams.up) || 0;
  const down = Number(streams.down) || 0;
  if (includeStreams && (up > 0 || down > 0)) {
    lines.push("", `Stream: ${up} start${up === 1 ? "" : "s"}, ${down} stop${down === 1 ? "" : "s"}`);
  }

  lines.push("", "Sent by the Daily Digest plugin.");
  return {
    text: lines.join("\n"),
    totals: {
      plays: totalPlays,
      stations: rows.length,
      requests: Number(day?.contacts?.request) || 0,
      tips: Number(day?.contacts?.tip) || 0,
      streamsUp: up,
      streamsDown: down,
    },
  };
}

/** The subject and body for one day, with the saved settings applied. */
async function digestFor(panel, day) {
  const { text, totals } = buildDigest(day, {
    topArtists: Math.max(0, Number(panel.config.get("topArtists", 5)) || 0),
    includeContacts: panel.config.get("includeContacts", true),
    includeStreams: panel.config.get("includeStreams", true),
  });
  const subject = panel.templates.render(panel.config.get("subject", "Daily digest — {{date}}"), {
    date: day?.date ?? "",
  });
  return { date: day?.date ?? null, subject, text, totals };
}

/**
 * Send the digest for a day. Used by the tick (once a day) and by Test (on
 * demand, for whichever day is available), so both produce the same message.
 */
async function deliver(panel, day, why) {
  const to = String(panel.config.get("to", "") || "").trim();
  if (!to) return { ok: false, error: "No address is set for the digest." };

  const digest = await digestFor(panel, day);
  await panel.state.set("runs", Number((await panel.state.get("runs")) ?? 0) + 1);

  let accepted = false;
  let thrown = "";
  try {
    accepted = await panel.templates.send({ to, subject: digest.subject, text: digest.text });
  } catch (err) {
    thrown = String(err && err.message ? err.message : err);
  }

  if (!accepted) {
    // The panel's own sentence when its mailer refused, and the thrown message
    // when something else went wrong — either way it lands in the plugin log and
    // in the console's status line rather than only in a server trace.
    const error = thrown || "The panel could not hand the message to its mail server.";
    await panel.state.set("lastError", error);
    return { ok: false, error, ...digest };
  }

  await panel.state.set("lastError", "");
  await panel.state.set("lastDigestDate", digest.date ?? "");
  await panel.state.set("lastSubject", digest.subject);
  await panel.log(`digest for ${digest.date ?? "—"} sent to ${maskEmail(to)}`, {
    why,
    plays: digest.totals.plays,
    stations: digest.totals.stations,
  });
  return { ok: true, ...digest };
}

/** The day a preview or a test should describe, and whether it really happened. */
async function digestDay(panel) {
  const last = await panel.state.get("lastDay");
  if (last && last.date) return { day: last, recorded: true };
  return { day: emptyDay(dayBefore(dayOf(new Date().toISOString()))), recorded: false };
}

export default {
  events: {
    track: async ({ stationName, artist, panel }) => {
      try {
        await rollDay(panel, dayOf(new Date().toISOString()));
        await countPlay(panel, stationName || "Unknown station");
        await countArtist(panel, artist);
      } catch (err) {
        await panel.log(`could not count a play on ${stationName}: ${err && err.message ? err.message : err}`);
      }
    },

    contact: async ({ kind, panel }) => {
      try {
        await rollDay(panel, dayOf(new Date().toISOString()));
        await countContact(panel, kind);
      } catch (err) {
        await panel.log(`could not count a ${kind}: ${err && err.message ? err.message : err}`);
      }
    },

    stream: async ({ stationName, onAir, panel }) => {
      try {
        await rollDay(panel, dayOf(new Date().toISOString()));
        await countStream(panel, onAir);
      } catch (err) {
        await panel.log(`could not count a stream change on ${stationName}: ${err && err.message ? err.message : err}`);
      }
    },

    /**
     * The clock. Every minute: roll the day if midnight has passed (a quiet night
     * still has to close its books), then — in the configured UTC hour, once per
     * day, and only when a completed day was actually recorded — send the digest.
     */
    tick: async ({ at, panel }) => {
      try {
        const today = dayOf(at);
        await rollDay(panel, today);

        // The window, in one line each: not before the hour, and not more than an
        // hour after it. Both are returns rather than state writes, so a panel
        // that is awake all day costs one comparison per minute and nothing else.
        const hour = Math.min(23, Math.max(0, Number(panel.config.get("hour", 8)) || 0));
        const scheduled = Date.parse(`${today}T${String(hour).padStart(2, "0")}:00:00.000Z`);
        const late = Date.parse(at) - scheduled;
        if (late < 0 || late > 3600000) return;
        if ((await panel.state.get("lastAttemptDate")) === today) return;
        await panel.state.set("lastAttemptDate", today);

        const { day, recorded } = await digestDay(panel);
        if (!recorded || day.date !== dayBefore(today)) {
          // Either nothing was recorded, or the panel was not running on the day
          // this digest was due. Both are skipped on purpose: there is nothing
          // honest to report, and catching up later would email about a day that
          // has already been overtaken.
          await panel.log(`no digest for ${today}: no completed day was recorded`);
          return;
        }

        const result = await deliver(panel, day, "scheduled");
        if (!result.ok) await panel.log(`digest not sent: ${result.error}`);
      } catch (err) {
        await panel.log(`the digest tick failed: ${err && err.message ? err.message : err}`);
      }
    },
  },

  /**
   * The console's handle on the plugin: what it is doing (status), what the next
   * email will say (preview), and press-to-send (test).
   */
  request: async (req) => {
    const { panel } = req;

    if (req.path === "status") {
      const [day, plays, lastDay, lastAttemptDate, lastDigestDate, runs, lastError] = await Promise.all([
        panel.state.get("day"),
        panel.state.get("plays"),
        panel.state.get("lastDay"),
        panel.state.get("lastAttemptDate"),
        panel.state.get("lastDigestDate"),
        panel.state.get("runs"),
        panel.state.get("lastError"),
      ]);
      const to = String(panel.config.get("to", "") || "").trim();
      const hour = Math.min(23, Math.max(0, Number(panel.config.get("hour", 8)) || 0));
      return {
        status: 200,
        body: {
          ok: true,
          plugin: "daily-digest",
          version: "1.0.0",
          message: to
            ? `Mails ${maskEmail(to)} at ${String(hour).padStart(2, "0")}:00 UTC; last digest covered ${
                lastDigestDate || "nothing yet"
              }.`
            : "Not configured yet: set the address the digest is sent to.",
          armed: Boolean(to),
          config: {
            to: maskEmail(to),
            hour,
            subject: panel.config.get("subject", "Daily digest — {{date}}"),
            topArtists: Number(panel.config.get("topArtists", 5)) || 0,
            includeContacts: panel.config.get("includeContacts", true),
            includeStreams: panel.config.get("includeStreams", true),
            stations: panel.config.stations(),
          },
          today: { date: day ?? null, plays: sumCounts(plays), stations: Object.keys(plays ?? {}).length },
          lastDay: lastDay && lastDay.date ? { date: lastDay.date, plays: sumCounts(lastDay.plays) } : null,
          waitingFor: dayBefore(dayOf(new Date().toISOString())),
          lastAttemptDate: lastAttemptDate ?? null,
          lastDigestDate: lastDigestDate ?? null,
          runs: runs ?? 0,
          lastError: lastError || null,
        },
      };
    }

    if (req.path === "preview") {
      const { day, recorded } = await digestDay(panel);
      const digest = await digestFor(panel, day);
      return {
        status: 200,
        body: {
          ok: true,
          plugin: "daily-digest",
          version: "1.0.0",
          message: recorded
            ? `The digest for ${digest.date}, exactly as the next email will read.`
            : "No completed day has been recorded yet — this is the shape the digest will take.",
          recorded,
          ...digest,
        },
      };
    }

    if (req.path === "test") {
      // A test puts a real message in a real inbox, so it is an admin action.
      if (req.userRole !== "admin") {
        return { status: 403, body: { error: "Admin access required." } };
      }
      if (!String(panel.config.get("to", "") || "").trim()) {
        return { status: 400, body: { ok: false, error: "Set the address the digest is sent to first." } };
      }
      const { day, recorded } = await digestDay(panel);
      const result = await deliver(panel, day, "test");
      return {
        status: result.ok ? 200 : 502,
        body: {
          ok: result.ok,
          plugin: "daily-digest",
          message: result.ok
            ? `Sent "${result.subject}" to the configured address. It covers ${result.date}.`
            : result.error,
          recorded,
          subject: result.subject,
          text: result.text,
          totals: result.totals,
        },
      };
    }

    return {
      status: 404,
      // The same sentence every plugin in the store answers with, plus the one
      // endpoint this one has above the common two.
      body: { error: "Unknown path. Try GET /status or GET /test. (This plugin also serves GET /preview.)" },
    };
  },
};
