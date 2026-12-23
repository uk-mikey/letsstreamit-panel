# LetsStreamIt

Self-hosted internet-radio control panel. Run **Icecast2**, **Icecast KH**, **Rocket
Streaming Audio Server (RSAS)**, **HLS audio**, **Shoutcast DNAS**, a **Liquidsoap AutoDJ**, and
**MediaMTX**, **SRS**, **Red5 Free** or **NGINX RTMP** for live video (plus optional **Red5 Pro** with a
licensed archive) from one dark dashboard — with public station landing pages, embeddable
players, FTP uploads and HTTPS everywhere.

Stack: Next.js 16 (App Router) · TypeScript · Tailwind v4 · Drizzle ORM · PostgreSQL · Node.js 20+ (npm).

## Private station Studio

Open **Dashboard → station → Studio** (`/dashboard/stations/<id>/studio`).
The existing owner/admin/accepted-DJ access rules protect both the page and APIs.

- **Handover checklist:** one active slot per user, up to 50 slots per station.
  DJs control their own readiness and completion; owners/admins can manage all slots.
  This coordinates presenters; it does not switch or test encoder sources.
- **Producer cues:** private text, up to 400 characters, capped at 12 messages per
  user per minute per station. The latest 50 cues from the last seven days are
  shown. Older cues are pruned on the next cue write; completed handovers are
  pruned on the next status write. Both views refresh every five seconds.
- **Microphone soundcheck:** Web Audio level meter with clipping-risk feedback.
  Requires HTTPS or localhost and microphone permission. Audio never leaves the
  browser, is not recorded, and is not routed on air. Stop releases the microphone.
- **Tracklist CSV:** `/api/stations/<id>/tracklist` downloads up to 10,000 entries
  from the previous seven days, oldest first, with UTC time, artist, title and
  source. Formula-like spreadsheet cells are escaped. This is not a certified
  royalty or licensing report.

Migration `0020_station_studio.sql` creates the station-scoped queue and cue tables.
No new dependency, third-party account, or API key is required.

### Programming and replay additions

The Schedule tab now uses `/api/stations/<id>/schedule` for station-scoped,
transactional changes. Owners/admins configure an IANA timezone and create/delete
weekly slots. Overlaps are rejected under a station row lock, and only the owner
or accepted crew can be assigned as presenter. Existing installations default to
UTC; operators should set their timezone and review imported slots (pre-existing
conflicts are not removed automatically).

Assigned presenters can request a replacement; owners/admins approve or reject.
**Approval changes the ongoing weekly assignment, not one dated occurrence.**
Replacement membership is checked again at approval. Timezone changes retain
wall-clock times and therefore change their absolute airtime. Public schedule
views and reminders use station timezone; calendar events use IANA TZID weekly
recurrences. Missing spring-forward times are skipped, and repeated fall-back
wall times match both occurrences. The upcoming list selects the earliest future
occurrence; calendar-client support for IANA TZID is required.

Owners can edit manual replay chapters in Fans. Entries use `seconds | title`,
are capped at 100, sorted, and checked for unique times and recording bounds.
Manual chapters override optional AI chapters, including an explicitly empty
list. The episode page and recordings API both read the authored list. This
adds bookmarks; it does not add an artwork-rendered clip/video editor.

Schedule mutations and chapter saves append actor/action/detail records to
`station_audit`; the Schedule tab displays the newest 50. This is a programming
change log, not comprehensive auditing of every station action. Migration
`0021_programming.sql` creates these additions.

### Suggested additions not yet implemented

The Studio is a first increment, not the entire proposed roadmap. Still pending:
automatic source handovers and encoder connection testing; emergency broadcast
controls; remote guest audio/green room; reusable show clocks; one-off dated
cover-DJ substitutions; artist/explicit-content rotation constraints;
pre-ingest loudness analysis; archive retention controls;
artwork-based promotional clips; show/DJ-specific follows and personal schedules;
live polls and synchronized listening parties; an accessibility/low-bandwidth audit;
silence/disk/source health alerts; complete backup restore rehearsal with optional
media; producer/moderator/uploader permission enforcement; comprehensive audit
logging; configurable audience-data retention; and media-inclusive full-station packages.
(Configuration packages now exist — see [Portable station packages](#portable-station-packages) —
but they deliberately carry no audio, video or recordings.)
Existing recording, podcast, audio-clip, request-moderation, calendar, health-check,
and multi-station screens should not be confused with these broader enhancements.

## Health, restore, accessible playback, and polls

- **Station → Health**: engine/process, published mount source, harbor port,
  library quota and free-volume diagnostics. A manual six-second ffmpeg decoded
  sample warns when mean volume is at or below −50 dBFS. Unsupported/failed
  sampling is reported as unavailable. Samples are limited to one per station
  every 30 seconds per app process; this is not continuous monitoring and the
  harbor port is not proof of an individual DJ connection.
- **Admin → System overview → Server**: how the machine is coping and what it is.
  Load average (one, five and fifteen minutes) read **per core**, so 100% means
  every vCPU has one task waiting and the figure means the same on a 2-core VPS
  and a 64-core host; memory; and the volume the panel keeps media, engine runtime
  and logs on — all three with the bytes spelled out beside the bar, a band word
  (Idle / Steady / Busy / Overloaded) and a colour that follows it. Under that, the
  facts that identify the box: hostname, the distribution from `/etc/os-release`,
  kernel and architecture, CPU model and count, the Node release, the data
  directory and when this panel process started. It sits above the engine roll
  call because "several stations slowed down at once" is a question about the box,
  not about one engine. Free space is `statfs`'s `bavail` — `df`'s *Avail* — so the
  panel never promises an upload the reserved-for-root blocks it cannot have.
- **Station → Overview → AutoDJ storage** — the first card under the station's own
  tab bar, so the limits are read before the controls are: what the AutoDJ plays from,
  and how much room it has. The library's share of **this station's allocation** (its own when it
  has one, otherwise the server-wide setting) and the free space on the server
  volume shared by every station, its media and the engine logs — each with a bar,
  the track count, the 1 GB per-file cap and which limit is in force. Both numbers
  come from the same `mediaBudget()` and `diskUsage()` the upload route enforces, so
  the figure on screen is the figure that will refuse an upload, and a full library
  says so in words along with the place to raise it (the station's own Settings tab,
  or Admin → Server settings when the allocation is the server default).
  The bands, the percentages, the byte and uptime formatting and the wording are one
  pure module, `src/lib/server-load.ts`, shared by both panels — so the admin's
  Server card and a station's storage card cannot disagree about the same number.
  Checked by `npx tsx scripts/verify-server-info.ts` — the arithmetic, the bands, the
  formatting, this host's own `statfs`/`loadavg` figures against `os`, and the admin
  card rendered in a real browser (skipped, never failed, when there is no panel or no
  chromium) — with the live `/api/admin/health` answer and the server-rendered station
  page asserted end to end in `scripts/verify-operations.ts`.
- **Panel ports — the panel can answer on port 80 *and* 443 as well as its own.** Plenty of
  hosting providers block `3000`, where the installer puts the panel, and a proxy mode is not
  always wanted. The **setup wizard asks which ports the panel should answer on**, and
  **Admin → Server settings → Panel ports** can change it later without a reinstall:
  `3000` (the default, nothing extra opened), `80 and 3000`, or `80, 443 and 3000`.
  **443 is what makes the panel's own domain answer over https on a host with nothing in
  front of it** — the case where a certificate was issued, the SSL page said *applied*, the
  streams answered on `https://…:8443` and `https://radio.example.com` still refused, because
  nothing on the host was listening on 443 at all. The panel serves it itself from the
  certificate in Admin → SSL: the same listener machinery as port 80, as one
  `https.createServer` (`src/lib/panel-listener.ts`), with the pair handed to it the way
  Icecast's combined `current.pem` cannot be (the key blocks are stripped out, so the chain
  and the key are separate as OpenSSL wants for a browser-facing listener). It needs a
  certificate first: with none issued, **the row says so** — nothing is bound, nothing
  crashes, and everything else keeps working. Re-picking the choice after issuing one brings
  the port up, and a **renewal swaps the certificate on the running listener**
  (`setSecureContext`), so no visitor's connection is dropped to serve the new pair; removing
  the certificate stops the listener rather than leaving one that can only produce a warning.
  When the panel holds 80 and 443, the panel does **not** also write an nginx site for its own
  domain (`src/lib/nginx.ts`): a site naming ports the panel has already bound could never
  start, and the panel's own HTTPS listener is already answering for the name. Nothing here
  closes a port — Next keeps the port it was started on — so an option only adds a listener
  the panel starts itself, proxying to the panel's own port with the `Host` header untouched
  (stream links and OAuth callbacks keep pointing at the address a visitor used) and responses
  streamed rather than buffered. The choice is stored in `panel_ports`, applied immediately
  when it changes and re-applied at boot (`src/instrumentation.ts`);
  `PANEL_PORTS=80+443+3000` seeds the default for a scripted install (`443` on its own means
  the same, as `80` on its own does). A port that cannot be bound — port 80 needs root, which the installer's systemd
  unit has, and something else may already hold it — is reported as a sentence in the
  wizard and on Admin → System overview (where the Server card names the ports the panel
  is really answering on) rather than failing setup. The choices, the arithmetic and the
  wording are one pure module, `src/lib/panel-ports.ts`. Checked by
  `npx tsx scripts/verify-ports.ts` — the parsing and resolution, a real listener bound and
  fetched through on a second port, and the wizard's option group driven in a real browser
  (skipped, never failed, without a panel or chromium).
- **Port check — "is anything outside this machine actually able to reach these ports?"**
  A fresh install can be unreachable in four ways that look identical from inside the panel:
  the host firewall is not allowing the port, the provider's security group is not, another
  service already holds it (nginx on 80, another radio panel on the station range), or
  nothing is listening yet. The **setup wizard** shows a **Port check** card beside the ports
  question — and **Admin → Server settings** shows the same card afterwards — with a row for
  each port it checks: the panel's own port (and ports 80 and 443 when the panel is
  serving there — 443's row is labelled **Panel (https)** and names the certificate from
  Admin → SSL rather than reading like a plain-HTTP port), the station range, FTP's control
  port plus its passive range, and every live-video ingest (MediaMTX 1935, SRS 1936,
  Red5 Pro 1937, NGINX RTMP 1938 and Red5 Free 1939). Each row carries what was found,
  where that came from, and what to do about it.
  The reading is made three ways, because no one of them can answer alone:
  `src/lib/port-probe.ts` connects to each port on loopback, sweeps the station range for
  ports something else holds (bounded — 512 ports, in batches, so a page load cannot become
  a load generator) and reads `ufw status` / `firewall-cmd`; `src/lib/port-check.ts`, the
  pure half, parses those two outputs and turns the facts into a state, a sentence and a
  fix, including the syntax each firewall really wants for a range (`ufw allow 8000:8999/tcp`
  against `firewall-cmd --add-port=8000-8999/tcp`); and the card itself probes the panel's
  ports from the operator's **own browser**, because a server cannot see its provider's
  security group. A port that is listening here and unreachable from the browser is reported
  as blocked and points at the provider, not at a firewall command that would change nothing;
  a plain-HTTP port cannot be probed from an https page at all, so that case says so instead
  of pretending the port is closed — and port 443 is probed the other way round (over `https:`),
  only when the page is on the name the certificate was issued for, because reaching it by the
  server's IP fails the handshake for a reason that has nothing to do with the port. `GET /api/setup/ports` answers the card: the caller can
  name no port of its own — only which panel-port choice to measure against, and everything
  else probed comes from this install's own settings — it closes to admins once setup has
  run, results are reused for ten seconds, and **Check again** has a two-second floor.
  The installer opens these same ports on ufw/firewalld when it runs, so a fresh install
  does not finish with rows saying the host firewall is in the way (see *The installer opens
  the ports this install needs* under **Run it**). The panel does the same itself
  (`src/lib/firewall.ts`): **Admin → Server settings → Port check** has an **Open all ports
  in ufw / firewalld** button beside **Check again**, and the same pass runs at every boot
  (`src/instrumentation.ts`) so a station range changed after the install, or a ufw someone
  tightened, gets its rules back. Both add the panel's own ports (80/443 when the ports
  choice asks for them), the station range, FTP's control port plus passive range and the
  video-ingest ports, with the syntax each firewall wants
  (`allow 8000:8999/tcp` against `--permanent --add-port=8000-8999/tcp`, then `--reload`).
  Only a ufw or firewalld that is already running is touched (starting a firewall to open
  holes in it is a bigger decision than this), a rule that already exists is a no-op in
  both, a refused rule does not stop the rest and is reported by name, and a provider's
  security group stays out of reach — the browser half of the check is what measures that.
  The same pass runs whenever the ports choice is applied — Admin → Server settings, and the
  setup wizard's finish — so picking "80 and 3000" opens 80 in the host firewall at the moment
  the listener binds it instead of at the next restart. `FIREWALL_AUTO=0` turns every automatic
  pass off for a server whose rules are managed elsewhere; the button still works.
  Checked by `npx tsx scripts/verify-port-check.ts` — the parsing of both firewalls, the
  verdict and wording for every combination, a real socket probed and a real range swept,
  and the card's place in the wizard — with the wizard itself driven in a browser in
  `scripts/verify-ports.ts`.
- **Admin → Server settings → Backups**: the wizard downloads a version 2 JSON
  snapshot of all current public app tables except migrations and backup records.
  Accounts and credentials are included: keep downloads confidential. Media and
  server files are NOT included. The wizard supports at most 20 MB and 50,000 rows
  per table. Legacy version 1 exports remain download-only.
  Stop all stations for rehearsal/restore. Rehearsal locks app tables, imports with
  real PostgreSQL constraints, checks counts, then rolls back. A successful check
  binds the exact content to the admin for ten minutes. Actual restore requires
  `RESTORE DATABASE`, writes a mode-0600 pre-restore snapshot, and commits one
  database transaction. Imported sessions/reset tokens are discarded; sign in
  using an admin account from the snapshot. Sequence values never move backwards.
  This is a maintenance operation; media-inclusive disaster recovery remains pending.
- **Radio playback** uses native browser controls including keyboard and mobile
  volume controls, visible focus, reduced motion, and explicit live/replay labels.
  Configured Icecast companion mounts below the primary bitrate appear in the
  quality selector and are proxied through `stream?bitrate=<kbps>`. Selecting a
  quality pauses playback; press play again. No new transcoder is started. This
  is not a claim of certified WCAG compliance.
- **Fans → Live polls**: owners/admins open or close a poll, 2–6 distinct choices,
  one open poll per station. Public station/DJ website results refresh every five
  seconds; voting requires sign-in with one immutable vote per account. Closing
  is serialized against votes. Migration `0022_polls.sql` creates polls/votes.

## Run it

Everything below installs onto a plain Linux VPS — we run ours on
[VPS For Life](https://vpsforlife.com/client/aff.php?aff=3), and signing up through that
link supports the project. A 2 GB RAM / 2 vCPU instance is enough for the panel and a station
or two; past that you run out of CPU (Liquidsoap and ffmpeg are the transcoders) and
outbound bandwidth (every listener pulls a stream) long before you run out of disk, so
size the plan for listeners rather than for your media library.

**One-line install** (fresh Linux server, as root) — installs PostgreSQL, Icecast2,
**Icecast KH** (Karl Heyes' fork, built from source into `/opt/icecast-kh/bin/icecast`
because no distribution packages it — a failed build only warns, names its log and prints
the compiler's own error, Icecast 2 still works; hosts whose libxml2 is 2.12 or newer, or
whose gcc is 14, get one signature patched in `src/cfgfile.c`/`cfgfile.h` first, since the
upstream source predates libxml2's `const xmlError` error callback and otherwise stops in
`cfgfile.c` with "passing argument 2 of 'xmlSetStructuredErrorFunc' from incompatible
pointer type"), **RSAS** (Rocket Broadcaster's official x86_64 Linux build, unpacked into
`/opt/rsas/rsas` with its status templates), **HLS audio** (an Icecast origin plus the ffmpeg segment packager), Liquidsoap, Shoutcast DNAS 2 **and the legacy 1.9.8** (a 32-bit 2007 build,
fetched from a mirror of the old Nullsoft tools since that download host is gone; it
lands at `/opt/shoutcast1/sc_serv` next to `libc6-i386`/`glibc.i686`, which the 32-bit
binary needs — the panel's own `BIN.shoutcast1`), MediaMTX, SRS, Red5 Free and NGINX RTMP (live video), ffmpeg, nginx
and Node.js 20+,
provisions the database, **gets the app
source without git** (the directory itself, a local copy at `/root/letsstreamit`, or a
download from `/source`; a non-empty directory without the app, such as `/root`, gets a
`letsstreamit/` subfolder), builds the app and
**starts the panel** (systemd unit `letsstreamit`, or a background process writing
`panel.log`), waiting until `http://<server>:3000/setup` responds:

```bash
curl -fsSL https://onair.letsstreamit.com/install.sh | sh
```

Red5 Free is installed automatically from the official open-source Red5 Server
2.0.53 release into `/opt/red5`; it is RTMP-only, so the panel runs an ffmpeg
bridge per station to serve HLS. Red5 Pro is optional and requires a licensed
archive: the one-liner only unpacks it when `RED5_ARCHIVE_URL` points at a
distribution you downloaded from red5.net. Without that variable it is skipped
with a note in the installer summary. Red5 Pro also needs a Pro panel licence:
while the plan is not Pro, the panel refuses each new publish. A stream already
on air keeps running until it reconnects. Both installs also run on `update`, so a panel installed before
either engine existed can repair it without a reinstall.

The installer is served from onair.letsstreamit.com. GitHub, Google Drive and OneDrive
hold backup copies of the same `install.sh`:

| Host | `install.sh` URL |
| --- | --- |
| onair (primary) | `https://onair.letsstreamit.com/install.sh` |
| GitHub (backup) | `https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/install.sh` |
| Google Drive (backup) | `https://drive.usercontent.google.com/download?id=1aCDu6SNNMICDVpPwFfzw_RgqTSLSvkgq&export=download&confirm=t` |
| OneDrive (backup) | `https://1drv.ms/u/c/a465a359eb6dceb4/IQBWOrpabVHJQpwbEe-J9YxwAVgbOTrPXqIeepRskqLVb-E?download=1` |

The source tarball has backup mirrors of its own, and `install.sh` falls back to them on
its own when a source download from `https://onair.letsstreamit.com/source` fails. The
backups are the GitHub release asset, the Google Drive file and the OneDrive copy.

Node.js and npm are installed system-wide (distro package, NodeSource, or the official
tarball), so `node` and `npm` work in every shell afterwards.

**Provider only allows ports 80/443?** Add a proxy mode so the panel is reachable on a
standard port without opening `3000` — point a domain's A record at the server first:

```bash
# HTTP on port 80 via nginx:
curl -fsSL https://onair.letsstreamit.com/install.sh | PROXY_MODE=nginx DOMAIN=radio.example.com sh

# HTTPS on 80/443 with an automatic Let's Encrypt cert via Caddy:
curl -fsSL https://onair.letsstreamit.com/install.sh | PROXY_MODE=caddy DOMAIN=radio.example.com sh
```

Both run the panel on `127.0.0.1:3000` (loopback) and put the proxy in front; open
`http://<domain>/setup` (nginx) or `https://<domain>/setup` (Caddy). Without `PROXY_MODE`
the panel serves directly on `PANEL_PORT` (default `3000`).

**Provider blocks port 3000?** The panel can answer on port 80 itself — no proxy, no
domain, no certificate, and its own port keeps working:

```bash
curl -fsSL https://onair.letsstreamit.com/install.sh | PANEL_PORTS=80+3000 sh
```

**No proxy, and you want `https://your-domain/` to work?** Ask the panel for port 443 too,
and issue a certificate in **Admin → SSL** afterwards:

```bash
curl -fsSL https://onair.letsstreamit.com/install.sh \
  | PANEL_PORTS=80+443+3000 DOMAIN=radio.example.com sh
```

That is the install for a host with nothing in front of it: the panel answers plain HTTP on
80 (where Let's Encrypt's `http-01` challenge arrives) and https on 443 from its own
certificate, over the same listener machinery. It is deliberately a *choice* rather than
something a fresh install does by surprise, because it binds a privileged port and has
nothing to serve until a certificate exists. With no certificate yet, port 443 is reported
as *nothing listening — issue one in Admin → SSL* in the wizard, the Port check and on
Admin → System overview, rather than as a mystery. The installer opens 443 on ufw/firewalld
along with the rest, and **stops the distribution's nginx** if it is holding 80 or 443 (it
stays installed); the panel then writes **no** nginx site for its own domain, since a site
naming ports the panel already holds could not start.

The setup wizard asks the same questions ("Panel ports"), so an install that is already
running can be changed from the browser instead: pick **80 and 3000** (or **80, 443 and
3000**) at `/setup`, or later in **Admin → Server settings → Panel ports**. It applies
immediately — the panel starts its own listeners and proxies to itself — and
`http://<server-ip>/` then reaches the panel. Ports 80 and 443 are privileged: the
installer's systemd unit runs the panel as root, which is what makes this work; on an
unprivileged install the choice is saved and the panel says in the wizard (and on Admin →
System overview) that nothing could be opened on it. Nothing here closes a port, so 3000
keeps answering either way.

**The installer opens the ports this install needs.** On a host running **ufw** or
**firewalld**, the one-liner allows the panel's own ports, the station range
(`STATION_PORT_MIN`/`STATION_PORT_MAX`, 8000–8999 by default), FTP's control port and its
passive range (`FTP_PORT`, `FTP_PASSIVE_MIN`/`FTP_PASSIVE_MAX`) and every RTMP ingest
(`VIDEO_RTMP_PORT` for MediaMTX, `SRS_RTMP_PORT` for SRS, `RED5_RTMP_PORT` for Red5 Pro
when you have installed a licensed archive, `RED5_FREE_RTMP_PORT` for Red5 Free,
`NGINX_RTMP_PORT` for NGINX RTMP), written in
the syntax each firewall wants (`ufw allow 8000:8999/tcp` against
`firewall-cmd --permanent --add-port=8000-8999/tcp`). The setup wizard's **Port check**
probes every RTMP ingest port (1935, 1936, 1937, 1938 and 1939). The station range needs to be open
because DJs publish to a station's own port and the tune-in links hand listeners the
engine's port. It is best-effort and says so: a provider's security group is outside the
script's reach, so a host with neither firewall installed (or neither active) is told to
allow those ports at the provider, and the summary ends with a `Firewall` line naming
exactly what was allowed. `OPEN_FTP=0` leaves FTP's ports to the panel (its listener is off
until it is switched on in Admin → Server settings, and it binds all interfaces when
enabled — set `FTP_BIND=127.0.0.1` to keep it local), `OPEN_FIREWALL=0` leaves the rules entirely to whoever manages them (Ansible,
Terraform, cloud-init) and only prints the list, and a typo in a range or port value is
refused with a warning rather than handed to the firewall. Both halves are checked by
running the installer's own shell functions against stubbed `ufw`/`firewall-cmd` —
`npx tsx scripts/verify-ports.ts`.

**nginx is installed on every server**, whatever `PROXY_MODE` is — the default install
just leaves it idle (nothing listens on port 80). That way switching to `PROXY_MODE=nginx`
later only writes `letsstreamit.conf` and reloads nginx, instead of installing a web
server on a live machine. The installer writes its own site file, so any nginx sites
you already have are left untouched.

The site it writes is sized for big files and a bounded proxy:

- **Uploads through the proxy are allowed up to 1100 MB** (`client_max_body_size 1100m`),
  so a 1 GB file plus multipart overhead gets through. nginx spools a large request body to
  disk rather than holding it in RAM, and the panel's media upload route streams the
  multipart body to a temporary file instead of holding the file in memory. The panel's own
  per-file cap is 1 GB (`MAX_UPLOAD_BYTES` in `src/lib/media-guard.ts`), and each station has
  a media budget (`MEDIA_QUOTA_MB`, default 5 GB). Raise the station quota in the panel if you
  want a bigger library to fit.
- **nginx runs under a 512 MB memory ceiling.** nginx has no `memory_limit` directive —
  what a worker holds is its buffers — so the ceiling is applied where the service itself is
  accounted for, in a systemd drop-in at
  `/etc/systemd/system/nginx.service.d/memory.conf` with `MemoryHigh=512M` and
  `MemoryMax=512M`. `MemoryHigh` throttles first and `MemoryMax` is the hard wall, so a
  busy proxy slows down rather than being killed outright. Read the effective value back
  with `systemctl show nginx -p MemoryMax` — `536870912` bytes is 512 MB. On a host with no
  systemd the installer says so and skips the ceiling instead of failing. Uninstall removes
  the drop-in, recognising it by its marker, so a file you wrote yourself in the same
  directory is left alone.

**Provider blocks every inbound port?** Use a Cloudflare Tunnel — `cloudflared` dials out
to Cloudflare, so nothing needs to be opened on the host. Create a tunnel in the Cloudflare
Zero Trust dashboard (Networks → Tunnels), point its public hostname at
`http://localhost:3000`, and paste its token:

```bash
curl -fsSL https://onair.letsstreamit.com/install.sh | \
  PROXY_MODE=tunnel DOMAIN=radio.example.com TUNNEL_TOKEN=eyJ... sh
```

Open `https://<domain>/setup`. This needs outbound HTTPS only — no firewall or security-group
change.

**Update an existing install:**

```bash
curl -fsSL https://onair.letsstreamit.com/install.sh | sudo sh -s -- update
```

That re-downloads the latest source from `SOURCE_URL` (default
`https://onair.letsstreamit.com/source`, with three backups in `BACKUP_SOURCE_URLS` — the
GitHub release asset
`https://github.com/uk-mikey/letsstreamit-panel/releases/download/v1.1.12/letsstreamit-full-backup-2026-12-12-1.1.12.tar.gz`,
the Google Drive file
`https://drive.usercontent.google.com/download?id=1jhs_aRMwTs8BwoiGEd4sCkJ49B7p9kUH&export=download&confirm=t`
and OneDrive
`https://1drv.ms/u/c/a465a359eb6dceb4/IQCwohSsuKjESJhfQWTkTWIgAQp1cW5LZne96HTsd50gbaQ?download=1`
— tried when the primary does not answer; the OneDrive link is fetched with a browser
user agent and cookie jar), re-runs `npm install`, rebuilds and restarts the panel. An archive older than the release the installer ships is refused on every
install path — a fresh install has nothing installed to compare against, and the mirror can lag
the release, so without that floor it would install a stale build. An update additionally refuses
anything older than the version already installed, since unpacking it over a newer tree would
silently downgrade the panel. The
update then keeps the current source and rebuilds that instead. It also re-checks the engines the package
manager cannot supply (both Shoutcast builds, 1.9.8 included, Icecast KH, RSAS, SRS and Red5
Free), so a server installed before one of them was bundled picks it up here — each step says
“already installed” and does nothing when its binary is present. Run it as root: an unprivileged
update is refused before it can leave the new engines half-installed.

