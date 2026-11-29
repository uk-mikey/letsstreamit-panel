/**
 * Editable landing-page content, stored as one JSON blob in the `settings`
 * table (key: landing_content) so admins can restyle the public page from
 * /admin/landing without a deploy. Defaults are DJ/radio-station themed and
 * always used as the fallback when a field is missing or blank.
 */
import { getSetting, setSetting } from "./settings";
import {
  DEFAULT_BACKGROUND,
  sanitizeBackground,
  type BackgroundConfig,
} from "./backgrounds";

export type LandingBlock = { title: string; body: string };

export type LandingContent = {
  badge: string;
  headlineTop: string;
  headlineAccent: string;
  subhead: string;
  ctaPrimary: string;
  ctaSecondary: string;
  ctaNote: string;
  showTitle: string;
  showLead: string;
  enginesTitle: string;
  enginesLead: string;
  engines: { name: string; desc: string }[];
  featuresTitle: string;
  featuresLead: string;
  features: LandingBlock[];
  ctaTitle: string;
  ctaLead: string;
  ctaButton: string;
  ctaButtonSecondary: string;
  footerNote: string;
  /** Changeable background for the public landing pages (/ and /features). */
  background: BackgroundConfig;
};

export const LANDING_DEFAULTS: LandingContent = {
  badge: "For DJs, crews & independent radio",
  headlineTop: "Take your show",
  headlineAccent: "on air.",
  subhead:
    "Your booth, your crate, your sound. LetsStreamIt runs the whole station behind you — AutoDJ between live sets, playlists you build in seconds, and listener stats while you mix.",
  ctaPrimary: "Start your station →",
  ctaSecondary: "Sign in",
  ctaNote: "Dashboard for DJs · admin console for the station manager.",
  showTitle: "Tonight on your station",
  showLead:
    "A live look at the on-air desk — what's spinning, who's listening, and how the night is trending.",
  enginesTitle: "The decks, handled for you",
  enginesLead:
    "Audio engines and five live-video ingests — MediaMTX, SRS, Red5 Free, Red5 Pro and NGINX RTMP — are configured and supervised on this server. Pick one per station; Red5 Free is open source and bridged to HLS with ffmpeg, while Red5 Pro is optional and needs a licensed archive.",
  engines: [
    { name: "Icecast 2", desc: "The default engine: mount-point streaming with source passwords, live listener stats and a public status page." },
    { name: "Icecast KH", desc: "Karl Heyes' fork — extra mounts per connection and tougher burst handling, with Icecast 2's config and status pages." },
    { name: "RSAS", desc: "Rocket Streaming Audio Server — Icecast-compatible mounts, status pages and stats on a lean, modern build." },
    { name: "HLS audio", desc: "An Icecast origin packaged into Apple HLS segments by ffmpeg, played through the panel's HTTPS proxy — native in Safari, hls.js elsewhere." },
    { name: "Shoutcast DNAS (v2 & 1.9.8)", desc: "SHOUTcast v2 and the legacy 1.9.8 — their own ports and source passwords, one click per station." },
    { name: "Liquidsoap", desc: "AutoDJ with crossfades, loudness normalisation, dayparted rotation rules and no-repeat windows." },
    { name: "MediaMTX (live video)", desc: "OBS publishes over RTMP; MediaMTX writes the HLS and reports viewers, and the panel serves playback over HTTPS." },
    { name: "SRS (live video)", desc: "Simple Realtime Server — RTMP ingest checked against each station's stream key, with HLS playback through the panel." },
    { name: "Red5 Pro (live video, optional)", desc: "Licensed Java ingest on its own RTMP port with round-trip publish validation and HLS playback — bring your Red5 Pro archive." },
    { name: "NGINX RTMP (live video)", desc: "nginx with the RTMP module — the panel writes the config, checks each publish and serves the HLS nginx writes." },
    { name: "AutoDJ Scheduling", desc: "Randomized, dayparted playlists straight from your media library — no scheduling server to babysit." },
  ],
  featuresTitle: "Everything you need to stay on air",
  featuresLead:
    "From the first upload to your station's own website — listener mixes, a built-in player and automatic schedules, in one self-hosted app.",
  features: [
    {
      title: "Your station's own DJ website",
      body: "Every station gets a full artist site at /s/<slug>/site — headline, bio, genre tags, links, a booking email and up to eight custom pages. Write it in the dashboard and publish with one switch.",
    },
    {
      title: "Mixes from your listeners",
      body: "Fans upload their own sets to a downloads section you moderate — hide, restore or delete in one click, with per-listener and per-station limits you can rely on.",
    },
    {
      title: "Tune-in and a built-in player",
      body: "Your stream — or your live video — plays right on the page, and every tune-in link (HTTPS stream, direct engine port, .m3u playlist and embed snippet) is ready to copy.",
    },
    {
      title: "Schedule and episodes, automatic",
      body: "Your weekly show schedule and your newest episodes appear on the site on their own, with an .ics feed listeners can subscribe to in Google Calendar or Apple Calendar.",
    },
    {
      title: "Crate to air in minutes",
      body: "Upload MP3s, FLAC, OGG and more, drop them into a playlist, and AutoDJ spins them while you prep the next set.",
    },
    {
      title: "Listener hype & charts",
      body: "Listeners mark the track that is on air with one tap, and a public page charts what was played against what the audience actually loved — over 24 hours, 7 days and 30 days.",
    },
    {
      title: "Know what is really on air",
      body: "Sample a few seconds of your stream and let SoundHound, Shazam or AudD name the track — an untagged or mis-tagged source still shows what is playing, with artwork and streaming links, next to the engine's own title.",
    },
    {
      title: "Everything on your server",
      body: "Postgres, SMTP, the engines, your media and your listeners' files all run locally. No cloud vendors, no external APIs.",
    },
  ],
  ctaTitle: "Your booth is waiting.",
  ctaLead: "Spin up a station, upload tonight's crate, and go live before the first track ends.",
  ctaButton: "Get started free",
  ctaButtonSecondary: "I already have an account",
  footerNote: "Fully self-hosted radio for DJs & stations",
  background: DEFAULT_BACKGROUND,
};

