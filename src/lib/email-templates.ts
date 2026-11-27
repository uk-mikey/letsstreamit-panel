/**
 * Transactional email templates — the pure half: which messages can be edited,
 * what each placeholder means, and how a template renders.
 *
 * Kept apart from src/lib/mailer.ts (which owns nodemailer, the settings table
 * and the sending) for one concrete reason: the admin editor is a client
 * component, and it must render the same preview and raise the same warnings as
 * the server does. Importing the mailer there would drag nodemailer into the
 * browser bundle. So the rules live here, with no imports at all.
 *
 * What is deliberately NOT here: a rich text or HTML body. The panel sends
 * `text` only (see sendMail), so the templates are plain text — a template
 * editor that promised formatting it cannot deliver would be worse than none.
 *
 * Placeholders are `{{name}}`. A name this panel does not fill in is left in the
 * message **exactly as written** rather than blanked, so a typo is visible to
 * the operator in the preview instead of silently deleting their link.
 */

export type EmailTemplateId = "verify_email" | "password_reset" | "station_started";

export type EmailTemplate = { subject: string; body: string };

export type TemplateVar = {
  /** The placeholder name, without braces. */
  name: string;
  /** Value shown in the admin preview. */
  sample: string;
  /** What the recipient actually sees, in one line. */
  note: string;
};

export type RequiredVar = {
  name: string;
  /** The warning when a saved body no longer contains it. */
  without: string;
};

export type EmailTemplateDef = {
  id: EmailTemplateId;
  label: string;
  /** When the panel sends this one. */
  when: string;
  /** Who receives it. */
  recipient: string;
  /** Placeholders a useful body must keep. A missing one is a warning. */
  required: RequiredVar[];
  vars: TemplateVar[];
  default: EmailTemplate;
};

/** Cap on a subject line, in characters. */
export const MAX_SUBJECT = 160;
/** Cap on a body, in characters. */
export const MAX_BODY = 4000;

/*
 * The messages
 * ------------------------------------------------------------------------ */

/**
 * The three messages the panel sends on its own behalf. Their defaults are
 * **exactly** the copy that used to be hardcoded in the mailer, placeholder for
 * placeholder, so an install whose admin never opens the panel keeps sending
 * what it sent before this feature existed.
 */