GitHub, Google Drive and OneDrive also hold backup copies of `install.sh` — use one of
the addresses in the installer table above with `sudo sh -s -- update` if
onair.letsstreamit.com does not answer.

Both run the same `update` mode — only the script's address changes. The source
download still comes from `SOURCE_URL` and the backups that `install.sh` keeps for it.

**Update in two parts.** The update says when part 1 (source and dependencies) is done and
when part 2 (the production build) starts. If part 2 fails — usually memory on a 2 GB
server — part 1 is kept, so part 2 can run alone:

```bash
curl -fsSL https://onair.letsstreamit.com/install.sh | sudo APP_DIR=/root/letsstreamit sh -s -- build
```

Use the app directory the failed update printed. `SKIP_BUILD=1` stops after part 1 on
purpose, and the same `build` command finishes it later. The build writes `build.log` in
the app directory and prints its last lines when it fails. To read that file without
guessing the folder, run the `logs` mode — it prints the path and the last 30 lines:

```bash
curl -fsSL https://onair.letsstreamit.com/install.sh | sudo sh -s -- logs
```

**Update with one click:** **Admin → Server settings → Panel update** runs that same
installer for you. The card shows the release this server is on, the one the release feed
announces (with its notes), the installer's output, and the result of the last update. The
update runs in the background — it rebuilds the panel and restarts it, so the card polls
while it works and reads the answer back from disk afterwards: `/var/lib/letsstreamit`
keeps `update.log` and `update.exit` (plus `update.json`, what was started and by which
pid), which is why a finished update is still reported after the restart it performs. Only
the panel restarts; station engines keep streaming. It needs the panel to run as root, like
the installer itself — when it does not, the card says so and prints the command to run
instead. A feed's line is never executed as given: only the documented
`curl … | sh -s -- update` form is accepted and only its URL is used. When that URL is
the onair installer and onair fails, the updater tries the GitHub, Google Drive and
OneDrive copies in that order. It checks that a downloaded file is `install.sh` before
it runs it, and fetches OneDrive with a browser user agent and a cookie jar. A feed
that names another installer uses that installer alone. The card's "Run it yourself"
command points at this panel's `/update.sh` for the onair installer, so the manual
command gets the same backup fallback; it shows a custom installer directly.

**Uninstall from the server:**

```bash
curl -fsSL https://onair.letsstreamit.com/install.sh | UNINSTALL=yes sh -s -- uninstall
```

Stops the panel and station engines, drops the `letsstreamit` database and `app` role,
and deletes the data directory, the bundled Shoutcast binary, the generated nginx site
config, the certificate it published into `/etc/nginx/ssl/letsstreamit` and the app folder (system packages, including nginx, are left installed). Without `UNINSTALL=yes` the script only prints
the plan; add `DRY_RUN=1` to preview every action without running it.

The script is served from this app at `/install.sh` (source: `public/install.sh`), and the same
updater at `/update.sh` (source: `public/update.sh`) — `curl -fsSL https://<host>/update.sh | sh`
is the update line above under a shorter name. It tries the onair installer first and falls back
to the GitHub, Google Drive and OneDrive copies when onair fails. An explicit `LST_UPDATE_SCRIPT`
is used alone, without the backup fallback. It is idempotent — re-running skips anything already installed and never overwrites
an existing `DATABASE_URL`.

**Host your own release feed (the hosted manifest).** Every panel serves a manifest of
its own build at `/hosted.manifest.json` — the same document `/api/version` has always
served, in a shape a non-browser fetches — built from whatever host the request arrives
on, so it needs no configuration: the version, where the source tarball is, the install
and update commands, and the port, data directory and health path an install uses. Point
another machine at it and that machine installs and updates **from your server**:

```bash
MANIFEST_URL=https://radio.example.com/hosted.manifest.json sh install.sh update
```

`install.sh` reads that document and takes its source URL and the version it expects from
it, so no `SOURCE_URL=` is needed; an explicit `SOURCE_URL=` on the command line still
wins, a manifest that is unreachable changes nothing, and an update whose installed
version does not match the manifest's says so rather than reporting success. `MANIFEST_URL`
is read by the installer, not by the panel — it belongs in the update command (or your own
runbook). The panel's own release check needs no setting: the feed's address is built into
the build — two GitHub-hosted copies of `version.json`, the panel repository first
(`https://raw.githubusercontent.com/uk-mikey/letsstreamit-panel/main/version.json`) and
the installer repository as the backup
(`https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/version.json`).
The check runs by itself (cached for six hours, again every six hours
while the admin console stays open), and what it reports — the running version, and a badge
in the admin header when a newer release exists — never includes either address.

To publish the manifest somewhere the panel is *not* — a static host, an object store, a
CDN — or to pin one exact release, write it to a file:

```bash
npm run manifest -- --origin https://radio.example.com
# → ./hosted.manifest.json, plus the install/update lines to hand out

npm run manifest -- --origin https://radio.example.com --out dist/hosted.manifest.json \
  --version 1.4.0 --notes 'Fixes the AutoDJ queue.' \
  --sha256 "$(sha256sum lsi-1.4.0.tar.gz | cut -d' ' -f1)"
```

`--origin` is the only thing required (or `APP_URL`); `--version`, `--notes`, `--published`,
`--source`, `--release`, `--port` and `--data-dir` override the defaults, `--print-only`
writes it to stdout and `--quiet` keeps it to the file. The file is read back through the
same parser before it is written, so a document that would not survive its own round trip
is refused here rather than on the machine that installs from it.

A manifest is tolerant on purpose: a hand-written `{"version": "1.2.3"}` (the shape the old
feed used) or `{"source": "https://…/source.tar.gz"}` both read, with the rest defaulted;
unknown keys are kept as written, and only a document with no usable version is refused.
The panel's side of it is `/api/updates`, which reports the running version and, when the
embedded feed announces one, the newer version and its notes — nothing that would tell a
browser where the feed lives. This server's own manifest URL, install line and update line
are always `/hosted.manifest.json` and the `install.sh` commands above.

**Changelog feed.** The panel publishes its release history at `/api/changelog`, and
`letsstreamit.com/changelog` is built from that document — so a release appears there
without anyone editing the site. Entries are merged newest-first from three sources: the
release history a manifest carries (`extra.changelog`, a list of
`{version, notes, publishedAt, url}`), the release the embedded feed announces, and the
running build — de-duplicated per version, capped at 100, and always containing the version
this server is on. Half-written entries are dropped rather than published. The response is
public (the same notes the admin update screen shows) with `access-control-allow-origin: *`
and a five-minute cache, and it needs no per-install configuration. To carry history,
publish it with the release document:

```json
"extra": {
  "changelog": [
    { "version": "1.2.0", "publishedAt": "2026-02-01T09:00:00Z", "notes": "Runs on the new engine." },
    { "version": "1.1.0", "publishedAt": "2026-01-12T09:00:00Z", "notes": "One-click updates." }
  ]
}
```

The document, the installer's reader and the live endpoints are checked together:

```bash
npx tsx scripts/verify-manifest.ts          # 67 checks (pure + live) → ALL CHECKS PASSED
npx tsx scripts/verify-manifest.ts --pure   # the document and install.sh's reader alone
npx tsx scripts/verify-update.ts            # 48 checks → ALL CHECKS PASSED
npx tsx scripts/verify-installer.ts         # 8 checks → ALL CHECKS PASSED
```

**Release preflight.** Before uploading a release archive, run
`npm run verify:release`. It builds the archive with `SOURCE_SHA256=skip` in its
embedded installer, runs the embedded and published installers' own version and
checksum guards against that archive, requires `public/install.sh`, the local
installer mirror and `isolate/public/install.sh` to pin the same bytes,
requires `version.json` to name this release and match
`letsstreamit-installer/version.json`, and
downloads the live onair installer from `INSTALL_URL` to require
its `SOURCE_SHA256` to match the archive too. The verified archive is left at
`.backup-staging/<archive-name>`; upload that exact file. The default run is
read-only: on changed sources it prints the new digest and fails while the pin is
stale. Add `--write-pin` to build and write that digest into all three local
installers. When the digest changes, upload `install.sh` to onair.letsstreamit.com and the new
`letsstreamit-installer/install.sh` and `version.json` to the GitHub installer repo, then run the
read-only check again so the live copy is proved to pin the same archive before
the archive is written:

```bash
npm run verify:release -- --write-pin   # pin the new digest, then verify
npm run verify:release                  # read-only check for CI and re-runs
```

Archive mtimes are normalized and the embedded copy drops the pin, so writing
the pin does not change the archive bytes.

`verify-update.ts` drives the updater's state machine against a temporary directory with an
injected runner (running, finished, failed, killed — no installer runs), asserts that only
the canonical update line's URL is ever taken from a feed, and asserts the changelog merge:
half-written entries, duplicates, an uninstalled release, and a feed that cannot be read.

The live half fetches `/hosted.manifest.json` and `/api/version`, proves they agree, and
drives `install.sh`'s own `json_string`/`json_nested`/`read_manifest` functions — lifted
out of `public/install.sh` and run in a real `sh` against a stubbed `curl` — over both the
fixture manifests and this panel's live one.

**No git required.** The release source archive is served from
`https://onair.letsstreamit.com/source`, with GitHub, Google Drive and OneDrive backups,
and every panel also serves its own source at `/source` as a gzip tarball. The installer
downloads the release archive automatically when the target directory has no source — no
repository, no checkout, no credentials:

```bash
# Just grab the release source anywhere (unpacks into ./letsstreamit):
mkdir -p letsstreamit &&
curl -fsSL https://onair.letsstreamit.com/source | tar -xz -C letsstreamit &&
cd letsstreamit
```

The archive contains the app source only (`src/`, `public/`, `drizzle/` and the
root config files) — never `node_modules`, build output, data directories or env
files. The installer uses the source already on the server (the directory itself,
or a local copy at `/root/letsstreamit`) when it finds one, and otherwise downloads
from `SOURCE_URL`. Other options: `APP_DIR=…`, `SOURCE_URL=…`, `PANEL_PORT=3000`,
`PANEL_PORTS=3000` (or `80+3000` to also answer on port 80, `80+443+3000` to serve
`https://` from the panel itself as well — see above), `SKIP_BUILD=1` (stop after part 1;
finish with `sh -s -- build`), `DRY_RUN=1` (print actions without running them).

**Which archive `/source` serves.** This project's own hosted deployment ships
the release archive `install.sh` pins in `SOURCE_SHA256` — not a snapshot of the
tree being deployed — because the installer refuses anything that is not that
release, so a mirror built from a newer tree is skipped on every install. A
build of your own check-out serves *your* tree instead, so a fork or a local
change installs itself and nothing is dropped. `INSTALL_PINNED_SOURCE=1` opts a
build into the release archive; `INSTALL_PINNED_SOURCE=0` forces your tree even
on a build that would otherwise pin.

**Manual:**

```bash
npm install
npm run dev        # binds 0.0.0.0:3000
```

First visit opens `/setup` — one click on **Run auto setup** migrates the database,
creates the admin account (username `Admin` by default, generated password shown once)
and signs you in. Sign in later with your **email or username**. Migrations also run
automatically at boot (`src/instrumentation.ts`).

**Admin account check & reset (command line):**

```bash
npm run admin -- check    # show admin/user status — exits 1 when no active admin
npm run admin -- reset    # create the admin if missing, else regenerate its
                          # password (printed once) and revoke its sessions
npm run admin -- reset --email admin@example.com --password 'Str0ngPass1'
```

`reset` targets `--email` when given, otherwise the current admin; an address
that exists but is not admin is promoted. Both commands read `DATABASE_URL`
(default: the local `letsstreamit` database), and `GET /api/setup` reports the
same checker as JSON: `{ available, hasAdmin, admins, users }`.

## Feature map