/**
 * Shipped engine cards are content: an install that saved the landing page
 * keeps its stored list forever, so a panel updated to a release that adds an
 * ingest would still show the list saved years ago. ENGINES_REV marks a saved
 * copy as current — every save stamps it, and a blob without it (or from an
 * older revision) is brought up to the shipped list and wording. One save from
 * Admin → Landing page makes the list the admin's again, so a card removed on
 * purpose is not restored on every page load.
 */
const ENGINES_REV = 2;

/**
 * The list cap: the shipped cards plus the twelve custom cards an older
 * 12-card install could have saved. The migration has to fit both, or an
 * upgrade would silently drop the admin's own cards; the editor receives this
 * value so its Add button stops at the same place.
 */
export const MAX_ENGINES = LANDING_DEFAULTS.engines.length + 12;

/**
 * Compare engine names without their parenthetical suffix, so a saved card an
 * admin renamed to "MediaMTX" still matches the shipped "MediaMTX (live video)"
 * and is not added twice.
 */
function engineKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/\([^)]*\)/g, "")
    .replace(/[^a-z0-9]+/g, "");
}

/**
 * The engine list as this panel ships it, for content saved by an older
 * revision: shipped cards get the current wording (so an updated install shows
 * the new ingests and their features), and cards the admin added themselves
 * stay after them. The next save stamps ENGINES_REV, after which the list is
 * the admin's and is never merged again.
 */
export function withShippedEngines(
  saved: { name: string; desc: string }[]
): { name: string; desc: string }[] {
  const shipped = new Set(LANDING_DEFAULTS.engines.map((e) => engineKey(e.name)));
  const custom = saved.filter((e) => !shipped.has(engineKey(e.name)));
  return [...LANDING_DEFAULTS.engines, ...custom].slice(0, MAX_ENGINES);
}

function clean(value: unknown, fallback: string, max = 400): string {
  if (typeof value !== "string") return fallback;
  const v = value.trim();
  return v ? v.slice(0, max) : fallback;
}

