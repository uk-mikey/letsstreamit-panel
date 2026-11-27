import type { ReactNode } from "react";
import Link from "next/link";
import { Logo } from "@/components/ui";
import { MobileMenu } from "@/components/mobile-menu";
import { FooterCredit } from "@/components/footer-credit";
import { getCurrentUser } from "@/lib/auth";
import { getLanding } from "@/lib/landing";
import { backgroundCss } from "@/lib/backgrounds";
import { scanManifests } from "@/lib/plugins/loader";
import { setupAvailable } from "@/lib/setup";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Plugins — build your own features",
  description:
    "Extend LetsStreamIt with plugins: react to tracks, streams, ticks and listener contacts, add your own API endpoints, log, persist state, send mail and call out to any API — in TypeScript you own, loaded from your own server.",
};

const HOOKS: { hook: string; when: string }[] = [
  { hook: "events.tick", when: "Every 60-second scheduler tick, after the panel's own work" },
  { hook: "events.stream", when: "A station's engine started or stopped" },
  { hook: "events.track", when: "A track was broadcast, right after it hit the play history" },
  { hook: "events.contact", when: "A song request or tip arrived" },
  { hook: "request", when: "Any request under /api/plugins/<your-plugin>/… — your own endpoints" },
];

const API: { name: string; what: string }[] = [
  { name: "panel.log", what: "Structured log lines, visible on the plugin's own page in the console" },
  { name: "panel.state", what: "Key-value state that survives restarts (JSONB in PostgreSQL)" },
  { name: "panel.config", what: "The settings a host saved for this plugin on its own page" },
  { name: "panel.fetch", what: "Outbound HTTP with a 10-second timeout, for webhooks and third-party APIs" },
  { name: "panel.templates", what: "{{name}} rendering and mail through the panel's configured SMTP" },
  { name: "panel.events.on", what: "Subscribe to custom topics published by the panel or other plugins" },
];

const LAYOUT = `plugins/
  my-plugin/
    plugin.json    ← manifest (id, name, permissions…)
    catalog.json   ← what the store shows (category, tagline, settings)
    index.mjs      ← entry: DEFAULT-EXPORTS the definition object`;

const CATALOG = `{
  "tagline": "One line for the store card.",
  "category": "Announce",
  "icon": "📣",
  "perStation": true,
  "hooks": ["track"],
  "what": "What it does, when it fires, and what it needs.",
  "endpoints": [
    { "method": "GET", "path": "status", "what": "What it is doing now." },
    { "method": "GET", "path": "test", "what": "Do the real thing once." }
  ],
  "fields": [
    { "key": "webhookUrl", "label": "Webhook URL", "type": "url", "required": true },
    { "key": "minSeconds", "label": "Minimum seconds between posts", "type": "number", "default": 30 }
  ]
}`;

const MANIFEST = `{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "description": "What it does.",
  "author": "you",
  "panelApi": "1",
  "permissions": ["log", "state", "fetch", "templates", "events"],
  "entry": "index.mjs"
}`;

const ENTRY = `// plugins/my-plugin/index.mjs — self-contained ES module, no imports needed.
// Every hook receives "panel", so the api is always in the payload, and the
// settings a host saved arrive through panel.config (permission: "config").
export default {
  events: {
    track: async ({ stationName, artist, title, panel }) => {
      const url = panel.config.get("webhookUrl", ""); // what the host saved
      if (!url) return;                               // nothing configured yet
      await panel.fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: \`🎵 \${artist} — \${title}\` }),
      });
      const seen = (await panel.state.get("tracks_seen")) ?? 0;
      await panel.state.set("tracks_seen", seen + 1);
    },
  },

  // The console's two buttons: /status says how it is doing, /test does the real
  // thing once — admin-only, because a test posts to a real channel.
  request: async (req) => {
    if (req.path !== "status" && req.path !== "test") {
      return { status: 404, body: { error: "Unknown path. Try GET /status or GET /test." } };
    }
    if (req.path === "test" && req.userRole !== "admin") {
      return { status: 403, body: { error: "Admin access required." } };
    }
    return { status: 200, body: { ok: true, plugin: req.panel.id, message: "…" } };
  },
};`;

function Code({ children, label }: { children: string; label: string }) {
  return (
    <div aria-label={label} className="overflow-x-auto rounded-xl border border-edge bg-raised/80 p-4">
      <pre className="text-xs leading-relaxed text-foreground">{children}</pre>
    </div>
  );
}

