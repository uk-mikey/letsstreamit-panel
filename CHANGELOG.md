# LetsStreamIt Panel — Changelog

All releases of the LetsStreamIt panel, newest first. Dates are in UTC.

| Version | Date |
| --- | --- |
| 1.1.13 Beta | December 31, 2026 |
| 1.1.12 | December 12, 2026 (refreshed December 13–23, 2026) |
| 1.1.11 | December 12, 2026 |
| 1.1.10 | December 12, 2026 |
| 1.1.9 | December 12, 2026 |
| 1.1.8 | December 12, 2026 |
| 1.1.6 | November 30, 2026 |
| 1.1.5 | November 25, 2026 (release asset rebuilt November 29, 2026) |
| 1.1.4 | Not recorded (between November 19 and November 25, 2026) |
| 1.1.3 | November 19, 2026 |
| 1.1.2 | November 11, 2026 |
| 1.1.1 | Not recorded (before November 11, 2026) |

## 1.1.13 Beta — December 31, 2026

### DJ chat bot

- Link a Telegram bot or a Discord app to a station on the Integrations tab. The bot answers `help`, `nowplaying`, `listeners`, `queue` and `skip`.
- When a station goes live, the bot posts a live-now message to the chat.
- Bot tokens are stored encrypted and never shown in full.

### Station groups

- New page **Groups** (`/dashboard/groups`). An owner puts stations in one group and copies a playlist, schedule, rotation or backup stream to every member.

### Rotation feedback

- Listeners can like, skip or dislike the track that is on air on the public station page and the now-playing page.
- The AutoDJ orders upcoming tracks by this feedback. Old votes drop out of scoring after 30 days.

### Time-based automations

- New owner-only **Automations** tab. A rule runs at a set time in the station's time zone, every day or every hour, with weekday and date-range limits.
- Actions: change the public theme, queue a playlist, or play a liner. Each run is logged.

### Video now-playing overlay

- A video station can show a lower third with the track and artist. The panel runs its own ffmpeg bridge from the engine loopback to flat HLS.
- The overlay is off by default. It needs ffmpeg with the `drawtext` filter and a font.

### Installable app with push alerts

- The panel installs as an app (PWA). The service worker keeps an offline copy of the last 40 dashboard and admin pages.
- New **App & alerts** card on the account settings page. Web push alerts tell you about a shift that starts soon and about a stream that goes down. It uses built-in Node crypto only (VAPID, aes128gcm).

### Station presets

- The new-station form offers five presets: Lofi & chill, News & talk, EDM club, Community radio, Classical & jazz. A preset fills theme, genre, tagline, starter playlists, rotation rules and open show slots.

### Open shift board

- The Schedule tab has an **Open shifts** board. An owner can mark a slot as open to crew. Crew can claim it, and the claim is row-locked, so two people cannot take the same slot.

### Now-playing SVG badges

- Public route `/api/stations/<id>/now-playing-badge` returns a small SVG badge with the current track or `On air` / `Offline`. Dark and light styles, two sizes.
- The Branding tab shows a live preview and ready-made HTML and Markdown snippets.

### Best-time-to-go-live heatmap

- The Analytics tab shows a 7×24 listener heatmap, with 2, 4, 8 and 12 week ranges and the top three slots in plain words.

## 1.1.12 — December 12, 2026 (refreshed December 13–23, 2026)

### Small-server build

- The update runs in two parts: source and dependencies first, then the production build. Part 2 can run alone with `sh -s -- build`.
- The installer adds swap up to 4 GB, stops the panel while it builds, frees the page cache and reads a container's real memory limit. It does not count zram as swap.
- The build writes a log. `sh -s -- logs` prints its path and the last 30 lines.
- The build's V8 heap is capped at 768 MB, or 1024 MB when 4 GB of real swap backs it. A heap-limit failure retries with more memory. A killed build retries at 640 MB.
- A build that writes no `.next/BUILD_ID` now counts as failed, so a silent stop cannot pass as success.
- The type check runs before `next build`, with its own 1 GB heap floor and route types.
- Dynamic file paths no longer make Turbopack trace the whole project.
- Turbopack's build cache is no longer written.

### Installer

- Install, update, build, logs and uninstall commands use `https://onair.letsstreamit.com/install.sh`. GitHub, Google Drive and OneDrive hold backup copies of `install.sh` in `BACKUP_INSTALL_URLS`.
- The panel's one-click updater and `update.sh` try onair first and fall back to the GitHub, Google Drive and OneDrive copies when onair fails. An explicit `LST_UPDATE_SCRIPT`, or a release feed line naming another installer, is used alone. Both check that a downloaded file is `install.sh` before running it, and fetch OneDrive links with a browser user agent and a cookie jar. The update card's "Run it yourself" command uses the panel's `/update.sh` for the onair installer, so the manual command gets the same backup fallback.
- Source downloads use `https://onair.letsstreamit.com/source` first. `BACKUP_SOURCE_URLS` lists the GitHub release asset, the Google Drive file and the OneDrive copy; OneDrive links are fetched with a browser user agent and a cookie jar.
- The panel's release check reads `version.json` from GitHub: the panel repository first, the installer repository as backup. The dead onair `/api/version` and the stale Google Drive feed are no longer used.

