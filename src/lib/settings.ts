import { eq, inArray } from "drizzle-orm";
import { db } from "./db";
import { normalizePanelPortChoice } from "./panel-ports";
import { settings } from "./schema";

/**
 * Which ports the panel answers on (src/lib/panel-ports.ts).
 *
 * `PANEL_PORTS` — set by install.sh, and writable by hand in the unit or in the
 * app's own environment file — is the *default* only: the choice an operator
 * makes in the setup wizard (or in Admin → Server settings) is stored in the
 * database and wins, so changing a running install does not mean editing a file
 * on the server.
 */
const PANEL_PORTS_DEFAULT = normalizePanelPortChoice(process.env.PANEL_PORTS);

/** Values written by the installer, and the keys every install has a default for. */
const INSTALL_DEFAULTS: Record<string, string> = {
  database_source: "default",
  database_url: "",
  domain_name: "",
  public_ip: "",
  admin_name: "",
  admin_email: "",
  admin_password_hash: "",
  landing_content: "",
  acme_email: "",
  acme_directory: "production",
  // Which free certificate authority issues it: letsencrypt | zerossl |
  // googletrust (src/lib/acme-shared.ts). Remembered so a renewal goes back to
  // the same authority — Google's EAB key, for one, registers exactly one
  // account and is consumed doing it.
  acme_ca: "letsencrypt",
  // How a certificate is validated: http-01 | dns-cloudflare | dns-manual.
  // Remembered so a renewal uses the method the certificate was issued with.
  acme_challenge: "http-01",
  lastfm_api_key: "",
  // Song recognition for every station (src/lib/shazam.ts): any one of a
  // SoundHound key + endpoint, a RapidAPI key for the Shazam endpoint, or an
  // AudD token switches the feature on. recognition_provider pins which one is
  // used when several are configured (auto = SoundHound, then Shazam, then AudD).
  shazam_api_key: "",
  audd_api_token: "",
  soundhound_api_key: "",
  soundhound_api_url: "",
  recognition_provider: "auto",
  // Music metadata and lyrics (src/lib/musicbrainz.ts, src/lib/lyrics.ts).
  // MusicBrainz and the Cover Art Archive need no account at all; the
  // user-agent is the contact string their policy asks for, and AcoustID adds
  // free fingerprint identification when a key and Chromaprint are present.
  musicbrainz_user_agent: "",
  acoustid_api_key: "",
  lrclib_url: "",
  turnstile_site_key: "",
  turnstile_secret_key: "",
  // Billing-platform provisioning (src/lib/provisioning.ts). The key is the
  // credential WHMCS/Blesta/HostBill/Upmind/ClientExec/FOSSBilling authenticate
  // with; PROVISIONING_API_KEY in the environment wins over it. The packages key
  // holds the plan catalogue as JSON ('' = the shipped defaults).
  provisioning_key: "",
  provisioning_enabled: "1",
  provisioning_packages: "",
  // JSON: only the transactional email templates an admin has edited.
  email_templates: "",
  // Outbound mail (src/lib/mailer.ts). The SMTP_* environment variables win per
  // field, so a host that keeps its secrets in the environment is unaffected by
  // anything saved here; these exist so the same thing can be configured from
  // the install wizard and from Admin → Server settings → Email.
  smtp_host: "",
  smtp_port: "",
  smtp_secure: "",
  smtp_user: "",
  smtp_pass: "",
  email_from: "",
  // Public address used for links that leave the panel (mail, digests, sponsor
  // links). APP_URL in the environment wins; this is the editable fallback.
  app_url: "",
  app_background: "",
  app_theme: "",
  panel_ports: PANEL_PORTS_DEFAULT,
};

