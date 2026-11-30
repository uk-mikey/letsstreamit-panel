import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import { getSettings, setSetting } from "./settings";
import {
  parseStoredTemplates,
  renderEmail,
  resolveTemplates,
  sampleVars,
  templateVars,
  type EmailTemplate,
  type EmailTemplateId,
  type EmailTemplates,
  type StoredTemplates,
} from "./email-templates";

/**
 * Outbound mail — the transport, and the templates it sends.
 *
 * Local SMTP only, no cloud email API: this reads the SMTP_* environment
 * variables. When SMTP_HOST is unset the message is written to the server log
 * instead of sent, so a self-hosted install that has not configured a mail
 * server still works (and the admin can *see* what it would have sent).
 *
 * The wording of the three messages the panel sends on its own behalf is
 * editable in **Admin → Server settings → Email**; the rules, the defaults and
 * the rendering live in src/lib/email-templates.ts, which the admin editor
 * imports too. What is here is the storage and the sending.
 *
 * **Stored templates are read on every send, deliberately uncached** — the same
 * reason as the Turnstile keys (src/lib/turnstile.ts): Next compiles an API
 * route and a page into separate module instances, so a cache primed in the
 * admin route would not be cleared in the one the sign-up route reads, and a
 * template saved in the panel would keep sending the old copy until the TTL
 * expired. One indexed lookup next to an SMTP round trip is not worth that.
 */

/* --------------------------------------------------------------------------- *
 * Identity
 * ------------------------------------------------------------------------ */

/** Display name of this install, used by the `{{appName}}` placeholder. */
export function appName(): string {
  return (process.env.APP_NAME || "").trim() || "LetsStreamIt";
}

/**
 * Normalise a panel address. An empty value means "not set"; anything else
 * must be an absolute http(s) URL. A trailing slash is dropped so callers can
 * append `/auth/...` without producing a double slash.
 */
export function normalizeAppUrl(value: string): string {
  const text = value.trim();
  if (!text) return "";
  if (/\s/.test(text)) {
    throw new Error("The panel address cannot contain spaces.");
  }
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error("The panel address must be an absolute URL, such as https://radio.example.com.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("The panel address must start with http:// or https://.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("The panel address cannot contain a username or password.");
  }
  if (parsed.search || parsed.hash) {
    throw new Error("The panel address cannot contain a query string or fragment.");
  }
  return text.replace(/\/+$/, "");
}

/**
 * The resolved base URL plus what the admin form needs to explain it: the saved
 * value, and whether APP_URL is overriding it.
 */
export type AppUrlInfo = {
  url: string;
  saved: string;
  fromEnv: boolean;
};

export async function appUrlInfo(): Promise<AppUrlInfo> {
  const env = (process.env.APP_URL || "").trim().replace(/\/+$/, "");
  let saved = "";
  try {
    saved = normalizeAppUrl((await getSettings(["app_url"])).app_url ?? "");
  } catch {
    // A database hiccup must not stop a mail send that could still use the
    // environment or the local fallback.
    saved = "";
  }
  if (env) return { url: env, saved, fromEnv: true };
  if (saved) return { url: saved, saved, fromEnv: false };
  const port = process.env.PORT || "3000";
  return { url: `http://localhost:${port}`, saved, fromEnv: false };
}

/** Absolute base URL, used by the `{{appUrl}}` placeholder and every link. */
export async function appUrl(): Promise<string> {
  return (await appUrlInfo()).url;
}

function defaultFrom(): string {
  return `${appName()} <no-reply@letsstreamit.local>`;
}

/* --------------------------------------------------------------------------- *
 * Transport
 * ------------------------------------------------------------------------ */

export type MailMode = "smtp" | "console";

export type MailResult = {
  /** True when the message reached the transport (or was logged). */
  ok: boolean;
  mode: MailMode;
  error?: string;
};

/** Facts about the transport for the admin panel — never a password. */
export type MailTransport = {
  mode: MailMode;
  host: string;
  port: number;
  /** Implicit TLS (port 465), else STARTTLS. */
  secure: boolean;
  from: string;
  /** An SMTP username is set (the password is never reported, not even as a flag). */
  authenticated: boolean;
  /**
   * Which fields an environment variable is overriding, as a list of field names
   * (`secret` stands for SMTP_PASS). A save that looks ignored can then explain
   * itself — the same rule as the Turnstile keys. Never a value, so no password
   * can appear here even by accident.
   */
  envOverrides: string[];
};

