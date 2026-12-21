import net from "node:net";
import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { getPortRange, getSetting, setSetting } from "@/lib/settings";
import { normalizePanelPortChoice } from "@/lib/panel-ports";
import { applyPanelPorts, panelPortsReport } from "@/lib/panel-listener";
import { firewallAuto, openHostFirewall, type FirewallOpenReport } from "@/lib/firewall";
import { MEDIA_ROOT, engineAvailabilities, engineReport, ensureTlsCerts } from "@/lib/streams";
import {
  DEFAULT_QUOTA_MB,
  MAX_UPLOAD_BYTES,
  clampQuotaMb,
  dirUsageBytes,
  freeDiskBytes,
  mediaQuotaBytes,
} from "@/lib/media-guard";
import { ftpAddress, ftpStatus, restartFtp } from "@/lib/ftp";
import { videoEngineReports } from "@/lib/video";
import { cloudflareConfigured, cloudflareZone } from "@/lib/cloudflare";
import { mailTransport } from "@/lib/mailer";
import { lastfmConfigured, validLastfmKey } from "@/lib/lastfm";
import {
  availableProviders,
  recognitionConfigured,
  recognitionPreference,
  recognitionProvider,
  soundhoundUrl,
  validAuddToken,
  validShazamKey,
  validSoundhoundKey,
  validSoundhoundUrl,
  type RecognitionPreference,
} from "@/lib/shazam";
import {
  acoustidConfigured,
  acoustidKey,
  chromaprintAvailable,
  musicbrainzUserAgent,
  validMusicbrainzValue,
} from "@/lib/musicbrainz";
import { lyricsBaseUrl, validLyricsUrl } from "@/lib/lyrics";
import { getAppBackground, saveAppBackground } from "@/lib/app-background";
import { getAppTheme, resetAppTheme, saveAppTheme } from "@/lib/app-theme";
import type { ThemeConfig } from "@/lib/themes";

export async function GET() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });

  const range = await getPortRange();
  const ftp = ftpStatus();
  const zone = await cloudflareZone();
  return Response.json({
    portMin: range.min,
    portMax: range.max,
    // The address the panel advertises on its engine ports (status-page and FTP
    // links). Empty means "detect it from this box's interfaces"; behind NAT the
    // operator sets it here so the public address is what clients see.
    publicIp: await getSetting("public_ip"),
    engines: engineAvailabilities(),
    // The same checks, named and with the binary each one probed — what the
    // Environment list shows. `engines` stays for callers that only want the
    // booleans by id (e.g. the health view). The video ingest is appended here
    // rather than listed in ENGINE_INFO because its binary path lives in
    // src/lib/video.ts — an operator reading this screen should still see that
    // live video needs it, next to the engines a station can be started on.
    engineReport: [...engineReport(), ...videoEngineReports()],
    // Whether mail actually goes out — the SMTP host may come from the
    // environment or from Admin → Email (src/lib/mailer.ts).
    smtpConfigured: (await mailTransport()).mode === "smtp",
    media: {
      quotaMb: Math.round((await mediaQuotaBytes()) / (1024 * 1024)),
      defaultQuotaMb: DEFAULT_QUOTA_MB,
      maxUploadMb: Math.round(MAX_UPLOAD_BYTES / (1024 * 1024)),
      // Whole-library usage and the free space the guard protects.
      usedBytes: dirUsageBytes(MEDIA_ROOT),
      freeBytes: freeDiskBytes(MEDIA_ROOT),
    },
    ftp: {
      enabled: (await getSetting("ftp_enabled")) === "1",
      port: Number(await getSetting("ftp_port")) || 2121,
      passiveMin: Number(await getSetting("ftp_passive_min")) || 21100,
      passiveMax: Number(await getSetting("ftp_passive_max")) || 21110,
      running: ftp.running,
      bind: ftp.host,
      address: await ftpAddress(),
      tlsRequired: ftp.tlsRequired,
    },
    cloudflare: {
      configured: cloudflareConfigured(),
      zone: zone.name ?? null,
      status: zone.status ?? null,
      error: zone.checked && !zone.ok ? zone.error ?? null : null,
    },
    // Which ports the panel answers on (src/lib/panel-ports.ts) — the choice the
    // setup wizard set, and the live state of each extra listener.
    panelPorts: {
      choice: normalizePanelPortChoice(await getSetting("panel_ports")),
      report: panelPortsReport(),
    },
    tls: { certAvailable: !!ensureTlsCerts() },
    lastfm: { configured: await lastfmConfigured() },
    recognition: {
      configured: await recognitionConfigured(),
      provider: await recognitionProvider(),
      preference: await recognitionPreference(),
      providers: await availableProviders(),
      // Not a secret, and the form needs to show/clear it.
      soundhoundUrl: await soundhoundUrl(),
    },
    musicbrainz: {
      // MusicBrainz and the Cover Art Archive need no account, so this reports
      // the contact string in use and whether the optional fingerprint path
      // (AcoustID + Chromaprint) can run. Never the key itself.
      userAgent: await musicbrainzUserAgent(),
      envUserAgent: (process.env.MUSICBRAINZ_USER_AGENT || "").trim() !== "",
      acoustidConfigured: await acoustidConfigured(),
      acoustidKeySet: (await acoustidKey()) !== "",
      acoustidEnvKey: (process.env.ACOUSTID_API_KEY || "").trim() !== "",
      chromaprint: chromaprintAvailable(),
    },
    lyrics: {
      url: await lyricsBaseUrl(),
      envUrl: (process.env.LRCLIB_URL || "").trim() !== "",
    },
    background: await getAppBackground(),
    theme: await getAppTheme(),
  });
}