const DEFAULTS: Record<string, string> = {
  port_min: "8000",
  port_max: "8999",
  // Off by default: an FTP listener is a deliberate choice, not a first-run gift.
  ftp_enabled: "0",
  ftp_port: "2121",
  ftp_passive_min: "21100",
  ftp_passive_max: "21110",
  // Per-station media library budget in MB (uploads are checked against it).
  media_quota_mb: "5120",
  database_source: "default",
  database_url: "",
  domain_name: "",
  public_ip: "",
  admin_name: "",
  admin_email: "",
  admin_password_hash: "",
  landing_content: "",
  acme_email: "",
  acme_directory: "production",
  acme_ca: "letsencrypt",
  acme_challenge: "http-01",
  lastfm_api_key: "",
  shazam_api_key: "",
  audd_api_token: "",
  soundhound_api_key: "",
  soundhound_api_url: "",
  recognition_provider: "auto",
  musicbrainz_user_agent: "",
  acoustid_api_key: "",
  lrclib_url: "",
  turnstile_site_key: "",
  turnstile_secret_key: "",
  provisioning_key: "",
  provisioning_enabled: "1",
  provisioning_packages: "",
  email_templates: "",
  smtp_host: "",
  smtp_port: "",
  smtp_secure: "",
  smtp_user: "",
  smtp_pass: "",
  email_from: "",
  // Public address used for links that leave the panel (mail, digests, sponsor
  // links). APP_URL in the environment wins; this is the editable fallback.
  app_url: "",
  app_background: "",
  app_theme: "",
  panel_ports: PANEL_PORTS_DEFAULT,
  // The licence server (src/lib/license-server.ts) — empty URL means the built-in
  // license-s1 default; the token is stored write-only.
  license_api_url: "",
  license_api_token: "",
  license_product_id: "1",
  // Licence keys (src/lib/license.ts). `auto` — the shipped default — arms the
  // gate the moment the first key is issued from Admin → Licence: an install
  // that has never issued one behaves exactly as it did before, and an install
  // running a licensing operation needs no second switch. `on` insists every
  // non-admin account activates a key even with none issued; `off` turns the
  // gate off. LICENSE_ENFORCE in the environment wins over all three.
  license_enforce: "auto",
  // The panel's own licence (src/lib/panel-license.ts): the key entered on
  // /license, the last status the licence server returned, and the random id
  // that names this install to the licence server. The key is a credential and
  // is never sent to the browser in full.
  panel_license_key: "",
  panel_license_info: "",
  panel_license_instance: "",
  // The AI section (src/lib/ai-assistant.ts). `ai_enabled` is the panel switch;
  // `ai_providers` is the CSV of providers an administrator allows; `ai_secret`
  // is the random value customer keys are encrypted with when AI_KEY_SECRET is
  // not set in the server's environment.
  ai_enabled: "1",
  ai_providers: "anthropic,openai,gemini,xai",
  ai_secret: "",
};

export async function getSetting(key: string): Promise<string> {
  await db()
    .insert(settings)
    .values({ key, value: DEFAULTS[key] ?? "" })
    .onConflictDoNothing();
  const rows = await db().select().from(settings).where(eq(settings.key, key)).limit(1);
  return rows[0]?.value ?? INSTALL_DEFAULTS[key] ?? DEFAULTS[key] ?? "";
}

/**
 * Hostname for direct stream links (Listen URL): the configured domain name or
 * public IP when set, otherwise the request host without its port.
 */
export async function publicHost(requestHost: string | null): Promise<string> {
  const domain = (await getSetting("domain_name")).trim();
  if (domain) return domain;
  const ip = (await getSetting("public_ip")).trim();
  if (ip) return ip;
  return (requestHost || "localhost").split(":")[0];
}

/**
 * Several settings in one query, for paths that run on every request.
 *
 * Unlike getSetting this does not insert the defaults first — a read must not
 * write — and a key with no row simply gets its default value back.
 */
export async function getSettings(keys: string[]): Promise<Record<string, string>> {
  const wanted = Array.from(new Set(keys));
  const out: Record<string, string> = {};
  if (wanted.length === 0) return out;
  const rows = await db().select().from(settings).where(inArray(settings.key, wanted));
  const found = new Map(rows.map((row) => [row.key, row.value]));
  for (const key of wanted) {
    out[key] = found.get(key) ?? INSTALL_DEFAULTS[key] ?? DEFAULTS[key] ?? "";
  }
  return out;
}

export async function setSetting(key: string, value: string): Promise<void> {
  if ((INSTALL_DEFAULTS as Record<string, string>)[key] === undefined && DEFAULTS[key] === undefined) {
    throw new Error(`Unknown settings key: ${key}`);
  }
  await db()
    .insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } });
}

export async function getPortRange(): Promise<{ min: number; max: number }> {
  const min = Number(await getSetting("port_min")) || 8000;
  const max = Number(await getSetting("port_max")) || 8999;
  return { min, max };
}

export async function getInstallConfig(): Promise<{
  databaseSource: string;
  databaseUrl: string;
  domainName: string;
  publicIp: string;
  adminName: string;
  adminEmail: string;
  adminPasswordHash: string;
}> {
  return {
    databaseSource: await getSetting("database_source"),
    databaseUrl: await getSetting("database_url"),
    domainName: await getSetting("domain_name"),
    publicIp: await getSetting("public_ip"),
    adminName: await getSetting("admin_name"),
    adminEmail: await getSetting("admin_email"),
    adminPasswordHash: await getSetting("admin_password_hash"),
  };
}