/** Field names as they appear in {@link MailTransport.envOverrides}. */
const ENV_FIELD = { password: "secret" } as const;

/**
 * Where the mail settings come from: the environment first, then the install
 * wizard / Admin → Email. Per field, so an operator can keep the password in the
 * environment and edit the from-address in the panel.
 */
export type MailSettings = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
};

/** Resolve the settings in force. One indexed read per send, like the templates. */
async function mailSettings(): Promise<{ settings: MailSettings; envOverrides: string[] }> {
  let stored: Record<string, string> = {};
  try {
    stored = await getSettings(["smtp_host", "smtp_port", "smtp_secure", "smtp_user", "smtp_pass", "email_from"]);
  } catch {
    // A database hiccup must not stop mail that the environment could send.
    stored = {};
  }
  const env = (key: string) => (process.env[key] || "").trim();
  const pick = (envValue: string, storedValue: string): string => envValue || storedValue.trim();

  const host = pick(env("SMTP_HOST"), stored.smtp_host ?? "");
  const portText = pick(env("SMTP_PORT"), stored.smtp_port ?? "");
  const parsedPort = Number(portText);
  const port = Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 587;
  const secureText = pick(env("SMTP_SECURE"), stored.smtp_secure ?? "").toLowerCase();
  // 465 is implicit TLS; anything that says so wins, otherwise the port decides.
  const secure = secureText === "1" || secureText === "true" || secureText === "yes" || port === 465;
  const user = pick(env("SMTP_USER"), stored.smtp_user ?? "");
  const pass = pick(env("SMTP_PASS"), stored.smtp_pass ?? "");
  const from = pick(env("EMAIL_FROM"), stored.email_from ?? "") || defaultFrom();

  const envOverrides: string[] = [];
  if (env("SMTP_HOST")) envOverrides.push("host");
  if (env("SMTP_PORT")) envOverrides.push("port");
  if (env("SMTP_SECURE")) envOverrides.push("secure");
  if (env("SMTP_USER")) envOverrides.push("user");
  if (env("SMTP_PASS")) envOverrides.push(ENV_FIELD.password);
  if (env("EMAIL_FROM")) envOverrides.push("from");

  return { settings: { host, port, secure, user, pass, from }, envOverrides };
}

/** The resolved settings, for the admin page (the password is never returned). */
export async function mailSettingsForAdmin(): Promise<MailSettings & { hasPassword: boolean }> {
  const { settings } = await mailSettings();
  return { ...settings, pass: "", hasPassword: settings.pass !== "" };
}

export async function mailTransport(): Promise<MailTransport> {
  const { settings, envOverrides } = await mailSettings();
  return {
    mode: settings.host ? "smtp" : "console",
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    from: settings.from,
    authenticated: !!settings.user,
    envOverrides,
  };
}

function transporter(settings: MailSettings): Transporter | null {
  if (!settings.host) return null;
  return nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    auth: settings.user ? { user: settings.user, pass: settings.pass } : undefined,
    // Every send happens inside a request (sign-up, password reset) or behind
    // the admin's "Send test" button, and nodemailer's defaults would rather
    // wait two minutes than give up. A typo'd host should fail quickly and say
    // so, not hang the request that triggered it.
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
}

/**
 * Send one message. Never throws and never rejects a caller: a mail failure
 * must not take down a sign-up or a password reset, and it is reported through
 * the return value so the admin "Send test" button can tell the truth about it.
 */
export async function sendMail(to: string, subject: string, text: string): Promise<MailResult> {
  const { settings } = await mailSettings();
  const tx = transporter(settings);
  if (!tx) {
    console.log(`[mail:disabled] to=${to} subject="${subject}"\n${text}`);
    return { ok: true, mode: "console" };
  }
  try {
    await tx.sendMail({ from: settings.from, to, subject, text });
    return { ok: true, mode: "smtp" };
  } catch (err) {
    const message = (err as Error).message || "send failed";
    console.error(`[mail] send failed: ${message}`);
    return { ok: false, mode: "smtp", error: message };
  }
}