export const EMAIL_TEMPLATES: EmailTemplateDef[] = [
  {
    id: "verify_email",
    label: "Email verification",
    when: "A new account is created, and whenever verification is re-sent from the account page.",
    recipient: "The address that just signed up.",
    required: [
      {
        name: "verifyUrl",
        without:
          "Without {{verifyUrl}} this email has no verification link, so nobody who receives it can verify their address.",
      },
    ],
    vars: [
      { name: "appName", sample: "LetsStreamIt", note: "The name of this install." },
      { name: "appUrl", sample: "https://radio.example.com", note: "Base URL the panel is served on." },
      { name: "name", sample: "Sam Rivera", note: "The recipient's display name (empty when unknown)." },
      { name: "email", sample: "sam@example.com", note: "The recipient's address." },
      {
        name: "verifyUrl",
        sample: "https://radio.example.com/auth/verify?token=8fJ2cQ1xR0mA7dLpZr9K",
        note: "Single-use verification link.",
      },
      { name: "expiresLabel", sample: "24 hours", note: "How long the link stays valid." },
    ],
    default: {
      subject: "Verify your {{appName}} email",
      body: [
        "Welcome to {{appName}}!",
        "",
        "Verify your email address by opening:",
        "{{verifyUrl}}",
        "",
        "This link expires in {{expiresLabel}}.",
      ].join("\n"),
    },
  },
  {
    id: "password_reset",
    label: "Password reset",
    when: "Someone uses “Forgot password” on the sign-in page.",
    recipient: "The account that requested the reset.",
    required: [
      {
        name: "resetUrl",
        without:
          "Without {{resetUrl}} this email has no reset link, so the recipient cannot choose a new password.",
      },
    ],
    vars: [
      { name: "appName", sample: "LetsStreamIt", note: "The name of this install." },
      { name: "appUrl", sample: "https://radio.example.com", note: "Base URL the panel is served on." },
      { name: "name", sample: "Sam Rivera", note: "The recipient's display name (empty when unknown)." },
      { name: "email", sample: "sam@example.com", note: "The recipient's address." },
      {
        name: "resetUrl",
        sample: "https://radio.example.com/auth/reset?token=2Vq8bWmX4tYh1Es6Pn3D",
        note: "Single-use password reset link.",
      },
      { name: "expiresLabel", sample: "1 hour", note: "How long the link stays valid." },
    ],
    default: {
      subject: "Reset your {{appName}} password",
      body: [
        "Someone requested a password reset for your {{appName}} account.",
        "",
        "Open this link to choose a new password:",
        "{{resetUrl}}",
        "",
        "This link expires in {{expiresLabel}}. If you didn't request this, ignore this email.",
      ].join("\n"),
    },
  },
  {
    id: "station_started",
    label: "Station started",
    when: "A station's stream is started from the dashboard or the admin console, and the owner is told.",
    recipient: "The account that started the stream.",
    required: [
      {
        name: "stationName",
        without: "Without {{stationName}} the message does not say which station it is about.",
      },
    ],
    vars: [
      { name: "appName", sample: "LetsStreamIt", note: "The name of this install." },
      { name: "appUrl", sample: "https://radio.example.com", note: "Base URL the panel is served on." },
      { name: "name", sample: "Sam Rivera", note: "The recipient's display name (empty when unknown)." },
      { name: "email", sample: "sam@example.com", note: "The recipient's address." },
      { name: "stationName", sample: "Midnight Frequencies", note: "Name of the station that changed state." },
      { name: "event", sample: "started streaming", note: "What happened to it." },
    ],
    default: {
      subject: 'Station "{{stationName}}": {{event}}',
      body: 'Your station "{{stationName}}" {{event}}.',
    },
  },
];

export type EmailTemplates = Record<EmailTemplateId, EmailTemplate>;

export function templateById(id: EmailTemplateId): EmailTemplateDef {
  const found = EMAIL_TEMPLATES.find((t) => t.id === id);
  if (!found) throw new Error(`Unknown email template: ${id}`);
  return found;
}

/** The stored shape: only the templates an admin has actually changed. */
export type StoredTemplates = Partial<Record<EmailTemplateId, EmailTemplate>>;

/*
 * Placeholders
 * ------------------------------------------------------------------------ */

/**
 * `{{ name }}` and `{{name}}` both work; the name must start with a letter so a
 * stray `{{1}}` is not mistaken for a placeholder we might have filled in.
 */
const PLACEHOLDER = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

/** Every placeholder a piece of text uses, in order, without duplicates. */
export function placeholders(text: string): string[] {
  const out: string[] = [];
  for (const match of String(text ?? "").matchAll(PLACEHOLDER)) {
    if (!out.includes(match[1])) out.push(match[1]);
  }
  return out;
}

/**
 * Fill in the placeholders we know and leave the rest alone.
 *
 * A single pass: a value that itself contains `{{...}}` is not re-scanned, so a
 * recipient's display name can never inject a second round of substitutions.
 */
export function renderTemplate(text: string, vars: Record<string, string>): string {
  return String(text ?? "").replace(PLACEHOLDER, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? vars[name] : whole
  );
}

export function renderEmail(
  id: EmailTemplateId,
  template: EmailTemplate,
  vars: Record<string, string>
): EmailTemplate {
  return {
    subject: renderTemplate(template.subject, vars).trim(),
    body: renderTemplate(template.body, vars),
  };
}

/** Every placeholder the template supports, blanks filled — the send path. */
export function templateVars(
  id: EmailTemplateId,
  values: Record<string, string | null | undefined>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of templateById(id).vars) out[v.name] = values[v.name] == null ? "" : String(values[v.name]);
  return out;
}

/** Every placeholder with its sample value — the admin preview, never a send. */
export function sampleVars(id: EmailTemplateId): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of templateById(id).vars) out[v.name] = v.sample;
  return out;
}

