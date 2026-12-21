import Link from "next/link";
import { redirect } from "next/navigation";
import { CopyButton, Logo } from "@/components/ui";
import { setupAvailable } from "@/lib/setup";
import { MobileMenu } from "@/components/mobile-menu";

// The installer and source archive are served from onair.letsstreamit.com.
// GitHub, Google Drive and OneDrive hold backup copies of both.
const INSTALL_HOST = "https://onair.letsstreamit.com";
const SOURCE_ARCHIVE = `${INSTALL_HOST}/source`;
const BACKUP_INSTALL_URLS = [
  "https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/install.sh",
  "https://drive.usercontent.google.com/download?id=1aCDu6SNNMICDVpPwFfzw_RgqTSLSvkgq&export=download&confirm=t",
  "https://1drv.ms/u/c/a465a359eb6dceb4/IQBWOrpabVHJQpwbEe-J9YxwAVgbOTrPXqIeepRskqLVb-E?download=1",
];
const BACKUP_SOURCE_URLS = [
  "https://github.com/uk-mikey/letsstreamit-panel/releases/download/v1.1.12/letsstreamit-full-backup-2026-12-12-1.1.12.tar.gz",
  "https://drive.usercontent.google.com/download?id=1jhs_aRMwTs8BwoiGEd4sCkJ49B7p9kUH&export=download&confirm=t",
  "https://1drv.ms/u/c/a465a359eb6dceb4/IQCwohSsuKjESJhfQWTkTWIgAQp1cW5LZne96HTsd50gbaQ?download=1",
];

const ONE_LINER = `curl -fsSL ${INSTALL_HOST}/install.sh | sh`;
const BACKUP_ONE_LINER = BACKUP_INSTALL_URLS.join("\n");
const BACKUP_SOURCE_LINER = BACKUP_SOURCE_URLS.join("\n");
const PROXY_NGINX = `curl -fsSL ${INSTALL_HOST}/install.sh | PROXY_MODE=nginx DOMAIN=radio.example.com sh`;
const PROXY_CADDY = `curl -fsSL ${INSTALL_HOST}/install.sh | PROXY_MODE=caddy DOMAIN=radio.example.com sh`;
const PROXY_TUNNEL = `curl -fsSL ${INSTALL_HOST}/install.sh | PROXY_MODE=tunnel DOMAIN=radio.example.com TUNNEL_TOKEN=eyJ... sh`;
// The panel's own second listener (src/lib/panel-ports.ts): no proxy, no domain,
// no certificate — the panel answers on port 80 as well as its own 3000.
const PORTS_80 = `curl -fsSL ${INSTALL_HOST}/install.sh | PANEL_PORTS=80+3000 sh`;
// …and the same with https: the panel serves 443 itself from the certificate issued
// in Admin → SSL, which is what makes https://your-domain/ work with no proxy at all.
const PORTS_HTTPS = `curl -fsSL ${INSTALL_HOST}/install.sh | PANEL_PORTS=80+443+3000 DOMAIN=radio.example.com sh`;
const SOURCE_ONE_LINER = `mkdir -p letsstreamit && curl -fsSL ${SOURCE_ARCHIVE} | tar -xz -C letsstreamit && cd letsstreamit`;
const UPDATE_ONE_LINER = `curl -fsSL ${INSTALL_HOST}/install.sh | sudo sh -s -- update`;
const BACKUP_UPDATE_ONE_LINER = BACKUP_INSTALL_URLS.map(
  (url) => `curl -fsSL ${url} | sudo sh -s -- update`
).join("\n");
const UNINSTALL_PLAN = `curl -fsSL ${INSTALL_HOST}/install.sh | sh -s -- uninstall`;
const UNINSTALL_ONE_LINER = `curl -fsSL ${INSTALL_HOST}/install.sh | UNINSTALL=yes sh -s -- uninstall`;

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Install LetsStreamIt — step-by-step guide",
  description:
    "Install the LetsStreamIt radio control panel step by step: supported operating systems, prerequisites, engines and first-run auto setup.",
};

