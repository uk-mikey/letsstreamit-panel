/**
 * Request Desk — put listener contacts where the studio is actually looking.
 *
 * A song request or a tip arrives on the station's public page; the dashboard is
 * the last place anyone checks during a show. This plugin forwards that contact
 * to a chat webhook, the studio inbox, or both, and then does the second half of
 * the job: it remembers what was asked for, so when that title finally airs the
 * log (and, if you want, the channel) says so.
 *
 * Things worth knowing before changing this file:
 *
 *   - **Settings come from the console, through `panel.config`.** Nothing here
 *     reads a file or an environment variable, so saving the form in Admin →
 *     Plugins changes what happens to the next contact.
 *   - **`event.panel` is the api; nothing is imported.** A plugin entry is a
 *     self-contained ES module loaded by plain Node at runtime, so importing
 *     panel code would not resolve. Every capability arrives in the payload.
 *   - **A hook never throws at the panel.** A webhook that is down is logged and
 *     counted, never allowed to break the listener's request or the broadcast.
 *   - **`contact` carries no station name** — only an id. The name is learned
 *     from each station's own track events and remembered (see `learnName`), so a
 *     request that arrives before the first track of a fresh install is described
 *     as "your station" rather than by a bare UUID.
 *   - **One state key, one row.** `plugin_states` is a single JSONB document per
 *     plugin and every `state.set` rewrites it, so the whole desk lives under one
 *     key: a contact costs exactly one write.
 *
 * The match between a request and a track is deliberately best-effort, and the
 * catalog says so: the listener typed words the panel never normalised, and the
 * engine may report the same song as "Artist - Title", "Title" or nothing
 * recognisable at all.
 *
 * @type {import("../../src/lib/plugins").PluginDefinition}
 */

/** The single state key: the whole document, so one contact is one row write. */
const STATE_KEY = "desk";

/** How long a request stays matchable, and how many are kept. */
const PENDING_WINDOW_MS = 6 * 60 * 60 * 1000;
const MAX_PENDING = 50;

/** Station names remembered for requests (one per station, oldest dropped). */
const MAX_NAMES = 20;

/** The contact the Test button sends. */
const SAMPLE = { kind: "request", station: "Kiosk FM", summary: "The Meters — Cissy Strut" };

function reason(err) {
  return String(err && err.message ? err.message : err);
}

/** Lower-case, punctuation-free text, for comparing a request with a track. */
function normalise(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * The song a listener asked for, as best as it can be read off their words.
 *
 * Request summaries arrive as free text — "Cissy Strut", "The Meters - Cissy
 * Strut", "Request: Cissy Strut". A leading label is dropped and, when the text
 * looks like "artist - title", the second half is taken as the song.
 */
function titleFromSummary(summary) {
  let text = String(summary || "").trim();
  const colon = text.indexOf(":");
  if (colon > 0 && colon <= 24) text = text.slice(colon + 1).trim();
  const parts = text.split(/\s+[—–-]\s+/);
  const candidate = parts.length > 1 ? parts[parts.length - 1] : text;
  return candidate.trim().slice(0, 120);
}

/**
 * Is this the song that was asked for? Exact when either side is short (so "Go"
 * does not match everything), substring otherwise, in both directions — an
 * engine that appends a remix tag to the title still matches the request.
 */
function matches(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length < 4 || b.length < 4) return false;
  return a.includes(b) || b.includes(a);
}

/** What a settings summary may show of a webhook URL: never the secret tail. */
function maskUrl(url) {
  const text = String(url || "");
  if (!text) return "";
  if (text.length <= 14) return "•".repeat(text.length);
  return `${text.slice(0, 12)}…${text.slice(-4)}`;
}

/** The body a webhook expects (Discord reads `content`, Slack reads `text`). */
function payloadFor(style, text, vars) {
  if (style === "discord") return { content: text };
  if (style === "slack") return { text };
  return { text, kind: vars.kind, station: vars.station, at: vars.at };
}

/** Which contact kinds the Notify setting forwards. */
function kindAllowed(notifyOn, kind) {
  if (notifyOn === "all") return true;
  if (notifyOn === "request") return kind === "request";
  if (notifyOn === "tip") return kind === "tip";
  return true;
}

/**
 * Send one line through every channel that is configured.
 *
 * Returns one result per channel it actually tried, so the caller can count a
 * success, a failure, or a contact nobody was listening for — and so the Test
 * button can report what each channel answered, not just whether one worked.
 */
