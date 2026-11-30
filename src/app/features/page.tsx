import Link from "next/link";
import { Logo } from "@/components/ui";
import { MobileMenu } from "@/components/mobile-menu";
import { FooterCredit } from "@/components/footer-credit";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { users } from "@/lib/schema";
import { count } from "drizzle-orm";
import { getLanding } from "@/lib/landing";
import { backgroundCss } from "@/lib/backgrounds";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Features — everything in the box",
  description:
    "Every LetsStreamIt feature: streaming engines, AutoDJ, DJ scheduling and go-live, an editable DJ website with listener downloads, the built-in player, public station pages, embeds, media library, FTP, listener charts, two-factor sign-in, free SSL from Let's Encrypt, ZeroSSL or Google Trust Services, Last.fm artist info, song recognition with SoundHound, Shazam or AudD, a plugin system for building new features, and more.",
};

type Feat = { title: string; body: string; isNew?: boolean };

const GROUPS: { id: string; title: string; lead: string; feats: Feat[] }[] = [
  {
    id: "broadcast",
    title: "Broadcast engine",
    lead: "Real streaming engines, started and supervised from one console — no shell scripts, no cron.",
    feats: [
      {
        title: "Six audio engines, one dashboard",
        body: "Icecast 2, Icecast KH, RSAS, HLS and both Shoutcast DNAS generations run beside a Liquidsoap AutoDJ. Start, stop and health-check every engine per station, with source credentials and port allocation handled for you.",
      },
      {
        title: "AutoDJ that heals itself",
        body: "Liquidsoap rotates your library when nobody is live. The reconciler checks every 60s and restarts crashed engines with backoff, so the stream comes back on its own.",
      },
      {
        title: "Take over live",
        body: "Point BUTT, Mixxx or Winamp at the station's port with the source password and go live instantly — AutoDJ steps aside for your live feed.",
      },
      {
        title: "HTTPS stream proxy",
        body: "Listeners play through /api/stations/&lt;id&gt;/stream — Range-capable, CORS-open and buffered just right, so you never have to open stream ports to the world.",
      },
    ],
  },
  {
    id: "engines",
    title: "Engines",
    lead: "What actually sends the audio or video — real streaming servers and a programmable AutoDJ, supervised and portable.",
    feats: [
      {
        title: "Icecast 2, Icecast KH, RSAS, HLS & Shoutcast DNAS",
        body: "Real streaming servers with their own ports, source passwords and mount points, configured per station and supervised by the panel's reconciler — not a wrapper around someone else's cloud. HLS adds an Icecast origin packaged into Apple HLS segments by ffmpeg and played through the panel's HTTPS proxy. Opening IP:port in a browser shows the engine's own public status page with now-playing, listeners, peak and bitrate.",
      },
      {
        title: "Live video, from OBS to HLS",
        isNew: true,
        body: "MediaMTX, SRS, Red5 Free and NGINX RTMP run side by side, each on its own RTMP port, with optional licensed Red5 Pro. Red5 Free is RTMP-only, so the panel bridges it to HLS with ffmpeg. Pick the ingest per video station; OBS publishes with the station's stream key and the panel serves HLS through its own HTTPS origin.",
      },
      {
        title: "Liquidsoap AutoDJ",
        body: "Crossfades, loudness normalisation, weighted dayparted rotation rules, no-repeat windows, sponsor spots, voice tracks and a live harbor — all in a generated script you can actually read.",
      },
      {
        title: "Bitrate ladder",
        body: "Serve lower-bitrate companion mounts (64k, 96k…) from the same source so listeners on slow mobile connections still tune in without buffering.",
      },
      {
        title: "Health checks & self-healing",
        body: "A 60-second poller watches every engine, logs downtime and recoveries, restarts whatever crashed, and fires your webhooks when a station goes live or offline.",
      },
      {
        title: "16 optional integrations, none required",
        body: "Managed Postgres, external uptime monitoring with a public /status page, a scheduler heartbeat, CDN video replays (Mux), instant search (Meilisearch), a support inbox (Chatwoot), product analytics, newsletters, AI voice providers, a listener call-in line, merch, artist news, offsite archiving, abuse protection, SoundCloud & Mixcloud players with publishing, and song recognition (SoundHound, Shazam or AudD). Each one turns on with its keys and otherwise falls back to built-in behaviour — Admin → Integrations shows what is live and runs the maintenance actions.",
      },
      {
        title: "Webhooks you can trust",
        body: "Point a station at Discord, Telegram or any URL and choose which events it sends. Generic payloads can be HMAC-signed, a failed delivery is retried automatically, and the delivery log shows the status, latency and answer of every attempt — with a one-click test so you know it works before you rely on it.",
      },
    ],
  },
  {
    id: "brand",
    title: "Your brand, your pages",
    lead: "Every station ships with a public presence that looks like it was designed for it.",
    feats: [
      {
        title: "Public station landing pages",
        body: "Each station gets /s/&lt;slug&gt; with a profile image, custom background, accent color, tagline, live player, on-air badge, now playing and tune-in links — all editable from the station page.",
      },
      {
        title: "Tune-in links & public API",
        body: "Every station publishes one set of tune-in links — the HTTPS stream, the direct engine port, the TLS listener, a .m3u playlist for VLC and iTunes, and an iframe embed. They appear on the station page, the directory, your dashboard and Admin, and as JSON at /api/stations/&lt;id-or-slug&gt;/tune-in; /api/tune-in lists every station a caller may see, or hands the whole lineup over as a single playlist.",
      },
      {
        title: "Embeddable player",
        body: "One iframe line drops a compact, auto-playing-capable player onto any website, blog or forum with your station's colors.",
      },
      {
        title: "Last.fm artist info",
        body: "The on-air song resolves to the artist's bio, photo, genre tags, album art and popular tracks — shown on the landing page and the dashboard (bring your own free API key).",
      },
      {
        title: "Song recognition — SoundHound, Shazam or AudD",
        isNew: true,
        body: "The panel samples about twelve seconds of a station's own stream server-side and fingerprints it, so a stream with no metadata — or wrong metadata — still names the track. Configure any one provider: SoundHound (your key plus the licensed endpoint), Shazam through a RapidAPI key, or AudD. The “Identify this track” card sits on every station page and in the dashboard, returns album art, genre, release date, label and the Apple Music / Spotify / provider links it has, and shows the engine's own title beside it for comparison. Results are cached for a minute per station and no provider is called more than once every 15 seconds, so a page full of listeners costs one lookup. Nothing is rewritten: your engine's metadata stays untouched.",
      },
      {
        title: "Theme engine",
        body: "Eighteen built-in palettes — Ember Dark and Ember Light plus Midnight, Carbon, Forest, Sunset, Ocean, Grape, Terminal, Paper, Slate, Sand, Coffee, Neon, Rosewood, Sakura, Mint and High Contrast — any accent color, and a corner-radius scale. The ember ramp, gradient partner and on-air dot are derived from your accent and auto-corrected until they stay readable, each visitor keeps their own choice per browser, and a theme exports as plain CSS.",
      },
      {
        title: "Per-station themes",
        body: "Every station picks its own preset for its public pages — landing page, embed player, now playing, episodes and history — with its own accent and corner radius. Station default keeps the classic dark hero with your accent color, so nothing repaints until you choose, and a light preset stays light on every page instead of leaking the panel's palette.",
      },
      {
        title: "Station directory",
        body: "Tick one box and a station joins the panel's own public directory at /stations — searchable by name, genre and tagline, on-air stations first, with live listener counts and genre tags. Listings are strictly opt-in, and the public crew line-up shows the DJs you choose to credit.",
      },
    ],
  },
  {
    id: "site",
    title: "The DJ website",
    lead: "Every station can have a website of its own — written in the dashboard, served from your server, and kept current on its own.",
    feats: [
      {
        title: "An editable artist site",
        isNew: true,
        body: "Each station gets /s/&lt;slug&gt;/site: a headline, intro and bio, genre tags, up to twelve links, a booking email and as many as eight custom pages — written in the dashboard editor and published with one switch. The nav is derived from the pages you keep, the copy is capped and drawn as text, and unpublishing hides the whole site without deleting the writing.",
      },
      {
        title: "Schedule & episodes, automatic",
        isNew: true,
        body: "The site reads the station's own data: the weekly schedule (with what is on air now, what is up next, and a subscribable .ics feed) and the newest finished episodes, playable and linked to the full list. Nothing to copy across and nothing to keep in sync — either section turns off with a checkbox.",
      },
      {
        title: "Tune-in links & a built-in player",
        isNew: true,
        body: "The site's Listen section plays the station directly — an audio player for radio, a video player for live video — and lists every tune-in link with a copy button: the HTTPS stream, the direct engine port, the TLS listener, a .m3u playlist for VLC and iTunes, and the iframe embed.",
      },
      {
        title: "Mixes from your listeners",
        isNew: true,
        body: "A downloads section where fans upload their own sets. An upload must be signed in, pass an extension and magic-byte check (the same one the media library uses), stay under 128 MB, and fit inside three uploads per listener per station and sixty per station — all counted against the station's media budget. The owner moderates from the dashboard (hide, restore, delete), and a hidden mix is served to no one but the owner.",
      },
      {
        title: "Made safe for public pages",
        isNew: true,
        body: "Everything the public site renders is treated as untrusted: links must parse as http(s), page slugs are URL-safe and may not shadow a route, text is capped and drawn as text. There is no HTML-injection path from a listener, a link or a page title.",
      },
    ],
  },
  {
    id: "library",
    title: "Library & delivery",
    lead: "Get music in, keep it organized, and know exactly who is listening.",
    feats: [
      {
        title: "Disk-synced media library",
        body: "Upload, search, rename, download and delete tracks from the browser. Files live on disk next to each station, so AutoDJ and the library can never drift apart.",
      },
      {
        title: "Built-in FTP server",
        body: "No external daemon: connect with your panel email and password over explicit FTPS, drop files into a station folder, and they start rotating. Off by default; when enabled it binds all interfaces, with per-address login throttling and configurable passive ports for NAT.",
      },
      {
        title: "Playlists for shows",
        body: "Group tracks into playlists per station so your shows play in order — or let the library rotate randomly.",
      },
      {
        title: "Listener stats & charts",
        body: "A 60s scheduler records listeners and peaks into PostgreSQL; the station page renders a live 24-hour chart of who showed up.",
      },
      {
        title: "Live audience polls",
        isNew: true,
        body: "Owners open a question with two to six choices from Fans. Public station and DJ website pages show results refreshed every five seconds. Each signed-in account gets one immutable vote; closing a poll prevents further votes and keeps its results visible. One open poll per station.",
      },
      {
        title: "Accessible radio listening",
        isNew: true,
        body: "Native browser playback and volume controls, visible keyboard focus, reduced-motion support, explicit live/replay labels, and playback error announcements. Icecast stations with configured lower-bitrate mounts offer a low-bandwidth selector. These are practical improvements, not a claim of certified accessibility compliance.",
      },
      {
        title: "Listener hype & public charts",
        isNew: true,
        body: "Listeners tap ♡ on the track that is on air, and /s/&lt;slug&gt;/charts sets what the AutoDJ played against what the audience actually loved — over 24 hours, 7 days and 30 days. One hype per listener per track, only tracks the station really played, and a per-listener rate limit, so the board stays a chart.",
      },
    ],
  },
  {
    id: "djs",
    title: "For DJs",
    lead: "Everything a DJ needs to run a show — without ever touching the server.",
    feats: [
      {
        title: "Private station studio",
        isNew: true,
        body: "A backstage workspace for the owner and accepted DJs: join a shared handover checklist, mark yourself ready, and exchange private producer cues. The queue is coordination only — it does not switch your broadcast source. Crew updates refresh every five seconds and cue history is limited to seven days.",
      },
      {
        title: "Local microphone soundcheck",
        isNew: true,
        body: "Check microphone levels and clipping risk before going live. Audio is processed only in your browser — never recorded, uploaded or connected to the broadcast. Requires HTTPS or localhost; encoder connectivity must still be tested separately.",
      },
      {
        title: "Spreadsheet-safe tracklists",
        isNew: true,
        body: "Download the last seven days of now-playing history as CSV, with UTC timestamps, artists, titles and sources. Up to 10,000 entries, ordered oldest first, with spreadsheet formula protection. A useful programming log, not a licensing-compliance certification.",
      },
      {
        title: "Timezone-aware weekly scheduling",
        isNew: true,
        body: "Pick an IANA station timezone, assign the owner or accepted crew DJs, and build a weekly lineup with overlap warnings and server-enforced conflict rejection. Public on-air and up-next views use the station clock; the .ics feed uses timezone-aware recurrence across daylight saving. Nonexistent spring-forward times are skipped; repeated fall-back wall times match both occurrences.",
      },
      {
        title: "Cover requests & programming audit",
        isNew: true,
        body: "Presenters request a replacement for an assigned weekly show. Owners or admins approve or reject the request after the replacement's station access is checked. Approval changes the ongoing weekly assignment, not a single dated occurrence. Schedule changes and chapter saves record the actor and detail in a private station audit trail.",
      },
      {
        title: "Manual replay chapters",
        isNew: true,
        body: "Owners bookmark tracks, interviews and memorable moments in finished episodes from the Fans tab. Whole-second chapter times are checked for duplicates and recording bounds, sorted, and shown on the public episode page. No transcription service or API key is required.",
      },
      {
        title: "Go live from your DJ software",
        body: "Point BUTT, Mixxx or any Icecast source at the station's live harbor and you're on air — AutoDJ hands over instantly and picks right back up the moment you disconnect.",
      },
      {
        title: "Voice tracks, requests & tips",
        body: "Drop liners and station IDs into the rotation every few tracks, approve listener song requests straight to the front of the queue, and collect tips from your public page.",
      },
      {
        title: "DJ profiles & analytics",
        body: "Every DJ gets a bio shown on the schedule, while the station's country and referrer breakdown shows exactly who is tuning in to the show.",
      },
      {
        title: "Station crew",
        body: "Invite DJs by email to a station and they get their own account access — library, playlists, schedule, rotation, stats and going live. Invites to an address with no account yet become a one-time link the owner hands over, and removing someone cuts access instantly. Settings, branding and billing stay with the owner.",
      },
    ],
  },
  {
    id: "plugins",
    title: "Plugins",
    lead: "The panel is a platform: load small feature modules of your own, written in TypeScript, managed from the console.",
    feats: [
      {
        title: "A plugin system for new features",
        isNew: true,
        body: "Drop a folder into plugins/ with a manifest and a self-contained entry module, press Rescan, and it becomes part of the panel. React to broadcast events, add your own API endpoints, log, keep persisted state, send mail and call any API — a broken plugin is reported and contained, never half-applied.",
      },
      {
        title: "Hooks into everything",
        isNew: true,
        body: "Plugins fire on the 60-second scheduler tick, engine start/stop, every broadcast track (straight from the play history), listener song requests and tips — and on any request under /api/plugins/&lt;your-plugin&gt;/, where a plugin can expose the endpoints it wants.",
      },
      {
        title: "A permission-gated api",
        isNew: true,
        body: "Each hook receives a panel object: structured logging, restart-safe key-value state, outbound HTTP with a timeout, {{name}} template mail over the panel's SMTP, and a topic pub/sub for talking to other plugins. A capability the manifest does not declare throws — the api is the contract.",
      },
      {
        title: "Managed from one console",
        isNew: true,
        body: "Admin → Plugins shows every discovered plugin with version, permissions, hooks, state size, last log line and load errors; flip plugins on or off without deleting files, rescan after edits, and prune each plugin's log to its newest 200 lines.",
      },
    ],
  },
  {
    id: "ops",
    title: "Accounts, security & ops",
    lead: "The unglamorous parts, already handled.",
    feats: [
      {
        title: "Station health dashboard",
        isNew: true,
        body: "Inspect the engine endpoint, published source mount, AutoDJ process, live harbor port, library quota and free server disk. Run a six-second decoded audio check for silence warnings; failed or unsupported checks report unavailable. Sampling is manual, not continuous silence monitoring.",
      },
      {
        title: "Backup & restore rehearsal",
        isNew: true,
        body: "Admins download a full database snapshot, upload it and rehearse a real transactional import with constraint and row-count checks before restoring. Rehearsal rolls back; restore requires typed confirmation and creates a restricted safety snapshot. Stations must be stopped. Media and server files are excluded; the wizard is capped at 20 MB and 50,000 rows per table.",
      },
      {
        title: "Multi-user with roles",
        body: "bcrypt password hashes, server-side sessions, email verification and password resets — with admin and DJ roles plus suspension from the admin console.",
      },
      {
        title: "Two-factor sign-in",
        isNew: true,
        body: "Turn on TOTP two-factor from your account settings and sign in with any standard authenticator app (Google Authenticator, Authy, 1Password, Aegis). The shared secret and ten single-use recovery codes are shown exactly once, code checks tolerate a step of clock drift, and it is about a hundred readable lines of node:crypto rather than another dependency.",
      },
      {
        title: "Hardened by default",
        isNew: true,
        body: "Uploads are checked by extension, magic bytes, per-file size, per-station quota and free disk space; sign-in is throttled per account and per address; FTP refuses a password on an unencrypted channel; outbound requests from the panel refuse private and loopback addresses; and security headers are set on every response.",
      },
      {
        title: "Free SSL, three authorities",
        isNew: true,
        body: "Issue and auto-renew a trusted certificate from Admin → SSL with Let's Encrypt, ZeroSSL or Google Trust Services — no certbot, no cron. Prove the name over HTTP-01, a Cloudflare DNS record, or a TXT record you add yourself, and Icecast then serves listeners over real HTTPS. External Account Binding is checked before an order is placed, and each authority gets its own account key.",
      },
      {
        title: "Cloudflare at the edge",
        body: "Set an API token and the admin console shows live zone status for edge SSL, CDN and DDoS in front of your origin.",
      },
      {
        title: "Sell hosting from a billing panel",
        isNew: true,
        body: "Sell radio hosting through WHMCS, Blesta, HostBill, ClientExec, FOSSBilling or Upmind with the modules in the source. One key and one JSON endpoint: a paid order creates the customer's account and station, an unpaid invoice stops the stream and locks their Start button, and a cancellation deletes it. Create is idempotent, so a billing cron re-run cannot open a second station nobody is paying for, and the client area links in with a one-time sign-in instead of storing a second password.",
      },
      {
        title: "Install, update, uninstall",
        body: "A one-line installer provisions PostgreSQL, the engines and Node, builds and starts the panel. Updates are one line too — and uninstalling prints its plan before removing anything.",
      },
    ],
  },
];