function cleanList<T extends { title: string; body: string }>(
  value: unknown,
  fallback: T[],
  maxItems = 8
): T[] {
  if (!Array.isArray(value)) return fallback;
  const items = value
    .filter((v): v is Record<string, unknown> => !!v && typeof v === "object")
    .slice(0, maxItems)
    .map((v) => ({
      title: clean(v.title, "", 120),
      body: clean(v.body, "", 400),
    }))
    .filter((v) => v.title && v.body) as T[];
  return items.length > 0 ? items : fallback;
}

/** Merge untrusted input over the defaults, keeping only sane values. */
export function sanitizeLanding(input: unknown): LandingContent {
  const raw = (input ?? {}) as Record<string, unknown>;
  const d = LANDING_DEFAULTS;
  return {
    badge: clean(raw.badge, d.badge, 80),
    headlineTop: clean(raw.headlineTop, d.headlineTop, 60),
    headlineAccent: clean(raw.headlineAccent, d.headlineAccent, 60),
    subhead: clean(raw.subhead, d.subhead, 500),
    ctaPrimary: clean(raw.ctaPrimary, d.ctaPrimary, 60),
    ctaSecondary: clean(raw.ctaSecondary, d.ctaSecondary, 40),
    ctaNote: clean(raw.ctaNote, d.ctaNote, 160),
    showTitle: clean(raw.showTitle, d.showTitle, 80),
    showLead: clean(raw.showLead, d.showLead, 300),
    enginesTitle: clean(raw.enginesTitle, d.enginesTitle, 80),
    enginesLead: clean(raw.enginesLead, d.enginesLead, 300),
    engines:
      // The cap covers the shipped list plus the custom cards an older install
      // could have saved, so saving from the editor must not drop the last ones.
      // Admin → Landing page receives the same cap for its Add button.
      Array.isArray(raw.engines) && raw.engines.length > 0
        ? raw.engines
            .slice(0, MAX_ENGINES)
            .map((e) => {
              const rec = (e ?? {}) as Record<string, unknown>;
              return {
                name: clean(rec.name, "", 60),
                desc: clean(rec.desc, "", 240),
              };
            })
            .filter((e) => e.name && e.desc)
        : d.engines,
    featuresTitle: clean(raw.featuresTitle, d.featuresTitle, 80),
    featuresLead: clean(raw.featuresLead, d.featuresLead, 300),
    // 9: the shipped list is nine items, so saving from the editor must not
    // silently drop the last one (Admin → Landing page caps its add button to match).
    features: cleanList(raw.features, d.features, 9),
    ctaTitle: clean(raw.ctaTitle, d.ctaTitle, 80),
    ctaLead: clean(raw.ctaLead, d.ctaLead, 300),
    ctaButton: clean(raw.ctaButton, d.ctaButton, 50),
    ctaButtonSecondary: clean(raw.ctaButtonSecondary, d.ctaButtonSecondary, 50),
    footerNote: clean(raw.footerNote, d.footerNote, 140),
    background: sanitizeBackground(raw.background),
  };
}

export async function getLanding(): Promise<LandingContent> {
  try {
    const raw = await getSetting("landing_content");
    if (!raw) return LANDING_DEFAULTS;
    const stored = JSON.parse(raw) as { enginesRev?: unknown };
    const content = sanitizeLanding(stored);
    // Content saved before this revision (or by a panel that shipped fewer
    // ingests) is brought up to date once, without a write on render.
    if (Number(stored.enginesRev) >= ENGINES_REV) return content;
    return { ...content, engines: withShippedEngines(content.engines) };
  } catch {
    return LANDING_DEFAULTS;
  }
}

export async function saveLanding(input: unknown): Promise<LandingContent> {
  const content = sanitizeLanding(input);
  // Stamp the revision so the shipped cards are not merged back after an admin
  // deliberately removes one and saves.
  await setSetting("landing_content", JSON.stringify({ ...content, enginesRev: ENGINES_REV }));
  return content;
}