async function deliver(panel, text, vars, subject) {
  const results = [];
  const url = panel.config.get("webhookUrl", "");

  if (url) {
    const style = panel.config.get("style", "discord");
    try {
      const res = await panel.fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payloadFor(style, text, vars)),
      });
      results.push({
        channel: "webhook",
        ok: res.ok,
        status: res.status,
        error: res.ok ? null : `the endpoint answered ${res.status}`,
      });
    } catch (err) {
      results.push({ channel: "webhook", ok: false, status: null, error: reason(err) });
    }
  }

  const to = panel.config.get("email", "");
  if (to) {
    try {
      const sent = await panel.templates.send({ to, subject, text });
      results.push({
        channel: "email",
        ok: sent !== false,
        status: null,
        error: sent === false ? "the mailer refused it" : null,
      });
    } catch (err) {
      results.push({ channel: "email", ok: false, status: null, error: reason(err) });
    }
  }

  return results;
}

/** The whole desk, with defaults — one `state.get`, one object. */
async function readState(panel) {
  const raw = await panel.state.get(STATE_KEY);
  const doc = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
  return {
    forwarded: num(doc.forwarded),
    emailSent: num(doc.emailSent),
    failed: num(doc.failed),
    played: num(doc.played),
    lastAt: typeof doc.lastAt === "string" ? doc.lastAt : null,
    lastKind: typeof doc.lastKind === "string" ? doc.lastKind : "",
    lastSummary: typeof doc.lastSummary === "string" ? doc.lastSummary : "",
    lastPlayedAt: typeof doc.lastPlayedAt === "string" ? doc.lastPlayedAt : null,
    pending: Array.isArray(doc.pending)
      ? doc.pending.filter((p) => p && typeof p === "object" && typeof p.title === "string").slice(-MAX_PENDING)
      : [],
    names:
      doc.names && typeof doc.names === "object" && !Array.isArray(doc.names) ? { ...doc.names } : {},
  };
}

/** Put the desk back (one row write — `state.set` rewrites the whole document). */
async function writeState(panel, state) {
  await panel.state.set(STATE_KEY, state);
}

/** What the panel calls this station, for a contact that only carries an id. */
function nameOf(state, stationId) {
  const known = stationId ? state.names[stationId] : "";
  return typeof known === "string" && known ? known : "your station";
}