const STEPS: { n: number; title: string; body: React.ReactNode }[] = [
  {
    n: 1,
    title: "Prepare the server",
    body: (
      <>
        A clean Linux server (or laptop for testing) with sudo access. Open the web port
        (<code className="code">3000</code>) plus your station port range (default{" "}
        <code className="code">8000–8999</code>) and FTP (<code className="code">2121</code>,{" "}
        <code className="code">21100–21110</code>) if you enable FTP (it binds all interfaces when
        enabled; set <code className="code">FTP_BIND=127.0.0.1</code> to keep it local). On a cloud VPS
        this is the provider&apos;s <strong>security group / firewall</strong>; the one-liner
        opens <code className="code">ufw</code> and <code className="code">firewalld</code>{' '}
        automatically — the web port, the station range, the video-ingest ports and FTP&apos;s
        control and passive ports. The setup page&apos;s Port check covers the panel, stations,
        FTP and every RTMP ingest (MediaMTX, SRS, Red5 Pro, Red5 Free and NGINX RTMP).
        Set <code className="code">OPEN_FTP=0</code> to leave FTP&apos;s ports to the
        panel, or <code className="code">OPEN_FIREWALL=0</code> to manage the rules yourself). The panel serves itself on <code className="code">0.0.0.0:3000</code> —{' '}
        <strong>no reverse proxy is required</strong> for the default install — the one-liner
        still installs <code className="code">nginx</code> on every server, so switching to a
        proxy later is a config file and a reload. If your provider blocks{" "}
        <code className="code">3000</code>, the panel itself can also answer on port 80 —
        install with <code className="code">PANEL_PORTS=80+3000</code>, or pick &quot;80 and 3000&quot;
        in the setup wizard. Ask it for <code className="code">PANEL_PORTS=80+443+3000</code> and
        it serves <code className="code">https://your-domain/</code> itself, from the certificate
        issued in <strong className="text-foreground">Admin → SSL</strong> — the option for a host
        with no proxy in front of it, so the panel&apos;s own domain is not the one thing still
        answering over plain http while the streams are on https. And if your provider only
        allows <code className="code">80</code>/<code className="code">443</code>, a proxy mode
        (below) is the other answer.
      </>
    ),
  },
  {
    n: 2,
    title: "Install the runtime",
    body: (
      <>
        Install <strong>Node.js 20+</strong>, <strong>PostgreSQL</strong> and{" "}
        <strong>nginx</strong>. Node.js runs the panel and npm ships with it as the package
        manager; PostgreSQL stores stations, users and settings; nginx is the reverse proxy
        the <code className="code">PROXY_MODE=nginx</code> path configures — installed on
        every server even though the default install does not need it. The fast-install
        one-liner above installs all three for you — the commands below are the manual route
        (Debian/Ubuntu):
        <pre className="codeblock">{`curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs npm   # Node.js 20+ with npm
sudo apt install -y postgresql   # Debian/Ubuntu
sudo apt install -y nginx         # reverse proxy (PROXY_MODE=nginx)`}</pre>
      </>
    ),
  },
  {
    n: 3,
    title: "Install the stream engines",
    body: (
      <>
        At least one engine is needed to actually broadcast. Icecast is the default and
        recommended; Liquidsoap powers AutoDJ. Live video additionally needs ffmpeg and a
        video ingest — MediaMTX, SRS, Red5 Free or NGINX RTMP (all RTMP → HLS servers
        the panel manages per station; Red5 Free&apos;s HLS is produced by ffmpeg). Red5 Pro
        is optional and licensed: the one-liner installs it only when you pass
        RED5_ARCHIVE_URL to a distribution you downloaded from red5.net. NGINX RTMP uses
        the nginx RTMP module. The one-liner installs MediaMTX, SRS, Red5 Free and the distro nginx RTMP
        module where available, plus Icecast KH, Rocket Streaming Audio Server (RSAS), HLS audio
        (an Icecast origin plus ffmpeg) and both Shoutcast generations — every engine except
        the distribution&apos;s own packages is optional, so a station on Icecast 2 or Shoutcast
        works no matter how those extra builds turn out.
        <pre className="codeblock">{`sudo apt install -y icecast2 liquidsoap ffmpeg
# Shoutcast DNAS 2: the one-liner downloads sc_serv to /opt/shoutcast/sc_serv
# Shoutcast DNAS 1.9.8 (legacy, 32-bit): /opt/shoutcast1/sc_serv + 32-bit libc
#   (libc6-i386 on Debian/Ubuntu, glibc.i686 on RHEL/Fedora)
# Icecast KH: no distribution packages it, so the installer builds Karl Heyes' fork
#   from source into /opt/icecast-kh/bin/icecast. It needs a C toolchain and the
#   libxml2, libxslt, Ogg, Vorbis and OpenSSL development packages — the installer
#   adds them (see the Icecast KH section of install.sh). A build that fails only
#   warns: Icecast 2, Shoutcast and live video are unaffected.
# RSAS: the official x86_64 Linux build goes to /opt/rsas/rsas with its status
#   templates and webroot; RSAS_BIN / RSAS_HOME move it, RSAS_URL overrides the
#   download. RSAS is skipped on other architectures.
# MediaMTX (live video): the installer downloads it to /usr/local/bin/mediamtx
# SRS (live video): the official SRS 6 prebuilt goes to /usr/local/bin/srs
#   (x86_64 only; MediaMTX remains available on other architectures)
# Red5 Free (live video): official open-source server at /opt/red5, RTMP-only;
#   the panel bridges it to HLS with ffmpeg. RED5_FREE_RTMP_PORT defaults to 1939.
# Red5 Pro (live video): optional licensed distribution; set RED5_ARCHIVE_URL to your
#   red5.net zip, or install it at /usr/local/red5pro yourself
# NGINX RTMP (live video): install nginx with libnginx-mod-rtmp (or point
#   NGINX_RTMP_MODULE at an ngx_rtmp_module.so); RTMP 1938 (NGINX_RTMP_PORT),
#   HLS loopback 8089 (NGINX_HLS_PORT)`}</pre>
      </>
    ),
  },
  {
    n: 4,
    title: "Get the app and install dependencies",
    body: (
      <>
        Download the source archive and unpack it (this is the exact command the
        one-liner runs — it needs <code className="code">tar</code>, which is present on
        virtually every Linux system):
        <pre className="codeblock">{`mkdir -p letsstreamit
curl -fsSL ${SOURCE_ARCHIVE} | tar -xz -C letsstreamit
cd letsstreamit      # enter the project folder
npm install          # download the app's packages
npm run build        # compile for production`}</pre>
        Short-cut: the one-line installer skips this step — when the directory has no
        source it downloads the release archive from{' '}
        <code className="code">{SOURCE_ARCHIVE}</code> into a{' '}
        <code className="code">letsstreamit/</code> subfolder for you. No git required.
        Migrations apply automatically on first boot (<code className="code">src/instrumentation.ts</code>).
      </>
    ),
  },
  {
    n: 5,
    title: "Start the panel",
    body: (
      <>
        For production, bind to all interfaces so the domain can reach it:
        <pre className="codeblock">{`npm run start   # serves 0.0.0.0:3000`}</pre>
        The one-line installer starts this for you (as a systemd service when available)
        and waits until <code className="code">/setup</code> responds — you only need these
        commands for a manual setup. Development uses <code className="code">npm run dev</code>. Every optional
        service — SMTP, Cloudflare, Mux, S3, Stripe and the rest — is configured afterwards in
        <strong> Admin → Integrations</strong>, which stores the values on this server. Only the database
        connection (<code className="code">DATABASE_URL</code>) has to be a server variable, because the panel
        reads it before it can store anything.
      </>
    ),
  },
  {
    n: 6,
    title: "Run auto setup",
    body: (
      <>
        Open <code className="code">/setup</code> in the browser, using the server&apos;s IP
        (the installer prints the exact URL — e.g.{" "}
        <code className="code">http://203.0.113.7:3000/setup</code>). If the page does not
        load, the port is blocked before the panel: allow <code className="code">3000/tcp</code>{' '}
        in the provider&apos;s security group, or tunnel it with{" "}
        <code className="code">ssh -L 3000:127.0.0.1:3000 user@server</code>. Click
        <strong>Run auto setup</strong> — it migrates the database, creates the admin
        account (username <code className="code">Admin</code>, generated password shown
        once) and signs you in, then locks itself. Create your first station from the
        dashboard.
      </>
    ),
  },
];