/*
 * Validation
 * ------------------------------------------------------------------------ */

export type TemplateCheck = { ok: true; template: EmailTemplate } | { ok: false; error: string };

/**
 * Validate one template as it arrives from the admin panel. Blank fields are
 * refused with a sentence rather than quietly replaced by the default: an
 * operator who cleared the subject wants to be told why, not to save something
 * other than what is on screen.
 */
export function checkTemplate(input: unknown): TemplateCheck {
  const raw = (input ?? {}) as Record<string, unknown>;
  const subject = typeof raw.subject === "string" ? raw.subject.trim() : "";
  const body = typeof raw.body === "string" ? raw.body.trim() : "";
  if (!subject) return { ok: false, error: "The subject line cannot be empty." };
  if (subject.length > MAX_SUBJECT) {
    return { ok: false, error: `The subject line is ${subject.length} characters — the limit is ${MAX_SUBJECT}.` };
  }
  if (!body) return { ok: false, error: "The message body cannot be empty." };
  if (body.length > MAX_BODY) {
    return { ok: false, error: `The message body is ${body.length} characters — the limit is ${MAX_BODY}.` };
  }
  return { ok: true, template: { subject, body } };
}

/**
 * Keep only entries this build understands and that are usable as they stand.
 * Anything else is dropped so the default takes over — a half-written row in
 * the settings table must never turn into a blank email.
 */
export function sanitizeTemplates(input: unknown): StoredTemplates {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const raw = input as Record<string, unknown>;
  const out: StoredTemplates = {};
  for (const def of EMAIL_TEMPLATES) {
    const entry = raw[def.id];
    if (!entry || typeof entry !== "object") continue;
    const checked = checkTemplate(entry);
    if (checked.ok) out[def.id] = checked.template;
  }
  return out;
}

/** Read the stored JSON. Unparseable content is "nothing saved", not an error. */
export function parseStoredTemplates(raw: string | null | undefined): StoredTemplates {
  const text = (raw ?? "").trim();
  if (!text) return {};
  try {
    return sanitizeTemplates(JSON.parse(text));
  } catch {
    return {};
  }
}

/** The templates actually in force: stored values over the shipped defaults. */
export function resolveTemplates(stored: StoredTemplates | unknown): EmailTemplates {
  const saved = sanitizeTemplates(stored);
  const out = {} as EmailTemplates;
  for (const def of EMAIL_TEMPLATES) out[def.id] = saved[def.id] ?? def.default;
  return out;
}

export function isCustomised(id: EmailTemplateId, stored: StoredTemplates): boolean {
  const saved = stored[id];
  if (!saved) return false;
  const def = templateById(id).default;
  return saved.subject !== def.subject || saved.body !== def.body;
}

/** Ids whose stored text differs from the shipped default. */
export function customisedIds(stored: StoredTemplates): EmailTemplateId[] {
  return EMAIL_TEMPLATES.filter((d) => isCustomised(d.id, stored)).map((d) => d.id);
}

/*
 * Warnings
 * ------------------------------------------------------------------------ */

/**
 * Non-blocking complaints about a template: placeholders this panel does not
 * fill in, and the ones whose absence breaks the message. Never a rejection —
 * the text is the operator's, and the preview shows exactly what will be sent.
 */
export function templateWarnings(id: EmailTemplateId, template: EmailTemplate): string[] {
  const def = templateById(id);
  const known = new Set(def.vars.map((v) => v.name));
  const out: string[] = [];

  const unknown = placeholders(template.subject)
    .concat(placeholders(template.body))
    .filter((name, i, all) => !known.has(name) && all.indexOf(name) === i);
  if (unknown.length > 0) {
    out.push(
      `${unknown.map((n) => `{{${n}}}`).join(", ")} ${unknown.length === 1 ? "is not a placeholder this panel fills in" : "are not placeholders this panel fills in"} — ${
        unknown.length === 1 ? "it" : "they"
      } will be sent as written.`
    );
  }

  for (const req of def.required) {
    if (!placeholders(template.body).includes(req.name)) out.push(req.without);
  }
  return out;
}