### Next.js

- The panel runs on Next.js 16.4.6. It closes every advisory that 16.4.3 carried, including the one that stopped the build after compilation with no error.
- Next.js 16.5.1 closes the advisories too, but the adapter that hosts the site cannot run 16.5 yet.
- The upgrade reminder stays off, so a future advisory cannot stop an unattended install.

### Panel domain and SSL

- The stock nginx "Welcome to nginx!" page no longer stands in for the panel. The installer stops and disables the nginx service its package starts, Caddy mode stops it before Caddy starts, and the panel stops it when you choose ports 80 or 443.
- The SSL page's "Reload web server & restart stations" button keeps the configured domain in the nginx site. It no longer writes `server_name _`.
- At boot the panel refreshes an existing nginx site that has a usable certificate, so a site written with `_` is repaired after the update.
- The Admin overview checks the public panel URL. It warns when the address shows the nginx welcome page, another page, or does not answer.
- The nginx site uses `listen 443 ssl http2;` instead of the separate `http2 on;` directive. Older nginx versions accept this and no longer fail with `unknown directive "http2"`.
- The release check downloads the live onair installer and requires its `SOURCE_SHA256` to match the release archive before it writes the archive.
- If nginx is installed, the panel updates the site and `nginx -t` accepts it, and the nginx service is stopped or failed, the panel starts the service automatically so the domain comes back without a manual restart.

### Security

- The OBS overlay keeps station data out of its inline script. The station id and offline label are read from escaped data attributes, so a station name with `</script>` cannot run script.
- Nginx site rendering validates the domain, port and certificate paths. Setup and install reject invalid domain names.
- Private keys, combined PEM files, engine and ingest configs, hook secrets, database backups, `.env.local` and updater state/log files are written `0600` and existing files are tightened. Backup directories are `0700`.
- The panel updater accepts only `https://` installers with no credentials and runs curl with https-only protocol and redirect flags. The installer validates environment inputs, rejects control characters in SMTP values, passes download URLs as single arguments, checks manifest source URLs, and uses a private temporary directory for the source archive.
- The web-services binary lookup scans `PATH` directly instead of using `sh -c`.
- No sudoers rules were added; the repository has no sudoers file or `NOPASSWD` rule.

### FTP and uploads

- FTP over TLS works again. The combined certificate+key PEM is split into the certificate and the key before Node builds the TLS context. Before, `AUTH TLS` answered 431, so FileZilla with explicit FTPS could log in only by falling back and could not retrieve a directory listing or upload files.
- Saving FTP settings now opens the FTP control port and passive range in the host firewall (ufw or firewalld), as saving the panel ports already does. The save result shows the firewall's answer.
- Music uploads larger than 10 MB work again. The other API routes keep a 128 MB proxy body buffer (`experimental.proxyClientMaxBodySize`).
- The media upload cap is now 1 GB (up from 100 MB), for web and FTP uploads alike. The nginx site allows 1100 MB request bodies, so a 1 GB file plus multipart overhead gets through.
- The web media upload streams the multipart body straight to a temporary file and renames it into place, so a 1 GB upload does not sit in memory. The upload route is excluded from the Next.js proxy matcher so the proxy cannot clone and buffer its body; the route runs the same cross-site check itself, and the 1 GB cap, quota, free-space, extension and audio-header checks still apply. Abandoned `.upload-*.part` temp files left by a crash or killed upload are removed on quota checks, library sync and scheduler maintenance, and hidden temp files do not count against the station quota.
- The media library upload reports the HTTP status when an error page is not JSON instead of showing "Network error".

### AI

- The AI section adds free Groq and OpenRouter providers. Both use the OpenAI Chat Completions API.
- Groq defaults to `openai/gpt-oss-120b`. OpenRouter defaults to `openrouter/free`.
- Customers see a provider only after an admin ticks it in Admin → AI → Panel settings → Allowed providers.

## 1.1.11 — December 12, 2026

- The panel passes a clean production type check again.
- The version manifest helpers moved out of the route file. A build that checks types no longer stops on the extra `sourceDigest` export.
- The installer and the panel are otherwise 1.1.10.

## 1.1.10 — December 12, 2026

- The installer's OneDrive fallback now carries the 1.1.10 archive. The backup mirror no longer serves an older release.
- On servers with 2 GB RAM or less, the installer frees memory before the build.
- The panel is otherwise 1.1.9.

## 1.1.9 — December 12, 2026

- The production build uses one page-data worker. This halves the biggest memory peak of `next build`, so a small build machine no longer runs out of memory.
- No other panel change.