const OS_ROWS: { os: string; level: string; ok: boolean; note: string }[] = [
  {
    os: "Ubuntu / Debian",
    level: "Fully supported",
    ok: true,
    note: "Recommended — Icecast2 and Liquidsoap ship in apt; first-run setup works out of the box.",
  },
  {
    os: "Rocky / AlmaLinux / Fedora (RHEL family)",
    level: "Fully supported",
    ok: true,
    note: "Install engines from the distro repos (EPEL where needed); everything else is identical.",
  },
  {
    os: "Arch Linux",
    level: "Supported",
    ok: true,
    note: "icecast and liquidsoap are in the official repos.",
  },
  {
    os: "Alpine",
    level: "Supported",
    ok: true,
    note: "Works well in small VPS/containers; install postgresql, icecast, liquidsoap, nginx via apk.",
  },
  {
    os: "macOS",
    level: "Development / testing",
    ok: true,
    note: "Homebrew provides the engines — great for developing, not intended for public streaming.",
  },
  {
    os: "Windows",
    level: "Via WSL2",
    ok: true,
    note: "Run the panel inside WSL2 (Ubuntu) — engines are Linux daemons and don't run natively on Windows.",
  },
  {
    os: "Managed cloud hosting",
    level: "Managed",
    ok: true,
    note: "Deploy this app with the platform's default Next.js build — no server to maintain.",
  },
];

