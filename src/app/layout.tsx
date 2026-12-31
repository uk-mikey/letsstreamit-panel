import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { Geist, Geist_Mono } from "next/font/google";
import ThemeStudio from "@/components/theme-studio";
import { Analytics } from "@/components/analytics";
import { PwaSetup } from "@/components/pwa";
import { getAppBackground } from "@/lib/app-background";
import { getAppTheme } from "@/lib/app-theme";
import { backgroundCss } from "@/lib/backgrounds";
import {
  THEME_COOKIE,
  parseThemeConfig,
  themeModeAttribute,
  themeStyleObject,
  themeVariableDiff,
} from "@/lib/themes";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: {
    default: "LetsStreamIt — Radio Streaming Control Panel",
    template: "%s · LetsStreamIt",
  },
  description:
    "Self-hosted radio streaming control panel. Run Icecast, Shoutcast and Liquidsoap AutoDJ from one dark, fast dashboard — with song recognition that names the on-air track (Shazam, SoundHound or AudD).",
  // Installable shell (public/manifest.webmanifest). `appleWebApp` is what makes
  // iOS open the phone console without Safari's chrome once it is on the home
  // screen — the PWA equivalent of the native shell.
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "LetsStreamIt", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  colorScheme: "dark light",
};

// Every route renders fresh so the admin-editable background (and other
// settings) are picked up immediately, with no build-time caching.
export const dynamic = "force-dynamic";

// Runs before first paint. The theme itself is already server-rendered from the
// visitor's cookie (or the site default), so this only covers the one case the
// server cannot know about: a browser that still has the pre-cookie
// localStorage value from the old light/dark toggle.
const THEME_INIT = `(function(){try{
if(document.cookie.indexOf("${THEME_COOKIE}=") !== -1) return;
var v=null;try{v=localStorage.getItem("${THEME_COOKIE}")}catch(e){}
if(!v)return;
var d=document.documentElement;
if(v==="light"){d.setAttribute("data-theme","light");d.setAttribute("data-theme-id","ember-light");}
else if(v==="dark"){d.setAttribute("data-theme","dark");d.setAttribute("data-theme-id","ember-dark");}
}catch(e){}})();`;

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // App-wide background and theme, both changeable by admins (Admin → Server
  // settings). A visitor's own theme choice lives in the lss-theme cookie and
  // wins over the site default — it is applied here, on the server, so there is
  // no flash of the wrong palette.
  // No session lookup here on purpose: this runs on every request, including
  // public station pages and embeds. The studio resolves admin rights itself
  // (once, when it is opened) instead of paying for it on every render.
  const [appBgCss, siteTheme, jar] = await Promise.all([
    getAppBackground().then(backgroundCss),
    getAppTheme(),
    cookies(),
  ]);

  const visitorTheme = parseThemeConfig(jar.get(THEME_COOKIE)?.value) ?? siteTheme;
  const themeVars = themeStyleObject(themeVariableDiff(visitorTheme));

  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      data-theme={themeModeAttribute(visitorTheme)}
      data-theme-id={visitorTheme.id}
      style={themeVars}
      suppressHydrationWarning
    >
      <body className="min-h-full flex flex-col">
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
        {appBgCss ? (
          <div
            aria-hidden
            className="fixed inset-0 -z-10 bg-cover bg-center bg-no-repeat"
            style={{ backgroundImage: appBgCss }}
          />
        ) : null}
        {children}
        <ThemeStudio initial={visitorTheme} siteDefault={siteTheme} />
        {/* Registers the service worker (scope "/") so the panel installs as an app and keeps its offline snapshot. */}
        <PwaSetup />
        {/* Product analytics (feature 7) — renders nothing unless a PostHog key is set. */}
        <Analytics />
      </body>
    </html>
  );
}
