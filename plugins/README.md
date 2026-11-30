# Plugins

Plugins are small self-contained ES modules the panel loads from this folder at
startup. They can react to what happens on the station (tracks, streams, ticks,
listener contacts), add their own HTTP endpoints under `/api/plugins/<id>/…`,
log structured lines, keep JSONB-persisted state, read the settings a host saved
for them, call outbound HTTP with a timeout, and send mail through the panel's
configured SMTP.

They are installed from **Admin → Plugins** — the store. The panel ships the
plugins in this folder, so installing one is a press rather than an upload: it
records the choice, switches the plugin on and gives the host its settings form.
Until a host installs it, a plugin receives nothing, however present its folder
is. Nothing here is required for the panel to run, and one broken plugin is
skipped with an error message on its own page instead of breaking anything.

## Layout

```
plugins/
  my-plugin/
    plugin.json    ← manifest (identity + permissions)
    catalog.json   ← what the store shows: category, tagline, settings form
    index.mjs      ← entry module; DEFAULT-EXPORTS the definition object
```

The entry must be a **self-contained ES module** (`.mjs` or plain `.js`) that
default-exports the definition. It cannot be a TypeScript file and it must not
import anything — not even a node built-in: the loader imports it at runtime with
plain Node, outside Next's bundle graph, and everything a plugin needs arrives in
the payload it is called with. (Calling `registerPlugin({ … })` during import
also works.)

The **folder name must equal the manifest `id`** (lowercase, `[a-z0-9-]`, max 48
chars — it becomes a URL segment and the database namespace).