export default async function InstallPage() {
  // The guide is for a server that is not installed yet. Once an active admin
  // exists the panel is somebody's live radio site, and the install guide is
  // not part of it — the links to it disappear with it (see the landing, features
  // and plugins pages), so this route redirects home instead of lingering.
  let installed = false;
  try {
    installed = !(await setupAvailable());
  } catch {
    installed = false;
  }
  if (installed) redirect("/");

  return (
    <div className="min-h-screen text-foreground">
      <header className="sticky top-0 z-40 border-b border-edge bg-background/80 backdrop-blur">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-y-2 px-5 py-3.5">
          <Link href="/">
            <Logo />
          </Link>
          <nav className="flex flex-wrap items-center gap-2 sm:gap-4">
            <span className="hidden sm:inline-flex">
              <Link href="/" className="btn btn-ghost !py-1.5 !text-sm">
                Home
              </Link>
            </span>
            <span className="hidden sm:inline-flex">
              <Link href="/features" className="btn btn-ghost !py-1.5 !text-sm">
                Features
              </Link>
            </span>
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
                { href: "/install", label: "Install guide" },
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

      <main className="ember-glow mx-auto max-w-5xl px-5 pb-20 pt-14">
        <div className="max-w-3xl">
          <span className="badge badge-ember mb-5">Installation guide</span>
          <h1 className="text-4xl font-extrabold leading-[1.05] tracking-tight sm:text-5xl">
            Install LetsStreamIt,{" "}
            <span className="bg-gradient-to-r from-ember-soft via-ember to-flame bg-clip-text text-transparent">
              step by step.
            </span>
          </h1>
          <p className="mt-5 text-lg leading-relaxed text-muted">
            One command sets up everything — or follow the six steps below for the manual
            route. Every step lists the exact commands: no guesswork, no hidden requirements.
          </p>
        </div>

        {/* One-liner */}
        <section className="card mt-10 overflow-hidden p-0">
          <div className="border-b border-edge bg-raised px-6 py-4">
            <span className="badge badge-ember">Fast install</span>
            <h2 className="mt-2 text-xl font-bold">Everything, one line</h2>
            <p className="mt-1 text-sm text-muted">
              Run as root on a fresh Linux server. The script detects your package manager,
              installs the full stack, downloads the app source when the directory has none,
              builds the panel and starts it —{' '}
              <code className="code">/setup</code> loads the moment it finishes:
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {["PostgreSQL", "Icecast2", "Liquidsoap", "HLS audio (ffmpeg)", "Shoutcast DNAS", "MediaMTX video", "SRS video", "Red5 Free video", "NGINX RTMP", "ffmpeg", "nginx", "Node.js"].map((t) => (
                <span key={t} className="badge badge-ok">
                  {t}
                </span>
              ))}
              <span className="badge badge-ember">Red5 Pro: optional, needs a licensed archive</span>
            </div>
          </div>
          <div className="flex items-center gap-3 bg-background px-6 py-5">
            <pre className="codeblock mt-0 min-w-0 flex-1 overflow-x-auto border-0 bg-transparent !py-0">
              {ONE_LINER}
            </pre>
            <CopyButton value={ONE_LINER} label="Copy" />
          </div>
          {/* The same script sits on GitHub, Google Drive and OneDrive, for when
              the primary host cannot be reached. */}
          <div className="border-t border-edge bg-background px-6 py-4">
            <p className="text-[11px] uppercase tracking-wide text-muted">
              Backup copies — GitHub, Google Drive, OneDrive
            </p>
            <div className="mt-1 flex items-center gap-3">
              <pre className="codeblock mt-0 min-w-0 flex-1 overflow-x-auto border-0 bg-transparent !py-0">
                {BACKUP_ONE_LINER}
              </pre>
              <CopyButton value={BACKUP_ONE_LINER} label="Copy" />
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-muted">
              Use a backup copy of <code className="code">install.sh</code> if
              onair.letsstreamit.com does not answer.
            </p>
          </div>
          <div className="grid gap-3 border-t border-edge px-6 py-4 text-xs leading-relaxed text-muted sm:grid-cols-2">
            <p>
              <strong className="text-foreground">Idempotent</strong> — safe to re-run; existing
              installs are detected and skipped.
            </p>
            <p>
              <strong className="text-foreground">Provisions the DB</strong> — creates the role &amp;
              database and writes <code className="code">DATABASE_URL</code> for you.
            </p>
            <p>
              <strong className="text-foreground">Installs Node.js</strong> — Node 20+ and npm via
              your distro, NodeSource, or the official tarball — <code className="code">node</code>{' '}
              and <code className="code">npm</code> work in every shell afterwards.
            </p>
            <p>
              <strong className="text-foreground">Starts the panel</strong> — runs it as a systemd
              service (or in the background) and waits until{' '}
              <code className="code">/setup</code> responds.
            </p>
            <p>
              <strong className="text-foreground">Installs nginx too</strong> — every server gets
              nginx, so <code className="code">PROXY_MODE=nginx</code> later only writes a site
              config and reloads. Nothing listens on port 80 unless you ask for it.
            </p>
          </div>
        </section>

        {/* No port 3000 needed */}
        <section className="card mt-6 overflow-hidden p-0">
          <div className="border-b border-edge bg-raised px-6 py-4">
            <span className="badge badge-ember">No port 3000 needed</span>
            <h2 className="mt-2 text-xl font-bold">
              Provider blocks port 3000? Install through a proxy or a tunnel
            </h2>
            <p className="mt-1 text-sm text-muted">
              Many hosts only allow <code className="code">80</code> and{" "}
              <code className="code">443</code> — and some block <em>every</em> inbound port.{' '}
              The quickest fix is the panel&apos;s own listeners (no proxy needed), or — when
              only 80/443 are open — a proxy mode or a Cloudflare Tunnel (zero open ports).
              Point a domain (A record) at the server first for the proxy modes, and for the
              panel&apos;s own <code className="code">443</code>.
            </p>
          </div>
          <div className="space-y-4 px-6 py-5">
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
                Port 80, served by the panel itself — nothing in front of it
              </p>
              <div className="flex items-center gap-3">
                <pre className="codeblock mt-0 min-w-0 flex-1 overflow-x-auto border-0 bg-transparent !py-0">
                  {PORTS_80}
                </pre>
                <CopyButton value={PORTS_80} label="Copy" />
              </div>
              <p className="mt-2 text-xs leading-relaxed text-muted">
                The panel keeps its own port <em>and</em> answers on {" "}
                <code className="code">http://your-server/</code>. Already installed? Choose
                <strong className="text-foreground"> 80 and 3000</strong> in the setup wizard, or
                change it later in <strong className="text-foreground">Admin → Server settings →
                Panel ports</strong> — it applies immediately, no reinstall. Port 80 is a
                privileged port, which the installer&apos;s systemd service has (it runs as root).
              </p>
            </div>
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
                Ports 80 and 443, served by the panel itself — https with no proxy
              </p>
              <div className="flex items-center gap-3">
                <pre className="codeblock mt-0 min-w-0 flex-1 overflow-x-auto border-0 bg-transparent !py-0">
                  {PORTS_HTTPS}
                </pre>
                <CopyButton value={PORTS_HTTPS} label="Copy" />
              </div>
              <p className="mt-2 text-xs leading-relaxed text-muted">
                This is the install for a server with nothing in front of it: the panel answers
                on <code className="code">https://your-domain/</code> from the certificate
                issued in <strong className="text-foreground">Admin → SSL</strong>, not only on
                its own port — so the panel&apos;s domain is not left on plain http while the
                streams are on https. It needs that certificate first: with none issued, the
                setup wizard, the port check and Admin → System overview all say port 443 is
                waiting for it, and everything else works meanwhile. The installer opens 443
                on the firewall and stops the distribution&apos;s nginx if it is holding 80 or
                443; the panel then writes no nginx site of its own, because a site naming
                ports the panel already holds could not start.
              </p>
            </div>
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
                HTTP on port 80 (nginx — already installed by the base install)
              </p>
              <div className="flex items-center gap-3">
                <pre className="codeblock mt-0 min-w-0 flex-1 overflow-x-auto border-0 bg-transparent !py-0">
                  {PROXY_NGINX}
                </pre>
                <CopyButton value={PROXY_NGINX} label="Copy" />
              </div>
            </div>
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
                HTTPS on 80/443 with automatic Let&apos;s Encrypt (Caddy)
              </p>
              <div className="flex items-center gap-3">
                <pre className="codeblock mt-0 min-w-0 flex-1 overflow-x-auto border-0 bg-transparent !py-0">
                  {PROXY_CADDY}
                </pre>
                <CopyButton value={PROXY_CADDY} label="Copy" />
              </div>
            </div>
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
                Every inbound port blocked? Cloudflare Tunnel — no open ports at all
              </p>
              <div className="flex items-center gap-3">
                <pre className="codeblock mt-0 min-w-0 flex-1 overflow-x-auto border-0 bg-transparent !py-0">
                  {PROXY_TUNNEL}
                </pre>
                <CopyButton value={PROXY_TUNNEL} label="Copy" />
              </div>
              <p className="mt-2 text-xs leading-relaxed text-muted">
                Create a tunnel in the Cloudflare Zero Trust dashboard (Networks → Tunnels),
                set its public hostname to <code className="code">http://localhost:3000</code>,
                and paste the token. <code className="code">cloudflared</code> dials out to
                Cloudflare, so no firewall or security-group change is needed.
              </p>
            </div>
          </div>
          <div className="grid gap-3 border-t border-edge px-6 py-4 text-xs leading-relaxed text-muted sm:grid-cols-2">
            <p>
              <strong className="text-foreground">How it works</strong> — the installer
              runs the panel on <code className="code">127.0.0.1:3000</code> and puts the proxy
              in front, so only 80/443 are exposed (or, with the tunnel, no port at all).
              nginx ships with the base install, so <code className="code">PROXY_MODE=nginx</code>{' '}
              only writes <code className="code">letsstreamit.conf</code> and reloads — your
              other nginx sites stay untouched.
            </p>
            <p>
              <strong className="text-foreground">Then open</strong> —{' '}
              <code className="code">http://your.domain/setup</code> (nginx),{" "}
              <code className="code">https://your.domain/setup</code> (Caddy, tunnel, or the
              panel&apos;s own <code className="code">443</code>). Leave out{" "}
              <code className="code">PROXY_MODE</code> for the default direct install.
            </p>
          </div>
        </section>

        {/* Live video */}
        <section className="card mt-6 overflow-hidden p-0">
          <div className="border-b border-edge bg-raised px-6 py-4">
            <span className="badge badge-ember">Live video</span>
            <h2 className="mt-2 text-xl font-bold">Let your DJs go live on camera</h2>
            <p className="mt-1 text-sm text-muted">
              Create a station with type <strong className="text-foreground">Live video</strong>{" "}
              and choose <strong className="text-foreground">MediaMTX</strong>,{" "}
              <strong className="text-foreground">SRS</strong>,{" "}
              <strong className="text-foreground">Red5 Free</strong> or{" "}
              <strong className="text-foreground">NGINX RTMP</strong> as its ingest — or, optionally,{" "}
              <strong className="text-foreground">Red5 Pro</strong> once you have installed a
              licensed archive. Your DJ
              points OBS at the station&apos;s server + stream key; viewers watch in the browser
              over the panel&apos;s own HTTPS address. ffmpeg comes along so you can rehearse
              with a test signal before going live.
            </p>
          </div>
          <div className="grid gap-3 px-6 py-5 text-xs leading-relaxed text-muted sm:grid-cols-2">
            <p>
              <strong className="text-foreground">In OBS</strong> — Settings → Stream →
              Custom… Server <code className="code">rtmp://&lt;server&gt;:1935</code> for
              MediaMTX, <code className="code">rtmp://&lt;server&gt;:1936/live</code> for SRS,
              <code className="code">rtmp://&lt;server&gt;:1939/live</code> for Red5 Free,
              the Red5 Pro URL printed on the station page (port <code className="code">1937</code>),
              or <code className="code">rtmp://&lt;server&gt;:1938/live</code> for NGINX RTMP;
              stream key from the station page. H.264 + AAC, 1080p30 or 720p30 both fine.
            </p>
            <p>
              <strong className="text-foreground">For viewers</strong> — nothing to install.
              HLS is proxied through the panel, so there is no extra port to open for
              watching and it works over HTTPS everywhere.
            </p>
            <p>
              <strong className="text-foreground">Ports</strong> — RTMP{" "}
              <code className="code">1935</code> (MediaMTX), <code className="code">1936</code>{" "}
              (SRS), <code className="code">1937</code> (Red5 Pro), <code className="code">1939</code>{" "}
              (Red5 Free) or <code className="code">1938</code> (NGINX RTMP) must be reachable by your DJ;
              the installer opens them in ufw/firewalld.
            </p>
            <p>
              <strong className="text-foreground">Test first</strong> — the station page has a
              one-click ffmpeg test signal that publishes a generated pattern to your station,
              so you can confirm camera, encoder and playback before a real show.
            </p>
          </div>
        </section>

        {/* Source */}
        <section className="card mt-6 overflow-hidden p-0">
          <div className="border-b border-edge bg-raised px-6 py-4">
            <span className="badge badge-ember">App source</span>
            <h2 className="mt-2 text-xl font-bold">Get the source — no git needed</h2>
            <p className="mt-1 text-sm text-muted">
              The release source archive is served from onair.letsstreamit.com, so you can
              host LetsStreamIt on your own server without a repository. Download and unpack
              it anywhere:
            </p>
          </div>
          <div className="flex items-center gap-3 bg-background px-6 py-5">
            <pre className="codeblock mt-0 min-w-0 flex-1 overflow-x-auto border-0 bg-transparent !py-0">
              {SOURCE_ONE_LINER}
            </pre>
            <CopyButton value={SOURCE_ONE_LINER} label="Copy" />
          </div>
          <div className="border-t border-edge bg-background px-6 py-4">
            <p className="text-[11px] uppercase tracking-wide text-muted">
              Backup copies — GitHub, Google Drive, OneDrive
            </p>
            <div className="mt-1 flex items-center gap-3">
              <pre className="codeblock mt-0 min-w-0 flex-1 overflow-x-auto border-0 bg-transparent !py-0">
                {BACKUP_SOURCE_LINER}
              </pre>
              <CopyButton value={BACKUP_SOURCE_LINER} label="Copy" />
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-muted">
              Byte-identical copies of the source archive if onair.letsstreamit.com does not
              answer.
            </p>
          </div>
          <div className="grid gap-3 border-t border-edge px-6 py-4 text-xs leading-relaxed text-muted sm:grid-cols-2">
            <p>
              <strong className="text-foreground">Bundled archive</strong> — a{' '}
              <code className="code">.tar.gz</code> of the app source only (no{' '}
              <code className="code">node_modules</code>, no secrets), extracted into a{' '}
              <code className="code">letsstreamit/</code> folder.
            </p>
            <p>
              <strong className="text-foreground">Then run</strong> —{' '}
              <code className="code">npm install &amp;&amp; npm run build &amp;&amp; npm run start</code>{' '}
              inside the folder, or point the installer at it with{' '}
              <code className="code">APP_DIR</code>.
            </p>
          </div>
        </section>

        {/* Update */}
        <section className="card mt-6 overflow-hidden p-0">
          <div className="border-b border-edge bg-raised px-6 py-4">
            <span className="badge badge-ember">Updates</span>
            <h2 className="mt-2 text-xl font-bold">Already installed? One line updates it</h2>
            <p className="mt-1 text-sm text-muted">
              Downloads the latest source, reinstalls packages, rebuilds and restarts the
              panel — the same script in <code className="code">update</code> mode.
            </p>
          </div>
          <div className="flex items-center gap-3 bg-background px-6 py-5">
            <pre className="codeblock mt-0 min-w-0 flex-1 overflow-x-auto border-0 bg-transparent !py-0">
              {UPDATE_ONE_LINER}
            </pre>
            <CopyButton value={UPDATE_ONE_LINER} label="Copy" />
          </div>
          <div className="border-t border-edge bg-background px-6 py-4">
            <p className="text-[11px] uppercase tracking-wide text-muted">
              Backup update commands — GitHub, Google Drive, OneDrive
            </p>
            <div className="mt-1 flex items-center gap-3">
              <pre className="codeblock mt-0 min-w-0 flex-1 overflow-x-auto border-0 bg-transparent !py-0">
                {BACKUP_UPDATE_ONE_LINER}
              </pre>
              <CopyButton value={BACKUP_UPDATE_ONE_LINER} label="Copy" />
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-muted">
              Run a backup copy of <code className="code">install.sh</code> with{' '}
              <code className="code">sudo sh -s -- update</code> if onair.letsstreamit.com does
              not answer.
            </p>
          </div>
        </section>

        {/* Uninstall */}
        <section className="card mt-6 overflow-hidden p-0">
          <div className="border-b border-edge bg-raised px-6 py-4">
            <span className="badge badge-ember">Uninstall</span>
            <h2 className="mt-2 text-xl font-bold">Uninstall from the server</h2>
            <p className="mt-1 text-sm text-muted">
              The same script in <code className="code">uninstall</code> mode, run as
              root on the server: it stops the panel and every station engine, drops the{" "}
              <code className="code">letsstreamit</code> database and role, and deletes
              the data directory (media, station runtime, TLS certs), the engines it put in
              /opt itself — both bundled Shoutcast binaries, the Icecast KH source build and
              RSAS — the generated nginx site
              config and the app folder. System packages — PostgreSQL, Icecast, Liquidsoap,
              nginx, Node.js — are left installed for anything else using them:
            </p>
          </div>
          <div className="flex items-center gap-3 bg-background px-6 py-5">
            <pre className="codeblock mt-0 min-w-0 flex-1 overflow-x-auto border-0 bg-transparent !py-0">
              {UNINSTALL_ONE_LINER}
            </pre>
            <CopyButton value={UNINSTALL_ONE_LINER} label="Copy" />
          </div>
          <div className="grid gap-3 border-t border-edge px-6 py-4 text-xs leading-relaxed text-muted sm:grid-cols-2">
            <p>
              <strong className="text-foreground">Confirmation required</strong> —
              without <code className="code">UNINSTALL=yes</code> the script only
              prints the plan below and removes nothing:
            </p>
            <p>
              <strong className="text-foreground">Preview first</strong> — prefix{" "}
              <code className="code">DRY_RUN=1</code> to print every action without
              running any of them.
            </p>
          </div>
          <div className="flex items-center gap-3 border-t border-edge bg-background px-6 py-4">
            <pre className="codeblock mt-0 min-w-0 flex-1 overflow-x-auto border-0 bg-transparent !py-0">
              {UNINSTALL_PLAN}
            </pre>
            <CopyButton value={UNINSTALL_PLAN} label="Copy" />
          </div>
        </section>

        {/* Steps */}
        <section className="mt-12 space-y-4">
          <div className="mb-2">
            <h2 className="text-2xl font-bold sm:text-3xl">Prefer to do it by hand?</h2>
            <p className="mt-2 max-w-2xl text-muted">
              The same six steps the script runs — follow them manually if you want full control.
            </p>
          </div>
          {STEPS.map((s) => (
            <div key={s.n} className="card p-6">
              <div className="flex gap-4">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-ember bg-ember/15 text-sm font-bold text-ember">
                  {s.n}
                </span>
                <div className="min-w-0">
                  <h2 className="font-bold">{s.title}</h2>
                  <div className="mt-1.5 space-y-2 text-sm leading-relaxed text-muted">{s.body}</div>
                </div>
              </div>
            </div>
          ))}
        </section>

        {/* OS matrix */}
        <section className="mt-14">
          <h2 className="text-2xl font-bold sm:text-3xl">Which operating systems?</h2>
          <p className="mt-2 max-w-2xl text-muted">
            LetsStreamIt is a Linux-first self-hosted app. Anything with a package manager that
            can provide PostgreSQL, Icecast, Liquidsoap and nginx will run it.
          </p>
          <div className="card mt-6 overflow-x-auto p-2">
            <table className="data">
              <thead>
                <tr>
                  <th>Operating system</th>
                  <th>Support</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {OS_ROWS.map((r) => (
                  <tr key={r.os}>
                    <td className="whitespace-nowrap font-medium">{r.os}</td>
                    <td className="whitespace-nowrap">
                      <span className={`badge ${r.ok ? "badge-ok" : "badge-ember"}`}>{r.level}</span>
                    </td>
                    <td className="text-muted">{r.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-muted">
            Station ports, the FTP range and RTMP <code className="code">1935</code>/{" "}
            <code className="code">1936</code>/<code className="code">1937</code>/
            <code className="code">1939</code>/<code className="code">1938</code> (MediaMTX, SRS,
            Red5 Pro, Red5 Free and NGINX RTMP video ingests) must be reachable from the internet for remote
            listeners, uploads and DJs broadcasting;
            the web UI itself only needs one port.
          </p>
        </section>

        {/* CTA */}
        <section className="card mt-14 p-8 text-center">
          <h2 className="text-2xl font-bold">Ready? The wizard does the rest.</h2>
          <p className="mx-auto mt-2 max-w-xl text-sm text-muted">
            Database, domain &amp; IP, and your admin account — four screens, then the console
            unlocks and the install wizard locks itself.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Link href="/setup" className="btn btn-primary !px-6 !py-3 !text-base">
              Open the install wizard →
            </Link>
            <Link href="/auth/sign-in" className="btn btn-ghost !px-6 !py-3 !text-base">
              Sign in instead
            </Link>
          </div>
        </section>
      </main>

      <footer className="border-t border-edge bg-raised">
        <div className="mx-auto flex max-w-5xl flex-col items-center justify-between gap-3 px-5 py-6 sm:flex-row">
          <Logo size={20} />
          <p className="text-sm text-muted">
            © {new Date().getFullYear()} LetsStreamIt · Self-hosted internet radio, start to finish.
          </p>
        </div>
      </footer>
    </div>
  );
}