/* --------------------------------------------------------------------------- *
 * Templates
 * ------------------------------------------------------------------------ */

/**
 * Only the templates an admin has actually changed — not the merged view. The
 * admin panel needs this to tell "customised" from "default", and the save path
 * needs it so saving one template does not pin the others to the shipped text.
 */
export async function storedEmailTemplates(): Promise<StoredTemplates> {
  try {
    const stored = await getSettings(["email_templates"]);
    return parseStoredTemplates(stored.email_templates);
  } catch {
    // A database hiccup must not stop mail: fall back to the shipped wording.
    return {};
  }
}

/** The templates in force: whatever is saved, over the shipped defaults. */
export async function emailTemplates(): Promise<EmailTemplates> {
  return resolveTemplates(await storedEmailTemplates());
}

/** Save one edited template, leaving the others exactly as they were. */
export async function saveEmailTemplate(id: EmailTemplateId, template: EmailTemplate): Promise<EmailTemplates> {
  const next = { ...(await storedEmailTemplates()), [id]: template };
  await setSetting("email_templates", JSON.stringify(next));
  return resolveTemplates(next);
}

/** Drop one saved template so the shipped default applies again. */
export async function resetEmailTemplate(id: EmailTemplateId): Promise<EmailTemplates> {
  const next = { ...(await storedEmailTemplates()) };
  delete next[id];
  await setSetting("email_templates", JSON.stringify(next));
  return resolveTemplates(next);
}

/**
 * Values for a preview or a test send: the real app name, base URL and
 * recipient, with the sample values for everything only a real event can
 * supply (a live verification token, a station name).
 */
export async function previewVars(
  id: EmailTemplateId,
  over: { name?: string | null; email?: string | null } = {}
): Promise<Record<string, string>> {
  return {
    ...sampleVars(id),
    appName: appName(),
    appUrl: await appUrl(),
    ...(over.name ? { name: over.name } : {}),
    ...(over.email ? { email: over.email } : {}),
  };
}

/* --------------------------------------------------------------------------- *
 * The messages the panel sends
 * ------------------------------------------------------------------------ */

/**
 * Render a saved template and send it. `vars` is only the values for this
 * event — the app name and base URL are added here, so no call site has to
 * know about `{{appName}}`.
 */
async function sendTemplated(
  id: EmailTemplateId,
  to: string,
  vars: Record<string, string | null | undefined>
): Promise<MailResult> {
  const templates = await emailTemplates();
  // templateVars (not previewVars): every placeholder this template supports,
  // blanks for the ones this event has no value for. A sample value must never
  // reach a recipient — only the preview uses those.
  const rendered = renderEmail(id, templates[id], templateVars(id, { appName: appName(), appUrl: await appUrl(), ...vars }));
  return sendMail(to, rendered.subject, rendered.body);
}

export async function sendVerificationEmail(
  to: string,
  token: string,
  name?: string | null
): Promise<MailResult> {
  const link = `${await appUrl()}/auth/verify?token=${encodeURIComponent(token)}`;
  return sendTemplated("verify_email", to, {
    name,
    email: to,
    verifyUrl: link,
    expiresLabel: "24 hours",
  });
}

export async function sendPasswordResetEmail(
  to: string,
  token: string,
  name?: string | null
): Promise<MailResult> {
  const link = `${await appUrl()}/auth/reset?token=${encodeURIComponent(token)}`;
  return sendTemplated("password_reset", to, {
    name,
    email: to,
    resetUrl: link,
    expiresLabel: "1 hour",
  });
}

export async function sendStationNotice(
  to: string,
  stationName: string,
  event: string,
  name?: string | null
): Promise<MailResult> {
  return sendTemplated("station_started", to, { name, email: to, stationName, event });
}

/**
 * Send one template to the requesting admin with sample data — the panel's
 * "send me a test" button. The recipient is always the caller, so this cannot
 * be turned into a way to mail an address of someone else's choosing.
 */
export async function sendTemplateTest(
  id: EmailTemplateId,
  to: string,
  name?: string | null
): Promise<MailResult & { rendered: EmailTemplate }> {
  const templates = await emailTemplates();
  const rendered = renderEmail(id, templates[id], await previewVars(id, { name, email: to }));
  const result = await sendMail(to, rendered.subject, rendered.body);
  return { ...result, rendered };
}