export async function PATCH(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });

  let body: {
    portMin?: number;
    portMax?: number;
    /** `3000` | `80+3000` — see src/lib/panel-ports.ts. */
    panelPorts?: string;
    publicIp?: string;
    mediaQuotaMb?: number;
    ftpEnabled?: boolean;
    ftpPort?: number;
    ftpPassiveMin?: number;
    ftpPassiveMax?: number;
    lastfmApiKey?: string;
    shazamApiKey?: string;
    auddToken?: string;
    soundhoundApiKey?: string;
    soundhoundUrl?: string;
    recognitionProvider?: string;
    musicbrainzUserAgent?: string;
    acoustidApiKey?: string;
    lyricsUrl?: string;
    background?: unknown;
    appTheme?: unknown;
    resetAppTheme?: boolean;
  };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const min = typeof body.portMin === "number" ? Math.floor(body.portMin) : null;
  const max = typeof body.portMax === "number" ? Math.floor(body.portMax) : null;
  if (min !== null && (min < 1024 || min > 65535))
    return Response.json({ error: "Port min must be 1024-65535." }, { status: 400 });
  if (max !== null && (max < 1024 || max > 65535))
    return Response.json({ error: "Port max must be 1024-65535." }, { status: 400 });
  if (min !== null && max !== null && min > max)
    return Response.json({ error: "Port min must be <= port max." }, { status: 400 });

  // The public address used for links that must not ride DNS (the status page)
  // and for the FTP host. Only an IP literal is usable there — a hostname in
  // this key would put the domain back into those links — and an empty value is
  // the explicit "detect it" choice, not an error.
  let savedPublicIp: string | null = null;
  if (body.publicIp !== undefined) {
    if (typeof body.publicIp !== "string") {
      return Response.json({ error: "Public IP must be a string." }, { status: 400 });
    }
    const ip = body.publicIp.trim();
    if (ip !== "" && net.isIP(ip) === 0) {
      return Response.json(
        { error: "Public IP must be an IPv4 or IPv6 address, or empty to detect it automatically." },
        { status: 400 }
      );
    }
    await setSetting("public_ip", ip);
    savedPublicIp = ip;
  }

  if (min !== null) await setSetting("port_min", String(min));
  if (max !== null) await setSetting("port_max", String(max));

  // Which ports the panel answers on. Saved first, then applied, so the choice
  // survives a restart even when a port cannot be bound right now — and applied
  // here rather than at the next boot so the operator sees the outcome (and the
  // sentence explaining a port that would not open) before leaving the page.
  let panelPorts: Awaited<ReturnType<typeof applyPanelPorts>> | null = null;
  // Ports and firewall rules are two separate doors, and opening only the first
  // one is what makes "80 and 3000" look broken: the listener binds 80, the port
  // check says it is listening, and nothing outside this machine can reach it
  // because ufw was never told. The boot pass (src/instrumentation.ts) covers a
  // restart; doing it here covers the click that changed the choice, so the port
  // the operator just picked is reachable without a reboot.
  let firewall: FirewallOpenReport | null = null;
  if (typeof body.panelPorts === "string" && body.panelPorts.trim()) {
    const choice = normalizePanelPortChoice(body.panelPorts);
    await setSetting("panel_ports", choice);
    panelPorts = await applyPanelPorts(choice);
    if (firewallAuto()) {
      try {
        firewall = await openHostFirewall();
      } catch (err) {
        // The choice is saved and the listener is up either way: a firewall that
        // could not be read is reported in the response, not raised as a failed
        // save.
        console.error("[admin/settings] firewall rules failed:", (err as Error).message);
      }
    }
  }

  let savedQuotaMb: number | null = null;
  if (body.mediaQuotaMb !== undefined) {
    if (typeof body.mediaQuotaMb !== "number" || !Number.isFinite(body.mediaQuotaMb)) {
      return Response.json({ error: "Media quota must be a number of megabytes." }, { status: 400 });
    }
    savedQuotaMb = clampQuotaMb(body.mediaQuotaMb);
    await setSetting("media_quota_mb", String(savedQuotaMb));
  }

  let ftpChanged = false;
  if (typeof body.ftpEnabled === "boolean") {
    await setSetting("ftp_enabled", body.ftpEnabled ? "1" : "0");
    ftpChanged = true;
  }
  if (typeof body.ftpPort === "number") {
    if (body.ftpPort < 1024 || body.ftpPort > 65535)
      return Response.json({ error: "FTP port must be 1024-65535." }, { status: 400 });
    await setSetting("ftp_port", String(Math.floor(body.ftpPort)));
    ftpChanged = true;
  }
  if (typeof body.ftpPassiveMin === "number" && body.ftpPassiveMin >= 1024 && body.ftpPassiveMin <= 65535) {
    await setSetting("ftp_passive_min", String(Math.floor(body.ftpPassiveMin)));
    ftpChanged = true;
  }
  if (typeof body.ftpPassiveMax === "number" && body.ftpPassiveMax >= 1024 && body.ftpPassiveMax <= 65535) {
    await setSetting("ftp_passive_max", String(Math.floor(body.ftpPassiveMax)));
    ftpChanged = true;
  }
  if (ftpChanged) {
    await restartFtp();
    // Turning FTP on opens a listener, but the control port and the passive
    // range also have to pass the host firewall. The boot pass and the ports
    // save do this too; saving FTP settings alone used to skip it, so a remote
    // client could log in only when the rules were already there.
    if (firewallAuto()) {
      try {
        firewall = await openHostFirewall();
      } catch (err) {
        console.error("[admin/settings] firewall rules failed:", (err as Error).message);
      }
    }
  }

  if (typeof body.lastfmApiKey === "string") {
    const key = body.lastfmApiKey.trim();
    if (key !== "" && !validLastfmKey(key)) {
      return Response.json(
        { error: "Last.fm API key must be 1-64 printable characters without spaces." },
        { status: 400 }
      );
    }
    // Nothing to invalidate: lastfmKey() reads the stored value on every call,
    // because an invalidation here would not reach the module instance a
    // station page holds (see src/lib/lastfm.ts).
    await setSetting("lastfm_api_key", key);
  }

  // Song recognition (src/lib/shazam.ts). Both values are read on every call
  // for the same reason as the Last.fm key above, so a save here is live on the
  // very next station page request.
  if (typeof body.shazamApiKey === "string") {
    const key = body.shazamApiKey.trim();
    if (key !== "" && !validShazamKey(key)) {
      return Response.json(
        { error: "Shazam (RapidAPI) key must be 8-128 printable characters without spaces." },
        { status: 400 }
      );
    }
    await setSetting("shazam_api_key", key);
  }
  if (typeof body.auddToken === "string") {
    const token = body.auddToken.trim();
    if (token !== "" && !validAuddToken(token)) {
      return Response.json(
        { error: "AudD token must be 8-128 printable characters without spaces." },
        { status: 400 }
      );
    }
    await setSetting("audd_api_token", token);
  }
  if (typeof body.soundhoundApiKey === "string") {
    const key = body.soundhoundApiKey.trim();
    if (key !== "" && !validSoundhoundKey(key)) {
      return Response.json(
        { error: "SoundHound key must be 8-128 printable characters without spaces." },
        { status: 400 }
      );
    }
    await setSetting("soundhound_api_key", key);
  }
  if (typeof body.soundhoundUrl === "string") {
    const url = body.soundhoundUrl.trim();
    if (!validSoundhoundUrl(url)) {
      return Response.json(
        { error: "SoundHound endpoint must be an absolute http(s) URL." },
        { status: 400 }
      );
    }
    await setSetting("soundhound_api_url", url);
  }
  if (typeof body.recognitionProvider === "string") {
    const pref = body.recognitionProvider.trim().toLowerCase();
    const allowed: RecognitionPreference[] = ["auto", "soundhound", "shazam", "audd"];
    if (!allowed.includes(pref as RecognitionPreference)) {
      return Response.json(
        { error: "Recognition provider must be auto, soundhound, shazam or audd." },
        { status: 400 }
      );
    }
    await setSetting("recognition_provider", pref);
  }

  // Music metadata and lyrics (src/lib/musicbrainz.ts, src/lib/lyrics.ts).
  // Every value below is read on each call, so a save here is live on the next
  // station page request — no restart, no invalidation step.
  if (typeof body.musicbrainzUserAgent === "string") {
    const ua = body.musicbrainzUserAgent.trim();
    if (!validMusicbrainzValue(ua)) {
      return Response.json(
        { error: "MusicBrainz user agent must be 128 printable characters or fewer." },
        { status: 400 }
      );
    }
    await setSetting("musicbrainz_user_agent", ua);
  }
  if (typeof body.acoustidApiKey === "string") {
    const key = body.acoustidApiKey.trim();
    if (!validMusicbrainzValue(key, 64)) {
      return Response.json({ error: "AcoustID key must be 64 printable characters or fewer." }, { status: 400 });
    }
    await setSetting("acoustid_api_key", key);
  }
  if (typeof body.lyricsUrl === "string") {
    const url = body.lyricsUrl.trim();
    if (!validLyricsUrl(url)) {
      return Response.json({ error: "Lyrics server must be an absolute http(s) URL." }, { status: 400 });
    }
    await setSetting("lrclib_url", url);
  }

  const savedBackground =
    "background" in body ? await saveAppBackground(body.background) : null;

  // Theme engine: the install-wide default palette (Admin → Server settings, or
  // the theme studio's “Set as site default”). Invalid input degrades to the
  // shipped default rather than erroring — see normalizeThemeConfig.
  let savedTheme: ThemeConfig | null = null;
  if (body.resetAppTheme === true) savedTheme = await resetAppTheme();
  else if ("appTheme" in body) savedTheme = await saveAppTheme(body.appTheme);

  const range = await getPortRange();
  const ftp = ftpStatus();
  return Response.json({
    ok: true,
    portMin: range.min,
    portMax: range.max,
    ...(panelPorts ? { panelPorts } : {}),
    ...(firewall ? { firewall } : {}),
    ftpRunning: ftp.running,
    ftpBind: ftp.host,
    // The FTP host follows public_ip, so a save that changed it must report the
    // newly resolved address rather than leave the card showing the old one.
    ...(savedPublicIp !== null ? { publicIp: savedPublicIp, ftpAddress: await ftpAddress() } : {}),
    ...(savedQuotaMb !== null ? { mediaQuotaMb: savedQuotaMb } : {}),
    lastfm: { configured: await lastfmConfigured() },
    recognition: {
      configured: await recognitionConfigured(),
      provider: await recognitionProvider(),
      preference: await recognitionPreference(),
      providers: await availableProviders(),
      soundhoundUrl: await soundhoundUrl(),
    },
    musicbrainz: {
      userAgent: await musicbrainzUserAgent(),
      envUserAgent: (process.env.MUSICBRAINZ_USER_AGENT || "").trim() !== "",
      acoustidConfigured: await acoustidConfigured(),
      acoustidKeySet: (await acoustidKey()) !== "",
      acoustidEnvKey: (process.env.ACOUSTID_API_KEY || "").trim() !== "",
      chromaprint: chromaprintAvailable(),
    },
    lyrics: { url: await lyricsBaseUrl(), envUrl: (process.env.LRCLIB_URL || "").trim() !== "" },
    ...(savedBackground ? { background: savedBackground } : {}),
    ...(savedTheme ? { appTheme: savedTheme } : {}),
  });
}