## plugin.json

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "description": "What it does, in a sentence.",
  "author": "you",
  "panelApi": "1",
  "permissions": ["log", "state", "fetch", "templates", "config"],
  "entry": "index.mjs"
}
```

Permissions gate the `panel` api object a plugin receives. A call to a capability
the manifest does not declare **throws**, so a plugin's manifest describes exactly
what it does — and a permission it never uses is a lie about the plugin. The
`scripts/verify-plugins.ts` audit checks both directions for every shipped plugin.

## catalog.json

The store's view of the plugin. Without it a plugin still runs (its manifest and
its code are what the loader reads) but it appears under **Developer** with no
settings form and no description, which is a fine state for an experiment and a
poor one for a feature.

```json
{
  "tagline": "One line for the store card.",
  "category": "Announce",
  "icon": "📣",
  "audience": "Every station",
  "perStation": true,
  "hooks": ["track", "stream"],
  "what": "The paragraph on the plugin's own page: what it does and when it fires.",
  "how": ["A bullet per behaviour, shown as a grid on that page."],
  "endpoints": [
    { "method": "GET", "path": "status", "what": "What it is doing right now." },
    { "method": "GET", "path": "test", "what": "Do the real thing once." }
  ],
  "fields": [
    {
      "key": "webhookUrl",
      "label": "Webhook URL",
      "type": "url",
      "required": true,
      "placeholder": "https://discord.com/api/webhooks/…",
      "hint": "Discord or Slack incoming webhook, or any endpoint that takes JSON."
    },
    {
      "key": "minSeconds",
      "label": "Minimum seconds between posts",
      "type": "number",
      "default": 30,
      "min": 0,
      "max": 3600
    },
    { "key": "style", "label": "Payload", "type": "select", "default": "discord",
      "options": [{ "value": "discord", "label": "Discord — {content}" }] },
    { "key": "announceStreams", "label": "Announce on air / off air", "type": "boolean", "default": true }
  ]
}
```

- **Categories** — `Announce`, `Monitoring`, `Reporting`, `Listeners`, `Developer`.
  They are the store's shelves, so pick the one a host would look on.
- **Field types** — `text`, `url`, `email`, `textarea`, `number`, `select`,
  `boolean`. A `required` field that is still empty is what puts *Needs setup* on
  the plugin instead of *Running*.
- **Field keys** must match `^[a-zA-Z][a-zA-Z0-9_]{0,39}$`, must not be
  `stations` (the panel owns that key) and must not start with `_`. A key the
  code never reads, or one the form never offers, fails the audit.
- **`perStation: true`** adds a station picker to the settings form. With no
  station ticked the plugin covers every station; with some ticked it only
  receives events about those (an event that names no station — the tick — is
  never filtered, or a scoped watchdog would never wake up).

## Settings

An admin's settings are one JSON document per plugin, stored in `settings` under
`plugin_config_<id>`:

```json
{ "webhookUrl": "https://…", "minSeconds": 30, "stations": ["<station id>"] }
```

The plugin reads them from the api object it is handed:

```js
const url = req.panel.config.get("webhookUrl", "");   // needs the "config" permission
const limit = Number(panel.config.get("minSeconds", 30));
const scoped = panel.config.stations();               // [] means every station
```

`config.get` takes a **fallback**, and that fallback is what a plugin uses before
anyone has saved anything — so a plugin is never handed `undefined` for a field
its catalog declares. The console's save is validated against the same catalog on
the server: a `url` field that is not an http(s) URL, a `number` outside its
bounds, a `select` value that is not one of the choices, or a required field left
empty all come back as a sentence naming the field. A value that is not sent at
all falls back to the field's declared default.

## Hooks

| Hook | Fires when |
| --- | --- |
| `events.tick` | every 60 s scheduler tick (after the panel's own work) |
| `events.stream` | a station's engine started or stopped — `onAir` says which |
| `events.track` | a track was broadcast (post-history-record) |
| `events.contact` | a song request, tip, signup or chat arrived (post-persistence) |
| `request` | any request under `/api/plugins/<id>/…` |

Every hook receives the event payload **plus `panel`**, the api object. Dispatch
never throws: a failing hook is logged and the panel moves on.

## The `panel` api

```ts
panel.log(message, data?)                 // "log"      — structured log → the console
panel.state.get<T>(key)                   // "state"    — namespaced JSONB state
panel.state.set(key, value)               //              one document per plugin: keep it small
panel.state.delete()                      //              wipe this plugin's state
panel.fetch(url, init?)                   // "fetch"    — outbound HTTP, 10 s timeout
panel.templates.render(tpl, vars)         // "templates"— "{{name}}" substitution
panel.templates.send({to,subject,text})   //              mail via the panel's SMTP
panel.config.get(key, fallback?)          // "config"   — what the admin saved
panel.events.on(topic, fn)                // "events"   — subscribe to custom topics
panel.has(permission)                     //              what the manifest allows
```

Mail sent with no SMTP configured is written to the server log rather than
failing, which is the same contract the panel's own mail keeps.

## The two endpoints every plugin answers

So the console's **Test** button works for any plugin, and so a host can see what
one is doing without reading its code:

- `GET /api/plugins/<id>/status` → `{ ok: true, plugin, version, message, … }`.
  A sentence a host can read ("Announcing to https://hooks.sla…XXXX, at most once
  every 30s") plus whatever counters make the plugin legible. Mask anything
  secret-ish: a webhook URL in a screenshot must not be a way to post as this
  station.
- `GET /api/plugins/<id>/test` → does the plugin's real work **once** — posts to
  the webhook, sends the mail, renders the document — and answers
  `{ ok, plugin, message, detail? }` with status `200` (or `502` when a call it
  made failed). It must refuse a caller that is not an admin:

  ```js
  if (req.userRole !== "admin") return { status: 403, body: { error: "Admin access required." } };
  ```

  A test must not mark anything as already done, so pressing it twice is safe.

Anything else the plugin serves is its own business, and `404` with
`{ error: "Unknown path. Try GET /status or GET /test." }` is the shape to keep
for a path it does not know.

## Lifecycle

- Loaded once at server start (after migrations), and on demand from the store's
  **Rescan folder** (for a plugin dropped in by hand).
- **Install** (Admin → Plugins) records the install, switches the plugin on and
  seeds its declared settings. **Pause** switches it off and keeps everything.
  **Uninstall** switches it off and deletes the data it stored on this install —
  its settings, its state and its log. The code stays on disk, so reinstalling is
  one press.
- State lives in `plugin_states`, one JSONB document per plugin, hydrated into
  memory at boot. Logs live in `plugin_log`, trimmed to the newest 200 lines per
  plugin by **Prune logs**. Settings live in `settings` as
  `plugin_config_<id>`; the install record and the switch are
  `plugin_installed_<id>` and `plugin_enabled_<id>`.
- Install records, switches and settings are re-read from the database at most
  once a second, so a change made by one process (a worker, or another instance
  of the panel) reaches the others almost immediately.

## Security model

Plugins run **in-process with the panel** and can import any node module. This is
not a sandbox; it is a documented surface. Install a plugin only if you trust its
author the way you would trust a patch to the panel — because that is what it is.
The store is the list of plugins that came with the panel and were reviewed with
it; anything else in this folder was put there by someone with access to your
server, who could have patched the panel instead.

## Checking a plugin

```bash
npx tsx scripts/verify-plugins.ts --pure   # the rules and every shipped folder, no panel
npx tsx scripts/verify-plugins.ts          # …and the live install → configure → test → uninstall loop
```

The pure half audits **every folder in this directory**: the id matches the
folder, the entry exists and imports nothing, `catalog.json` is valid, every hook
and endpoint it declares appears in the code, every setting the form offers is
read by the code (and vice versa), and the manifest declares exactly the
permissions the code calls — no more and no fewer.

## What ships in the store

| Plugin | Category | What it is for |
| --- | --- | --- |
| `on-air-announcer` | Announce | Every track posted to Discord, Slack or any webhook, rate-limited, with on-air/off-air lines |
| `silence-alarm` | Monitoring | Warns when a station is on the air but has stopped playing anything |
| `playout-log` | Reporting | A timestamped play log per station, served as CSV for a royalty return |
| `request-desk` | Listeners | Requests and tips forwarded to a chat webhook and/or the studio inbox |
| `daily-digest` | Reporting | One email a day: plays, top artists, contacts and stream transitions |
| `now-playing-widget` | Listeners | Public JSON of the current track for a station's own website |
| `uptime-heartbeat` | Monitoring | Pings one URL on a schedule so an outside monitor knows the panel is alive |
| `repeat-alert` | Monitoring | Warns when the same track plays again too soon — a stuck queue or a looping playlist |
| `stream-report` | Reporting | A weekly email of on-air time and outage counts per station |
| `track-logger` | Developer | The smallest complete plugin — the one to copy |
| `webhook-relay` | Developer | Forwards tracks, stream changes and contacts to one signed JSON webhook |
| `webhook-echo` | Developer | A plugin that owns its own HTTP endpoint — the request-hook example |