## 1.1.8 Beta AI — December 12, 2026

- An AI assistant answers questions about a station from the account's own Claude, ChatGPT, Gemini or Grok key.
- It reports what is on air, listener counts, repeats, errors and the schedule.
- It has read-only look-ups and station tools for an error summary, a listener summary and show notes.

## 1.1.6 — November 30, 2026

- The panel's public address is a Server settings field. Verification mail, password resets, digests and sponsor links use it. `APP_URL` still takes precedence.
- Administrators can assign an account a streaming server. The stations that account creates are built on it.
- The installer sends one install report after a successful install: a machine fingerprint, the installed version and the domain, to `letsstreamit.com/install/report`. It is skipped on a dry run and cannot fail the install.
- Every Server settings tab shares one width.
- Plugins returns to the top-level Admin navigation.
- The theme studio adds Coffee, Neon, Rosewood, Sakura and Mint.
- Headings across the admin and dashboard carry icons.

## 1.1.5 — November 25, 2026 (release asset rebuilt November 29, 2026)

- Spots stop billing live shows. A due spot is held while the AutoDJ is not what listeners hear, with a per-spot wait or skip policy.
- An atomic claim stops two overlapping rotations from queueing or counting the same spot. One rotation at a time per station, so a playlist rebuild cannot overwrite a queue a tick just wrote.
- The Rotation tab says which spot is held and why.
- HLS gains a multi-bitrate ladder and per-stream metadata. SRT ingress joins the video ingests. Station usage is metered per stream.
- A silence alarm, transcript search across recordings, and an opt-in shoutbox with pre-moderation and a moderator view.
- The Health tab reports engine caps and moves the panel into its own cgroup where the kernel allows it.
- The engine cards and System overview tiles gain icons.
- The theme studio gains Ocean, Grape, Terminal, Slate and Sand.
- The DJ website opens with ten ready-made templates that fill copy and pages without touching publish state.

## 1.1.4 — date not recorded (between November 19 and November 25, 2026)

- Live video can run on MediaMTX, SRS, Red5 Free, NGINX RTMP or optional Red5 Pro with a licensed archive, chosen per station.
- Each engine has its own RTMP port. The stream key is the publish path and is checked on publish where the engine supports it.
- HLS is served through the panel's own HTTPS origin. The installer and firewall open every ingest port. A failed ingest spawn is logged instead of taking the panel down.
- Red5 Free is the open-source RTMP-only server. It is installed at `/opt/red5` and packaged into HLS by ffmpeg.
- Audio adds Rocket Streaming Audio Server (RSAS, x86_64) and HLS audio beside Icecast 2, Icecast KH and both Shoutcast builds.
- HLS plays in the panel's player through hls.js (natively in Safari). It backs off instead of reload-looping while a station is off air. Its tune-in links point at the HLS manifest. Its audience reads as unknown rather than counting the ffmpeg packager as a listener.
- An engine binary that is present but not executable now says so, with the chmod that fixes it.
- The landing page's Engines section lists every engine, all five video ingests included. An older saved list is brought up to the current cards without dropping its custom cards.
- Status and FTP links fall back to the server's own IP when no domain or `public_ip` is configured.
- Admin → Server settings is split into General, Storage, FTP, Appearance, Metadata and Engines sections. It gains a Public IP field and an Update tab with the running version, this build's note, the notes for an available update and the one-click updater.

## 1.1.3 — November 19, 2026

- Shoutcast DNAS 1.9.8 is checked before a station is created. The form says when its binary or 32-bit loader is missing and asks before going ahead.
- A failed start names the package that fixes it. The installer verifies the loader it just installed.
- FTP uploads work from another machine out of the box. The listeners bind all interfaces; `FTP_BIND` pins one.
- PASV replies name the server instead of echoing the client. The passive port answers only the client that opened it.
- The public status page still renders when the database is down.
- Every station page links to its landing page, DJ website and the Android app.

## 1.1.2 — November 11, 2026

- Go live from the browser with no encoder, and simulcast a network show onto another station.
- Adaptive quality for weak connections, listener-side stall telemetry and a graceful listener-limit page.
- Signed tune-in links for members-only stations.
- Sponsorship campaigns with flight dates, dayparts and caps.
- Loudness-levelled AutoDJ uploads.
- Archive-hour slots that play a recording.
- Bulk M3U/CSV library import with duplicate detection.
- Request ETAs.
- The server IP on the status page.

## 1.1.1 — date not recorded (before November 11, 2026)

- Billing plans carry the streaming engine, mount point, HD sound, AutoDJ disk allowance and station count. The panel enforces these when a customer is provisioned and reports them in the usage call.
- The plan catalogue downloads to JSON and imports from another panel.
- First-run setup locks itself once the panel has an admin.
- Every station has a 24-hour listener map on its dashboard and public page.
- Production installs no longer miss the Tailwind PostCSS build toolchain. It is a runtime dependency, and the installer restores it when absent.