export default async function PluginsPage() {
  const user = await getCurrentUser();
  const landingBgCss = backgroundCss((await getLanding()).background);
  const isAdmin = user?.role === "admin";
  // The install guide is only for a server that still has no admin, the same
  // rule the landing, features and install pages follow.
  let installAvailable = false;
  try {
    installAvailable = await setupAvailable();
  } catch {
    installAvailable = false;
  }

  // What this panel actually ships, read from the folders rather than promised
  // here: the store in Admin → Plugins draws the same list, so the page cannot
  // advertise a plugin the panel does not have.
  const shipped = scanManifests()
    .filter((found) => found.manifest)
    .map((found) => ({ id: found.manifest!.id, name: found.manifest!.name, catalog: found.catalog }))
    .sort((a, b) => a.name.localeCompare(b.name));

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
            <Link href="/features" className="hidden text-sm text-muted hover:text-foreground sm:block">
              Features
            </Link>
            {installAvailable ? (
              <Link href="/install" className="hidden text-sm text-muted hover:text-foreground sm:block">
                Install guide
              </Link>
            ) : null}
            {isAdmin ? (
              <span className="hidden sm:inline-flex">
                <Link href="/admin/plugins" className="btn btn-primary !py-1.5 !text-sm">
                  Open plugin console
                </Link>
              </span>
            ) : null}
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
                isAdmin ? (
                  <Link href="/admin/plugins" className="btn btn-primary !py-2 !text-sm">
                    Open plugin console
                  </Link>
                ) : (
                  <Link href="/features" className="btn btn-primary !py-2 !text-sm">
                    Feature tour
                  </Link>
                )
              }
            />
          </nav>
        </div>
      </header>

      <main className="ember-glow mx-auto max-w-6xl px-5 pb-20 pt-14">
        {/* Hero */}
        <div className="max-w-3xl">
          <span className="badge badge-ember mb-5">Extend it</span>
          <h1 className="text-4xl font-extrabold leading-[1.05] tracking-tight sm:text-5xl">
            Build the feature{" "}
            <span className="bg-gradient-to-r from-ember-soft via-ember to-flame bg-clip-text text-transparent">
              you want next.
            </span>
          </h1>
          <p className="mt-5 text-lg leading-relaxed text-muted">
            The panel loads small plugins from your own server, and hands you a store to run
            them: install one in a press, fill in the settings it asks for, test it against
            the real webhook or inbox, and scope it to the stations you choose. React to what
            happens on air, add your own HTTP endpoints, log, keep state, send mail, call any
            API. Nothing here is required: with nothing installed the panel runs exactly as
            before.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link href="#store" className="btn btn-primary !px-6 !py-3 !text-base">
              See what ships with it →
            </Link>
            <Link href="#hooks" className="btn btn-ghost !px-6 !py-3 !text-base">
              See the hooks
            </Link>
          </div>
        </div>

        {/* The store */}
        <section id="store" className="mt-14 scroll-mt-24">
          <h2 className="text-2xl font-bold sm:text-3xl">The store, not a folder</h2>
          <p className="mt-2 max-w-2xl text-muted">
            Admin → Plugins is a page: install, settings, a station scope, Test, Pause,
            Uninstall. The plugins below come with the panel and are switched off until a host
            installs one — a folder on disk should not be able to start posting to a webhook by
            itself.
          </p>
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {shipped.map((plugin) => (
              <div key={plugin.id} className="card p-5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <span aria-hidden className="text-xl">
                      {plugin.catalog.icon}
                    </span>
                    <h3 className="truncate font-bold">{plugin.name}</h3>
                  </div>
                  <span className="badge badge-ember !px-1.5 !py-0 !text-[10px]">
                    {plugin.catalog.category}
                  </span>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-muted">
                  {plugin.catalog.tagline}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* Hooks */}
        <section id="hooks" className="mt-14 scroll-mt-24">
          <h2 className="text-2xl font-bold sm:text-3xl">Hooks into the whole panel</h2>
          <p className="mt-2 max-w-2xl text-muted">
            One entry file declares which events it cares about. Dispatch never throws: a
            broken hook is logged and the panel keeps broadcasting.
          </p>
          <div className="mt-6 card divide-y divide-edge p-0">
            {HOOKS.map((h) => (
              <div key={h.hook} className="flex flex-col gap-1 p-4 sm:flex-row sm:items-center sm:gap-6">
                <code className="code w-56 shrink-0 text-ember">{h.hook}</code>
                <span className="text-sm text-muted">{h.when}</span>
              </div>
            ))}
          </div>
        </section>

        {/* Panel api */}
        <section className="mt-14">
          <h2 className="text-2xl font-bold sm:text-3xl">The panel api, permission-gated</h2>
          <p className="mt-2 max-w-2xl text-muted">
            Each hook receives a <code className="code">panel</code> object. A plugin may only
            call the capabilities its manifest declares — the api is the documented surface,
            so panel upgrades stay compatible with your plugins.
          </p>
          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            {API.map((a) => (
              <div key={a.name} className="card p-5">
                <code className="code text-ember">{a.name}</code>
                <p className="mt-2 text-sm leading-relaxed text-muted">{a.what}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Build */}
        <section id="build" className="mt-14 scroll-mt-24">
          <h2 className="text-2xl font-bold sm:text-3xl">A plugin in three files</h2>
          <p className="mt-2 max-w-2xl text-muted">
            Drop a folder into <code className="code">plugins/</code>, press Rescan in Admin →
            Plugins, and the hooks go live. Enable/disable per plugin from the console round-trips
            through the database — no restart for the toggle itself.
          </p>
          <div className="mt-6 space-y-4">
            <Code label="Plugin folder layout">{LAYOUT}</Code>
            <div className="grid gap-4 lg:grid-cols-2">
              <Code label="plugin.json manifest example">{MANIFEST}</Code>
              <Code label="catalog.json — the store's view">{CATALOG}</Code>
            </div>
            <Code label="index.mjs entry example">{ENTRY}</Code>
          </div>
        </section>

        {/* Anatomy */}
        <section className="mt-14">
          <h2 className="text-2xl font-bold sm:text-3xl">What every plugin answers</h2>
          <p className="mt-2 max-w-2xl text-muted">
            Two endpoints turn a folder into something a host can run: <code className="code">/status</code>{" "}
            says what the plugin is doing right now, and <code className="code">/test</code> does its real
            work once — which is what the Test button in the console calls, so a green result means the
            plugin&apos;s own path works rather than that the panel thinks it would.
          </p>
          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            <div className="card p-6">
              <code className="code text-ember">GET /api/plugins/&lt;id&gt;/status</code>
              <p className="mt-2 text-sm leading-relaxed text-muted">
                A sentence a host can read, plus whatever counters make the plugin legible —
                with anything secret-ish masked, because a webhook URL in a screenshot is a
                way to post as this station.
              </p>
            </div>
            <div className="card p-6">
              <code className="code text-ember">GET /api/plugins/&lt;id&gt;/test</code>
              <p className="mt-2 text-sm leading-relaxed text-muted">
                Posts the webhook, sends the mail, draws the document — once, admin-only, and
                without marking anything as already done, so pressing it twice is safe.
              </p>
            </div>
          </div>
        </section>

        {/* Safety */}
        <section className="mt-14 rounded-2xl border border-edge bg-raised/70 p-6 backdrop-blur-sm">
          <h2 className="text-sm font-bold uppercase tracking-wider text-muted">Safety & control</h2>
          <ul className="mt-4 grid gap-3 text-sm leading-relaxed text-muted sm:grid-cols-2">
            <li>
              <strong className="text-foreground">Loaded, not executed blind:</strong> the
              manifest&apos;s id must match its folder, and a module that never registers is
              reported with its error in Admin → Plugins — never half-applied.
            </li>
            <li>
              <strong className="text-foreground">In-process, by design:</strong> plugins run
              with the panel&apos;s privileges, so install one only from an author you trust —
              the same standard as a panel patch.
            </li>
            <li>
              <strong className="text-foreground">One press away:</strong> pause a plugin and it
              stops receiving events while keeping its settings, or uninstall it and the data it
              stored here goes with it. Either way the code stays on disk.
            </li>
            <li>
              <strong className="text-foreground">Bounded by default:</strong> request bodies
              through the proxy cap at 200 KB, outbound calls get a 10-second timeout, logs are
              trimmed to 200 lines per plugin.
            </li>
          </ul>
        </section>

        {/* CTA */}
        <section className="card mt-14 p-8 text-center">
          <h2 className="text-2xl font-bold">Ship your first plugin today</h2>
          <p className="mx-auto mt-2 max-w-xl text-sm text-muted">
            Copy <code className="code">plugins/track-logger</code> (the smallest complete plugin)
            or <code className="code">webhook-echo</code> (one that owns its own endpoint), rename
            the id and the folder, and it will be on the shelf beside the rest. The full developer
            docs live beside them in <code className="code">plugins/README.md</code>.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <PluginCta isAdmin={isAdmin} signedIn={!!user} />
          </div>
        </section>
      </main>

      <footer className="border-t border-edge bg-raised/70 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-3 px-5 py-6 sm:flex-row sm:flex-wrap">
          <Logo size={20} />
          <p className="text-sm text-muted">
            © {new Date().getFullYear()} LetsStreamIt · Self-hosted internet radio, start to
            finish. ·{" "}
            <Link
              href="/features"
              className="underline decoration-edge-strong underline-offset-4 hover:text-foreground"
            >
              Feature tour
            </Link>
          </p>
          <FooterCredit />
        </div>
      </footer>
    </div>
  );
}

function PluginCta({ isAdmin, signedIn }: { isAdmin: boolean; signedIn: boolean }): ReactNode {
  if (isAdmin) {
    return (
      <Link href="/admin/plugins" className="btn btn-primary !px-6 !py-3 !text-base">
        Open the plugin console →
      </Link>
    );
  }
  if (signedIn) {
    return (
      <Link href="/dashboard" className="btn btn-primary !px-6 !py-3 !text-base">
        Open dashboard →
      </Link>
    );
  }
  return (
    <Link href="/auth/sign-up" className="btn btn-primary !px-6 !py-3 !text-base">
      Start streaming
    </Link>
  );
}