const STEPS = [
  {
    n: 1,
    title: "Install",
    body: "One line on a fresh Linux server — or follow the manual guide step by step.",
  },
  {
    n: 2,
    title: "Run the wizard",
    body: "Database, domain & IP, admin account — four screens on /setup, then it locks itself.",
  },
  {
    n: 3,
    title: "Create a station",
    body: "Name, engine and a free port are chosen for you; credentials are ready to paste into your DJ software.",
  },
  {
    n: 4,
    title: "Broadcast & share",
    body: "Go live or start AutoDJ, then share your /s/&lt;slug&gt; page and embed snippet with the world.",
  },
];

const STACK = [
  "Next.js 16",
  "TypeScript",
  "Tailwind v4",
  "PostgreSQL + Drizzle",
  "Node.js 20+",
  "Icecast2",
  "Icecast KH",
  "Rocket Streaming Audio Server",
  "HLS audio (Icecast + ffmpeg)",
  "Shoutcast DNAS",
  "Liquidsoap",
  "MediaMTX + SRS + Red5 Free + NGINX RTMP + ffmpeg (Red5 Pro optional, licensed)",
  "Let's Encrypt · ZeroSSL · Google Trust Services",
  "Plugin system",
];

export default async function FeaturesPage() {
  const user = await getCurrentUser();
  // Same changeable background as the main landing page (Admin → Landing page).
  const landingBgCss = backgroundCss((await getLanding()).background);

  // Mirror the landing page: wizard on a fresh server, dashboard when signed in.
  let installAvailable = false;
  try {
    const rows = await db().select({ c: count() }).from(users);
    installAvailable = Number(rows[0]?.c ?? 0) === 0;
  } catch {
    installAvailable = false;
  }

  const cta = user ? (
    <Link href="/dashboard" className="btn btn-primary !px-6 !py-3 !text-base">
      Open dashboard →
    </Link>
  ) : installAvailable ? (
    <Link href="/setup" className="btn btn-primary !px-6 !py-3 !text-base">
      Run the install wizard →
    </Link>
  ) : (
    <>
      <Link href="/auth/sign-up" className="btn btn-primary !px-6 !py-3 !text-base">
        Start streaming
      </Link>
      <Link href="/auth/sign-in" className="btn btn-ghost !px-6 !py-3 !text-base">
        Sign in
      </Link>
    </>
  );

  return (
    <div className="min-h-screen text-foreground">
      {landingBgCss ? (
        <div
          aria-hidden
          className="fixed inset-0 -z-10 bg-cover bg-center bg-no-repeat"
          style={{ backgroundImage: landingBgCss }}
        />
      ) : null}
      {/* Nav */}
      <header className="sticky top-0 z-40 border-b border-edge bg-background/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-y-2 px-5 py-3.5">
          <Link href="/">
            <Logo />
          </Link>
          <nav className="flex flex-wrap items-center gap-2 sm:gap-4">
            <Link href="/" className="hidden text-sm text-muted hover:text-foreground sm:block">
              Home
            </Link>
            <Link href="/plugins" className="hidden text-sm text-muted hover:text-foreground sm:block">
              Plugins
            </Link>
            {installAvailable ? (
              <Link href="/install" className="hidden text-sm text-muted hover:text-foreground sm:block">
                Install guide
              </Link>
            ) : null}
            <span className="hidden sm:inline-flex">
              <Link href="/setup" className="btn btn-primary !py-1.5 !text-sm">
                Run install wizard
              </Link>
            </span>
            <MobileMenu
              below="sm"
              ariaLabel="site navigation"
              items={[
                { href: "/", label: "Home" },
                { href: "/features", label: "Features" },
                { href: "/plugins", label: "Plugins" },
                ...(installAvailable ? [{ href: "/install", label: "Install guide" }] : []),
              ]}
              footer={
                <Link href="/setup" className="btn btn-primary !py-2 !text-sm">
                  Run install wizard
                </Link>
              }
            />
          </nav>
        </div>
      </header>

      <main className="ember-glow mx-auto max-w-6xl px-5 pb-20 pt-14">
        {/* Hero */}
        <div className="max-w-3xl">
          <span className="badge badge-ember mb-5">Feature tour</span>
          <h1 className="text-4xl font-extrabold leading-[1.05] tracking-tight sm:text-5xl">
            Every knob a radio{" "}
            <span className="bg-gradient-to-r from-ember-soft via-ember to-flame bg-clip-text text-transparent">
              station needs.
            </span>
          </h1>
          <p className="mt-5 text-lg leading-relaxed text-muted">
            LetsStreamIt is a self-hosted control panel for internet radio: the streaming
            engines, the automation, an editable DJ website with listener uploads,
            the public pages and the operator tooling — all in one app you run on
            your own server. It can even name the on-air track by fingerprinting the audio
            itself. And when the feature you want is not here yet, build it as a plugin.
            Here is everything it does.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-2">
            <span className="badge badge-ember">New</span>
            {[
              { label: "Live video", href: "#engines" },
              { label: "Song recognition", href: "#brand" },
              { label: "Plugins system", href: "/plugins" },
              { label: "DJ website", href: "#site" },
              { label: "Listener mixes", href: "#site" },
            ].map((item) => (
              <Link
                key={item.label}
                href={item.href}
                className="badge badge-stopped transition hover:border-ember hover:text-foreground"
              >
                {item.label}
              </Link>
            ))}
          </div>
          <div className="mt-7 flex flex-wrap gap-3">
            {installAvailable ? (
              <Link href="/install" className="btn btn-primary !px-6 !py-3 !text-base">
                Install guide →
              </Link>
            ) : null}
            <Link href="/#onair" className="btn btn-ghost !px-6 !py-3 !text-base">
              See it on air
            </Link>
          </div>
        </div>

        {/* Section jump */}
        <nav aria-label="Feature sections" className="mt-10 flex flex-wrap gap-2">
          {GROUPS.map((g) => (
            <Link
              key={g.id}
              href={`#${g.id}`}
              className="rounded-full border border-edge bg-raised/70 px-3 py-1.5 text-sm text-muted transition hover:border-ember/60 hover:text-foreground"
            >
              {g.title}
            </Link>
          ))}
        </nav>

        {/* Feature groups */}
        {GROUPS.map((g, gi) => (
          <section key={g.id} id={g.id} className="mt-14 scroll-mt-24">
            <div className="flex items-center gap-3">
              <span className="text-sm font-bold tabular-nums text-ember">
                {String(gi + 1).padStart(2, "0")}
              </span>
              <h2 className="text-2xl font-bold sm:text-3xl">{g.title}</h2>
            </div>
            <p className="mt-2 max-w-2xl text-muted">{g.lead}</p>
            <div className="mt-6 grid gap-4 sm:grid-cols-2">
              {g.feats.map((f) => (
                <div key={f.title} className="card p-6 transition hover:border-ember/60">
                  <div className="flex items-center justify-between gap-3">
                    <div className="h-1.5 w-10 rounded-full bg-gradient-to-r from-ember to-flame" />
                    {f.isNew ? (
                      <span className="badge badge-ember !px-1.5 !py-0 !text-[10px]">New</span>
                    ) : null}
                  </div>
                  <h3 className="mt-4 font-bold">{f.title}</h3>
                  <p
                    className="mt-2 text-sm leading-relaxed text-muted"
                    dangerouslySetInnerHTML={{ __html: f.body }}
                  />
                </div>
              ))}
            </div>
          </section>
        ))}

        {/* How it works */}
        <section className="mt-14">
          <h2 className="text-2xl font-bold sm:text-3xl">From zero to on air</h2>
          <p className="mt-2 max-w-2xl text-muted">Four steps, no hidden requirements.</p>
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map((s) => (
              <div key={s.n} className="card p-5">
                <span className="flex h-9 w-9 items-center justify-center rounded-full border border-ember bg-ember/15 text-sm font-bold text-ember">
                  {s.n}
                </span>
                <h3 className="mt-3 font-bold">{s.title}</h3>
                <p
                  className="mt-1.5 text-sm leading-relaxed text-muted"
                  dangerouslySetInnerHTML={{ __html: s.body }}
                />
              </div>
            ))}
          </div>
        </section>

        {/* Under the hood */}
        <section className="mt-14 rounded-2xl border border-edge bg-raised/70 p-6 backdrop-blur-sm">
          <h2 className="text-sm font-bold uppercase tracking-wider text-muted">Under the hood</h2>
          <div className="mt-4 flex flex-wrap gap-2">
            {STACK.map((s) => (
              <span key={s} className="badge">
                {s}
              </span>
            ))}
          </div>
          <p className="mt-4 max-w-3xl text-sm leading-relaxed text-muted">
            No proprietary runtime and no lock-in: standard open-source engines, a standard
            database and a standard Node app — anything the installer sets up, the uninstaller
            can take back down.
          </p>
        </section>

        {/* CTA */}
        <section className="card mt-14 p-8 text-center">
          <h2 className="text-2xl font-bold">Ready to broadcast?</h2>
          <p className="mx-auto mt-2 max-w-xl text-sm text-muted">
            The install guide walks through every command — the wizard then takes about a
            minute to get you streaming.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">{cta}</div>
        </section>
      </main>

      <footer className="border-t border-edge bg-raised/70 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-3 px-5 py-6 sm:flex-row sm:flex-wrap">
          <Logo size={20} />
          <p className="text-sm text-muted">
            © {new Date().getFullYear()} LetsStreamIt · Self-hosted internet radio, start to
            finish.
            {installAvailable ? (
              <>
                {" · "}
                <Link
                  href="/install"
                  className="underline decoration-edge-strong underline-offset-4 hover:text-foreground"
                >
                  Install guide
                </Link>
              </>
            ) : null}
          </p>
          <FooterCredit />
        </div>
      </footer>
    </div>
  );
}