| Area | Where |
| --- | --- |
| Station dashboard | `/dashboard`, `/dashboard/stations/[id]` — each feature has its own tab/route: Overview (controls, credentials, listeners), Media, Playlists, Schedule, Rotation, Fans, Analytics, Crew, Integrations, Landing page, Video (video stations) and Settings |
| DJ crew | `/dashboard/stations/[id]/crew` — invite DJs by email to operate a station (library, playlists, schedule, rotation, AutoDJ, going live, stats) without owning it; invites to an address without an account become a one-time link, and removal takes effect immediately. Owners/admins keep Settings, Landing page, Integrations |
| Webhooks | `/dashboard/stations/[id]/integrations` — POST station events to Discord, Telegram or any URL, per-event selection, optional HMAC signing, one-click test delivery and a delivery log with retries |
| Station directory | `/stations` — the panel's own public directory. Strictly opt-in per station (Landing page & branding → Station directory) with a genre tag; searchable by name/genre/tagline, on-air stations first, latest listener count per station |
| Portable station packages | Station → **Integrations → Station transfer** (owner/admin): export a versioned JSON package of a station's configuration, publish it behind a revocable link another panel pulls, or import one into this station after previewing every add/update — and **Import a station** on the dashboard creates a new station from a package. Media and credentials never travel; see [Portable station packages](#portable-station-packages) |
| Admin console | `/admin` (users, stations, server settings, health) |
| Let's Encrypt SSL | `/admin/settings/ssl` — trusted TLS certs via HTTP-01 or DNS-01 (Cloudflare or manual), wildcards included |
| Public landing page | `/s/[slug]` — background, profile image, accent colors, player, now playing, tune-in links |
| Embeddable player | `/embed/[id]` (iframe) — copy the embed code from the station page |
| Muses Radio Player | free [muses.org](https://www.muses.org) HTML5 player — pick a skin per station and copy the ready-made embed code for your own website |
| Social links | Facebook, X, YouTube, Instagram and website shown as icons on the public landing page — add a handle (`@radiofm`), a bare name or a full URL and the panel fills in the rest |
| HTTPS stream proxy | `/api/stations/[id]/stream` (CORS-open, Range-capable) |
| Now playing API | `/api/stations/[id]/public` (polls every 15s in the UI) |
| Last.fm artist info | `/api/stations/[id]/lastfm` — bio, image, tags, album art & top tracks for the on-air song (key: Admin → Server settings → Last.fm; read on every call, so a key saved or removed there applies to the next request — API responses are cached for 15 minutes, the key is not) |
| Song recognition (SoundHound / Shazam / AudD) | `/api/stations/[id]/shazam` — “Identify this track” on **every** station page: the server samples ~12s of the station's own stream and fingerprints it, so an untagged or mis-tagged stream still names the song (keys: Admin → Server settings → Song recognition, or `SOUNDHOUND_API_KEY` + `SOUNDHOUND_API_URL` / `SHAZAM_API_KEY` / `AUDD_API_TOKEN`; results cached 60s per station, one provider call per station every 15s) |
| Media library | upload, search, rename, download, delete — disk-synced |
| Playlists & the AutoDJ queue | `/dashboard/stations/[id]/playlists` — organize tracks into shows, give a playlist its own **Play order** (In order, Shuffle, Random, or *Rotation decides*) and press **Rescan** to re-read the media folder and rebuild the AutoDJ queue from what that playlist holds now. What the queue means to the engine, and the repeat it used to cause, is in [Playlists & the AutoDJ queue](#playlists--the-autodj-queue) |
| Live video | station type “Live video” — DJs publish RTMP with OBS to **MediaMTX**, **SRS**, **Red5 Free**, **NGINX RTMP** or optional **Red5 Pro** with a licensed archive (chosen per station), and the panel serves **HLS** through its own HTTPS origin (no extra viewer port), with live viewer counts, a stream key per station and a one-click ffmpeg test signal |
| Bot protection | optional **Cloudflare Turnstile** on sign-in and sign-up — off unless you set the keys (see [Bot protection](#bot-protection)) |
| FTP uploads | explicit **FTPS** (`AUTH TLS`) on `2121` with your panel email as the username + your password — off by default, all interfaces when enabled, with per-address login throttling |
| Listener stats | 60s scheduler → `listener_stats` → chart on station page |
| Optional integrations | 16 third-party services the panel can use — managed Postgres, uptime monitoring + a public `/status` page, a scheduler heartbeat, video replays (Mux), instant search (Meilisearch), a support inbox (Chatwoot), product analytics (PostHog), newsletters (beehiiv/Buttondown), AI voice providers, an AI call-in line, merch (Shopify/Medusa), artist enrichment (Exa), offsite archive (B2/Wasabi/R2) + upload normalisation (Transloadit), abuse protection (Fingerprint), SoundCloud/Mixcloud (players + publishing) and SoundHound/Shazam/AudD song recognition. Every one degrades to built-in behaviour without keys; **Admin → Integrations** shows what is live and runs their maintenance actions |
| AI desk (bring your own key) | `/dashboard/ai` (`/admin/ai` for admins) — each account saves its own AI provider key (Groq and OpenRouter have free plans) and asks about its stations. Read-only look-ups, streamed replies with stated limits, an opt-in digest intro, station tools on each station page, and AutoDJ actions that need a Confirm click. See [AI assistant](#ai-assistant-bring-your-own-key) |
| Tune-in links & API | every station has one public tune-in document — `GET /api/stations/<id-or-slug>/tune-in` (JSON), `?format=m3u` for VLC/Winamp/iTunes, and `GET /api/tune-in` for every station the caller may see (plus `?format=m3u` for the whole lineup). Tune-in links are rendered on `/s/<slug>`, `/stations`, the dashboard cards, the station page and the admin table |
| Plugin store | **Admin → Plugins** (`/admin/plugins`) — the panel ships nine plugins (announcers, watchdogs, a royalty-report play log, a now-playing widget, a daily digest, a heartbeat) and a host installs one in a press: no upload, no shell, no restart. Each plugin has its own page with what it does, the settings form its own `catalog.json` declares, a station scope, a **Test** that does the real thing once, and its recent log; **Pause** keeps everything, **Uninstall** stops it and deletes the data it stored here. Anything dropped into `plugins/` by hand appears too, with its load errors. See [The plugin store](#the-plugin-store) |
| Licence keys | **Admin → Licence** (`/admin/license`) — a host issues keys (label, plan, seats, expiry), revokes or restores them, deletes them, and redeems one *for* a customer who cannot get in themselves; the **Accounts** table lists every customer with whether the gate would let it in, in the same sentence the customer is shown. A customer redeems theirs on `/activate`. Until an account has one it cannot use the panel at all (every `/dashboard` page redirects, every station operation answers 402); admins are never gated, listeners never are, and a station already on air keeps broadcasting. See [Licence keys](#licence-keys) |
| Public API & keys | `/dashboard/api` — the account's own API console: the URL to call (custom or the panel's own), keys shown once with scopes, and every call the API answers — each one tryable from the browser with your key, next to a ready-made snippet. Read it with `Authorization: Bearer lsi_…` or `?api_key=`; see [The public API](#the-public-api) |
| Mobile push (listener app) | `/api/v1/push/*`, the **Mobile push** section of `/dashboard/api` and the **Push** tab of every station's own dashboard (`/dashboard/stations/<id>/push`, its devices, its sends, its announcements) — the listener app registers each install with the push token its library returned, subscribes it to the notifications it wants (station went live, show reminder, your request is playing, announcements), and the panel pushes to exactly those devices. `GET /api/v1/push/events` is open so the app can draw its settings screen; everything else needs a session or a key, and sending needs the **`push`** scope. Without credentials every send is still recorded with its targets instead of delivered; see [Mobile push](#mobile-push) |
| Public engine status page | `http://<host>:<port>/` in a browser loads the streaming server's own status page — the Icecast-family builds (Icecast 2, Icecast KH and RSAS) get a generated live page (now playing, listeners, peak, bitrate, format, tune-in link, refreshed every 5s by reading the server's `/status-json.xsl`), Shoutcast DNAS serves its built-in page. No extra port, no panel session needed |
| AutoDJ controls | Start / Stop / Restart AutoDJ on every station card, station page and Admin → Stations (`POST /api/stations/<id>/autodj` with `{action}`). **New station asks first what you are building** — an *Audio station* or a *Live video station* — and then shows that product's own fields: a radio gets the streaming server it runs on, a video station gets its **Video engine** choice — **MediaMTX**, **SRS**, **Red5 Free**, **NGINX RTMP** or optional **Red5 Pro** with a licensed archive — stored in the same `stations.engine` column as a radio's server. For a radio the **Audio engine** is Icecast 2, **Icecast KH** (Karl Heyes' fork — a different binary, `/opt/icecast-kh/bin/icecast`, with Icecast 2's config and status pages), **Rocket Streaming Audio Server (RSAS)** (Rocket Broadcaster's Icecast-compatible build at `/opt/rsas/rsas`), **HLS (HTTP Live Streaming)** (an Icecast origin packaged into six-second AAC segments by ffmpeg and served through the panel's HTTPS proxy), Shoutcast DNAS 2, or the legacy **Shoutcast DNAS 1.9.8 (Classic)**, which needs its own binary at `/opt/shoutcast1/sc_serv` (32-bit libc) — plus **listen slots**, **AutoDJ bitrate** (32–320 kbps, fed to Liquidsoap), **HD sound** (pins the encode to 320 kbps / 48 kHz stereo — it sits next to Mount point and overrides the bitrate while it is on), a **Disk allocation** for that station's media library (1 GB – 50 GB, or *Server default*) and whether **AutoDJ is armed** (yes/no). Disk allocation and HD are both editable later on the station's **Settings** tab |
| Changeable backgrounds | Admin → Server settings sets a background for the whole app (presets, custom CSS gradient or image URL + dim overlay); Admin → Landing page sets a separate one for `/` and `/features` (`app_background` + `landing_content.background` settings); Station owners pick from a rich gallery of 16 DJ & radio studio backgrounds per station under Landing page & branding (`/s/[slug]`) |
| Admin debug console | `/admin/debug` — runtime/scheduler state, DB counts, storage use, environment key names (never values), per-station engine log tails & manual reconcile |
| Theme engine | 18 presets, any accent colour, a corner-radius scale and contrast-checked derived tints — open the floating control at the bottom-right; Admin → Server settings → Theme sets the install default; each station picks its own preset for its public pages under Landing page & branding |

### Themes

The whole panel is themed by CSS custom properties driven by the theme engine in
`src/lib/themes.ts` — one place that defines every token, so the dashboard, admin
console, auth pages and public station pages all follow the same palette.

Open the floating control in the bottom-right corner to try it:

- **Presets** — Ember Dark (default) and Ember Light, plus Midnight (navy), Carbon
  (graphite + cyan), Forest, Sunset, Ocean (deep sea + sky), Grape (violet), Terminal
  (phosphor green, square), Paper (light), Slate (light, cool blue), Sand (light, teal),
  Coffee (espresso + caramel), Neon (near-black + magenta), Rosewood (burgundy +
  terracotta), Sakura (blush light), Mint (mint light), and High Contrast. Every preset
  carries its own surfaces and accent, so a new one is
  a data entry in `src/lib/themes.ts`; `npx tsx scripts/verify-themes.ts` checks each
  one resolves every variable and keeps body, muted and accent text readable.
- **Accent** — pick any colour. The whole ember ramp is *derived* from it, and the
  engine enforces two contrast guarantees by construction: the primary accent is
  darkened until white button labels pass WCAG AA (4.5:1), and the tint used for
  text on the surface is adjusted until it passes AA against the background. That
  is why a very pale accent (bright yellow, mint) comes out as a deeper shade —
  the studio shows the measured ratios for the current pick.
- **Corner radius** — one slider (0 = square … 1.4 rem = very round) drives cards,
  buttons, inputs and code blocks.

Saving:

- **Save for me** writes the `lss-theme` cookie, so the palette is applied
  *server-rendered* on the next request — no flash of the wrong theme, and it works
  signed-out. It is per browser, not per account, and needs no database row.
- **Set as site default** (admins, or Admin → Server settings → Theme) stores the
  installed default in the `app_theme` setting; visitors without their own choice
  get it. **Reset** drops the personal cookie.
- **Copy CSS** exports the current theme as a `:root[data-theme-id="…"] { … }`
  block for your own stylesheets.

Station public pages use the same engine, and each station can pick its own preset
under **Landing page & branding → Public page theme**:

- **Station default** (no preset) keeps the shipped look — a dark hero page with the
  station's own accent colour, and the now-playing / episodes / history pages inherit
the visitor's panel theme while taking that accent. Every existing station is
  already in this state, so nothing repaints on upgrade.
- **Any preset** repaints that station's public pages — landing page (`/s/<slug>`),
  embed player (`/embed/<id>`), now playing, episodes and history — with the
  preset's surfaces, its own accent (overridable, or set to the station's accent
  with one click), and its corner radius. A light preset really is light: the page's
  gradient, veil and card layers are mixed from the theme's own background, and the
  chosen preset is emitted in full rather than diffed against the panel, so a
  visitor's own theme can never leak into a station's page.

The public-page wrapper also declares `color-scheme`, so scrollbars and native form
controls match a light preset.

Two notes on scope: the shipped default (`#ff6a1a` on white labels) is preserved
exactly as-is — correcting it would silently rebrand existing installs — and themes
change colours and radii only, never layout or fonts.

### DJ crew

A station belongs to the account that created it, but it is rarely run by one
person. The **Crew** tab (`/dashboard/stations/<id>/crew`) invites DJs by email:

- The address already has a panel account → they are on the crew immediately and
the station appears on *their* dashboard with a `DJ` badge.
- The address has no account yet → a one-time invite link is returned for the
owner to hand over (chat, email, whatever this server has). It stops working the
moment it is claimed, and signing in with the invited address claims it
automatically anyway.

Crew members get the operational tabs — Overview, Media, Playlists, Schedule,
Rotation, Fans, Analytics, Video and going live — and the matching APIs. Settings,
Landing page (branding), Integrations and deleting the station stay with the owner
and site admins; a crew member opening those gets a 404, not a "forbidden" hint
that the station exists. The rules live in one place (`src/lib/stations.ts`), so
pages (`requireStation`) and route handlers (`requireStationApi`) agree.

### Station directory

`/stations` is the panel's own public directory: every station whose owner ticked
**List this station** (Landing page & branding → Station directory) plus a genre.
It is searchable by name, genre and tagline, on-air stations sort first, and each
card shows the engine, the live/off state and the newest listener count, plus
tune-in actions (**▶ Tune in**, **.m3u**, **Station page** / **Watch live**) that
play the stream or open its page straight from the directory. Nothing is listed
without that explicit opt-in, and the list is capped so one panel cannot fall over
rendering thousands of stations.

### Integrations (all optional)

Every service below is off until its keys are set, and each one falls back to
built-in behaviour instead of failing — a self-hosted panel must work with no
third-party account at all. **Admin → Integrations** lists all of them with what
they power, which keys are missing, and the actions that would otherwise need a
shell (sync monitors, rebuild the index, publish a replay, archive now, test
heartbeats).

| # | Service | What it adds | Keys |
| --- | --- | --- | --- |
| 1 | Managed Postgres (Tiger Cloud, or any Postgres) | run the control plane on managed Postgres instead of the local cluster | `DATABASE_URL` |
| 2 | UptimeRobot | external HTTP checks for the panel and every engine, plus the public `/status` page and one-click monitor sync | `UPTIMEROBOT_API_KEY` |
| 3 | Cronitor | heartbeat from the 60-second scheduler loop, so a wedged loop alerts instead of going quiet | `CRONITOR_PING_KEY`, `CRONITOR_MONITOR` |
| 4 | Mux | publish finished recordings as HLS replays served from a CDN; episode pages link the playlist + thumbnail | `MUX_TOKEN_ID`, `MUX_TOKEN_SECRET` |
| 5 | Meilisearch | typo-tolerant instant search over the station directory and media library (`/api/search` falls back to Postgres) | `MEILI_HOST`, `MEILI_API_KEY` |
| 6 | Chatwoot | listener support widget on public pages; “Contact us” raises a labelled conversation | `CHATWOOT_URL`, `CHATWOOT_WEBSITE_TOKEN`, `CHATWOOT_API_ACCESS_TOKEN`, `CHATWOOT_ACCOUNT_ID`, `CHATWOOT_INBOX_ID` |
| 7 | PostHog | product analytics — signups, stations, tune-ins, requests (server capture + optional browser snippet) | `POSTHOG_API_KEY`, `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST` |
| 8 | beehiiv / Buttondown | newsletter signup on station pages, with a local subscriber audit | `BEEHIIV_API_KEY` + `BEEHIIV_PUBLICATION_ID`, or `BUTTONDOWN_API_KEY` |
| 9 | ElevenLabs / Cartesia / PlayHT / Resemble | AI liners and voice tracks — the first configured provider wins | `ELEVENLABS_API_KEY`, `CARTESIA_API_KEY`, `PLAYHT_USER_ID` + `PLAYHT_SECRET_KEY`, `RESEMBLE_API_KEY` |
| 9 | Vapi / Retell / Bland | a listener call-in line: the voice agent takes a request, the transcript becomes a song request | `CALLIN_WEBHOOK_TOKEN`, `CALLIN_PHONE_NUMBER`, plus `VAPI_API_KEY` / `RETELL_API_KEY` / `BLAND_API_KEY` |
| 10 | Shopify / Medusa | merch on the public station page, checking out on your own store (or a plain `MERCH_URL` link) | `SHOPIFY_STORE_DOMAIN` + `SHOPIFY_STOREFRONT_TOKEN`, or `MEDUSA_BACKEND_URL` + `MEDUSA_PUBLISHABLE_KEY`, or `MERCH_URL` |
| 11 | Exa | artist news, tour dates and a current biography on the now-playing card, cached for a day | `EXA_API_KEY` |
| 12 | Backblaze B2 / Wasabi / R2 / S3 | offsite archive of finished recordings (retried by the scheduler), with provider presets in Admin | `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` |
| 12 | Transloadit | EBU R128 loudness normalisation and a standard 44.1 kHz stereo MP3 for every upload | `TRANSLOADIT_AUTH_KEY`, `TRANSLOADIT_AUTH_SECRET` |
| 13 | Fingerprint | device-level abuse protection for song requests, support messages and newsletter signups (falls back to IP + user-agent hashing) | `FINGERPRINT_API_KEY`, `FINGERPRINT_REGION`, `NEXT_PUBLIC_FINGERPRINT_PUBLIC_KEY` |
| 14 | SoundCloud | show a station's SoundCloud profile, set or track on its public page with SoundCloud's own player, and publish finished recordings to that account | embed: none · lookups: `SOUNDCLOUD_CLIENT_ID`, `SOUNDCLOUD_CLIENT_SECRET` · publishing: a per-station access token |
| 15 | Mixcloud | show a station's Mixcloud profile or show with Mixcloud's own widget, and publish finished mixes and shows to that account | embed: none · lookups: `MIXCLOUD_CLIENT_ID`, `MIXCLOUD_CLIENT_SECRET`, `MIXCLOUD_ACCESS_TOKEN` · publishing: a per-station access token |
| 16 | SoundHound / Shazam (RapidAPI) / AudD | identify what a station is really playing by fingerprinting its own audio, on every station page and in the dashboard | `SOUNDHOUND_API_KEY` + `SOUNDHOUND_API_URL` (or `SOUNDHOUND_CLIENT_ID` + `SOUNDHOUND_CLIENT_KEY`), or `SHAZAM_API_KEY` (+ optional `SHAZAM_API_HOST`), or `AUDD_API_TOKEN` — or the same values saved in Admin → Server settings |
| 17 | MusicBrainz + Cover Art Archive | the release facts for the on-air track — album, year, label, catalogue ISRC, genres and the front cover — on every station page and in the dashboard | **none required**; `MUSICBRAINZ_USER_AGENT` (the contact their policy asks for) and, for the optional free fingerprint lookup, `ACOUSTID_API_KEY` **plus** Chromaprint (`fpcalc`) on the server |
| 18 | LRCLIB | plain and time-coded lyrics for the on-air song, matched on artist, title, album and duration | **none required**; `LRCLIB_URL` only to point at your own mirror |

**Features 14 & 15 in practice — and an honest limit.** Each station sets its own
SoundCloud and Mixcloud links under **Integrations → SoundCloud & Mixcloud**
(owner/admin only, because a station can also store an access token there), and
the public page at `/s/<slug>` renders each platform's **official embed widget**.
That part needs no API key at all, which is what lets it work on a fresh install.

What this deliberately does *not* do is pull other people's SoundCloud or
Mixcloud audio into the AutoDJ. Both services forbid it, and neither API exposes
a stream URL for that purpose — the embed is the supported way for their audio to
appear on another page. The API half of the integration is the other direction:
reading an account's public profile and uploads, and **publishing the station's
own** finished recordings to its account. Uploading needs an OAuth access token
from that account, pasted per station; it is stored but never rendered, and
without it the publish calls refuse rather than failing silently.

**Check your keys before you rely on them.** The integration clients are verified
against mocked provider responses (URLs, methods, headers, bodies and response
parsing), and the same script is useful on a real install:

```bash
npx tsx scripts/verify-integrations.ts   # → ALL CHECKS PASSED
```

**Feature 10 in practice:** point the voice provider's end-of-call webhook at
`POST /api/webhooks/callin?token=<CALLIN_WEBHOOK_TOKEN>&station=<id-or-slug>`;
the finished call's transcript is parsed (quoted titles, “play …”, shoutouts) and
lands in the station's Requests queue as `☎ +1555…`.

### Song recognition (feature 16)

Every station page — `/s/<slug>`, its “Now playing” page and the dashboard
overview — has an **Identify this track** card. Pressing it makes the *server*
sample about twelve seconds of that station's own stream (loopback, the same URL
`getNowPlaying` polls) and asks a fingerprinting service what the audio is.

The point is the streams whose metadata lies: a DJ who never tags a track, a
relay that strips `StreamTitle`, or a source that writes “Streaming” all leave the
panel with a now-playing title that is wrong or empty — and the charts, history
and hype rows are built from it. Recognition does not rewrite any of that; it is
shown next to the engine's own title so the two can be compared. (The title
itself is recovered one step earlier, from the file the AutoDJ is playing — see
[Reading it off the file](#reading-it-off-the-file) below.)

Three providers. One configured provider is enough, and the panel does not care
which — **SoundHound**, **Shazam** and **AudD** all return the same normalised
result (title, artist, album, genre, release date, label, artwork and the
Apple Music / Spotify / provider links that the payload carries):

| Provider | Credentials | Notes |
| --- | --- | --- |
| **SoundHound** | `SOUNDHOUND_API_KEY` (or `SOUNDHOUND_CLIENT_KEY`) **plus** `SOUNDHOUND_API_URL` | first in the auto order; `SOUNDHOUND_CLIENT_ID` + `SOUNDHOUND_CLIENT_KEY` are sent as Houndify-style identification headers when set |
| **Shazam** (RapidAPI) | `SHAZAM_API_KEY` (a RapidAPI key subscribed to the “Shazam” API) | second in the auto order; `SHAZAM_API_HOST` points at a different gateway when set |
| **AudD** | `AUDD_API_TOKEN` (api.audd.io) | last in the auto order; returns Apple Music / Spotify links too |

**About SoundHound — read this before adding a key.** SoundHound's *Music
Fingerprint Identification API* is real and accurate (2–10s of audio, sub-second
latency) but it is **licensed per agreement**: there is no public endpoint, and
the old developer portal (Houndify) is gone. So the panel treats the endpoint as
configuration, not a constant: the provider switches on only when a key **and**
`SOUNDHOUND_API_URL` are both present, and a key on its own changes nothing. Paste
the URL your SoundHound contact gave you (a partner gateway that wants a signed
request can be fronted by any proxy you like — point the URL at it), send the
sample as raw `audio/octet-stream`-style bytes; the response is parsed
tolerantly, because SoundHound does not publish the JSON shape. A `404` says so in
plain words rather than looking like a mystery failure.

Any of the three can be pasted in **Admin → Server settings → Song recognition
(SoundHound / Shazam / AudD)** instead of the environment — every value is read on
every call, so saving or removing one applies to the next request, and the
environment wins when both are set. That card also has a **provider preference**
(`auto`, or pinned to one provider); `auto` picks the first configured of
SoundHound → Shazam → AudD, and pinning a provider that is not configured falls
back to auto instead of switching recognition off. **Admin → Integrations** lists
the feature with its keys, shows which provider is live, and has an *Identify a
live station* action that runs the whole path once.

Three properties worth knowing, because recognition costs money per call:

- **One call per station per 15 seconds.** Pressing Identify again sooner is
  answered with “try again in Ns” instead of spending another call.
- **Results are cached for 60 seconds per station**, so a page full of listeners
  is one call, not one call each. The `GET` route only ever serves that cache —
  it never samples on its own.
- **Nothing happens for a video station**, and a station that is off air answers
  “the station sent no usable audio — is it on air?” rather than calling anyone.

Without a key the card hides itself for listeners and shows the operator a
pointer to where the key goes. The pure parts of the client (ICY demultiplexing,
all three provider payloads, provider selection, cache and cooldown) are covered
offline:

```bash
npx tsx scripts/verify-shazam.ts   # → 196 checks · ALL CHECKS PASSED
```

### Music metadata & lyrics (features 17 & 18)

Recognition tells you **what** is playing; these two tell you everything about
it, and neither needs an account — so unlike every other integration in this
README, they are **on for every install**:

- **MusicBrainz + the Cover Art Archive** (`src/lib/musicbrainz.ts`) — the album,
  the release year, the label, the catalogue ISRC, genres and the front cover.
  This is the open database behind most music apps, and it is the same data a
  station needs for a reporting pack.
- **LRCLIB** (`src/lib/lyrics.ts`) — plain lyrics, and time-coded ones where
  someone contributed timings, matched on artist, title, album **and duration**
  so a remix or a live take does not answer with the studio words. It marks
  instrumentals instead of returning nothing.

Both appear in a **Now playing · MusicBrainz** card on `/s/<slug>`, the station's
“Now playing” page and the dashboard overview — artwork, release chips and a
collapsible lyrics block. A card with nothing to say renders nothing, and the
lyrics start collapsed.

Three properties are worth knowing, because the upstream services have rules:

- **MusicBrainz allows one request per second per client**, and their policy asks
  for a descriptive `User-Agent` with a contact. Every call goes through one
  in-process queue that spaces requests by a second, so a page with several
  cards cannot burst; the contact string is edited in **Admin → Server settings →
  Music data & lyrics** (or `MUSICBRAINZ_USER_AGENT`), and the blank default names
  this panel.
- **Responses are cached for 15 minutes per lookup**, so every listener on a
  station shares one lookup per track instead of one per tab. The endpoints are
  public and cached; the keys are read per call, never cached.
- **The label is a second request.** MusicBrainz's *search* endpoint reports
  `label-info` as null for every release, so the label comes from a release
  lookup — best effort: if that one request fails, the card keeps the rest of the
  answer rather than turning a good match into an error.

Which release gets shown is a decision, not a coin flip (`releaseQuality` and
`compareReleases` in `src/lib/musicbrainz.ts`): a dated **official** album beats
an undated one, a bootleg, promotion or pseudo-release is pushed back (MusicBrainz
otherwise returns a 2001 promotion copy above the real album), a compilation or
DJ mix is pushed back further, and among equal editions the **earliest** wins —
the year a record came out, not the year of its latest reissue. When a caller
names an album, a release whose title matches it wins outright, because
`release:"Discovery"` also matches *“Discovery: Bonus Tracks From
daftclub.com”*. A weak match (score < 80) has to be clearly better documented
before it can win, so a bad guess cannot be promoted just because it is dated.

**The free fingerprint path (AcoustID).** With `ACOUSTID_API_KEY` *and* the
Chromaprint `fpcalc` binary on the server (Debian/Ubuntu: `apt install
libchromaprint-tools`), a station whose stream reports **no title at all** is
identified from its own audio — the panel samples ~12s of the station's stream,
sniffs the container from the bytes, fingerprints it and asks AcoustID, which is
free and needs no per-lookup payment. This is deliberately the *last* resort: it
only runs when there is no title to look up and no recognition provider has
answered, it is limited to one attempt per station per minute (a sample costs
12s of the engine's audio), and the admin card reports the key and Chromaprint
separately, because “no key” and “no `fpcalc`” are different problems.

### Radio workspace and listener tools

The twelve radio improvements are available through the existing station experience:

| Feature | Where to use it |
| --- | --- |
| Live up-next queue | Station Overview → priority queue: add library tracks, reorder, pin first, remove, or skip the current AutoDJ track |
| Metadata health | Overview → metadata card: engine/ICY vs. MP3 fallback, missing tags, and AutoDJ duration-overrun warning |
| Silence protection | Overview → owner-only protection settings; scheduler samples six seconds of audio every minute when opted in |
| Embedded MP3 editor | Media → Edit tags → Write tags inside MP3; title, artist, album and optional PNG/JPEG cover, with a listener-title preview |
| DJ connection assistant | Overview → copyable BUTT/Mixxx harbor host, port, username/mount guidance and local port test, plus this station's FTP upload host, port, folder and FTPS state; video OBS ingest remains on the Video tab |
| Recently played artwork | Public station → Recently played → Find artwork & release, using the existing MusicBrainz/Cover Art Archive integration |
| Favorite tracks and reminders | ♡ Favorite beside player/history tracks; saved collection at `/dashboard/favorites`; show reminders through the existing Follow controls on Now playing |
| Share cards | Player or Now playing → Download share card: 1200×630 PNG with track, artist, station label when supplied, listening URL, and matching cover when available |
| Moderated requests | Public Now playing → request form; Fans → review; active duplicate titles are rejected and approved matches enter the priority queue |
| Broadcast calendar | Schedule → existing recurring shows, crew assignments, IANA timezone, overlap rejection, cover requests and calendar export |
| Stream diagnostics | Overview → local engine/harbor/TLS checks, public DNS & HTTPS test; Health → decoded audio/storage/event diagnostics |
| Backup stream | Overview → owner-only public backup audio URL; Liquidsoap falls back when live and library sources cannot supply audio |

**Apply engine changes:** restart AutoDJ once after updating the panel to load the
local control socket and priority source. Restart again after changing the backup URL.
The socket is station-local with mode 0600; it is never exposed as a public TCP control port.
Queue edits affect priority requests, not the shuffled library rotation. A live DJ keeps priority;
Skip advances AutoDJ, while opt-in silence recovery disconnects the silent DJ source so the
library can take over. Backup streaming is availability-based, not volume-based: a stream
that remains connected but silent triggers monitoring/recovery rather than automatic remote failover.

**Transcript search:** a station's public `/s/<slug>/episodes` page searches every finished
transcript, not just episode titles — every word of the query must appear in the episode, a title
match outranks a passing mention, and each hit shows the passage around the match and links to that
episode's anchor. The route (`/api/stations/<id>/transcripts?q=`) reads the same rows the page
already publishes, so it exposes no new text, file path or audio, and it only searches rows that
have a transcript. `src/lib/transcript-search.ts` holds the matching and excerpt rules;
`npx tsx scripts/verify-transcript-search.ts` checks them.

**Safety and resource limits:** MP3 edits use ffmpeg stream-copy, preserve compressed audio,
verify written tags and atomically replace the file. Embedded edits affect the next open, not
a currently playing decoder. Covers are PNG/JPEG up to 2 MB. Favorites are account-scoped
and capped at 500. Priority queue admission is capped at 50 through the controls. Two consecutive
bad audio samples create one silence event/owner notification per transition, avoiding a notification
on every tick. Monitoring is off by default and requires ffmpeg; opt-in recovery can interrupt a DJ.
A requested recovery that cannot reach the AutoDJ's control socket — the usual case with AutoDJ
stopped, where there is no harbor to skip — is recorded once as a `silence_recovery_failed` health
event naming AutoDJ as the reason, rather than surfacing as a scheduler error every minute. The alarm
state machine is pure (`src/lib/silence-alarm.ts`); `npx tsx scripts/verify-silence.ts` checks it,
the handover guard and the two switches on the station's tools page.
Metadata staleness is a duration-overrun heuristic, not proof of bad encoder metadata.

**External delivery:** existing Knock workflows deliver `show_reminder` and `silence_alert`
when `KNOCK_API_KEY` is saved in **Admin → Integrations → Listener notifications (Knock)** and the
workflow exists. Without it, notification attempts are stored in the local notification log, not
emailed. The listener app's push notifications are a separate path that does not go through Knock at
all — the panel delivers those itself, to APNs and FCM, with your own API key as the credential; see
[Mobile push](#mobile-push).
Artwork is best-effort/on-demand and requires outbound access to MusicBrainz and Cover Art Archive.
Public diagnostics check the configured public hostname; firewall/NAT hairpin and subscriber-only
streams may prevent a successful probe even when authenticated listeners can play.

**Checks:** `npm run verify:radio` creates disposable accounts/station/media, exercises real
MP3 editing and Liquidsoap queue commands, and tests protected APIs and browser interactions.
Requires PostgreSQL, ffmpeg, Liquidsoap 2.x, a managed preview and Chromium
(`npx playwright install chromium`). Set `RADIO_BROWSER_ORIGIN` to the managed preview URL
if Next's allowed development origins exclude localhost; `RADIO_TEST_ORIGIN` defaults to
`http://127.0.0.1:3000` for API requests. No live station is restarted by the test.

### Listener shoutbox

A moderated text box on the station's public page, using the `chat_messages`
table the panel has carried since 0007 (its original live chat was removed). It
is **off until the owner switches it on**, and when switched on it is
**pre-moderated** by default — turning a box on must not publish the first thing
someone types at 3 a.m.

| Where | What it does |
| --- | --- |
| Station page (`/s/<slug>`) | The box: last 60 visible shouts, a poll every 20 seconds, a 280-character one-line form, and the name field only for a signed-out visitor (a signed-in listener posts under their account name) |
| Station → **Fans** (owner) | The switches — show the box, read every shout first, slow mode, the name the station posts under — and the queue of shouts waiting for approval, with approve, hide and delete |
| Public page (owner/admin) | Pin, unpin and hide a visible shout in place, because a bad shout is noticed while listening, not in the dashboard |

**Moderation states.** `status` is the only state a read looks at: `pending`
(pre-moderated, waiting), `visible`, `hidden` (a moderator's soft hide) and
`deleted` (removed from the page, row kept for the record). Transitions are
checked: a deleted shout cannot be approved back, and pinning only applies to a
visible shout — pin is a publish action, so it must never release something that
was waiting. The old `hidden` boolean and the room columns from the removed live
chat are dropped by the migration (after carrying a hidden message's decision
forward), because nothing has read them since.

**Abuse.** A shout goes through the same `guardAbuse` path as song requests,
with the slow mode as its window (one shout per visitor per window) and the same
visitor hash — so changing the name field does not reset the limit. No IP address
is stored; the hash is not reversible to one. The response never echoes a hidden
shout back to its author: a pending shout is reported as *waiting*, not painted
into the list.

**Endpoints.** `GET/POST /api/stations/<id>/chat` (public),
`GET/POST /api/stations/<id>/chat/moderate` and
`PUT /api/stations/<id>/chat/settings` (owner or admin only). The dashboard card
is hidden from a DJ who merely runs a show; the API checks the role again.

`npx tsx scripts/verify-shoutbox.ts` checks the rules, the moderation states and
the wiring. Migration `drizzle/0045_shoutbox.sql` adds them and applies at boot.

### Per-station engine caps

Every station's Liquidsoap, stream server, HLS packager, simulcast relay and
video bridge runs on the same host, so one run-away encoder used to be able to
take the memory of the box and every other station with it. Each spawn now lands
in a cgroup of its own (`src/lib/engine-limits.ts`): `memory.max`, `cpu.max` and
`pids.max` per station, applied just after `spawn`, with the child's own children
inheriting the cap.

| Kind | Memory | CPU | PIDs |
| --- | --- | --- | --- |
| `liquidsoap` (AutoDJ) | 384 MB | 1 core | 128 |
| `icecast` (Icecast/RSAS/DNAS) | 192 MB | ½ core | 64 |
| `hls` (packager loop) | 256 MB | 1 core | 64 |
| `video` (video bridge) | 768 MB | 2 cores | 128 |
| `ffmpeg` (test signal, relay) | 256 MB | 1 core | 64 |
| `browser` (Studio go-live) | 512 MB | 1 core | 128 |

`ENGINE_MEMORY_MB`, `ENGINE_CPU_PERCENT` and `ENGINE_PIDS` override every kind
(clamped into a band, so a typo of `0` is 32 MB, never "unlimited"). The cap
follows the station through a stream-key rotation because the video bridge's key
is the stream key, not the station id.

**Delegation is proved, not assumed.** Before a cgroup is used at all, the panel
enables the controllers on its delegated subtree, creates a throwaway child,
writes each limit**and reads it back**, then removes it. A cgroup that cannot be
proved is not used: the engine starts uncapped and the reason is written into its
own log. That matters because the failure it replaces was silent — a process in a
cgroup whose limits said `max` *looks* capped in `ps` and is not. The kernel's
"no internal processes" rule is handled too: when the panel's own processes are
in the way it moves **only its own** process tree into a leaf child and retries,
and a candidate holding another service's processes (such as `/system.slice`) is
left alone and reported unusable.

| | |
| --- | --- |
| Unit | `Delegate=yes`, plus `DelegateSubgroup=panel` on systemd 254+ (the installer detects the version; older units get the panel's own evacuation instead) |
| Proof | child cgroup created, `memory.max`/`cpu.max`/`pids.max` written and read back, then removed |
| Placement | after `spawn`, the pid is written to `cgroup.procs` and verified against `/proc/<pid>/cgroup` |

**The runtime diagnostic.** *Station → Health → Engine resource caps* reads the
kernel's answer for that station: which cgroup each engine pid is actually in, and
what the limit files there read back as. It reports `enforced`, `partly enforced`,
`not enforced`, `no engine running` or `host cannot cap` — the last with the
delegation reason, never as a green card. `npm run check:caps` prints the same
report for every station on the host and exits non-zero when any engine is
outside its cap (`npm run check:caps -- --json` for tooling). Run it after
installing or upgrading, and again after changing the unit.

One process is deliberately not capped per station: the shared video ingest
(MediaMTX/SRS/Red5/NGINX), because it serves every station on the host rather
than one. `npx tsx scripts/verify-engine-caps.ts` checks the numbers, the
delegation gate (a plain directory with writable files must be **rejected**, which
is what the old stand-in test could not prove), the diagnostic's verdicts, and
that every station spawn goes through the wrapper. Enforcement on a real systemd
host is only proven by the diagnostic above, which is why it exists.

### Reading it off the file

Steps 1 and 2 of the now-playing chain (`getNowPlaying` in
`src/lib/nowplaying.ts`) describe *the stream*, and a stream can say nothing
usable: a relay that strips `StreamTitle`, a DJ whose encoder was never given a
title, a source that streams the word “Streaming”, or a Shoutcast stats page that
refuses to answer. The AutoDJ, on the other hand, knows exactly which file it
queued.

So Liquidsoap writes it — one line, the file it is playing right now — to
`<data>/stations/<id>/nowplaying.txt` (the `source.on_track` callback in the
script `liquidsoapScript` generates), and the panel adds a third step to the
chain:

| Step | Asked of | Answers with |
| --- | --- | --- |
| 1 | Icecast `status-json.xsl` / Shoutcast `stats?json=1` | the engine's own title and the listener count |
| 2 | the stream's inline ICY `StreamTitle` | the title a browser or VLC would show |
| 3 | the file behind step 2, read with `music-metadata` | the tags **in the MP3 itself**: title, artist, album and duration |

Step 3 is what brings the title back when the stream has nothing to say, and it
is the only step that carries an album and a real duration — which the lyrics
lookup uses to tell a remix or a live take from the studio cut.

The rules that keep it honest:

- **The engine still wins.** A title the engine does report is believed as-is;
  the file is consulted only when there is no title at all, or when the title is
  one of the source's placeholders (`Streaming`, `Unknown`, `-`, …). Nothing is
  ever “corrected” behind the engine's back, and a title that came from the
  engine is returned with no artist, album or duration invented for it.
- **Engine-specific metadata.** Icecast selects the exact mount pathname (including
  URLs with query strings), never another mount's song, and combines separate artist
  and title fields. Shoutcast reads stream 1's `songtitle`, including aggregate
  `streams` responses; `streamtitle` is a station description, not a song. Its ICY
  fallback tries `/;stream` before `/`, and titles containing apostrophes remain intact.
- **The path is validated, not trusted.** The state file is written by another
  process, so a path is accepted only when it names an audio file *inside that
  station's own media directory* — a traversal, a symlink escaping that directory,
  a non-audio file or a hand-edited entry answers nothing.
- **A live DJ has no file.** The callback writes an empty line when the harbor
  is on air, which is what clears the path, and the state file is deleted every
  time the AutoDJ starts — so a stopped station, or a live show, never shows the
  last track the AutoDJ happened to play.
- **Nothing to configure.** No provider, no key, no extra service: it is the
  panel reading a file it already owns. An install whose streams report proper
  titles behaves exactly as before.

```bash
npx tsx scripts/verify-music.ts   # → 200 checks · ALL CHECKS PASSED
```

The checks drive the real clients through an injected `fetch`: the request that
is built (Lucene query, `inc=` list, `User-Agent`, AcoustID parameters), the
parsing of every field shape, release choice, ISRC/year/label extraction, the
one-per-second queue (on an injected clock), the AcoustID error mapping, the
Chromaprint-missing message, container sniffing, and LRCLIB's exact-then-search
fallback, duration ranking, instrumental handling and caching. A final section
runs the live services — including fetching the cover art over HTTP — and reports
those as skipped rather than passed when the sandbox has no egress.

The now-playing fallback is checked against a stub engine serving canned
Icecast and ICY responses, with real MP3 fixtures built byte by byte in the
script (a real ID3v2.3 tag, so the tag values under test are visible in the
source and no encoder is needed): the precedence of engine → ICY → file, the
placeholder titles, the path validation, the tag read, and — when Liquidsoap is
installed — `liquidsoap --check` over the **generated** AutoDJ script for both
engines, so a script this panel hands to a real compiler cannot be a guess.

### Tune-in links & API

Every station exposes the same set of links — the public pages, the directory and
the API all read them from one place (`src/lib/tune-in.ts`), so a link can never
disagree with the panel's own player.

| Link | URL |
| --- | --- |
| HTTPS stream (works in any browser, any origin) | `/api/stations/<id>/stream` |
| HLS audio (works in Safari natively, hls.js elsewhere) | `/api/stations/<id>/hls?file=index.m3u8` — a multivariant master; each rendition is `<kbps>/index.m3u8`, and a player switches on its own |
| Direct engine stream | `http://<host>:<port><mount>` (Icecast 2, Icecast KH and RSAS) · `http://<host>:<port>/` (Shoutcast) |
| Direct TLS stream | `https://<host>:<port+10000><mount>` (Icecast 2 and RSAS; Icecast KH: `https://<host>:<port><mount>`, the station port itself) — only offered when the listener really answers |
| Engine status page | `http://<host>:<port>/` |
| Playlist (`.m3u`) | `/api/stations/<id>/tune-in?format=m3u` |
| Embed | `/embed/<id>` (iframe snippet) |

The stream proxy relays the engine's bytes untouched, and it passes through the
one header that decides whether a player ever sees a track title: a client asks
with `Icy-MetaData: 1`, the engine answers with the `icy-metaint` interval it is
about to interleave, and both survive the hop — so an `<audio>` element, VLC or an
embed on somebody else's site shows the same track the panel does.

Public API, no session required, CORS-enabled (`Access-Control-Allow-Origin: *`)
so a third-party site or a player can read it directly:

```bash
# Everything about one station — resolve by id or by slug
curl https://your-domain/api/stations/midnight-fm/tune-in

# A playlist for VLC, Winamp or iTunes (downloaded as <slug>.m3u)
curl -O 'https://your-domain/api/stations/midnight-fm/tune-in?format=m3u'

# Every station this caller may see, with all links — plus the whole lineup as one playlist
curl https://your-domain/api/tune-in
curl -O 'https://your-domain/api/tune-in?format=m3u'
```

The single-station document carries `station`, `onAir`, `page`, `streamUrl`,
`directUrl`, `statusPageUrl`, `tlsUrl`, `playlistUrl`, `embedUrl`, `embedCode`,
`apiUrl` and a ready `links[]` array; `format` is `mp3` (audio) or `hls` (video),
where the stream URL is the station's HLS playlist. `limit` (1–500, default 100)
caps the panel-wide list.

Visibility follows the same rule as `/stations`: an anonymous caller sees the
stations that opted into the public directory, a signed-in caller also sees their
own stations and the ones they are DJ crew on, and an admin sees every station on
the panel. Tune-in links are surfaced in the UI too — **Tune in** on the public
station page (with Open buttons for every link), **▶ Tune in** / **.m3u** on the
directory cards, **▶ Tune in** + **Public page** on dashboard cards, a **Tune-in
API** / **Status page** action row on the station page, and a **Tune in** action in
Admin → Stations. The tune-in object is also included in
`GET /api/stations/<id>/public`.

### Webhooks

Each station can POST its events to Discord, Telegram or any URL — set up under
**Integrations → Outbound webhooks** (owner/admins only, since webhooks carry
station data and can reach internal hosts).

Events (pick any combination per webhook, changeable at any time):

- `track` — the now-playing title changed, detail is `Artist - Title`
- `go_live` — the engine stopped answering and came back
- `offline` — the engine stopped answering

The body adapts to the endpoint: a Discord webhook URL receives
`{ content, username }`, a Telegram bot URL receives `{ text }`, and everything
else gets the full event:

```json
{
  "event": "track",
  "station": { "id": "…", "name": "Midnight FM" },
  "detail": "Aphex Twin - Xtal",
  "message": "🎵 Now playing on Midnight FM: Aphex Twin - Xtal",
  "at": "2026-10-06T07:13:31.192Z"
}
```

Set a secret and every request carries `X-Lsi-Signature`: the hex HMAC-SHA256 of
the **raw body**, keyed with that secret. Verify before trusting a payload:

```js
const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(req.headers["x-lsi-signature"])))
  return res.status(401).end();
```

Delivery is bounded and observable, because it runs from the 60-second scheduler
loop: each attempt times out after 5 seconds, a failed delivery is retried once
after 0.4s, hooks for one event fire in parallel, and **every attempt is written
to `webhook_deliveries`** — the Integrations tab shows the status, latency and the
receiver's answer, so a wrong URL or a 500 is visible instead of silent. URLs must
be absolute `http(s)` **and resolve to a public address** — see the outbound guard
below. **Send test** posts a `test` event to one webhook on demand, whatever its
event selection says.

### Outbound network guard (SSRF)

Everything this panel dials on a user's behalf is checked first, so a value typed
into the UI cannot be used to reach the network *behind* the box: loopback,
RFC1918/CGNAT, link-local (including the `169.254.169.254` cloud-metadata
endpoint), TEST-NET, multicast, reserved, and the IPv6 equivalents — including
IPv4-mapped forms such as `::ffff:169.254.169.254`. `src/lib/net-guard.ts` is the
single implementation.

- **Webhooks** — the URL must be absolute `http(s)`, carry no `user:pass@`, and
  its hostname (and *every* address it resolves to) must be public. Checked when
  saved **and** again before each delivery, so a name that later starts answering
  with a private address is not dialled.
- **Relay nodes** — the host is validated before it is stored, and the TCP probe
  connects only to the address it just validated, so a DNS answer that changes
  between the check and the connect cannot slip through.
- **Uploads** (`S3_ENDPOINT`, `UPLOAD_URL`) — the destination is operator
  configuration, but the request still leaves the box, so it gets the same check.
  Self-hosted MinIO or a LAN WebDAV gateway is still supported: set
  `LSI_ALLOW_PRIVATE_UPLOAD=1` to allow a private destination for those two
  variables only — webhooks and relays stay blocked.

A hostname is rejected when *any* of its addresses is private: a split-horizon
answer that returns one routable and one internal address is refused rather than
gambled on.

### Security headers

Every response — pages, route handlers, static assets — leaves with a hardened
header set, configured once in `next.config.ts`:

- `X-Content-Type-Options: nosniff`
- `Strict-Transport-Security: max-age=31536000`, deliberately without
  `includeSubDomains`: a panel on one subdomain should not pin its siblings to
  HTTPS. Browsers ignore HSTS over plain HTTP; raise it (or add `preload`) if you
  own the whole domain.
- `X-Frame-Options: SAMEORIGIN`, plus `frame-ancestors 'self'` in the CSP.
- `Referrer-Policy: strict-origin-when-cross-origin` and
  `Permissions-Policy: camera=(), microphone=(), geolocation=()`.
- No `X-Powered-By` (`poweredByHeader: false`) — responses don't advertise the
  framework or its version to anonymous callers.
- A `Content-Security-Policy` that allows only what the panel uses: same-origin
  everything, Cloudflare Turnstile, the SoundCloud/Mixcloud player frames, PostHog
  (when configured), `blob:` for hls.js, and `https:` images for Last.fm/Mux
  artwork. `'unsafe-inline'` is needed for `script-src`/`style-src` because Next
  inlines the hydration payload and the panel inlines its theme boot script and
  the OBS overlay's refresh loop.

Two routes are deliberately framable, because being shown somewhere else is their
entire purpose: **`/embed/<id>`** (the player a station drops on its own site) and
**`/overlay/<id>`** (the OBS browser source). They get `frame-ancestors *` and no
`X-Frame-Options`, so browsers never have to arbitrate between the two; everything
else refuses to be framed.

If you put a reverse proxy in front, don't add a second, *different*
`Content-Security-Policy` there — a browser enforces the intersection of every CSP
it receives, so the stricter one wins and can break the embeds.

### Authentication throttling

Every door that costs the server work — or sends mail — is metered per visitor, so one source
cannot guess passwords, mass-create accounts or mail-bomb an address:

| Endpoint | Limit | Counted when |
| --- | --- | --- |
| `POST /api/auth/sign-in` | 10 / 10 min | a credential check **fails** |
| `POST /api/auth/totp` | 6 / 10 min | a second-factor code fails (six digits is a small space) |
| `POST /api/auth/sign-up` | 5 / hour | an account is created |
| `POST /api/auth/forgot-password` | 5 / 15 min | a reset email is sent |
| `POST /api/auth/resend-verification` | 3 / 15 min | a verification email is sent |

Two properties are deliberate and worth keeping:

- **Failures are counted, not attempts.** Signing in successfully never spends budget, so a
  typo doesn't lock anyone out — the counter only measures failed guesses. It is checked
  *before* bcrypt, the Turnstile round-trip and any email, so a flood cannot burn CPU or SMTP
  quota. This is what protects the panel when Turnstile is unconfigured, which is the default.
- **Per visitor, never per account.** The key is the same hash the abuse guard already uses
  (IP + user agent, or the device id when Fingerprint is configured). Locking an account by
  name would hand anyone who knows an email address a way to lock its owner out.

A refusal is a `429` carrying the same message no matter which address was tried, so tripping
a limit reveals nothing about which accounts exist. Each counted event is a row in
`abuse_flags` tagged with its kind (`signin`, `signup`, `password_reset`, `verify_email`), so
failed logins show up in **Admin → Integrations** beside request and message abuse — and
`flagCount(24)` feeds the abuse figure on `/status`.

The built-in FTP server applies the same principle per source address (five failures start a
lockout that doubles up to 15 minutes).

#### Which address that is

A limit is only as good as the address it is keyed on, and a caller who can choose their own
address has an unlimited budget. So the panel reads it from a header a proxy **overwrote**, never
from one a caller typed: `X-Real-IP` (what the install's nginx vhost sets), then `CF-Connecting-IP`
— and only when the peer is inside Cloudflare's published edge ranges, because anyone can send that
header — then the **last** entry of `X-Forwarded-For`, which is the one the nearest proxy appended
(the panel's own TLS listener appends its peer the same way, so the first entry is whatever the
client typed). Address spellings are normalised, so `::ffff:1.2.3.4`, `[::1]:443` and `1.2.3.4:5678`
are one visitor rather than three, and one implementation serves every caller (`clientIp` in
`src/lib/turnstile.ts`).

State-changing API requests that carry the session cookie are refused when the browser itself says
they are cross-site (`src/proxy.ts`) — which is what keeps the cookie safe in the one configuration
it has to be handed out as `SameSite=None` (embedded in another site over HTTPS). Webhooks, the
provisioning API and OAuth callbacks authenticate with their own credential and are untouched.

### Security audit

**`SECURITY-AUDIT.md`** is the full audit: what was reviewed, what was found and fixed, what was
verified sound (with the evidence), and what is knowingly left alone with the reason. Its regression
net is a script of its own:

```bash
npx tsx scripts/verify-security.ts     # 118 checks: addresses, the cross-site gate, guards, headers, secrets
```

It runs against the live panel for everything that has to be live (real HTTP, a real admin session
and one real browser), and reports anything this host cannot run as *skipped* rather than as a pass.

### Two-factor authentication

Optional, per account, off until someone turns it on under **Account settings → Two-factor
authentication**. It is plain TOTP ([RFC 6238](https://www.rfc-editor.org/rfc/rfc6238)), so any
standard authenticator app works — Google Authenticator, Authy, 1Password, Aegis — and the QR
on the settings page is drawn by the panel itself, so the secret never goes to a third party.

Set-up is shaped around the usual way 2FA rollouts hurt people:

- **Nothing changes until a code is confirmed.** "Set up" stores a secret in an *unconfirmed*
  state and the account keeps signing in with just a password until a six-digit code from the
  app is entered. Walking away halfway cannot lock anyone out.
- **The setup code is burned.** Confirming records the accepted time step, so the first code a
  user ever sees cannot also be the one that gets them in later.
- **Enabling it ends every other session** (the one doing the enabling survives). If someone
  else was already signed in, this is what ends it.
- **Turning it off needs the account password**, so a borrowed session cannot quietly remove the
  second factor. Rotating a live secret has to go through *turn off* first, for the same reason.

With 2FA on, the password step no longer returns a session. It returns a **challenge**: a
single-use `tokens` row with purpose `totp` plus an httpOnly cookie, good for five minutes and
only one per account at a time. Until `/api/auth/totp` accepts a code, the challenge cannot
reach anything — the account is unreachable with it alone, and issuing a new one invalidates the
previous.

Codes are **single-use**: each accepted code stores its time step on the user row, so a code seen
over a shoulder (or replayed from a proxy log) is refused inside its own 30-second window instead
of working for the rest of it. A ±1 step window absorbs a clock that is slightly out either way.

**Recovery codes** — ten per account, issued once when 2FA is confirmed, stored only as SHA-256
hashes and spent as they are used. They are how you get back in without the phone, and the
settings page shows how many remain; if they run out, turn 2FA off and on again for a fresh set.

A wrong code counts against the `totp` throttle above, which is deliberately much tighter than
the password limit: six digits is only a million possibilities.

The algorithm is dependency-free (`src/lib/totp.ts`, ~120 lines of `node:crypto`) and checked
against the published vectors rather than trusted — run it yourself:

```bash
npx tsx scripts/verify-totp.ts   # RFC 4226 + RFC 6238 + RFC 4648 → ALL CHECKS PASSED
```

### Known advisories

`npm audit --omit=dev` reports two high-severity entries describing one advisory —
[CVE-2026-85393 / GHSA-86w9-cpqp-85rv](https://github.com/advisories/GHSA-86w9-cpqp-85rv),
in `node-forge`, reached through `acme-client`. It is **left in place deliberately**:
`npm audit fix --force` must not be run for it.

- **No patched version exists.** The affected range is everything through `1.4.0` and the
  advisory's patched-versions field is *None*; `1.4.0` is the newest release. npm's suggested
  "fix" is to install `acme-client@2.1.0` — a three-major downgrade of the Let's Encrypt
  feature that would not remove `node-forge` (the older `acme-client` depends on it too), so
  following it is a regression, not a remedy.
- **It is not on a code path this panel executes.** The flaw is in RSA PKCS#1 v1.5 signature
  *verification*. Nothing here verifies a signature with node-forge: the app imports no
  `node-forge` directly, and `acme.crypto` — the only part of `acme-client` used (account key
  generation, CSR creation, PEM chain splitting, certificate-info parsing) — resolves to
  `acme-client/src/crypto/index.js`, which is built on Node's `crypto`/WebCrypto and
  `@peculiar/x509` and never loads `node-forge`. The affected module sits behind `acme.forge.*`,
  the library's legacy interface, which this panel does not call — and even that file only
  generates keys and parses PEM/ASN.1.

Re-examine this when `node-forge` ships a fix or `acme-client` drops the dependency; until
then the accurate statement is "present in the dependency tree, not reachable from the code".

### Landing pages & embeds

Each station gets a public page at `/s/<slug>` (edit slug, tagline, accent color,
profile image and background image under **Landing page & branding** on the station
page). The embed snippet renders a compact player on any site:

```html
<iframe src="https://your-domain/embed/<station-id>" width="100%" height="220"
        style="border:0;overflow:hidden" allow="autoplay" title="Radio player"></iframe>
```

### Editable DJ website

Each station can also have a hand-written site for its DJ, served at `/s/<slug>/site` and
published with one switch (Station → **Website**, owner-only). Where the landing page above is
*derived* — the owner picks a slug, tagline and accent and the layout writes itself from the
station row — this one is *authored*: a headline, a short intro, a bio, a list of links, contact
and booking copy, and up to 8 extra pages at `/s/<slug>/site/<page>`.

The two never fight. The DJ website renders inside the station's own theme (the same
`stationTheme` tokens and background recipe as the landing page), and the landing page only
advertises it once it is published — a draft 404s, so a half-written site is not discoverable by
guessing the URL.

| | |
| --- | --- |
| Public URL | `/s/<slug>/site` · pages at `/s/<slug>/site/<page-slug>` |
| Editor | Station → **Website** (owner or admin — crew members operate the station, they don't write its public site) |
| Storage | `station_sites` (one row per station) + `station_site_pages` (ordered, unique slug per station) |
| Endpoints | `GET` / `PUT` / `DELETE` `/api/stations/<id>/site` — the whole document in one save |

**Templates.** The editor opens with ten ready-made sites — club night, weekly radio show, producer /
live sets, weddings and events, lo-fi, drum & bass, talk and podcast, community radio, vinyl only and
festivals. Picking one fills the headline, intro, bio, styles, links and pages; it never touches the
publish switch, the contact email or the automatic sections, because those are the station's
settings rather than the template's. Nothing is stored until **Save website**, and choosing a
template over existing copy asks first. The library lives in `src/lib/site-templates.ts` (client-safe,
type-only imports), and `npx tsx scripts/verify-site-templates.ts` runs every template through the
same parsers the save path uses.

**Automatic sections.** Two sections are read live from the station instead of being written:
the **upcoming schedule** (its `shows`) and the **latest episodes** (its `recordings`). They are on
by default — a site published today gains them without the owner touching anything — and each one
renders only when there is something to show, so an empty schedule is never a blank heading.
Because nothing is copied, a show moved on the Schedule tab, or a recording that finishes after
the last save, is on the site the next time it is rendered.

The schedule card also names the show that is **on air right now** and links to the station's
`.ics` feed, so a listener can subscribe in one click; the episode cards are real players over the
archive, with a link to every episode. Both are switches in the editor (**Automatic sections**),
and the rules behind them (`src/lib/schedule-shared.ts`) are the same ones the dashboard Schedule
tab uses, so the two can never disagree about what "up next" means. A broadcast still being
recorded is not listed as an episode until its file is finished.

What the save path refuses to take on trust:

- **Links must be http(s).** A `javascript:`/`data:` URL on a public page is stored XSS, so the
  scheme is checked (and credentials stripped) rather than the string. A bare `mixcloud.com/you`
  is read as `https`, and an unlabelled row falls back to showing its host. Rows that do not
  parse are dropped on save rather than stored.
- **A page slug is a URL.** Slugs are lower-cased and URL-safe, may not collide (two pages
  titled "Mixes" become `mixes` and `mixes-2`) and may not shadow a route (`admin` becomes
  `page-admin`).
- **Copy is capped and never rendered as HTML** — the bio and page bodies are split into
  paragraphs and drawn as text. Headline 80 chars, intro 240, bio 8000, page body 20000,
  12 links, 10 styles, 8 pages.
- **The publish switch is the only gate**: unpublishing hides the site and the landing-page
  link immediately, without deleting the writing.

The whole document is held in the editor and saved at once, so the nav and the copy cannot
disagree mid-edit; resetting (two-step) deletes the site and its pages but leaves the station,
its media and its branding untouched.

```bash
npx tsx scripts/verify-site.ts   # 144 checks → ALL CHECKS PASSED
```

### Portable station packages

A station's configuration can leave the box it was built on — and arrive on another one. Open
**Station → Integrations → Station transfer** (owner or admin) to export a package, publish it
behind a link another panel pulls, or import one into this station. The dashboard's **Import a
station** card turns a package into a brand-new station on a panel that has never hosted it.

A package is one JSON document: station settings (engine, bitrate, crossfade, loudness, no-repeat
window, subscriber-only, ladder, recording, tagline, accent, page theme, directory opt-in,
Muses player, social and music links), the station's timezone and weekly schedule, playlists
(as track identities), rotation windows, webhooks, relay nodes, the DJ website with its pages,
and membership tiers.

What a package never carries, on purpose:

- **Media, listener history, recordings and follows.** They are the station's *data* and
they belong to the machine they are on; playlists travel as artist/title/path and fill in as the
tracks are uploaded on the receiving side.
- **The port, source password, stream key and page address.** The receiving panel allocates its
own, so two hosts can never fight over one, and a package is never a credential by accident.
- **Secrets** — webhook signing secrets, SoundCloud/Mixcloud publishing tokens, relay passwords.
They are included only when the operator ticks *Include secrets* for that export or that publish
link; the relay password is re-derived from the receiving station's own source password, and an
import without secrets never blanks a stored signing secret.

How the file protects itself:

- **A checksum over the canonical payload.** A package edited after it was exported is refused
("it was edited or truncated in transit"), a package from a newer format revision is refused with
"update this server first", and a hand-written one without a checksum still loads with a warning.
- **Rows, not a dump.** Every section is capped (200 shows, 60 playlists, 500 tracks each, 40
webhooks, 20 relays, 20 tiers, 50 crew) and each row is validated on arrival — one malformed show
is dropped with a warning instead of costing the operator the other 30, and a `javascript:` webhook
or a bad page slug never reaches the database.
- **A preview before anything is written.** The import answers with a plan: for every row, *add*,
*update* or *keep*, matched on human keys (a show's weekday+time+title, a playlist's name, a page's
slug, a webhook's URL+events), so re-importing an updated package updates rows instead of
duplicating them — and a field the package does not carry is never cleared. Sections can be
applied selectively, and the whole write is one transaction plus one `station_audit` row.
- **A schedule slot that would overlap an existing show is skipped with a note** rather than
double-booking a presenter, and an occupied page address is re-resolved (`my-station` →
`my-station-2`) instead of stealing a URL.

Cross-publishing between hosts works through a **publish link**: the owner mints one on the source
panel (label, expiry, secrets yes/no), hands the URL over, and the other panel imports from that
URL. The token is 24 random bytes stored only as a hash and shown once, its reads are counted and
timestamped so the owner can see it was used, and it can be revoked or left to expire — after which
it 404s exactly like an unknown one. The receiving server fetches it through the same public-address
guard the webhooks use (`src/lib/net-guard.ts`, redirects refused), so an import can never be aimed
at the panel's own network.

| | |
| --- | --- |
| Export | `GET /api/stations/<id>/transfer` (`?download=1` file, `?secrets=1` owner/admin only) |
| Preview / apply | `POST /api/stations/<id>/transfer` with `{ bundle }` or `{ url }`, `sections`, `apply` |
| Import as a new station | `POST /api/stations/import` — creates the station for the signed-in account |
| Publish links | `GET` / `POST` / `DELETE /api/stations/<id>/transfer/links` |
| Public pull | `GET /api/transfer/<token>` — session-less, `no-store`, `noindex`, token is the credential |
| Storage | `station_transfer_links` (migration `0025_station_transfer.sql`) |

Crew entries in a package become **invites** on the receiving panel (never access to the exported
station), imported shows are assigned to the importing account, and a station created from a
package gets its own port, source password, page address and ingest path before the rest of the
sections are applied.

```bash
npx tsx scripts/verify-transfer.ts            # pure checks + live end-to-end (needs the panel)
npx tsx scripts/verify-transfer.ts --pure     # 64 checks, no database and no panel
```

The live half exports a real station, imports it into another one and checks what actually landed,
confirms a preview writes nothing, that re-importing adds nothing, that a tampered package is
refused, that a publish link can be read anonymously and then revoked and expired, and — with
`PANEL_PUBLIC_URL` set — pulls a package from another panel over the real network.

### Migrating from another panel

**Dashboard → Migrate from another panel** pulls a station out of AzuraCast, Radio.co, Live365,
Centova Cast or a Shoutcast 1.9.8 DNAS and rebuilds it here. Pick the product, give it what it
needs, press *Check import* to see exactly what would be created, then *Create station*.

A migration is not a second import path: the adapter reads the foreign API and folds it into the
very same **station package** the transfer feature above exports
(`src/lib/migration.ts` → `buildBundle`), after which the ordinary import does the work — same
checksum, same preview, same apply, same `station_audit` row, same freshly allocated port, source
password and page address. The credentials you type are used for the request and dropped; nothing
stores them.

| Provider | Endpoints read | Credentials | What comes over |
| --- | --- | --- | --- |
| **AzuraCast** | `GET <base>/api/stations`, `/api/station/<id>` (public) and, with a key, `/mounts`, `/streamers`, `/playlists`, `/remotes`, `/webhooks` | address + API key (`Bearer`, from *My API Keys*) | station settings, the DJ availability windows as show slots, playlists with weights and rotation windows, remote relays, webhooks |
| **Radio.co** | `GET public.radio.co/api/v2/<id>`, `/stations/<id>/status` | the station id from the dashboard URL | the station's public identity — name, description, genre, links, on-air bitrate |
| **Live365** | `GET public.api.live365.com/station/<id>` | the station id | public station metadata (name, description, genre, links) |
| **Centova Cast** | `POST <base>/api.php` with `xm=server.getaccount` / `getstatus` / `playlist` / `managedj`, `f=json`, `a[…]` | control-panel address, account username, its administrator password | account settings, the default mount, playlists, and the DJ login windows as show slots |
| **Shoutcast 1.9.8** | `GET <base>/7.html` (plain-text status line) and, when it answers, `GET <base>/stats?json=1` — both on the listener port, unauthenticated | the server address *with its port* (e.g. `http://stream.example.com:8000`) | the server title as the name, genre, bitrate and listener cap; that is all a 2007 DNAS publishes |

The rules that make it safe and honest:

- **Secrets never cross.** Centova's source/administrator/DJ passwords, AzuraCast's streamer
  passwords and every API key stay out of the package — the new station gets its own credentials,
  exactly as a hand-made import does. The card is told what each product *cannot* hand over before
  you press anything.
- **A foreign API is never trusted to be well-formed.** Every field goes through a text/int/url
  helper, rows that cannot be mapped are dropped with a sentence explaining why, and one endpoint
  refusing (an AzuraCast key without permission for webhooks, a Centova licence without playlists)
  is a warning, not a failed migration. AzuraCast's `1 = Monday` weekdays, `00:00` end times and
  Centova's `mon,tue` login windows are translated explicitly; an overnight window that this panel's
  weekly model cannot express is reported rather than silently shifted.
- **The panel address you type is guarded.** It goes through the same public-address check as every
  other outbound request (`src/lib/net-guard.ts`): loopback, RFC1918, link-local and the cloud
  metadata address are refused before a socket is opened, redirects are not followed, and every
  call has a deadline.
- **Only what a product actually publishes is offered.** The section chips come from the provider
  registry (`src/lib/migrate-sources.ts`) and the server validates the same list, so asking for
  Radio.co's playlists is refused with a reason instead of importing nothing. Shoutcast 1.9.8 is
  the honest edge of that rule: a 2007 status line carries a title, a genre, a bitrate and a
  listener cap and nothing else, so the card offers only the station section, says the on-air song
  is reported for you to keep rather than imported, and warns that the *old stream stays where it
  is* — the import never repoints a listener at the source server.

| | |
| --- | --- |
| Route | `POST /api/migrations` — `action: "stations"` to list, otherwise preview; `apply: true` creates |
| Credentials | `{ provider, source: { baseUrl?, apiKey?, stationId?, username?, password? } }` — validated per provider |
| Sections | `sections` intersected with what that provider can fill; unsupported names are reported |
| Apply | `importAsNewStation` — the same call `/api/stations/import` uses |

```bash
npx tsx scripts/verify-migrate.ts            # 204+ checks: pure checks + live run (needs the panel)
npx tsx scripts/verify-migrate.ts --pure     # 204 checks, no database, no network
```

Shoutcast 1.9.8's status line is requested through a separate text seam, because `response.ok` is
not meaningful there (HTTP/0.9), so whatever arrives is handed to the mapper to accept or refuse.
The pure half records every request the adapters make through an injected fetch and compares it with
the providers' documented shapes — including Centova's `a[password]=admin|…` form POST and the
retry when an account wants its own password — then runs canned provider payloads through the real
mappers and asserts the field-by-field translation, the section caps, and that no remote secret
reaches the package. The live half refuses a signed-out caller, an unknown provider, a private panel
address and a section a source cannot provide; then it migrates for real from **AzuraCast's public
demo** (list its stations, preview, create — over the internet, through the route), imports a station
collected from a canned payload through the panel's own import route, and checks every row in
Postgres. Radio.co, Live365, Centova Cast and Shoutcast 1.9.8 are never contacted live, so the
wording *their* live APIs use for their own errors is the one thing that is not covered here.

### Listener hype & station charts

Listeners mark the track that is on air right now with the ♡ button under the player, on
`/s/<slug>` and on the station's charts page. A **hype** is what the audience asked for; a
**play** is what the AutoDJ chose — and `/s/<slug>/charts` shows both boards side by side over
24 hours, 7 days and 30 days. The public landing page and the charts page also link to each
other and to the station's play history.

Three properties are what make the numbers worth reading:

- **One hype per listener per track.** `track_reactions` is unique on
  `(station, listener, track)`, so a count is a count of *people* — nobody can inflate a chart by
  tapping twice. Un-hyping deletes the row instead of leaving a tombstone that a later re-hype
  would double-count.
- **A hype has to name something the station actually played** — the track on air, or one of its
  last ten airplays (so tapping a beat late still works). Anything else is refused with `409`,
  which closes the obvious way to stuff a chart with songs that were never broadcast.
- **One song is one row however the server spells it.** Chart identity is `artist|title`,
  lower-cased, unaccented and stripped of punctuation (`src/lib/hype.ts`), so `Artist - Title`,
  `artist — title` and `One More Time!!` all collapse onto the same row instead of splitting the
  count three ways. Both halves are capped (200/120 characters) before anything is stored or
  rendered, so engine metadata can never carry a payload into the database or the page.
- **One listener cannot sweep a library.** Adding a hype is rate limited per account — 10 a minute,
  60 an hour and 200 a day, as sliding windows over a ledger (`hype_events`,
  `src/lib/hype-limit.ts`). The check runs *before* the engine probe, so a flood cannot make the panel
  hammer Icecast. Two properties keep it fair: **un-hyping is never refused** (a stale hype must always
  be removable) and **only writes that actually changed the chart are counted**, so a double tap, a
  retry or a spurious un-hype costs nothing. A refusal is `429` with `Retry-After`; when more than one
  window is exhausted the wait reported is the longest one, not the first to clear.

  The ledger is a separate table from the reactions on purpose: un-hyping *deletes* its reaction row,
  so a toggle loop (hype → un-hype → hype → …) leaves no trace in `track_reactions` and a row count
  could never see the churn — yet each of those writes costs a database round trip and, for the adding
  half, an engine probe. It keeps seven days per listener (pruned on each write) and records refusals
  at most once a minute each, which is why **Admin → System overview** reports how many *listeners* hit
  the limit rather than a tally of refusals.

Where it appears:

| Surface | What it shows |
| --- | --- |
| `/s/<slug>` | the ♡ hype button, seeded on the server and polled every 15 s |
| `/s/<slug>/charts` | played vs hyped boards for 24 h / 7 d / 30 d — public, no account needed |
| Station → **Fans** | the same two boards for the owner, last 7 days |
| **Admin → System overview** | panel-wide *Listener hype*: hypes cast, listeners and stations reached, the most-hyped tracks per station, how many listeners hit the rate limit, and **Clear** to wipe one station's board (Clear → Confirm, for a chart that was gamed) |

Endpoints:

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/stations/<id>/reactions?days=7&limit=10` | public board plus what is on air |
| `POST` | `/api/stations/<id>/reactions` | signed in; `{title, artist?, on?}` — `409` when the track was not played, `429` over the per-listener limit |
| `GET` | `/api/admin/reactions?days=7` | admin; panel-wide board |
| `DELETE` | `/api/admin/reactions?stationId=…` | admin; clear one station's board |

`artist` is optional: the public button posts the raw now-playing string and the server splits
it with the same splitter the history recorder uses, so both paths land on one key. The helpers
are pure and checked rather than trusted:

```bash
npx tsx scripts/verify-hype.ts   # 96 checks → ALL CHECKS PASSED
```

### Live video

Create a station as a **Live video station** (New station asks for the kind first) and pick
its **Video engine**: **MediaMTX**, **[SRS](https://ossrs.io/lts/en-us/)** (the Simple
Realtime Server), **[Red5 Free](https://www.red5.net/red5-media-server/)** (the
open-source Red5 server, bridged to HLS with ffmpeg),
**[NGINX RTMP](https://docs.nginx.com/nginx/admin-guide/dynamic-modules/rtmp/)** or,
when you supply a licensed archive, **[Red5 Pro](https://www.red5.net/)**. The choice is stored in
`stations.engine`, and the engines can run side by side, each on its own RTMP port and HLS
loopback port. MediaMTX's YAML is regenerated when its video stations change
(`/var/lib/letsstreamit/stations/ingress/mediamtx.yml`); SRS's config is static and its
`on_publish` hook checks each stream key against the panel's database, so adding or
rotating a station needs no SRS restart. Red5 Free is installed from the official
open-source Red5 Server release at `/opt/red5` (`RED5_FREE_HOME`), accepts RTMP on
`1939` (`RED5_FREE_RTMP_PORT`) and is RTMP-only; the panel starts one ffmpeg bridge
per station, writes HLS under its runtime directory and serves it through the same
proxy. Red5 Pro is optional and is a licensed Java distribution: the panel pointedly
does not download it, but when you install a licensed archive at `RED5_HOME`
(`/usr/local/red5pro` by default) it enables Red5's round-trip validator, puts RTMP
on `1937`, and proxies Red5's HLS from loopback. NGINX RTMP is a separate nginx instance
using the RTMP and HLS modules, with RTMP on `1938` (`NGINX_RTMP_PORT`) and HLS on
loopback `8089` (`NGINX_HLS_PORT`). All five
appear in the admin dashboard's **Streaming engines** card with their own ingest state;
live viewer counts come from the engine where it exposes them, and nginx reports live
state from its HLS manifest. A video station has no Icecast mount, no AutoDJ encode and
no bitrate ladder — those fields are absent rather than disabled.

- **DJ ingest (OBS):** MediaMTX server `rtmp://<server>:1935`, SRS server
  `rtmp://<server>:1936/live`, Red5 Pro server `rtmp://<server>:1937/live?...` (the station
  page prints Red5's simple-auth username/password on that URL), Red5 Free server
  `rtmp://<server>:1939/live`, NGINX RTMP server `rtmp://<server>:1938/live`; Stream
  key = the station's `lss-…` path. The key *is* the
  publish path and the only thing that grants publish rights, so a leaked key is fixed with
  one click (**Rotate stream key**).
- **Viewers:** HLS is proxied through `/api/stations/<id>/video`, so playback is same-origin
  HTTPS behind your existing domain/proxy — no extra public port for watching. SRS's,
  Red5 Pro's, Red5 Free's (ffmpeg bridge) and nginx's manifests are served through the same
  `index.m3u8` URL as MediaMTX's.
- **SRT:** MediaMTX also answers SRT on one UDP port (`8890`, `VIDEO_SRT_PORT`) beside its RTMP listener, at the same stream paths. SRT retransmits lost packets, so a DJ on a domestic or mobile uplink keeps their picture where RTMP freezes. OBS takes the whole URL — `srt://<host>:8890?streamid=publish:<station key>` — in its Server field with the stream key left empty; `install.sh` and the panel's firewall pass open that port as UDP, which is the only transport it uses. The other ingests publish over RTMP alone.
- **Ports:** RTMP `1935` for MediaMTX (`VIDEO_RTMP_PORT`), `1936` for SRS
  (`SRS_RTMP_PORT`), `1937` for Red5 Pro (`RED5_RTMP_PORT`), `1939` for Red5 Free
  (`RED5_FREE_RTMP_PORT`) and `1938` for NGINX RTMP (`NGINX_RTMP_PORT`) are opened
  publicly; each engine's HLS output and control API stay on loopback.
- **Red5 Free limitation:** the open-source server has no publish authentication and no
  HLS output. The panel serves only a current station's bridge, but a leaked stream key
  can still be used to publish to Red5; rotate it if that happens.
  The ffmpeg bridge adds a few seconds of startup delay and writes HLS on the panel's
  runtime volume.
- **Red5 Pro licence:** Red5 Pro needs Java 21 and a valid `LICENSE.KEY`. The installer
  adds Java 21, and the panel launches both Red5 engines with a 21 JRE even when the
  host's `JAVA_HOME` still points at Java 17; set `RED5_JAVA_HOME` if the 21 JRE lives
  somewhere the panel does not look. Run the installer with
  `RED5_ARCHIVE_URL=<your red5.net zip>` — a URL or a local path such as
  `/root/red5pro.zip` — to unpack it into `/usr/local/red5pro`. On
  `sh install.sh update` that repairs an incomplete tree. You can also install it
  yourself and point `RED5_HOME` at it. The installer never invents a licence or
  downloads the commercial archive.
- **NGINX RTMP:** the installer installs the distribution's RTMP module (`libnginx-mod-rtmp`
  or `nginx-mod-rtmp`) when available; Nginx Plus or a hand-built module can be named with
  `NGINX_RTMP_MODULE`. The panel runs a dedicated nginx instance on its own config, so the
  host's port-80 nginx is untouched.
- **Test signal:** the station page can publish an ffmpeg-generated test pattern to your
  station's chosen ingest, which proves ingest → HLS → player without a camera.

### Muses Radio Player

Every audio station can embed a [Muses Radio Player](https://www.muses.org) — a free,
open-source HTML5 player built for community radio. It plays MP3/OGG/AAC straight from
your Icecast or Shoutcast stream, so it works in any browser without plugins.

Turn it on under **Landing page & branding** on the station page: pick one of the skins
Muses offers through its hosted generator, set the volume and autoplay, then copy the
snippet into your own website's HTML. Enabling it also shows the player on your public
station page at `/s/<slug>`, alongside a copy button.

Notes:

- **No account or API key.** The player is loaded from Muses' own CDN
  (`hosted.muses.org/mrp.js`) when a visitor loads the page, so the site needs outbound
  internet access. Nothing is bundled into LetsStreamIt.
- The generated snippet plays your station through the panel's HTTPS stream proxy
  (`/api/stations/<id>/stream`), so it works from any site and over TLS.
- The eight skins offered are the ones Muses' own generator supports, with their real
  pixel dimensions — Muses lists 84 skins but only marks these as eligible for the
  hosted code.
- **Audio only.** Live video stations don't get Muses (it plays an audio stream) and
  keep their existing embeddable video player.

### Social & website links

Add links to Facebook, X, YouTube, Instagram and your own website under **Landing page &
branding**. Anything you fill in appears as an icon row on your public station page at
`/s/<slug>`; empty fields simply don't show an icon.

The panel is forgiving about what you type:

| You enter | Stored / linked as |
| --- | --- |
| `@radiofm` | `https://www.facebook.com/radiofm` |
| `radiofm` | `https://www.facebook.com/radiofm` |
| `@radio.dj` | `https://www.instagram.com/radio.dj` |
| `youtube.com/@radiotv` | `https://youtube.com/@radiotv` |
| `radio.example.com` | `https://radio.example.com/` |
| `http://radio.example.com` | `https://radio.example.com/` (upgraded) |

- Links are **normalised and stored as absolute `https://` URLs**, so the public page never
  has to interpret what you typed.
- Only `http`/`https` are ever accepted. Anything else — `javascript:`, `data:`,
  protocol-relative `//host`, or a URL with embedded credentials — is rejected with a clear
  error, so a saved link can never become a script injection on the public page.
- The icons are inline SVG drawn by the app, so there is **no icon package, no CDN request
  and nothing to load** — they work on an air-gapped server too.

### Media library & uploads

A station's AutoDJ library is the folder `/var/lib/letsstreamit/media/<station-id>` on the
server. Files reach it two ways — the **Media library** upload on the station page, and the
built-in FTP server — and both run the *same* checks, from one module
(`src/lib/media-guard.ts`), so neither route is the weak one.

**Size: every write is bounded three times over.** The refusal names the limit that stopped
it, so you know what to change:

| Limit | Default | Change it |
| --- | --- | --- |
| One file | 1 GB | `MAX_UPLOAD_BYTES` in `src/lib/media-guard.ts` |
| One station's whole library | 5 GB | the station's own **Disk allocation** (station Settings, or picked when creating it), else `MEDIA_QUOTA_MB`, else **Admin → Server settings → Media library** |
| Free space that must remain on the volume | 256 MB | `MIN_FREE_BYTES` in `src/lib/media-guard.ts` |

The quota is **per station**, so one show cannot fill the box — and each station can be given
an allocation of its own. **Disk allocation** sits on the create form (1 GB – 50 GB presets, or
*Server default*) and can be changed later on the station's Settings tab: the number is stored
on the station (`stations.disk_quota_mb`, `NULL` = follow the server-wide setting
`Admin → Server settings` / `MEDIA_QUOTA_MB`) and the upload guard reads it first
(`stationQuotaBytes` in `src/lib/media-guard.ts`). Both columns arrive with
`drizzle/0033_station_storage.sql`, so an install that predates the option keeps its libraries at
exactly the size they were. The listener-mix uploads on a DJ website
share the same allocation, so both count against one number. A refusal names the knob that
would fix it — the station's own allocation or the server-wide setting, whichever applies. The HTTP route checks the
declared `Content-Length` *before* it reads the body, so an oversized POST is refused without
ever being buffered; the FTP server works out the same allowance before it opens the data
connection and re-checks it as each chunk arrives, so a client that keeps sending is cut off
at the limit. `MEDIA_QUOTA_MB` wins over the stored setting, which makes it the right knob for
a container or a systemd unit.

A refused upload leaves **nothing** behind: no partial file (FTP deletes it), no row in the
media library. Usage is re-read from disk rather than tracked in memory, so a file removed
over FTP or by hand frees its space immediately.

**Content: an extension is a claim, not a fact.** Before anything is written or indexed, the
first bytes of an audio upload have to match the container its name promises — `fLaC`, `OggS`
(Ogg/Vorbis and Ogg/Opus), `RIFF`/`RF64` + `WAVE`, an `ftyp` box (MP4/M4A), an `ID3` tag or a
raw MPEG frame header (MP3/AAC). `song.mp3` that is really a WAV, a ZIP or a text file is
refused with a message that says what it looks like instead:

> `song.mp3 is not a valid .mp3 file (it looks like WAV) — rename it or convert it first.`

`.ogg`/`.opus` are accepted interchangeably, as are `.m4a`/`.aac` (an AAC stream may be raw
ADTS or live in an MP4 container). A file whose name is not an audio extension is not
inspected — the FTP server still stores it, bounded by the same quota — but the media library
only indexes audio, so it never reaches AutoDJ. The check is container-level: an MP4 that
holds video still passes as `.m4a`, because telling audio and video apart means reading the
`moov` box, which is not in the file's first bytes.

**What you can see.** The media tab shows the station's used / remaining quota (its own
allocation, or the server-wide one) and the per-file cap; **Admin → Server settings → Media library** shows the install's media usage, the
free disk space and the quota field (64 MB – 1 TB, clamped). `GET /api/stations/<id>/media`
returns the same numbers under `quota` (`usedBytes`, `limitBytes`, `freeBytes`,
`fileLimitBytes`).

**Files that arrive outside the panel.** The library is reconciled with the folder on every
`GET` of the media tab, so a file dropped in over FTP shows up when the page is opened. The
**⟳ Rescan files** button on that tab does the same pass deliberately — importing files that
appeared, dropping rows whose file is gone — and then rebuilds the AutoDJ's rotation queue
(`rotation.m3u`), so newly found tracks can go on air without restarting the station. It
reports what changed (`Rescan finished: 1 new file. 2 files in the folder.`) rather than only
that a scan ran; `POST /api/stations/<id>/media/rescan` is the endpoint behind it.

### Playlists & the AutoDJ queue

A playlist is a show's tracks, and the **Playlists** tab is where its *order* is decided.
Every playlist carries a **Play order**:

- **In order** — top to bottom, then again from the top.
- **Shuffle** — shuffled once, played through in that order, then reshuffled; no track twice
  until it has been through the list.
- **Random** — a random pick every time, so a track can come up again straight away.
- **Rotation decides** — the default, and what every playlist was before the setting existed:
  the Pick mode of each rotation rule that plays this playlist governs.

A rotation rule only inherits the playlist's order when it did not choose one itself, so a rule
set to **Randomized**, **Sequential** or **Shuffled** still wins, while one left on **Weighted**
(the default) follows the playlist — the Rotation tab shows `playlist order: …` on those rows.
The setting is stored on the playlist (`playlists.playback_mode`).

**What the AutoDJ is actually handed.** The rotation engine writes
`<station>/rotation.m3u` and the engine plays it as
`playlist(mode="normal", reload_mode="watch")` — in file order, re-read only when the file
changes. The file is a **window, not a log**: the tracks that have already played are removed,
so **the head of the file is the track that plays next**. Two signals keep it that way:

- the file the engine reports it is playing (`nowplaying.txt`, written by Liquidsoap's
  `source.on_track`) — that entry and everything before it is consumed, which is exact and does
  not depend on a title surviving tags and metadata;
- the play history, which drops tracks it has heard wherever they sit in the queue, covering a
  queue left over from an earlier run.

A playlist smaller than the queue window fills it by cycling the playlist, never by reaching for
the rest of the library — a playlist rule is what plays; without rules the whole library rotates
as before, which is also how a newly uploaded track gets on air.

**Why the file is watched and not polled.** A `playlist(reload=…)` re-reads the file every N
seconds *and starts the list over from its head when it does*. Measured under Liquidsoap 2.0.2:
with a queue of `a, b, c, d` and a reload landing while a track plays, that track is picked again
as soon as it ends — the station plays the same song although the playlist holds others. With
`reload_mode="watch"` the cursor is kept while the file is unchanged and the new head is taken
at the next track boundary, which is exactly the panel's contract (it can therefore rewrite the
queue mid-track and change what plays next without restarting the AutoDJ). Both the repeat and
the fix are run against the real engine in `scripts/verify-playlist-queue.ts`, next to the
queue's own checks in `scripts/verify-rotation.ts`.

**Which Liquidsoap is running matters too.** Two engine faults produce the same symptom from the
outside — a station that keeps replaying the track it just finished, however often the panel
rewrites the file: 2.4.6 fixed a watched-playlist reload race, and 2.4.0 fixed a prefetch started
just after a reload restarting the list from its head. Neither can be worked around from the
panel's side of the file, and Ubuntu 22.04 packages Liquidsoap 2.0.2 while Debian 12 packages
2.1.3 — so the panel reads the version (`liquidsoap --version`, cached for five minutes in
`liquidsoapInfo`, `src/lib/streams.ts`) and **Admin → Server settings → Environment** shows the
AutoDJ as `2.0.2 · update` with the reason, instead of a bare "installed". `install.sh` then does
something about it: on apt hosts it adds the project's own repository
(`repo.liquidsoap.info`) and installs **the latest release that repository publishes for your
distribution** — the channel is read from its per-system list (`targets/deb/<codename>/<arch>.txt`,
newest first, with `rolling-release-*` snapshots and `-rc` pre-releases skipped), so a later 2.4.7
or 2.5.0 is picked up without editing the script, while 2.4.6 stays the floor. Where the project
publishes nothing for your release (bookworm, jammy) it says so and prints the exact opam recipe
rather than pretending to have upgraded, and it leaves no apt source behind. `install.sh update`
runs the same check, so an install from before this existed picks the newer engine up.

**What the generated script may use is a version question too.** The AutoDJ feed is written for
the release that will run it: the panel already reads `liquidsoap --version`, so every spelling
that differs between releases is chosen from it rather than guessed at — one wrong spelling is a
script the engine refuses, and the station never starts. The one that bit a station was `null()` — the way to say "no track to
play" before 2.4, replaced by `null` in 2.4 (*"null() replaced by null"*, the 2.4.6 migration
guide) — because each spelling is a **type error** on the other family: a station whose engine
was 2.4 died at startup with nothing but `Error 5:`. The priority queue now returns a request in
that branch instead, which is a valid `request?` on both, and
`scripts/verify-playlist-queue.ts` asserts the feed carries neither spelling and type-checks it
with the installed engine.

Two more spellings are warnings on the release that introduced them but **errors** on the release
on the other side of the line. Reading a reference: `!pending_tracks` is deprecated from 2.2 —
*"the notation !x for references is deprecated, please use x() instead"* — and prints once per use,
so a station's log opened with a dozen lines of warning for a script that was otherwise correct,
while `pending_tracks()` is not a reference read at all before 2.2 (`Error 5: this value has type
ref(_)`). And `string_of(...)` is gone from 2.4 (`Error 4: Undefined variable string_of`, which
refuses the whole script), where `string(...)` renders any value; below 2.4 `string` is `(string) ->
string`, so passing an id through it is a type error. `LIQUIDSOAP_REFERENCE_CALLS` (2.2.0) and
`LIQUIDSOAP_GENERIC_STRING` (2.4.0) pick each from the same version the panel already reads.

The composition operators lost their per-branch arguments in 2.5: `fallback(track_sensitive=true,
[a, b])` is refused outright — `Error 6: Cannot apply that parameter because the function … has no
argument labeled "track_sensitive"` — because each source now carries the setting itself.
`LIQUIDSOAP_METHOD_COMPOSITION` (2.5.0) therefore writes `fallback([priority, rotation])` for the
AutoDJ, whose default already waits for the end of a track, and
`fallback([live.{track_sensitive = false}, autodj])` for the handover — the line the migration
guide itself gives for a live source that must cut in immediately. 2.4 and older keep
`track_sensitive` on the call.

The same rule covers the callback that reports what is on air. Before 2.4 a handler is registered
through the `source` namespace — `source.on_track(src, lsi_now)` — and 2.4 moved it onto the source
itself, with `synchronous` a required argument: `src.on_track(synchronous=false, lsi_now)` (the
2.4.6 reference prints it as `on_track (of type (synchronous : bool, (([string * string]) -> unit))
-> unit)`). A 2.4 engine handed the older line refuses the whole script — `Error 5: this value has
no method `on_track`` — and the AutoDJ never starts, so `trackerRegistration`
(`src/lib/streams.ts`) picks the spelling from the release the panel already reads
(`liquidsoapInfo`), and an unreadable version keeps the spellings this panel has always emitted.
`scripts/verify-music.ts` pins each release's spelling of all three — reference read, string
conversion and track sensitivity — plus the tracked-registration split and the empty-version case
(the 2.5.0 script was compiled against a real 2.5.0, the 2.4.6 one against a real 2.4.6, and the
2.0.2 one against the engine installed here);
`scripts/verify-playlist-queue.ts` compiles the real script with the engine installed here (2.0.2,
where the source-method call without `synchronous` was measured to work and the 2.4 argument is
refused: *cannot apply that parameter … has no argument labeled "synchronous"*).

**And when the engine does refuse a script, the panel quotes it whole.** A Liquidsoap language
diagnostic is a block — the location, the source line it refused, then `Error 5: this value has
type … but it should be a subtype of …` — so `engineFailureReport` (`src/lib/streams.ts`)
collects the block and flattens it into the single line a station's card shows, instead of the
matching line alone, which is what reduced a plain type error to "AutoDJ failed to start: Error
5:" and left an operator with nothing to act on.

**The rules that feed the queue.** A rotation rule carries a playlist (or the whole library), a
**Pick** mode, a **Weight** and — unless it is set to **Always on** — a daypart with an optional
**do not select** window inside it. Two of those are not about the clock:

- **Always on** — the rule has no daypart at all: in force every minute, so it is just a playlist,
a pick and a weight. Stored as `rotation_rules.always_on` rather than inferred from `00:00–24:00`,
and the times it was created with are kept, so unticking the box brings back the daypart the
operator last typed. An always-on rule can still carry a **do not select** window, which remains
the one thing that takes it off air.
- **Queue the whole playlist** — the file normally holds a rolling 20-track window (`WANT_WINDOW`
in `src/lib/rotation.ts`), which is right for a station that never repeats and too short for one
that plays a playlist through in its own order: a 60-track playlist is re-planned before half of
it has aired, and with a random pick that also means tracks coming round again ahead of ones that
have never played. With `rotation_rules.queue_whole` set, every track of that rule's playlist is
written behind the planned window in playlist order — after the spot/voice/request inserts, so a
scheduled spot still airs within the next twenty tracks while the rest of the playlist waits
behind it. The Upcoming queue card then lists all of them.

Both options survive a station **transfer** (`RotationConfig` in `src/lib/transfer-shared.ts`), so
a rule does not quietly gain a daypart — or lose "play it all" — on its way to another panel.

**Spots and live shows.** A due spot is only counted when the AutoDJ is the source listeners
hear. The engine's own track callback writes the file it is playing to `nowplaying.txt` (empty
while a live DJ owns the harbour), and the rotation writer gates on that: with a show on air a due
spot is held — no queue entry, no `spot_plays` row, no `plays` increment, no `last_played_at` — and
the next tick reconsiders it, so it airs and is counted once the show ends. Before this, a spot
was counted the moment it was queued: a three-hour show was billed for an airing every interval,
and `last_played_at` moved forward far enough to suppress the airing that really did happen after
the show. `spots.live_policy` (default `'wait'`) is the owner's choice: `'wait'` holds; `'skip'`
gives that interval to the show (the interval is marked spent, so nothing bursts out when the DJ
leaves); `'break'` means cutting the spot in *during* the show, which needs the AutoDJ source to be
able to pre-empt the live harbour input — until that source-tree change lands, `break` holds
exactly like `'wait'` rather than queueing a spot that would air later with no proof-of-play row.
The spots form offers only `'wait'` and `'skip'` for now, and a posted `'break'` is stored as
`'wait'` (`livePolicyChoice`), so a spot cannot be saved in a mode the engine does not implement;
its list shows each spot's setting next to the interval. The gate is read when a spot is *queued*,
which is also when the play is counted; a show that starts while that spot is still working its way
to the front of the queue (spots are planned roughly twenty tracks ahead) is not seen by it. The
spot still airs after the show, so the count matches the play, but its timestamp is the queue
entry's rather than the airing's — settling that needs an engine-reported play, the same
source-tree change `'break'` waits for. Queueing and counting happen only after an atomic claim
on the spot (`claimSpot`: one conditional `UPDATE … WHERE last_played_at <= now − interval
RETURNING id`), so two overlapping rotations — the periodic tick and a playlist rebuild — cannot
both queue and count the same spot; the loser's UPDATE matches no row and it does nothing that
tick. Rotations are also serialised per station (`serialiseByStation`, `src/lib/station-lock.ts`),
because the queue is built in memory and saved in one write: without that, an overlapping rebuild
could save over the file after a tick had queued and counted a spot, leaving the play row with no
entry to air.
`npx tsx scripts/verify-spot-live.ts` checks the three decisions and that only an airing writes a
row. Since a held spot leaves no trace of its own, the Rotation tab says so while it happens: a
badge and a sentence above the spot list name the spot that is due, the cause (`live show on air`
or `AutoDJ not running`) and what comes next, from the same `playingFile()`/`nextDueSpot()`/
`live_policy` signals the writer used (`spotLiveStatus` in `src/lib/spot-live-status.ts`).

**Rescan on the Playlists tab.** A playlist holds ids from a library that can move underneath it
(files arriving over FTP, files removed outside the panel). **Rescan** on a playlist card:
re-reads the media folder and reconciles the library with disk (importing what appeared, dropping
rows whose file is gone), reports what this playlist holds *now*, and rebuilds the AutoDJ queue
from it. Nothing is restarted — the engine takes the rebuilt queue at the next track. The report
is a sentence, not a shrug:

> `Rescan finished: 1 new file. 2 files in the folder. “Night Mix” holds 12 tracks · play order: Shuffle. AutoDJ queue rebuilt: 20 tracks queued, next “late-shift.mp3”.`

`POST /api/stations/<id>/playlists/rescan` is the endpoint behind it (owner or crew, with an
optional `{ "playlistId": "…" }`; without it the library is reconciled and the queue rebuilt for
the whole station). Saving a playlist's contents or its play order does the same **rebuild**: the
queued window is replaced, so the change is what the station plays next rather than something the
tracks already queued have to drain into first.

### FTP access

The panel runs a built-in FTP server (no external daemon) for music uploads. It is
a side door into the box, so every way it can be reached is an explicit choice
rather than a first-run default:

- **Off by default.** Switch it on under **Admin → Server settings → FTP uploads**;
  until then nothing listens at all.
- **All interfaces by default** — `0.0.0.0:2121`. Clients connect to the server's
  public IP or domain; set `FTP_BIND=127.0.0.1` to keep the listener on the server
  itself. Passive listeners bind the same address and default to `21100–21110` —
  open those too. PASV replies use `FTP_PASV_HOST`, then the `public_ip` setting,
  then the interface the client reached, so NAT hosts should set one of the first two.
- **Credentials only cross TLS.** The login username is your LetsStreamIt account
  email; the password is your panel password, and the server *refuses a password on an unencrypted channel*: connect
  with **explicit FTPS** (FileZilla → Encryption → *Require explicit FTP over TLS*,
  or `curl -k --ssl-reqd ftp://…`). The certificate is the panel's own — the
  self-signed pair it generates until you issue a Let's Encrypt one in
  **Admin → SSL** — so the client will ask you to accept it. The data connection is
  protected as well (`PROT P`), so files are encrypted on the wire too. Plain FTP is
  a deliberate opt-out: set `FTP_ALLOW_PLAINTEXT=1` on a network you trust.
- Your stations appear as folders; files dropped into a station folder land in its
  AutoDJ media directory, appear in the media library, and start rotating.
- **The folder to aim at is on the station's own page.** Overview → **DJ connection assistant**
  shows this station's FTP host, port, folder (`/slug`) and whether the server is off,
  loopback-bound or requiring FTPS. The path comes from `ftpStationInfo` (`src/lib/ftp.ts`), which
  reads back the same station-folder list the FTP server itself resolves `CWD`/`STOR` against — so
  the folder shown is the folder an upload lands in, including the `-<id>` suffix a second station
  with the same name gets. A member who does not own the station is shown nothing there: their FTP
  root lists their own stations only, and there is no folder to point them at.
- **Failed logins are throttled per source address**: five wrong passwords start a
  30-second lockout that doubles up to 15 minutes, a wrong password is never
  distinguished from an unknown account (same reply, same bcrypt cost), one address
  may hold ten connections at once, and every failed attempt is logged with its
  address.
- **FileZilla says "Failed to retrieve directory listing"?** The login worked,
  but the passive data connection did not. Open the passive range
  (`21100–21110/tcp` by default) in the host firewall and your provider's
  firewall, and set `FTP_PASV_HOST` or **Admin → Server settings → Public IP**
  behind NAT. Saving FTP settings opens the host firewall's rules automatically
  when ufw or firewalld is running. Choose explicit FTPS in FileZilla
  (Encryption → *Require explicit FTP over TLS*).

## SSL / TLS

- **Front end (dashboard, landing pages, embeds, stream proxy):** TLS is terminated
  at the edge by the platform/Cloudflare — everything under `https://` works with
  secure cookies out of the box.
- **Icecast-family direct listeners:** the app generates a self-signed certificate on
  first start (`<data>/stations/certs/`) and adds an **HTTPS listener on port+10000**
  for Icecast 2 and RSAS (e.g. `8000 → 18000`). **Icecast KH needs no second port:** it looks at the first
  bytes of every connection and upgrades the TLS ones, so once the config names a
  certificate its station port answers `https://` as well as `http://`. Provide your own cert with `ICECAST_TLS_CERT` /
  `ICECAST_TLS_KEY`, or put Cloudflare in front (below) for publicly trusted certs.
- **Auto-generated certificates:** **Admin → Server settings → SSL** issues a
  publicly trusted certificate for your domain from inside the panel — no certbot, no
  shell access. Icecast then uses `<data>/stations/certs/letsencrypt/current.pem`
  instead of the self-signed pair, and the scheduler renews when fewer than 30 days
  remain (a staging directory is available for rehearsal). **The pair is also published
  into nginx's own tree** — `/etc/nginx/ssl/letsstreamit/fullchain.pem` + `privkey.pem`,
  refreshed on every issuance and renewal — so the reverse proxy's site config reads a
  path inside `/etc/nginx` rather than one in the panel's runtime directory.
- **Your choice of free certificate authority** — Let's Encrypt by default, or
  ZeroSSL / Google Trust Services if you would rather not be rate-limited by the
  same account everybody else is. See [Which free certificate
  authority](#which-free-certificate-authority) for the three, what each one asks
  for, and why Buypass Go SSL is not among them.
- **Taking effect.** Writing a certificate is not the same as serving it: nginx, Caddy
  and Apache keep the one they read at startup, and nginx additionally has to be *told*
  which file to serve. The panel therefore writes the site config
  (`/etc/nginx/conf.d/letsstreamit.conf`, or `sites-available/` on a Debian layout) naming
  the published copies, and **reloads the reverse proxy itself** the moment a certificate
  is issued or renewed
  (`systemctl reload …`, falling back to `service` and then the server's own signal),
  which is what makes a renewal actually show up. If nginx is installed, its site config
  passes `nginx -t`, and the service is stopped or failed, the panel starts it, so the
  domain comes back without a manual `systemctl restart`. Icecast is different — it reads
  `current.pem` when a station starts — so **Admin → Server settings → SSL →
  *Reload web server & restart stations*** restarts the stations that are on air. That
  costs listeners a few seconds each, which is why it is a button and not automatic. The
  same card lists the reverse proxies the panel found and whether each is running, and —
  for the consumer this matters most to — **names the stations that are on air**, because
  those are still serving the certificate they started with until they are restarted.

### Which free certificate authority

Three authorities issue free certificates over ACME, and the panel can order from any
of them. The choice is saved with the certificate and used for renewals, so a renewal
goes back to whoever issued the certificate in use.

| Authority | Free certificate | Account needed | Rehearsal |
| --- | --- | --- | --- |
| **Let's Encrypt** (default) | 90 days, wildcards over DNS-01 | none — the panel registers itself | staging directory |
| **ZeroSSL** | 90 days, wildcards over DNS-01 | a ZeroSSL account + its **API key** (the panel fetches the **EAB** pair with it) | none — one directory |
| **Google Trust Services** | 90 days, wildcards over DNS-01 | a Google Cloud project with the Public CA API, + **EAB** | test directory |

- **External Account Binding** is how a CA that issues only for an *account* knows
  which account the panel is acting for. The pair is a key id and a base64 HMAC key,
  and it comes from its own console. **ZeroSSL does not make you do that by hand:**
  save the account's **API key** (Developer → API key, `ZEROSSL_API_KEY`) and the panel
  asks ZeroSSL's own API for this account's EAB credentials
  (`POST https://api.zerossl.com/acme/eab-credentials`) before it registers, caching the
  reusable pair under `eab-zerossl.json`. A pasted `ZEROSSL_EAB_KID` /
  `ZEROSSL_EAB_HMAC_KEY` pair still wins if you would rather store that instead.
  **Google Trust Services has no API-key shortcut** — its EAB key is created inside a
  Google Cloud project with `gcloud publicca external-account-keys create`
  (`GTS_EAB_KID`, `GTS_EAB_HMAC_KEY`), and a plain Google API key cannot register an
  ACME account at all. Everything here is read from the environment, like the Cloudflare
  token — they are credentials to somebody else's account, not settings to echo back.
- **A missing or malformed pair is refused before anything is sent.** The panel names
  the credential to save (the ZeroSSL API key where that is enough, the two variables
  otherwise), and rejects a HMAC key that is not base64 or is plainly
  truncated — because the unwelcome alternative is a “malformed external account
  binding” from the CA a minute later, or a spent Google EAB key (one key registers
  exactly one ACME account, then it is consumed).
- **Each authority gets its own account key** (`account.key` for Let's Encrypt,
  `account-<ca>.key` for the others). Sharing one key across CAs would blur two
  accounts into one, and an install that predates this choice keeps its original
  Let's Encrypt account — and its rate-limit history — rather than registering a new one.
- **Buypass Go SSL is deliberately absent.** It was the other well-known free ACME
  authority and it stopped issuing: Buypass closed new Go SSL orders in October 2025,
  and those certificates all expired in October 2026. A third button that can only fail
  is worse than two that work. **Actalis** (free 90-day DV, EAB, single names only, no
  wildcard) and **SSL.com** (free 90-day DV, but its ACME pricing and endpoint are not
  documented clearly enough to automate against) are the other names you will see —
  neither is wired in, for those reasons.
- **Free SSL that is not a certificate you install:** Cloudflare's **Universal SSL** is
  free for any domain proxied through Cloudflare (Cloudflare picks the CA, covers the
  apex and first-level subdomains, and renews it for you), and **Cloudflare Origin CA**
  is free for the Cloudflare-to-origin hop but is *not* browser-trusted if the proxy is
  bypassed. Both are covered under [Cloudflare](#cloudflare) below. Caddy is not a CA —
  it is a server that obtains certificates from the CAs above — and Tailscale only
  issues for `*.ts.net` names in your tailnet.

### How the certificate authority verifies this server

The certificate authority only issues for a name it can prove you control, and there
are three ways to prove it. The choice is saved with the certificate and reused on
renewal. TLS-ALPN-01 is deliberately **not** offered: it needs the panel to hold port 443
during the handshake, which on this panel happens only when the **Panel ports** choice asks
for 443 and a certificate already exists — and `http-01` (which this panel serves for
itself) works in every other arrangement, a proxy or a tunnel included.

| Method | Validates | Port 80 needed | Renews unattended |
| --- | --- | --- | --- |
| **HTTP-01** — the panel's own web server | hostnames only | yes | yes |
| **DNS-01 via Cloudflare** — the panel writes the TXT record | hostnames and wildcards | no | yes |
| **DNS-01 manual** — you add the TXT record | hostnames and wildcards | no | **no** |

- **HTTP-01** serves the token at `/.well-known/acme-challenge/<token>` itself. Point
  the domain's A record at this server and forward port 80 (or that path, behind a
  reverse proxy). The panel ships a **preflight** button that fetches its own public
  URL with a published token and explains exactly what came back — a different body
  means a proxy or CDN is answering for the hostname, a 404 means the path is not
  forwarded, and an unreachable URL usually means the NAT hairpin problem rather than
  a broken setup.
- **DNS-01 via Cloudflare** adds and removes an `_acme-challenge` TXT record through
  the Cloudflare API, so port 80 can stay closed — tunnels, proxies and NAT are all
  fine. It needs `CLOUDFLARE_API_TOKEN` with **Zone → DNS → Edit** for the zone (the
  read-only scope the Cloudflare tab uses is not enough) plus `CLOUDFLARE_ZONE_ID`.
- **DNS-01 manual** shows the exact TXT record to create; you add it at any DNS
  provider and press **Check DNS** / **Verify**. Because nobody is watching at 3am,
  this method **cannot renew itself** — the panel keeps a visible warning until an
  automated method is chosen, and the scheduler skips it rather than failing a
  validation. The waiting order is kept on the server (`pending.json`, 0600), so a
  page reload or a restart does not lose the TXT value you were asked to create.
- **Public DNS check.** This server's own resolver is often a local stub, and it is
  not the resolver Let's Encrypt uses — so "invisible here" is not the same as
  "not propagated". **Check DNS** therefore also asks the public resolvers directly:
  **Cloudflare** (`1.1.1.1`), **Google DNS** (`8.8.8.8`) and **OpenDNS**
  (`208.67.222.222`), each shown on its own row as *visible*, *missing* or
  *unreachable*, with a one-line summary ("2 of 3 answer with this order's value").
  A resolver that cannot be reached is reported as such rather than counted as a
  miss, and an apex+wildcard order has to be visible at a resolver **twice** — both
  TXT values, on the one `_acme-challenge` name. `Verify` still uses the local
  resolver and still lets you continue anyway; the public check is what tells you
  whether the world can see the record yet.
- **It runs on its own.** While an order is waiting, the public check re-runs every
  30s without anyone pressing the button (the first look happens as the panel loads),
  so the rows flip to *visible* as the record propagates. The timer stops with the
  order — Verify, Cancel or a reload all end it — and a background lookup that fails
  is retried on the next tick instead of surfacing as an error.
- **Wildcards.** `*.example.com` can only be validated over DNS, and it does **not**
  cover the bare `example.com` — so the domain field accepts both at once
  (`example.com, *.example.com`). The panel refuses pairings where the wildcard is for
  a different domain, since that would silently issue something narrower than asked.
  The apex and its wildcard share one `_acme-challenge` record name, so an apex+wildcard
  order asks for two TXT records on the **same** name.
- **Checks:** `npx tsx scripts/verify-acme.ts` covers the authority list, the EAB pair
  and its refusals, the ZeroSSL API-key exchange (its ready flag and every shape of
  `api.zerossl.com/acme/eab-credentials` response, including a refusal and a half-empty
  one), the published directory URLs, the method rules, wildcard pairing,
  TXT parsing, the public-resolver set and its summary, preflight verdicts, metadata
  compatibility and the manual order's state machine (195 checks, no network).
  `npx tsx scripts/verify-nginx.ts` renders the site config with and without a
  certificate and asserts that nginx is pointed at the pair published inside its own
  tree, falling back to the runtime pair only when nothing has been published.
  `npx tsx scripts/verify-web-services.ts` then drives the live endpoint as a real
  admin and proves that issuing at a CA whose EAB credentials are missing is refused
  **before** an order is placed, and that the page is told which credentials each authority
  actually has (48 checks, needs a running panel).
- **Public engine status page:** every station serves a status page on its own port —
  `http://<host>:<port>/` (Icecast 2 and RSAS also on `https://<host>:<port+10000>/`;
  Icecast KH on `https://<host>:<port>/`, since it serves both on the one port),
  where Icecast serves a generated page from the webroot the panel owns (`<data>/web/`,
  which keeps the package's `status.xsl` / `status-json.xsl` / admin templates working),
  RSAS serves its own page from `/opt/rsas/webroot` and Shoutcast its built-in DNAS page.
- **Icecast KH** is the same product as Icecast 2 in nearly every way this panel cares
  about — one XML config, the same source protocol, the same `/status-json.xsl` — so it
  is a choice of binary, not a second code path: `isIcecast` in `src/lib/engines.ts`
  covers Icecast 2 and KH (RSAS below), and only `BIN["icecast-kh"]` (`/opt/icecast-kh/bin/icecast`,
  `ICECAST_KH_BIN` overrides it) tells them apart. Two differences live in the config
  writer and are the reason the two engines cannot share one document verbatim: KH has
  no per-socket `<ssl>` (it upgrades the TLS handshake on the station port, so
  `sslPortFor` returns that port for KH and `port + 10000` for Icecast 2), and its log
  nodes are Icecast 2.4's `<accesslog>`/`<errorlog>` — the 2.3 names `<accessfile>`,
  `<errorfile>` and `<logtype>` are only *warnings* to KH, which then writes neither log. It ships `status.xsl` but **not** the JSON transforms,
  so the panel copies `status-json.xsl` and `xml2json.xslt` out of the distribution's
  `icecast2` package into the webroot it owns; an install without those two files gets a
  warning in the server log, because now-playing and listener counts come from that
  endpoint on every Icecast station.
- **RSAS** is Rocket Broadcaster's Icecast-compatible server, so it is a member of the
  same family (`isIcecast` in `src/lib/engines.ts`) with its own binary
  (`/opt/rsas/rsas`, `RSAS_BIN` overrides it) and a config writer of its own: RSAS
  writes logs under `<paths><logdir>`, takes `<tls>1</tls>` on a second listen-socket
  with separate certificate/private-key paths, and does not understand Icecast's
  `<http-headers>`, `<security>` or `<fileserve>` nodes. Its config enables the
  Icecast status-page emulation so `/status-json.xsl` works, and installs the official
  x86_64 release with its `templates` beside `webroot` so the public status page
  renders too. RSAS's free edition has a 100-listener ceiling; the panel's own station
  cap still applies underneath it.

  Being the only engine the installer compiles, it is also the only one whose install can
  fail without saying so: the eight development packages it needs are now installed **one
  at a time** (a release that has renamed one — `libcurl4-openssl-dev` →
  `libcurl4-gnutls-dev`, `pkgconfig` vs `pkgconf`, a merged `-dev` — used to fail the whole
  command, which took the C toolchain down with it, and the build then failed for a reason
  nothing printed). The build's output goes to `/opt/icecast-kh/install.log`
  (`/tmp/icecast-kh-install.log` when that prefix is not writable), a failed build prints
  the log's last lines, and a binary that compiled but was not installed — `make install`
  failing on a doc or web target, a distro `config.site` overriding `--prefix` — is copied
  into place instead of being deleted with the build tree. The install summary then names
  the engine either way, `Icecast KH : /opt/icecast-kh/bin/icecast` or `Icecast KH : not
  available — build failed (log: …)`, rather than leaving its absence to be inferred from
  a missing line.
- **HLS audio** is a delivery mode rather than another source protocol: the station
  still publishes to a private Icecast origin (so AutoDJ, BUTT/Mixxx and the browser
  source keep working), and ffmpeg reads that mount into MPEG-TS/AAC segments under
  the station's runtime directory. The panel serves the manifest and segments at
  `/api/stations/<id>/hls?file=index.m3u8` and rewrites its relative URIs, so a Safari
  `<audio>` element plays natively and every other browser uses hls.js — no extra
  listener port and no mixed content. The playlist keeps a six-segment window. HLS
  consumers do not appear in Icecast's listener count (the packager itself is the one
  origin listener), so the panel reports HLS listener counts as unknown and the
  station's listener cap applies to the origin mount, not to HLS viewers. ffmpeg is
  installed by `install.sh`; `FFMPEG_BIN` points at another
  build.
- **HLS audio renditions.** A station's `ladder` (the same column the Icecast side
  uses for its extra mounts) is what HLS packages: each bitrate it names becomes its
  own AAC rendition under `<kbps>/`, and `index.m3u8` is a multivariant master naming
  them all. hls.js and Safari read `#EXT-X-STREAM-INF` and switch on their own, so a
  phone on mobile data drops to the small rendition instead of buffering. A rendition
  above the station's own bitrate is refused rather than upscaled, and a station with
  no ladder keeps the single rendition it had before. `src/lib/hls-ladder.ts` holds
  the rules; `npx tsx scripts/verify-hls-ladder.ts` checks them.
- **Listener-hours and transfer.** The scheduler's one-minute listener sample is
  integrated into a daily row per station (`station_usage`): listener-seconds, an
  estimated byte count from the station's bitrate, and the day's peak. The station's
  Analytics tab shows the 30-day totals and exports them as CSV at
  `/api/stations/<id>/usage?format=csv` (owner/admin only). Transfer is an estimate —
  a video station counts its listening time but claims no bytes, because its ingest
  does not report a bitrate. `npx tsx scripts/verify-usage.ts` pins the arithmetic.
- **Timed metadata in HLS manifests.** The panel injects an `#EXT-X-DATERANGE`
  marker (`CLASS="lss-track"`, `START-DATE`, `X-TITLE`, plus `X-ARTIST` and
  `X-ARTWORK` when known) into every media playlist it serves, so a player that reads
  client attributes — Safari, a car head unit, Android Auto — shows the track and
  artist rather than the station name. The tag is added on the way out, so ffmpeg's
  files on disk are untouched, it is idempotent, and it never goes into a
  multivariant playlist (a master has no timeline). One now-playing lookup per
  station is cached for five seconds, so an audience refreshing a manifest every few
  seconds does not multiply the panel's engine polling. `src/lib/hls-metadata.ts`
  holds the rules; `npx tsx scripts/verify-hls-metadata.ts` checks them.
- **Shoutcast DNAS** has no TLS listener support; serve it through the HTTPS stream
  proxy or Cloudflare.

## Cloudflare

Point your domain at this server through Cloudflare for edge SSL, CDN and DDoS
protection:

1. Add your domain to Cloudflare, move nameservers at your registrar.
2. Create a proxied (orange cloud) `A`/`CNAME` record → this server's IP.
3. Set **SSL/TLS mode → Full (strict)**. Origin cert: use a Cloudflare Origin
   certificate on a local reverse proxy, or the self-signed Icecast cert for
   "Full" (not strict) on stream ports.
4. For stream ports (8000/8001), proxy via a Spectrum TCP policy or simply point
   listeners at the HTTPS stream proxy (`/api/stations/<id>/stream`) which needs
   only the web hostname.
5. Save `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ZONE_ID` in **Admin → Integrations → Cloudflare
   proxy & DNS** — the admin console then shows live zone status. (A variable in the server's
   own environment still wins, for a host that keeps secrets in systemd or Docker.)

### Managing the proxy from the admin

**Admin → Server settings → Cloudflare** does steps 2 and 3 without leaving the panel.
It manages the record that serves **the hostname you are using the panel on**, so the
subject is never in doubt:

| On screen | What it means |
| --- | --- |
| **Enable Cloudflare proxy** | Creates a proxied `A`/`AAAA` record for this hostname pointing at this server, or turns the orange cloud back on for the record that already serves it |
| **Turn proxy off** | Sets the record to **DNS only** — Cloudflare answers lookups and traffic reaches this server directly |
| **SSL/TLS mode** | Writes the zone's `ssl` setting: Off, Flexible, Full, Full (strict) |
| Record row | Type, target, TTL and proxy state of the record that serves this hostname |

What it checks before it changes anything:

- **The record it picks is the one that serves your hostname** — an exact name beats a
  `*` wildcard, and between an `A` and a `TXT` sharing a name it picks the one that can
  actually be proxied. The rule is a pure function (`pickRecord` in
  `src/lib/cloudflare-shared.ts`) rather than logic inside a click handler, because
  turning the orange cloud off for the wrong name takes the panel offline.
- **Full or Full (strict) is required with the proxy on.** In Flexible mode the edge
  reaches the panel over plain HTTP while the browser is on HTTPS, so every secure
  session cookie is refused and sign-in redirects in a loop. The panel warns about that
  and names the fix instead of letting you discover it as a broken login.
- **The origin has to be public.** Pointing a proxied record at a private address is
  refused, and using this server's own configured address keeps the record honest — a
  stale `A` record that no longer resolves here is called out as such.
- **A record that exists is never duplicated.** If your hostname already has one, the
  panel offers the switch rather than a second record that would shadow it.
- **Nothing is deleted.** Taking a name out of DNS can take the panel's own URL with it,
  so that stays in the Cloudflare dashboard.

`CLOUDFLARE_API_TOKEN` needs **Zone → DNS → Edit** for the record controls and
**Zone → Zone Settings → Edit** for the SSL mode; **Zone → Zone Settings → Read**
(or Zone:Read) displays the current mode. The panel detects what the token may do and
says which permission to add rather than echoing Cloudflare's `Authentication error` —
a token that can read the zone but not its settings still gives you a usable panel.

```bash
npx tsx scripts/verify-cloudflare.ts   # 164 checks → ALL CHECKS PASSED
```

The checks run the real client against canned Cloudflare payloads through an injected
`fetch`, so the request bodies, the parsing and the permission mapping are exercised
without credentials and without touching a live zone.

## Social sign-in

Sign-in and sign-up can also go through **Google**, **Microsoft**, **Facebook** or
**Apple**. Each provider is independent and **opt-in**: with no credentials in the
environment it renders no button and its route refuses politely, so an install that
wants only passwords behaves exactly as before.

| Provider | Variables |
| --- | --- |
| Google | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| Microsoft | `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT` (optional, default `common`) |
| Facebook | `FACEBOOK_CLIENT_ID`, `FACEBOOK_CLIENT_SECRET` |
| Apple | `APPLE_CLIENT_ID`, plus `APPLE_CLIENT_SECRET` **or** `APPLE_TEAM_ID` + `APPLE_KEY_ID` + `APPLE_PRIVATE_KEY` |

Register this exact callback URL with each provider you enable. `APP_URL` overrides
the detected origin, which is what a reverse proxy usually needs:

```
https://your-panel.example.com/api/auth/oauth/google/callback
https://your-panel.example.com/api/auth/oauth/microsoft/callback
https://your-panel.example.com/api/auth/oauth/facebook/callback
https://your-panel.example.com/api/auth/oauth/apple/callback
```

Apple notes:

- `APPLE_CLIENT_ID` is the **Services ID**, not the app's bundle id.
- The panel mints Apple's client secret itself (ES256, 30-minute expiry) from the
  `.p8` key, so there is nothing to rotate by hand. Paste the key as
  `APPLE_PRIVATE_KEY` (literal `\n` for newlines is fine), or set
  `APPLE_CLIENT_SECRET` if you would rather pre-generate one.
- Apple sends the account's **name only on the very first authorization** — that one
  form field is read, and never again. The id_token is the identity.
- Microsoft's `common` tenant accepts both work/school and personal accounts; set
  `MICROSOFT_TENANT` to a directory id or verified domain to restrict sign-in to one.

What the flow enforces:

- **PKCE on every provider**, with the verifier, the `state` and the OIDC `nonce`
  stored server-side in `oauth_states` (`src/lib/oauth-store.ts`). The cookie carries
  only the opaque state, so a forged cookie cannot choose its own verifier, and the
  row is deleted the moment the callback arrives — an authorization is good exactly
  once, and a replayed callback has nothing left to match.
- **A provider account is identified by its provider id, never by an address.**
  Changing your email at Google cannot move your account.
- **An existing account is only adopted from a verified address.** Google, Microsoft
  and Apple vouch for the address they report; Facebook does not verify addresses at
  all, so an unverified address that already belongs to an account is refused with an
  explanation instead of handing that account over. That single rule is the whole
  defence against account takeover, so it lives in one readable function
  (`decideOauthLink` in `src/lib/oauth-providers.ts`).
- **Apple's id_token is verified, not merely received** — RS256 against Apple's
  published JWKS (refetched when a key id is unknown, which is what a rotation looks
  like from here), then issuer, audience, expiry and nonce. It fails closed: an
  unverifiable token signs nobody in.
- **Two-factor still applies.** A provider proves one factor, so an account with TOTP
  enabled is sent to the same six-digit prompt the password flow uses, and no session
  exists until the code is accepted.
- **A new account has no password.** It is created with a hash of random bytes, so
  password sign-in cannot succeed until the user runs *Forgot password* and sets one.
- Signing in with a provider claims any station invite that was waiting for that
  email address, exactly like a password sign-in does.

Every failure lands back on the sign-in page as a short code that the page turns into
one sentence — the provider's raw error, the token exchange response and anything the
database said stay in the server log.

The rules are pure functions, so they are checked rather than trusted:

```bash
npx tsx scripts/verify-oauth.ts   # 149 checks → ALL CHECKS PASSED
```

## Bot protection

Sign-in and sign-up can be guarded by [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/),
which is **off by default** — an install with no keys behaves exactly as before
(no widget, no extra request).

To enable it, create a Turnstile widget in the Cloudflare dashboard, then paste both keys
into **Admin → Server settings → Turnstile** — or set them in the environment, which wins:

| Var | Notes |
| --- | --- |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Public key; reaches the browser to render the widget |
| `TURNSTILE_SECRET_KEY` | Server-only; never expose it to the client |

What the admin tab gives you:

- **Both keys, saved per install** — the widget appears on the next sign-in page load, with no
  rebuild and no restart. `Remove keys` turns the whole thing off again.
- **Precedence, stated plainly.** An environment variable wins per field, and the panel says so
  when a value it just saved is being overridden — otherwise a save looks like it silently failed.
- **The secret is never displayed**, not even masked, and never leaves the server.
- **Test keys** puts Cloudflare's documented dummy token through a real verification and reads
  the answer: a complaint about the *token* means the secret was accepted, and only a complaint
  about the **secret** means the wrong key is pasted. Cloudflare's published always-pass `1x…`
  and always-fail `2x…` test keys are handy for rehearsing a rollout.
- **A site key with no secret is called out** rather than ignored, because it draws a widget that
  nothing verifies — worse than being off, since it looks protected.

Behaviour once configured:

- The check runs **before** any password hashing or database lookup, so a rejected
  request costs nothing and cannot be used to enumerate which emails are registered.
- It **fails closed**: if Turnstile cannot verify a token, sign-in is refused rather
  than silently allowed. An invalid `TURNSTILE_SECRET_KEY` is reported as a server
  misconfiguration (it cannot be fixed by retrying).
- Widget tokens are single-use, so a failed attempt automatically re-arms a fresh
  challenge.
- Add your panel's hostname to the widget's allowed hostnames in the Cloudflare dashboard.

## Transactional email

The panel sends three messages of its own: **email verification**, **password reset** and a
**station started** notice. Their wording is editable in **Admin → Server settings → Email**,
with a live preview and a *Send test to me* button — no rebuild and no restart.

The transport is set in the **same tab**: host, port, TLS, username, password and the From
address are saved on your own server, with no shell and no hosting dashboard involved. A server
that sets `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` / `SMTP_PASS`, `EMAIL_FROM` or `APP_NAME` in its
own environment still wins per field, and the form says which of the two is in force. With no
`SMTP_HOST` at all the panel writes each message to the **server log** instead of sending it, so
a self-hosted install without a mail server still works and the admin can read exactly what would
have gone out.

Placeholders are written `{{name}}`:

| Placeholder | Where it comes from |
| --- | --- |
| `{{appName}}` | `APP_NAME`, else `LetsStreamIt` |
| `{{appUrl}}` | `APP_URL`, else the panel's own origin |
| `{{name}}` / `{{email}}` | the recipient |
| `{{verifyUrl}}` / `{{resetUrl}}` | the single-use link for that event |
| `{{expiresLabel}}` | how long the link lasts (`24 hours`, `1 hour`) |
| `{{stationName}}` / `{{event}}` | what happened to which station |

The rules that matter:

- **An install whose admin never opens the tab sends exactly what it sent before.** The shipped
  defaults are the copy that used to be hardcoded in `src/lib/mailer.ts`, checked character for
  character, so nothing changes silently.
- **A placeholder the panel does not fill in is sent as written, never blanked.** A typo has to
  be visible in the preview rather than quietly deleting somebody's verification link.
- **Warnings, not blockades.** A body that has lost `{{verifyUrl}}` is called out in a sentence
  that says what breaks, and still saved — the text is the operator's.
- **The test always goes to the signed-in admin**, and `to` in the request body is ignored: an
  authenticated form that mails an address of the caller's choosing is a spam relay. Event values
  (a token, a station name) are samples, so a test never carries a live action link.
- **A saved template is live on the very next send.** The setting is read uncached, for the same
  reason as the Turnstile keys: Next compiles an API route and a page into separate module
  instances, so a cache primed in one is never invalidated in the other, and the old wording would
  keep going out until the TTL expired.
- The mailer caps its SMTP connection, greeting and socket timeouts at 10s, 10s and 20s. Every
  send happens inside a request — and now behind the test button — so a typo'd host fails quickly
  and says why instead of hanging for nodemailer's two-minute default.

The rules are pure functions (`src/lib/email-templates.ts`), so they are checked rather than
trusted:

```bash
npx tsx scripts/verify-email.ts   # 157 checks → ALL CHECKS PASSED
```

## Selling hosting through a billing platform

A hosting company that resells this panel sells it through WHMCS, Blesta, HostBill,
ClientExec, FOSSBilling or Upmind. The panel owns **one** server-to-server endpoint
(`POST /api/provisioning`, `src/app/api/provisioning/route.ts`) and ships a drop-in
module for each platform under [`billing/`](billing/) — a paid order creates the
customer's account and station, an unpaid invoice stops it and locks the Start
button, and a cancellation deletes it:

| Platform | Folder | Form |
| --- | --- | --- |
| WHMCS | `billing/whmcs/modules/servers/letsstreamit` | PHP server module |
| Blesta | `billing/blesta/components/modules/letsstreamit` | PHP module (5.x) |
| HostBill | `billing/hostbill/includes/modules/Hosting/letsstreamit` | PHP hosting module |
| ClientExec | `billing/clientexec/plugins/server/letsstreamit` | PHP server plugin (6.x) |
| FOSSBilling | `billing/fossbilling/library/Server/Manager/` | PHP server manager (0.7/0.8) |
| Upmind | `billing/upmind/` | No code — Upmind's built-in **Generic API** provider is pointed at `/api/provisioning/upmind` |

Each folder has its own README with the install steps and the platform-specific
quirks, and [`billing/README.md`](billing/README.md) documents the wire contract
once for all six.

**One key, and it is a key you choose where to keep.** Generate one in
**Admin → Integrations → Billing panels** — the same screen that hands you each
platform's module as a downloadable archive (`lsi_prov_…`, shown so it can be
pasted into six panels) — or set `PROVISIONING_API_KEY` in the server's own
environment, which wins and is never echoed back. Comparisons are constant-time over the whole key and a
missing or wrong key gets an opaque `unauthorized` — a caller learns nothing about
whether this panel is configured. `GET` on the same URL answers without a key and
is the safe way to prove the route exists before wiring a panel up; `POST` is
refused while provisioning is switched off (`disabled`) or has no key
(`not_configured`), both of which say which screen to open.

**Nine actions, and one response shape per outcome.**

| Action | What it does |
| --- | --- |
| `ping` | Is the endpoint alive and is this key accepted? |
| `create` | Find or create the client account, create their station with the plan's limits |
| `info` | Status, plan, streams, current listeners, now-playing |
| `suspend` | Stop the stream **and lock the station** |
| `unsuspend` | Release the lock — the stream stays stopped |
| `terminate` | Delete the station, its media and its runtime files; optionally the account |
| `change` | Apply another plan: listener slots, bitrate, HD sound, AutoDJ, disk allowance, streams |
| `usage` | Disk in MB, 24-hour listener peak and plan limits, for metering |
| `sso` | A single-use sign-in link for the client area (30 minutes) |

Failures come back as `{ok:false, code, error}` with a status the billing module can
act on — `not_found` on a terminate means "already gone, carry on", `unauthorized`
means "everything will fail until you fix the key" — and a sentence written for
whoever reads a WHMCS module log at 2am rather than a stack trace.

What makes it safe to run from a billing cron:

- **`create` is idempotent per `externalId`.** A re-run returns the service that
already exists instead of creating a second station nobody is paying for.
- **A suspension is a real lock, not a status field.** The panel's own start routes
read the service row, so the customer's Start button answers *"This station is
suspended. Settle the invoice in your billing area and it will be unlocked."* with
403. Panel admins are exempt, so support can still bring a station up to look at it.
  `unsuspend` deliberately does **not** start the stream: settling an invoice should
  not put somebody on air by surprise.
- **A plan change does not restart a live broadcast.** Listener slots and bitrate are
  columns the engine reads, so they take effect at the station's next start, and the
  reply says so. An unknown plan code still provisions on `create` — on the default
  plan, with the reply naming the code it did not recognise — rather than silently
  selling something else; `change` refuses it as `package_unknown` unless the caller
  sends the limits itself.
- **Engine and mount are part of a plan.** `engine` (`icecast`, `icecast-kh`,
  `shoutcast`, `shoutcast1`) and `mount` are what a station on that plan is built
  with; an order that pins an engine keeps it, and a video order is always
  MediaMTX. `hdAudio` pins the encode to 320 kbps / 48 kHz stereo. A plan
  *change* applies listeners, bitrate, HD, AutoDJ and disk, but leaves an
  existing station on the engine it was created on — and says so in the reply —
  rather than reconfiguring a stream the panel is already running.
- **A plan carries AutoDJ disk and streams too.** `diskQuotaMb` is the station's
  own media allowance (the upload guard enforces it; `null` follows the panel's
  server-wide quota, `MEDIA_QUOTA_MB`), and `maxStreams` is how many stations the
  account may run across its plans — the panel's New station wizard refuses past
  it with a 403 and `create` answers `stream_limit`, so a "3 stream" plan is a
  promise the panel keeps. `usage` still reports the disk so you can meter it.
- **`sso` never handles a password.** The link is stored hashed by `src/lib/auth.ts`
  and consumed atomically, so it works once and expires in 30 minutes; following it
  signs the customer in and drops them on their dashboard. That is why no module
  stores a station's source credentials.
- **Every call is recorded** in `provisioning_events`, refusals included, and the
  admin tab lists the newest ones next to the services they manage — the row support
  needs when a billing panel and this panel disagree is the one that says what was
  actually asked for.
- **A cancellation stays visible.** `terminate` deletes the station, its media and
  its runtime files, but not the mapping: the service remains on the panel as
  `terminated` with its `externalId` intact, so support can see that a sold service
  once existed and a re-order of the same id reuses the row instead of starting over.
  `terminate` retried from a billing cron is not an error.

Migration `0027_provisioning.sql` creates the service mapping and the event log;
`0028_provisioning_terminate.sql` makes the mapping survive the deletion of its
client account (`user_id` nullable, `ON DELETE SET NULL`) — without it, terminating
with `deleteClientAccount` took the mapping with it and the terminate audit event
could not be written at all.

The contract — actions, plans, request normalisation, the error vocabulary and the
Upmind envelope — is pure functions in `src/lib/provisioning-shared.ts`, so it is
checked rather than trusted; the PHP modules are driven through a stubbed transport so
the six copies of the client cannot drift apart:

```bash
npx tsx scripts/verify-provisioning.ts          # 172 checks (152 pure + 20 live) → ALL CHECKS PASSED
npx tsx scripts/verify-provisioning.ts --pure   # the contract alone — no panel, no database
npx tsx scripts/verify-billing.ts               # 43 checks → ALL CHECKS PASSED
php billing/tools/selftest.php                  # 186 checks → ALL CHECKS PASSED
```

`verify-billing.ts` is what backs the downloads in **Admin → Integrations → Billing
panels**: it builds each platform's archive with the panel's own tar writer and hands the
result to the system `tar`, so the file an operator uploads into WHMCS is a real tarball
with the module's path inside it.

The live half runs the real lifecycle against the panel on `PANEL_URL` (default
`http://127.0.0.1:3000`) and then reads the rows it left behind — the only place two
of these promises are visible: a repeated `create` must leave one station, and a
terminated service must still be described rather than reported missing. It mints a
key when the panel has none and removes it again afterwards. The suspension lock was
also exercised by hand through the customer's own session: an SSO link followed into
the dashboard, their Start refused with 403 while suspended, accepted after an
`unsuspend`, and a plan change that took effect without restarting the stream.

## Licence keys

The panel is handed out **free, with a licence key**: an operator is given a key by
whoever runs the install, and until that key is activated the panel is locked. A host
issues keys to their own customers from **Admin → Licence** (`/admin/license`); a
customer redeems one on `/activate`. Nothing about the streaming depends on it — a
station that is on air keeps broadcasting — but *using the panel* does: every
dashboard page sends an account without a key to the activation screen, and every
station operation is refused with a **402** carrying the very sentence the activation
screen shows.

Why it is built this way:

- **Nobody is locked out by accident.** Admins are never gated (they are the ones
  issuing keys; gating them would make a fresh install's own admin console
  unreachable, with nothing left to unlock it with), an install that has never issued
  a key refuses nobody (`Automatic`), and the gate can be switched off outright.
- **Listeners are not operators.** Favourites, follows, requests, polls and
  reactions are a listener's business, not a licensed one, and the public station
  pages keep working — those routes never ask.
- **A licence problem never cuts a broadcast.** Starting, uploading, publishing and
  editing are refused; a running engine is left alone. Taking a station off the air
  mid-show is not a way to collect a licence.
- **A key exists in plaintext once.** Only its SHA-256 is stored (the contract API
  keys keep in `src/lib/apikeys.ts`), the list shows `LSI-7K3M9…`, and the keys a
  Generate press minted are the one screen that can still show them.

**The key text** is `LSI-XXXXX-XXXXX-XXXXX-XXXXX` — 20 Crockford base32 digits (100
bits) in four groups, an alphabet without I, L, O or U so a key survives being read
aloud. Transcription is handled rather than blamed: upper case, spaces, missing dashes
and a still-attached `LSI-` are all accepted, and the three characters people confuse
are mapped back (`O`→0, `I`/`L`→1). A key a digit short is refused as a typo, not
looked up as a key that happens not to exist.

What a host does on the page:

| Action | What it means |
| --- | --- |
| Generate | Mint 1–50 keys, each with a label (who it is for), a plan (what it entitles them to), activations per key (seats) and an optional expiry. The plaintext comes back in this one response and nowhere else. |
| Revoke / Restore | Kill a key — every account running on it is locked out, with a sentence that says *revoked* rather than *no key* — and put it back when it was a mistake. The activations are kept, so the account keeps its history and can redeem a replacement over the dead one. |
| Delete | Remove a key outright; its activations go with it. |
| Activate key | Redeem a key *for* a named account — the case a host hits when the customer cannot get in to do it themselves. |
| Deactivate | End an account's activation; the seat returns to the key and the account is asked for a key again on its next page load. |
| The gate | `Automatic` (armed the moment a key exists), `Always on` (every non-admin account needs one from the start) or `Off` (keys are still issued and activated; nothing is refused). |

The **Accounts** table is the support answer: every non-admin account with whether the
gate would let it in and — when it would not — the same sentence the account itself is
shown, straight from `licenseGate` rather than a code to interpret.

**One live activation per account.** A second key while the current one is good is
refused ("release it first if you are moving to a new one"); a key that is dead
(revoked or expired) is *replaced*, which is the one thing a host has to be able to do
in a hurry. Seats are counted on the key, so the seat a replaced activation held goes
back to the key that held it.

**Two halves, so the decision is testable.** The rules — the alphabet, the
transcription, a key's state, the gate itself — are pure functions in
`src/lib/license-shared.ts`, with the clock and the facts passed in; `src/lib/license.ts`
is the half that touches Postgres (issuing, redeeming, the roster, and
`licenseDocument()`, which the API and the admin page both render). Pages ask
`requireUser()` — which redirects to `/activate` — and station routes ask
`requireStationApi()`, which answers 402 with the same sentence, so both surfaces read
one decision instead of two copies of it.

Migration `0037_license_keys.sql` creates `license_keys` and `license_activations`; a
partial unique index is what makes "one live activation per account" a rule the
database keeps rather than one the code hopes for.

```bash
npx tsx scripts/verify-license.ts          # 156 checks (53 pure + 103 live) → ALL CHECKS PASSED
npx tsx scripts/verify-license.ts --pure   # the rules alone — no panel, no database
```

The live half drives the real panel with its own admin, two customers, a station and
its own keys: issuing one arms the gate, a locked account is redirected from
`/dashboard` and refused with 402 on create, edit, delete and import, activating
unlocks it, a second key is refused, revoking locks it again with a *different*
sentence, restoring unlocks it, the host redeems and releases on a customer's behalf
(the released run stays in the history with its reason), an expiry that passes locks
the account, and switching the mode off lets an unlicensed account work again. It also
proves the two things a key system must never get wrong: the database holds a SHA-256
and never the plaintext, and no page of the panel ever renders a key in full. It
removes everything it made — its accounts, its station and the keys it minted, matched
by a label unique to the run — and puts the mode back where it found it.

**`LICENSE_ENFORCE`** (`on`, `off` or `auto`) in the server's own environment wins
over the saved choice, so a host driving this from systemd, Docker or a secret manager
is not overruled by a database row — the same rule every other integration follows.

## The public API

`/api/v1` is the panel's JSON API. Everything a key reads is read-only; the one scope that writes is
**`push`**, which registers the listener app's devices and sends them notifications ([Mobile push](#mobile-push)).
**`/dashboard/api` is where a customer uses it** — the address their code should call, the key it
authenticates with, and the list of calls itself, each one tryable from the browser with the answer
shown underneath (the write calls are sent as the POSTs their snippets show).

The console exists because the API did not previously hand anyone a key: the only screen that
minted one discarded the plaintext, so a customer could create keys they could never use. Keys,
the URL and the call list now live on one page, in the order somebody needs them.

### Your API URL

The base URL is **per account**, not per install. Empty means this panel's own origin — which is
what every install already behaves as, so nothing changes for anyone who never opens the page. Set
it when your code reaches the panel by a different address than the panel believes it has: through
a reverse proxy, on a second hostname, or under a sub-path (`https://host/radio`).

What is accepted is what people actually type — `https://radio.example.com` (the `/api/v1` path is
appended), an address that already carries the path, or a deeper prefix. Trailing slashes are
normalised away so the stored value and every snippet agree. Refused, each with a sentence rather
than a generic complaint: anything that is not `http`/`https`, a credential embedded in the URL
(it would be written into every snippet) and a query string or `#fragment` (this is a base, not one
call). `Clear` puts the panel's own address back.

### Keys, once

- **Shown exactly once.** The panel stores a SHA-256 hash and a six-character prefix, so the list
  can only ever show `lsi_<prefix>_…`. A key nobody copied is revoked and replaced — that is the
  whole design, not a limitation to work around.
- **Scoped to what they may do.** `read` (now playing, shows, station details) is on every key;
  `stats` (listener samples, all-time peak), `history` (recently played, most played) and `push`
  (register devices, send notifications, read what was sent) are opt-in. A key carries those scopes
  only against the station it may read, and an unknown scope is dropped rather than stored, so a key
  never advertises a permission no route reads.
- **Scoped to one station, or all of the account's.** A station-scoped key reads exactly that
  station; an account-wide key reads the stations that account owns. The rule is one function
  (`keyMayAccessStation`, `src/lib/apikeys.ts`) used by the list, the detail route and the tests, so
  the list and a detail view cannot disagree.
- **Revoking is immediate** — the hash is looked up on every request, so the next call with a
  deleted key is a 401 with nothing to expire. An id belonging to another account is a 404, not a
  way to revoke somebody else's access.
- **Capped at 25 keys per account.** An unbounded list is a list nobody can audit.

### The calls

| Call | Needs | Returns |
| --- | --- | --- |
| `GET /api/v1/me` | any key | The account behind the key, its scopes, and the base URL this panel thinks it is reachable on — the first call to make when a key is not doing what you expect |
| `GET /api/v1/stations` | any key | Every station the key can read: id, slug, engine, status and the URLs of its own detail documents. Reads the database only, so a wedged engine cannot make it hang |
| `GET /api/v1/stations/<id>` | no key | The current track, the one before it, upcoming shows and the station's details — what a now-playing widget on your own site polls |
| `GET /api/v1/stations/<id>?view=history` | `history` scope | The last 50 tracks and the 20 most played |
| `GET /api/v1/stations/<id>?view=stats&hours=24` | `stats` scope | Listener samples (1–168 hours) plus the all-time peak |
| `GET /api/v1/push/events` | no key | The notification types, their labels and the platform ids the app may send — what an app draws as its settings screen |
| `GET /api/v1/push/devices` | a key or a session | The app's registered installs, each with its platform, its delivery service, its own subscriptions, the last refusal from that service, and a **masked** token |
| `POST /api/v1/push/devices` | a key or a session | Register (or refresh) one install from the token its push library returned, saying which service reaches it (`provider`: `fcm`, `apns` or `auto`) |
| `PATCH /api/v1/push/devices/<id>` | a key or a session | That device's own switches: pause, subscribe to events, narrow it to some stations |
| `DELETE /api/v1/push/devices/<id>` | a key or a session | Unregister it — the row is the only thing that makes a device reachable |
| `POST /api/v1/push/devices/unregister` | a key or a session | The same by token, for an app signing out |
| `POST /api/v1/push/notifications` | `push` scope | Send one Push notification to the devices subscribed to a station and event (`audience: "test"` = the sender's own) |
| `GET /api/v1/push/notifications?stationId=<id>` | `push` scope | The newest sends for a station: how many devices each targeted, reached and failed |

The `history` and `stats` views also accept the **owner's own session**, so the dashboard reads the
same document it hands to customers. A station's `id` comes from `GET /api/v1/stations`; the
now-playing view is open on purpose, so a public widget needs no key at all. The push routes accept a
session as readily as a key — which is how the panel's own push screens register a device, send a
message and list what went out, using the same API a customer's app calls. There are two of them, and
they are one component: `/dashboard/api` shows the whole account, and each station's **Push** tab
(`/dashboard/stations/<id>/push`) shows the same console pinned to that radio — its own devices (the
account's, narrowed by the same scope rule the fan-out filters with, so a device that would never
receive the push is not listed as if it would), its own sends, and a form that announces to *this*
station's subscribers instead of choosing a station per message.

### Mobile push

The listener app has an API of its own, and it is the only part of `/api/v1` that writes. Two
questions it answers, kept apart because they have different owners:

- **Who is reachable.** The *app* registers each install with the account it is signed into: the
device token from APNs/FCM, its platform and name, the notifications it wants
(`events`), the stations it cares about (`stations`), or `"*"` for everything — including event
types added in a future version, which is why the wildcard is stored as a wildcard rather than as
the list of today's events. Re-registering on every launch is expected: the token is the registry
key, so it updates its own row. The token is returned **masked** from then on (`abcd1234…wxyz`),
because a token in a screenshot is a way to push to somebody's phone as this station's app. Signing
out calls `POST /push/devices/unregister` with the token, since the app may no longer hold the id;
an account holds at most 10 devices.
- **Who receives a message.** The *station's* side sends: `POST /push/notifications` with the
`push` scope and a station it may write about. `subscribers` (the default) means enabled devices
that asked for that station **and** that event; `all` means every enabled device covering that
station, whatever it subscribed to; `test` means the sender's own devices, which is what the
console's *Send a test push* button uses. A station's own Push tab offers all three — testing your
own phone, or announcing to the people who asked for that station — while the account's console
sends to its own devices only. A message that reaches nobody is still recorded, with the
reason — that row is the answer to "the app says it got nothing".

The panel raises four events. `station_live` fires when a station's stream starts, `show_reminder`
from the 60-second scheduler shortly before a scheduled show (deduped per show for 20 hours by the
push log itself, so a restart cannot send it twice), `request_playing` when the track a listener
asked for comes round in the rotation, and `announcement` is yours to send over the API or from the
console.

**Delivery is the panel's own, and the panel's own API key authorises it.** Nothing sits between the
listener's phone and this server: no notification service, no per-notification vendor that can rate
limit, price or read your messages, and nothing new to sign up for beyond the developer account the
app already needs. A send is authenticated by a key minted in Dashboard → API with the **`push`**
scope, and delivered by the panel talking to Apple and Google directly.

That is the whole authorisation story: a read-only key cannot address a station's listeners at all,
and a key scoped to one station can only send about that station. It is also why the two device
routes accept a listener's *session* as readily as a key — an app registers its own installs, and an
owner's server sends.

Save either or both of these in **Admin → Integrations → Mobile push (APNs / FCM)**:

| Field | Needed for | Where it comes from |
| --- | --- | --- |
| `FCM_SERVICE_ACCOUNT` | Android, and iOS apps built on Firebase | Firebase console → Project settings → Service accounts → *Generate new private key*; paste the whole JSON on one line |
| `FCM_PROJECT_ID` | optional | Only if it is not inside that JSON (the panel normally reads `project_id` from it) |
| `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY` | an iOS app talking to Apple directly | Apple Developer → Keys (the `.p8` is downloadable once) and → Membership details |
| `APNS_TOPIC` | optional | The app's bundle id; the app may instead send its own bundle id as `app` when it registers |
| `APNS_ENVIRONMENT` | optional | `production` (default) or `sandbox` — a debug build's token is refused by production and vice versa |
| `PUSH_PROVIDER` | optional | `fcm` or `apns` to send everything through one service instead of each device's own |

Every device is addressed on its own, so a listener who turned show reminders off on their tablet is
not in the audience at all, rather than being a token in somebody else's list that a fan-out hits
anyway. Each device also says which service reaches it — `provider: "fcm"`, `"apns"`, or `auto`
(decided from the platform, then from the token's shape) — because the same phone hands Apple and
Google completely different tokens, and guessing wrong is a notification that silently goes nowhere.
The answer is reported back on the device, so an app never has to work it out twice.

Only the phone knows its own token is dead. When Apple answers `410 Unregistered` or FCM says the
token is unregistered, the panel writes that refusal **onto the device** (`push_devices.last_error`)
and shows it in the console beside it — instead of retrying a phone that uninstalled your app
forever — and a delivery that works again clears it.

**With nothing configured, nothing is lost.** Every send is recorded in `push_notifications` with its
transport (`log`), its target count and a per-device outcome (`logged` — never `sent`), and the
console says so above the device list. That is the same contract the mailer and the notification log
keep: the feature is usable and inspectable on an install with no developer credentials yet, and "why
did nothing arrive" is answered by the panel's own table instead of by silence. When it is
delivering, `transport` reads `fcm`, `apns` or `fcm+apns` for a mixed audience.

The migrations are `drizzle/0031_mobile_push.sql` (`push_devices` + `push_notifications`) and
`drizzle/0032_push_providers.sql` (which service reaches each device, and the last refusal).

The rules that decide all of this — events, subscriptions, the wildcard, token validation and
masking, the message limits and the composed wording — are pure functions in
`src/lib/push-shared.ts`. `src/lib/push.ts` owns the routes, the registry, the audience resolution
and the per-device fan-out, and `src/lib/push-providers.ts` is the half that talks to the two
services: the JWT signed for each of them, the payload each one carries, the token-error
classification and the requests themselves. Both halves are checked:

```bash
npx tsx scripts/verify-push.ts          # 275 checks (156 pure + 119 live) → ALL CHECKS PASSED
npx tsx scripts/verify-push.ts --pure   # the rules and the provider wire alone — no panel, no database
```

The live half creates its own accounts, stations and shows, registers devices over HTTP, and then
proves what a count cannot: *which* device a send reached, that a device subscribed to another
station is not in the audience, that a removed device leaves it, that a message with nothing to
target is recorded anyway, and that the three events the panel raises by itself land on the devices
that asked for them.

The provider half is checked the same way, with no phone and no vendor account: a real RSA key and a
real EC key are generated in the test, the FCM and APNs JWTs are signed with them and their
signatures verified against the public keys (`RS256` over the OAuth assertion, `ES256` in the raw
IEEE-P1363 form Apple requires), the FCM request is driven through a stubbed `fetch` to read the URL,
the bearer token and the body that would go on the wire, the APNs request through a stubbed HTTP/2
transport, and both `Unregistered`/`UNREGISTERED` answers are shown to be classified as dead tokens
that land on the device row. One live send is then driven through the real fan-out with the
transport swapped, which is what proves the grouping, the counts and the per-device outcomes.

The catalogue the console renders and tests against — paths, scopes, which calls need a key — is
`API_FUNCTIONS` in `src/lib/api-console-shared.ts`. The URL rules, scope parsing, masked-key
formatting and snippet builders are the rest of that module, and they are pure, so they are checked
rather than trusted:

```bash
npx tsx scripts/verify-api.ts          # pure checks + live checks against the panel
npx tsx scripts/verify-api.ts --pure   # the rules alone — no panel, no database
```

The live half creates an account with a key and drives the real routes: a key is minted through
`/api/account/api-keys` (and the database is read to prove only a hash was stored), the console's
custom URL is saved and read back, then `/api/v1/me`, `/api/v1/stations` and the three views are
called with it — including the refusals: a key without the `history` scope, a station-scoped key
pointing at somebody else's station, and a revoked key.

### Troubleshooting a key

- **401 with a key you just made** — the key was probably truncated in a copy/paste: it is
  `lsi_<6 hex>_<secret>`, and the console's list only ever shows the first two parts.
- **403 on `history`/`stats`** — that key lacks the scope, or it is station-scoped and you are
  asking about another station. Both are visible in the console's table.
- **404 on a station id** — ids are per install. `GET /api/v1/stations` is the list of the ones your
  key can actually read.
- **A 403 answering about a suspended account** — a suspended customer's session is refused
  everywhere; keys belong to the account, so this is not a key problem.

## The plugin store

A plugin is a small module that reacts to what happens on the stations and can
serve endpoints of its own. **Admin → Plugins** is where a host installs one,
configures it, tries it and takes it away again — the whole feature, without an
SSH session:

| Action | What it means |
| --- | --- |
| Install | Record the choice, switch the plugin on, seed its declared settings. The panel ships the plugin's folder, so there is nothing to upload and nothing to restart. |
| Pause / Resume | Stop or start receiving events, keeping every setting and all of the plugin's data. |
| Uninstall | Stop it and delete what it stored on this install — settings, state, log. The code stays in `plugins/`, so reinstalling is one press. |
| Settings | The form the plugin's own `catalog.json` declares, validated on the server against that same declaration: a bad URL comes back naming the field. |
| Which stations | An installed plugin can be scoped to some of the stations — the way to give a plugin to one customer without giving it to everybody. With nothing ticked it covers every station, including ones added later. |
| Test | Does the plugin's real work once — posts to the webhook, mails the digest, draws the document — and reports what came back. |
| Rescan folder | Re-read `plugins/` after adding a folder by hand. |

The nine plugins that ship with the panel are on the shelf as *available* — they
are not running until a host installs one, which is deliberate: a folder sitting
on disk should not be able to start posting to a webhook by itself.

| Plugin | Category | What it is for |
| --- | --- | --- |
| **On-Air Announcer** | Announce | Every track posted to Discord, Slack or any webhook, with a message template, a minimum gap between posts and optional on-air/off-air lines — the "now playing" in a community's chat |
| **Silence Alarm** | Monitoring | Warns when a station is on the air but has stopped playing anything: the engine is up and the stream is silent, which nobody notices until a listener complains |
| **Playout Log** | Reporting | A timestamped log of what each station actually broadcast, served as CSV — the report a royalty return (SoundExchange, PPL/PRS and friends) asks for, which the panel's own history could not produce |
| **Request Desk** | Listeners | Songs requested and tips sent from the public pages forwarded to a chat webhook and/or the studio inbox, and a line when the requested track finally plays |
| **Daily Digest** | Reporting | One email a day: plays per station, the top artists, contacts and stream transitions — sent at an hour you choose, exactly once |
| **Now Playing Widget** | Listeners | Public JSON of the current track, CORS-open, for a station's own website or a Discord bot — no key, because it is published on purpose |
| **Uptime Heartbeat** | Monitoring | Pings one URL on a schedule (Uptime Kuma, Healthchecks, a status page) so an outside service can tell that this panel — whose own scheduler is what stops when the process dies — is still alive |
| **Track Logger** | Developer | The smallest complete plugin: logs tracks, streams and an hourly tick. The one to copy |
| **Webhook Echo** | Developer | A plugin that owns its own HTTP endpoint (`POST /api/plugins/webhook-echo/notify`), with the body limits and caller identity documented |

A plugin is three files in `plugins/<id>/`: a `plugin.json` manifest (identity
and the permissions it is allowed), a `catalog.json` (category, tagline, the
settings form, its endpoints) and an `index.mjs` entry that default-exports its
hooks. It may react to `tick`, `stream`, `track` and `contact` events, serve any
path under `/api/plugins/<id>/…`, and use a permission-gated `panel` api:
structured logging, JSONB state that survives restarts, outbound HTTP with a
timeout, `{{name}}` templates and mail through the panel's SMTP, and the settings
the host saved. A capability the manifest does not declare throws, so a plugin's
manifest is a true description of it — the audit below checks even the direction
nobody writes a test for, an unused permission.

Every plugin answers two endpoints so the console's buttons work for all of them:
`GET /api/plugins/<id>/status` (a sentence and whatever counters make it legible,
with secrets masked) and `GET /api/plugins/<id>/test` (its real action, once,
admin-only). The `Test` button calls the plugin's own endpoint rather than a
shortcut inside the panel, so a green result means the plugin's real path works.

```bash
npx tsx scripts/verify-plugins.ts          # 167 checks (103 pure + 64 live) → ALL CHECKS PASSED
npx tsx scripts/verify-plugins.ts --pure   # the rules and every shipped folder — no panel, no database
```

The pure half is a contract audit of **every folder in `plugins/`**: the folder
name is the manifest id, the entry imports nothing at all, `catalog.json` parses
and is declared, every hook and endpoint the catalog advertises appears in the
code, every setting the form offers is one the code reads (and every setting the
code reads is one the form offers), and the manifest declares exactly the
permissions the code calls. That last check found a real bug while this was being
written — `config` had been left out of the list of permissions a manifest may
declare, so every plugin's request to read its own settings was being silently
dropped at load.

The live half drives the panel's own store API: the shelf lists every plugin,
installing one makes the panel start running it, a settings save round-trips and
refuses a bad value by field name, **Test** really posts to a webhook (a listener
the script runs, so the delivery is proven rather than assumed), the play log
serves CSV, the widget answers public JSON with CORS, the digest previews without
sending, the heartbeat pings its monitor — and uninstalling stops a plugin and
deletes what it stored, with the whole sweep leaving the install exactly as it
found it.

One thing to know if you run the panel under `next dev`: routes are served by more
than one worker process, so a change made in one (a pause, a saved setting) is
visible in the others within a second — install records, switches and settings are
re-read from the database on that cadence for exactly this reason. In production
there is one process and the change is immediate.

## Configuring integrations from the panel

Everything optional the panel talks to is configured in **Admin → Integrations**,
and **the credentials are stored on your own server** — not in a hosting
dashboard, not in the browser, and not in a file you have to reach over SSH.
Each card carries the fields its integration needs, with a link to the provider's
docs and a one-line hint about what the value is:

- the values live in `<data>/integrations.env` (`/var/lib/letsstreamit/integrations.env`
  on a normal install, `./.data/letsstreamit/integrations.env` otherwise), written
  `0600` and read by every panel process on demand — a save is live on the next
  call, with no rebuild, no restart and no cache to expire;
- **a variable already present in the server's own environment always wins** over
  the saved value, and each field says which of the two is in force. So a host
  that keeps secrets in systemd, Docker or a secret manager is not asked to move
  them, and an install that has never opened the screen behaves exactly as before;
- a secret is never echoed back: the form shows “saved” and a password field, and
  the admin API reports only whether a value exists. `Remove` clears a stored
  value (a server variable, if set, still applies);
- the file is an allow-listed source path either way — `/source` cannot serve it,
  and it is excluded from the media and backup paths that are not the panel's own.

The Billing panels section of the same tab holds the platform modules and the
provisioning key, because “what authenticates against this panel” belongs next to
“what this panel authenticates against”.

## AI assistant (bring your own key)

The panel can answer questions about a station: what is on air, how many
listeners it has, which tracks repeat, what an error means and what the schedule
says. There is no panel-wide AI account. Each signed-in account pastes its own
API key from Claude, ChatGPT, Gemini, Grok, Groq or OpenRouter, and the provider
bills that account. Groq and OpenRouter have free plans, so a customer can start
without a bill.
Open **Dashboard → AI** (`/dashboard/ai`). Admins get the same desk at
**Admin → AI** (`/admin/ai`) with two extra blocks: the panel switch and every
stored key, masked.

AI needs a Pro panel licence. A Free licence unlocks the panel but not AI: the
panel sends no request to an AI provider and the digest sends no AI intro.

**The plan** is read from the licence API, from the plan/tier the licence names
(including `entitlements.tier`, the field the panel sets when it issues a key).
A plan that names `Pro` or `Professional` is Pro. A licence that reports no plan
counts as Pro: a valid key is not locked out of AI or Red5 Pro for want of a
plan field. A plan the licence does name must still be Pro; Free, Growth and
every other named plan stays locked.

**Activation.** Entering a key calls `POST /api/v1/license/activate` with a
random id that is stored once for this install. The panel validates that seat at
start-up and once a day with `POST /api/v1/license/validate`; a 200 that says
`valid: false` locks the panel. **Remove licence** calls
`POST /api/v1/license/deactivate` and frees the seat.

**Two licence servers.** The check asks `license-s1.letsstreamit.com` first, then
`license-s2.letsstreamit.com` if the first server does not know the key, answers
429 or 5xx, or cannot be reached. A key issued on either server can unlock the
panel. The licence page names the server that answered.

### The key

- **One key per account, one provider at a time.** Switching provider needs the
  new provider's key; a key only works with the provider that issued it.
- **Encrypted at rest.** AES-256-GCM under `AI_KEY_SECRET`, or a random secret
  generated once and kept in settings. The page shows the provider, the model and
  the last four characters — never the key.
- **Test key** sends one tiny request (64 output tokens) with the saved key and
  reports the provider, the model and the time it took. Any 2xx answer means the
  provider accepted the key and the model; a rejection is shown with the
  provider's own reason. A test does not change “Last used”.
- **No conversation table.** Chat lives in the browser tab. Each question sends
  the account's station data to the chosen provider, with the account's key.

### What the assistant can do

- **Chat** with the panel data the account can read: every station for an admin,
  the account's own and accepted crew stations for everyone else. The summary is
  capped at eight stations and 12,000 characters.
- **Read-only look-ups.** When the summary does not hold the answer, the model may
  ask for one of three tools: `station_detail`, `listener_series` (7 or 30 days)
  or `library_search`. Two look-ups per question at most, and each one re-checks
  the station against the same access rules as the dashboard.
- **Station tools.** A station's overview shows an **AI tools** card when the AI
  section is on and the viewer has a key:
  - **Explain last error** reads the recorded error and the newest health events.
  - **Listener summary** writes three sentences from 14 days of listener samples.
  - **Show notes** drafts an intro and a track list from the latest 20 recorded
    tracks and the chosen show. It is not a date-range report.
  - **Tagline**, **About text** and **Social post** write station copy from the
    name, genre, schedule and top tracks.

  Every result has a copy button. Nothing is saved, sent or published.
- **Request review.** Station → **Fans** has an AI review of pending song
  requests. It names duplicates, likely spam and tracks already in the library.
  Approve and Reject remain manual.
- **Digest intro.** Station → Fans → **Weekly digest** has an opt-in **Add an
  AI-written intro** switch. When it is on and the owner has a working key, each
  send adds two sentences about the week, including the 7-day listener average
  and peak. It is generated once per send, is not in the on-screen preview, and
  any failure sends the email without it. Subscribers receive it, so turn it on
  only if public listener numbers are acceptable.

### Rate limit

Chat, streaming, station tools and confirmed actions share one budget: **30
requests per account per 60 seconds**. Over the limit the route returns **429**
with `Retry-After` and a message that says how long to wait. The count is in
memory, per server process; a restart clears it. On a multi-process install each
process keeps its own count. The Test key route is not counted.

### Streaming replies and their limits

The chat has a **Stream replies** switch, off by default. It posts to
`/api/ai/chat/stream`, and the server answers with Server-Sent Events: `meta`
(provider and model), `delta` (text), `done` (full reply) and `error`.

The limits are real and are stated in the UI:

- **No look-ups and no action proposals while streaming.** Both are markers in
  the model's text, and the reader would see them before the server could act.
  Turn the switch off for those.
- **The same 60-second provider timeout** as the normal chat.
- **A dropped connection is not a finished answer.** The partial text stays and
  the page shows an error; the bubble is never presented as complete.
- **A failure before the stream opens** is a normal JSON error, with the same
  status and message as the non-streaming route.

### AutoDJ actions need a person

The assistant may propose exactly three actions: start, stop or restart the
AutoDJ. It has no other write path.

1. The model answers with one short sentence and a hidden `[[action]]` block. The
   server removes the block from the reply.
2. The chat shows **Confirm** and **Cancel** under that answer.
3. Confirm posts to `POST /api/ai/actions` with the station id and action. The
   route re-checks the caller's station access, then runs the same engine calls
   as the Broadcast controls.
4. After the access check, every attempt — successful or not — appends a row to
   `ai_action_log` with the account, station, action, result and time.

The confirm route cannot prove the model made the proposal. The audit row says a
person confirmed an AutoDJ action, which is what it can prove. Source switching
and library edits are not included.

### Migration 0049

`drizzle/0049_ai_tools.sql` adds:

- `station_email_jobs.ai_summary` (boolean, default `false`) — the digest intro
  switch.
- `ai_action_log` — the AutoDJ confirmation audit, with indexes on the account
  and the station.

It applies automatically at boot through `src/lib/migrate.ts`, like every other
file in `drizzle/`. The statements use `IF NOT EXISTS`, so a database that
already has them records the file and starts normally. The earlier AI migration,
`0048_ai_assistant.sql`, created `ai_credentials`.

`npm run verify:ai` checks the provider reply parsers, look-up and action blocks,
stream deltas and the rate-limit counter. `npm run typecheck` and
`npm run build` cover the rest.

## Environment variables

These are the settings that stay in the **server's own environment** (a systemd
unit, a Docker environment, a secret manager, or the `.env.local` that
`install.sh` writes on the machine). They are either needed before the panel can
store anything, or describe the machine rather than an account:

| Var | Purpose |
| --- | --- |
| `DATABASE_URL` | Postgres connection (defaults to local `letsstreamit` DB). The panel creates that database on first run when the role may (install.sh grants `CREATEDB`); otherwise create it manually (`CREATE DATABASE …`) and reload setup. |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | optional first-run admin seed |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` | optional override for the mail transport — host, port, TLS, user, password and From are normally saved on the Admin → Server settings → Email tab; with no host at all, messages are written to the server log |
| `APP_NAME` | optional — display name used in email subjects, the `{{appName}}` placeholder and the default `From` address (defaults to `LetsStreamIt`) |
| `FTP_BIND` | address the FTP listeners bind — defaults to `0.0.0.0` (all interfaces); set `127.0.0.1` to keep it local, or a specific LAN/public IP |
| `FTP_ALLOW_PLAINTEXT` | `1` accepts FTP login without `AUTH TLS` — plain FTP sends the account password in the clear, so this is off by default |
| `FTP_PASV_HOST` | public IP advertised in FTP PASV replies — falls back to the `public_ip` setting, then the interface the client reached; set it explicitly behind NAT |
| `MEDIA_QUOTA_MB` | media budget in MB (64 – 1048576) for stations that have **no disk allocation of their own**; overrides the Admin → Server settings value, and a station's own allocation wins over both |
| `ENGINE_MEMORY_MB`, `ENGINE_CPU_PERCENT`, `ENGINE_PIDS` | per-station engine caps (see [Per-station engine caps](#per-station-engine-caps)); each overrides the kind's default and is clamped into a legal band |
| `PROVISIONING_API_KEY` | optional — the key the billing-platform modules authenticate with. Overrides the one generated in Admin → Integrations → Billing panels and is never displayed; with neither set, `/api/provisioning` refuses every request and says so |
| `ICECAST_TLS_CERT` / `ICECAST_TLS_KEY` | cert files for Icecast HTTPS listeners |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ZONE_ID` | optional — Cloudflare zone status, the proxy controls in admin and the DNS-01 challenge. Normally saved in Admin → Integrations → Cloudflare instead; a variable here wins over it. Token scopes: Zone → DNS → Edit, Zone → Zone Settings → Edit/Read |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | optional — Cloudflare Turnstile public site key for the login/signup pages (overrides the value saved in Admin → Server settings → Turnstile) |
| `TURNSTILE_SECRET_KEY` | optional — Turnstile secret used for server-side verification (overrides the saved one) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | optional — Sign in with Google |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT` | optional — Sign in with Microsoft (`MICROSOFT_TENANT` defaults to `common`) |
| `FACEBOOK_CLIENT_ID`, `FACEBOOK_CLIENT_SECRET` | optional — Sign in with Facebook |
| `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` | optional — Sign in with Apple; the panel signs the client secret from the `.p8` key (`APPLE_CLIENT_SECRET` may be set instead) |
| `APP_URL` | optional — absolute base URL for links and OAuth callbacks behind a proxy (defaults to the request's own origin) |
| `AI_KEY_SECRET` | optional — the secret that encrypts each account's AI provider key. With no value the panel generates one once and keeps it in settings; changing it makes every saved key unreadable, so customers must paste their keys again |
| `LASTFM_API_KEY` | optional — Last.fm API key for artist info (overrides the Admin → Server settings value) |
| `SOUNDHOUND_API_KEY`, `SOUNDHOUND_API_URL` | optional — SoundHound music-recognition credentials. Both are required to switch the provider on: the key, and the identification endpoint from your SoundHound agreement (the API is partner-gated and has no public URL). Normally saved in Admin → Server settings → Music data & lyrics instead; a variable here wins |
| `SOUNDHOUND_CLIENT_ID`, `SOUNDHOUND_CLIENT_KEY` | optional — Houndify-style SoundHound credentials; sent as `Houndify-Client-ID`/`Houndify-Client-Key` headers when set, and `SOUNDHOUND_CLIENT_KEY` also works as the key |
| `RECOGNITION_PROVIDER` | optional — `auto` (default: SoundHound, then Shazam, then AudD), or pin `soundhound`, `shazam` or `audd` |
| `SHAZAM_API_KEY` | optional — RapidAPI key for the Shazam song-detection API, used by the “Identify this track” card on every station page (normally saved in Admin → Server settings → Music data & lyrics instead; a variable here wins, and `RAPIDAPI_KEY` is accepted as a fallback name) |
| `SHAZAM_API_HOST` | optional — RapidAPI host for Shazam (defaults to `shazam.p.rapidapi.com`; set it for a self-hosted gateway) |
| `AUDD_API_TOKEN` | optional — AudD token; a third recognition provider, used when nothing else is configured (normally saved in Admin → Server settings → Music data & lyrics instead; a variable here wins) |
| `MUSICBRAINZ_USER_AGENT` | optional — the contact string MusicBrainz policy asks for, e.g. `Kiosk FM / radio.example.com (ops@example.com)`. Metadata itself needs no key; a blank value uses this panel's own default (overrides Admin → Server settings) |
| `ACOUSTID_API_KEY` | optional — free AcoustID lookup key. With Chromaprint (`fpcalc`) installed it identifies a station that reports no title at all from its own audio (overrides Admin → Server settings) |
| `LRCLIB_URL` | optional — lyrics server; defaults to the public `https://lrclib.net`, set it only for your own mirror |
| `ZEROSSL_API_KEY` | optional — ZeroSSL API key from its Developer section; enough on its own to order a certificate there, because the panel fetches this account's EAB credentials over ZeroSSL's API with it (normally saved in Admin → Integrations → TLS certificates instead) |
| `ZEROSSL_EAB_KID`, `ZEROSSL_EAB_HMAC_KEY` | optional — External Account Binding for ZeroSSL, pasted from its Developer section; an override for the API key above, and only needed on its own if you would rather not store the key |
| `GTS_EAB_KID`, `GTS_EAB_HMAC_KEY` | optional — External Account Binding for Google Trust Services, created with `gcloud publicca external-account-keys create`; one key registers one ACME account |

## Insights, audience & operations

Twelve additions that read the data the panel already records, plus one small
badge endpoint. Nothing here is required for broadcasting; all of it degrades to
an empty state when there is nothing to show.

| Where | What it does |
| --- | --- |
| Station → **Analytics** | **Where listeners leave.** The public player reports one row per ended listening session (`POST /api/stations/<id>/tune-out`) with how long audio played, what was on air and how far into that track. The card shows the session-length distribution and the tracks that lose people inside their first minute. No listener identity is stored — only the browser's own random session key. |
| Station → **Fans** | **Sponsor portal.** `POST /api/stations/<id>/sponsors` creates a read-only link (`/sponsor/<token>`) showing plays per spot, a daily timeline, an estimated reach and a CSV (`/api/sponsor/<token>?days=30`). Only the token hash is stored, and links expire and can be revoked. Optionally scoped to chosen spots. |
| Station → **Fans** | **Weekly digest & monthly rights report.** The digest goes to the station's newsletter subscribers on a chosen weekday/hour: this week's shows, newest episodes, most-played tracks. The rights report goes to the owner on the 1st with every title aired, its plays and its ISRC. `GET/POST /api/stations/<id>/digest`; the scheduler sends both (`src/lib/digest.ts`). With no SMTP host, mail is logged rather than sent — the button says which. |
| `/dashboard/listen-later` | **Listen later.** A signed-in listener saves an episode from a station's episodes page; the queue lists it with an offline copy link. `GET/POST/DELETE /api/listen-later`, scoped to the caller. Only same-origin paths are accepted, so a save can never become an off-site link. |
| Station → **Fans** (episodes) | **Show notes from the tracklist.** `POST /api/stations/<id>/recordings {action:"notes"}` writes `recordings.summary` — a timestamped set list, artist count and repeats — from the history the panel already logged for that episode. Deterministic: no model, no key. |
| `/s/<slug>/status` | **Public status page** with 30-day uptime sampled once a minute, and an embeddable SVG badge at `/api/stations/<id>/badge` (`<img src="…">`, no script). Uptime is a share of samples, not a promise — the page says so. |
| Station → **Media** | **Library health check.** `POST /api/stations/<id>/media/qc` analyses the next batch of files with ffmpeg: leading/trailing silence, quiet masters, clipping, duplicate copies and missing tags. It reports only; nothing is rewritten. Needs `ffmpeg` on the host, and says so when it is missing. |
| `/dashboard/network` | **Network view.** Listener, storage, tips and membership totals across every station the account can reach, plus *copy this station's schedule or rotation to those* (`POST /api/network/apply`). Rotation rules that point at a playlist are skipped unless the target has one with the same name. |
| Station → **Fans** / Reports | **Rights export.** `GET /api/stations/<id>/reports?kind=rights&format=csv` defaults to the current calendar month and adds each title's ISRC (from the file's `TSRC` tag) to the play log. ISRCs and BPM/key are read at import or rescan (`src/lib/media-sync.ts`). |
| Station → **Health**, Admin → **Audit** | **Change trail.** Who changed settings, deleted media, edited the schedule or an episode, with the account that did it (`src/lib/audit.ts`, table `station_audit`). The station view is on its Health tab; the host sees every station under Admin → Audit. |
| Station → **Rotation** | **Harmonic flow** per rule. When on, the planned window is ordered so consecutive tracks sit close in tempo and in a compatible key, starting from what is on air (`src/lib/harmonic.ts`). Needs BPM/key tags; tracks without them are neutral, never excluded. |
| `/dashboard/mobile` | **Phone console.** Go live / stop, what is on air and who is listening, one thumb, no navigation. The app installs as a PWA: `public/manifest.webmanifest` now carries shortcuts for the console, network and queue, and the root layout declares it for iOS standalone. |

```bash
npm run verify:insights   # payload validation, session curve, harmonic order, digest text, CSV shape
```

Two migrations back these (`drizzle/0040_insights.sql`, `drizzle/0041_sponsor_scopes.sql`);
they apply automatically at boot like every other one.

## Notes

- Media and engine runtime live under `/var/lib/letsstreamit` (falls back to
  `./.data/letsstreamit`).