export default {
  events: {
    contact: async ({ kind, stationId, summary, panel }) => {
      try {
        if (!kindAllowed(panel.config.get("notifyOn", "all"), kind)) return;

        const state = await readState(panel);
        const station = nameOf(state, stationId);
        const vars = {
          kind,
          station,
          summary: String(summary ?? "").trim().slice(0, 300),
          at: new Date().toISOString(),
        };
        const text = panel.templates.render(
          panel.config.get("message", "🎤 {{kind}} on {{station}}: {{summary}}"),
          vars
        );

        const results = await deliver(panel, text, vars, `${station} · ${kind}`);
        const anyOk = results.some((r) => r.ok);

        if (anyOk) state.forwarded += 1;
        if (results.some((r) => r.channel === "email" && r.ok)) state.emailSent += 1;
        if (results.length > 0 && !anyOk) state.failed += 1;
        state.lastAt = vars.at;
        state.lastKind = kind;
        state.lastSummary = vars.summary.slice(0, 200);

        // A request is remembered whether or not it was forwarded: Notify decides
        // where contacts go, and the played announcement is a separate switch.
        if (kind === "request") {
          const title = titleFromSummary(summary);
          if (title) {
            state.pending = [
              ...state.pending,
              { stationId, station, title, summary: vars.summary.slice(0, 200), at: Date.now() },
            ].slice(-MAX_PENDING);
          }
        }

        await writeState(panel, state);
        await panel.log(
          results.length === 0
            ? `${kind} arrived, but nothing is configured to receive it — set a webhook URL or a studio inbox in this plugin's settings`
            : `${kind} forwarded (${results
                .map((r) => `${r.channel}: ${r.ok ? "ok" : r.error}`)
                .join(", ")})`
        );
      } catch (err) {
        await panel.log(`could not forward a ${kind} contact: ${reason(err)}`);
      }
    },

    track: async ({ stationId, stationName, artist, title, panel }) => {
      try {
        const state = await readState(panel);
        let dirty = false;

        // Learn the station's name here: this is the only event that carries it.
        if (stationId && stationName && state.names[stationId] !== stationName) {
          const keys = Object.keys(state.names);
          if (!state.names[stationId] && keys.length >= MAX_NAMES) delete state.names[keys[0]];
          state.names[stationId] = stationName;
          dirty = true;
        }

        // Requests older than the window can no longer match, so they go now —
        // and the write only happens when something actually expired.
        const cutoff = Date.now() - PENDING_WINDOW_MS;
        const fresh = state.pending.filter((p) => Number(p.at) >= cutoff);
        if (fresh.length !== state.pending.length) {
          state.pending = fresh;
          dirty = true;
        }

        const aired = normalise(title);
        const index = state.pending.findIndex(
          (p) => p.stationId === stationId && matches(normalise(p.title), aired)
        );

        if (index >= 0) {
          const request = state.pending[index];
          state.pending = state.pending.filter((_, i) => i !== index);
          state.played += 1;
          state.lastPlayedAt = new Date().toISOString();
          dirty = true;

          await panel.log(
            `request played on ${stationName}: ${title}${artist ? ` — ${artist}` : ""}`,
            { askedFor: request.summary }
          );

          if (panel.config.get("announcePlayed", false)) {
            const vars = {
              station: stationName,
              title: title || "",
              artist: artist || "",
              kind: "request",
              summary: request.summary,
              at: new Date().toISOString(),
            };
            const text = panel.templates.render(
              panel.config.get("playedMessage", "▶️ A requested track is playing on {{station}}: {{title}}"),
              vars
            );
            const results = await deliver(panel, text, vars, `${stationName} · a request is on`);
            const anyOk = results.some((r) => r.ok);
            if (anyOk) state.forwarded += 1;
            if (results.some((r) => r.channel === "email" && r.ok)) state.emailSent += 1;
            if (results.length > 0 && !anyOk) state.failed += 1;
            if (!anyOk && results.length > 0) {
              await panel.log(`could not announce the played request: ${results.map((r) => r.error).join(", ")}`);
            }
          }
        }

        if (dirty) await writeState(panel, state);
      } catch (err) {
        await panel.log(`could not match a track against the request desk: ${reason(err)}`);
      }
    },
  },

  /**
   * The console's two calls. `status` sends nothing; `test` sends one sample
   * contact through every configured channel and reports what each one said,
   * which is the difference between "an address is saved" and "it works".
   */
  request: async (req) => {
    const { panel } = req;

    if (req.path === "status") {
      const url = panel.config.get("webhookUrl", "");
      const to = panel.config.get("email", "");
      const state = await readState(panel);
      const channels = [
        url ? `the webhook ${maskUrl(url)}` : "",
        to ? `the studio inbox ${to}` : "",
      ].filter(Boolean);

      return {
        status: 200,
        body: {
          ok: true,
          plugin: "request-desk",
          version: "1.0.0",
          message: channels.length
            ? `Forwarding to ${channels.join(" and ")}.`
            : "Not configured yet: save a webhook URL, a studio inbox, or both, then press Test.",
          armed: channels.length > 0,
          config: {
            webhookUrl: maskUrl(url),
            style: panel.config.get("style", "discord"),
            email: to,
            notifyOn: panel.config.get("notifyOn", "all"),
            announcePlayed: panel.config.get("announcePlayed", false),
            stations: panel.config.stations(),
          },
          forwarded: state.forwarded,
          emailSent: state.emailSent,
          failed: state.failed,
          requestsPlayed: state.played,
          last: state.lastAt
            ? { at: state.lastAt, kind: state.lastKind, summary: state.lastSummary }
            : null,
          lastPlayedAt: state.lastPlayedAt,
          waiting: state.pending.map((p) => ({
            station: p.station || "",
            title: p.title,
            askedAt: new Date(Number(p.at)).toISOString(),
          })),
        },
      };
    }

    if (req.path === "test") {
      // A test posts to a real channel and sends real mail, so it is an admin
      // action — the same standard the console's own buttons keep.
      if (req.userRole !== "admin") {
        return { status: 403, body: { error: "Admin access required." } };
      }
      const url = panel.config.get("webhookUrl", "");
      const to = panel.config.get("email", "");
      if (!url && !to) {
        return {
          status: 400,
          body: {
            ok: false,
            error: "Nothing to send to: fill in a webhook URL, a studio inbox, or both.",
          },
        };
      }

      const vars = { ...SAMPLE, at: new Date().toISOString() };
      const text = panel.templates.render(
        panel.config.get("message", "🎤 {{kind}} on {{station}}: {{summary}}"),
        vars
      );
      const results = await deliver(panel, text, vars, `${SAMPLE.station} · ${SAMPLE.kind}`);
      const ok = results.some((r) => r.ok);

      await panel.log(`test contact ${ok ? "delivered" : "failed"}`, {
        results: results.map((r) => ({ channel: r.channel, ok: r.ok, error: r.error })),
      });

      return {
        status: ok ? 200 : 502,
        body: {
          ok,
          plugin: "request-desk",
          message: ok
            ? `Sent (${results
                .filter((r) => r.ok)
                .map((r) => r.channel)
                .join(", ")}) — the sample contact should be there now.`
            : `Nothing got through: ${results.map((r) => `${r.channel}: ${r.error}`).join("; ")}`,
          sent: text,
          results,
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
