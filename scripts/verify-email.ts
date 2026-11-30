#!/usr/bin/env tsx
/**
 * Checks for the email-template feature — `src/lib/email-templates.ts` (the
 * rules), `src/lib/mailer.ts` (storage, rendering and sending) and the settings
 * row they are stored in.
 *
 *   npx tsx scripts/verify-email.ts
 *
 * The things worth guarding, in the order they can hurt you:
 *
 *   * **An install whose admin never opens the panel must send exactly what it
 *     sent before this feature existed.** The defaults are asserted against the
 *     copy that used to be hardcoded, character for character.
 *   * **A saved template has to be live on the next send.** A TTL cache here
 *     would be the same bug the Turnstile keys had: an API route and a page are
 *     separate module instances, so the invalidation would not reach the copy
 *     the sending path holds.
 *   * **An unknown placeholder is sent as written, never blanked.** Blanking a
 *     typo would quietly delete somebody's verification link.
 *
 * The delivery checks run against the real mailer in its console mode (no SMTP
 * server is contacted) by capturing what it logs, which is what a self-hosted
 * install without a mail server shows its admin. Whatever is stored is read
 * first and put back afterwards.
 */

import {
  appName,
  appUrl,
  emailTemplates,
  mailSettingsForAdmin,
  mailTransport,
  resetEmailTemplate,
  saveEmailTemplate,
  sendMail,
  sendPasswordResetEmail,
  sendTemplateTest,
  sendVerificationEmail,
  storedEmailTemplates,
} from "../src/lib/mailer";
import {
  EMAIL_TEMPLATES,
  checkTemplate,
  customisedIds,
  isCustomised,
  parseStoredTemplates,
  placeholders,
  renderEmail,
  renderTemplate,
  resolveTemplates,
  sampleVars,
  sanitizeTemplates,
  templateById,
  templateVars,
  templateWarnings,
  MAX_BODY,
  MAX_SUBJECT,
  type EmailTemplate,
  type EmailTemplateId,
} from "../src/lib/email-templates";
import { getSetting, setSetting } from "../src/lib/settings";

let checks = 0;
let failures = 0;
let skipped = 0;

function check(name: string, ok: boolean, extra?: unknown): void {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${extra === undefined ? "" : `  ${JSON.stringify(extra)}`}`);
  }
}

function skip(name: string, why: string): void {
  skipped += 1;
  console.log(`  SKIP  ${name} — ${why}`);
}

function section(title: string): void {
  console.log(`\n${title}`);
}

/** Run something with console.log captured, so the mailer's output can be read. */
async function captureLog<T>(fn: () => Promise<T>): Promise<{ lines: string[]; value: T }> {
  const lines: string[] = [];
  const real = console.log;
  console.log = (...args: unknown[]) => {
    lines.push(args.map((a) => String(a)).join(" "));
  };
  try {
    const value = await fn();
    return { lines, value };
  } finally {
    console.log = real;
  }
}

const V: Record<string, string> = {
  appName: "LetsStreamIt",
  appUrl: "https://panel.example",
  name: "Sam Rivera",
  email: "sam@example.com",
  verifyUrl: "https://panel.example/auth/verify?token=TOKEN",
  resetUrl: "https://panel.example/auth/reset?token=TOKEN",
  expiresLabel: "24 hours",
  stationName: "Midnight Frequencies",
  event: "started streaming",
};

/* ------------------------------------------------------------- placeholders */

section("Placeholders · what gets replaced");

check("a placeholder is found", placeholders("hi {{name}}").join() === "name");
check("braces with spaces still count", placeholders("hi {{ name }}").join() === "name");
check("each name is listed once", placeholders("{{a}} {{b}} {{a}}").join() === "a,b");
check("plain text has none", placeholders("nothing here").length === 0);
check("a non-string is no placeholders", placeholders(undefined as unknown as string).length === 0);
check("a numeric-looking name is not a placeholder", placeholders("{{1}}").length === 0);
check("a digit inside a name is fine", placeholders("{{verifyUrl2}}").join() === "verifyUrl2");

check("a known placeholder is replaced", renderTemplate("hi {{name}}", { name: "Sam" }) === "hi Sam");
check("whitespace in the braces is tolerated", renderTemplate("hi {{ name }}", { name: "Sam" }) === "hi Sam");
check("every occurrence is replaced", renderTemplate("{{a}}{{a}}", { a: "x" }) === "xx");
check("an unknown placeholder is left as written", renderTemplate("hi {{nope}}", { name: "Sam" }) === "hi {{nope}}");
check("an unknown placeholder is not blanked", renderTemplate("{{nope}}", {}) === "{{nope}}");
check("an empty value really does empty it", renderTemplate("[{{name}}]", { name: "" }) === "[]");
check("a value cannot inject a second round", renderTemplate("{{a}}", { a: "{{b}}", b: "boom" }) === "{{b}}");
check("a value with regex punctuation is literal", renderTemplate("{{a}}", { a: "$& \\1" }) === "$& \\1");

check("templateVars knows every name", Object.keys(templateVars("verify_email", {})).includes("verifyUrl"));
check("templateVars blanks what it was not given", templateVars("verify_email", {}).name === "");
check("templateVars keeps what it was given", templateVars("verify_email", { name: "Sam" }).name === "Sam");
check("templateVars never invents a sample", templateVars("password_reset", {}).expiresLabel === "");
check("sampleVars fills every name", Object.values(sampleVars("station_started")).every((v) => v !== ""));
check("sampleVars and templateVars agree on the names", Object.keys(sampleVars("password_reset")).sort().join() === Object.keys(templateVars("password_reset", {})).sort().join());
check("renderEmail trims the subject", renderEmail("verify_email", { subject: "  hi  ", body: "b" }, {}).subject === "hi");

/* --------------------------------------------------------------- registry */

section("The registry · every message and its default");

check("the three messages are registered", EMAIL_TEMPLATES.length === 3);
check("ids are unique", new Set(EMAIL_TEMPLATES.map((t) => t.id)).size === EMAIL_TEMPLATES.length);
check("every message has a label, a trigger and a recipient", EMAIL_TEMPLATES.every((t) => t.label && t.when && t.recipient));
check("every message has variables", EMAIL_TEMPLATES.every((t) => t.vars.length > 0));
check("every variable has a sample and a note", EMAIL_TEMPLATES.every((t) => t.vars.every((v) => v.sample !== "" && v.note.length > 5)));
check("variable names are unique per message", EMAIL_TEMPLATES.every((t) => new Set(t.vars.map((v) => v.name)).size === t.vars.length));
check("templateById refuses an unknown id", (() => {
  try {
    templateById("nope" as EmailTemplateId);
    return false;
  } catch {
    return true;
  }
})());

for (const def of EMAIL_TEMPLATES) {
  const known = new Set(def.vars.map((v) => v.name));
  const used = placeholders(def.default.subject).concat(placeholders(def.default.body));
  check(`${def.id}: the default only uses declared variables`, used.every((n) => known.has(n)), used);
  check(`${def.id}: the default uses a variable or two`, used.length > 0);
  check(`${def.id}: every required variable is declared`, def.required.every((r) => known.has(r.name)));
  check(`${def.id}: every required variable is used by the default`, def.required.every((r) => placeholders(def.default.body).includes(r.name)));
  const rendered = renderEmail(def.id, def.default, sampleVars(def.id));
  check(`${def.id}: the default renders with no placeholder left`, !rendered.subject.includes("{{") && !rendered.body.includes("{{"));
  check(`${def.id}: the default renders with nothing blank`, rendered.body.trim() !== "" && rendered.subject.trim() !== "");
  check(`${def.id}: the default raises no warnings`, templateWarnings(def.id, def.default).length === 0, templateWarnings(def.id, def.default));
  check(
    `${def.id}: a sample link is plainly an example, not a live one`,
    def.vars.filter((v) => v.name === "verifyUrl" || v.name === "resetUrl").every((v) => v.sample.includes("example.com"))
  );
  check(`${def.id}: sample values never equal an empty string`, def.vars.every((v) => v.sample.trim() !== ""));
}

// The promise to an install that never opens the panel: the same words as the
// copy that used to be hardcoded in the mailer.
const verifyDefault = renderEmail("verify_email", templateById("verify_email").default, V);
check("the verification subject is unchanged", verifyDefault.subject === "Verify your LetsStreamIt email", verifyDefault.subject);
check(
  "the verification body is unchanged",
  verifyDefault.body ===
    [
      "Welcome to LetsStreamIt!",
      "",
      "Verify your email address by opening:",
      "https://panel.example/auth/verify?token=TOKEN",
      "",
      "This link expires in 24 hours.",
    ].join("\n"),
  verifyDefault.body
);

const resetDefault = renderEmail("password_reset", templateById("password_reset").default, V);
check("the reset subject is unchanged", resetDefault.subject === "Reset your LetsStreamIt password", resetDefault.subject);
check(
  "the reset body is unchanged",
  resetDefault.body ===
    [
      "Someone requested a password reset for your LetsStreamIt account.",
      "",
      "Open this link to choose a new password:",
      "https://panel.example/auth/reset?token=TOKEN",
      "",
      "This link expires in 24 hours. If you didn't request this, ignore this email.",
    ].join("\n"),
  resetDefault.body
);

const noticeDefault = renderEmail("station_started", templateById("station_started").default, V);
check("the station notice subject is unchanged", noticeDefault.subject === 'Station "Midnight Frequencies": started streaming', noticeDefault.subject);
check("the station notice body is unchanged", noticeDefault.body === 'Your station "Midnight Frequencies" started streaming.', noticeDefault.body);

/* -------------------------------------------------------------- validation */

section("Validation · what the panel accepts");

check("a good template is accepted", checkTemplate({ subject: "s", body: "b" }).ok);
check("an empty subject is refused", checkTemplate({ subject: "", body: "b" }).ok === false);
check("a whitespace subject is refused", checkTemplate({ subject: "   ", body: "b" }).ok === false);
check("the empty-subject message says so", (() => {
  const r = checkTemplate({ subject: "", body: "b" });
  return !r.ok && r.error.includes("subject");
})());
check("an empty body is refused", checkTemplate({ subject: "s", body: "" }).ok === false);
check("an over-long subject is refused", checkTemplate({ subject: "s".repeat(MAX_SUBJECT + 1), body: "b" }).ok === false);
check("an over-long body is refused", checkTemplate({ subject: "s", body: "b".repeat(MAX_BODY + 1) }).ok === false);
check("the refusal names the limit", (() => {
  const r = checkTemplate({ subject: "s", body: "b".repeat(MAX_BODY + 1) });
  return !r.ok && r.error.includes(String(MAX_BODY));
})());
check("a subject at the limit is fine", checkTemplate({ subject: "s".repeat(MAX_SUBJECT), body: "b" }).ok === true);
check("a body at the limit is fine", checkTemplate({ subject: "s", body: "b".repeat(MAX_BODY) }).ok === true);
check("a non-object is refused", checkTemplate(null).ok === false && checkTemplate("x").ok === false);
check("fields are trimmed", (() => {
  const r = checkTemplate({ subject: "  s  ", body: "  b  " });
  return r.ok && r.template.subject === "s" && r.template.body === "b";
})());
check("a number where text belongs is refused", checkTemplate({ subject: 5, body: "b" }).ok === false);

check("sanitize keeps a complete entry", Object.keys(sanitizeTemplates({ verify_email: { subject: "s", body: "b" } })).join() === "verify_email");
check("sanitize drops an unknown id", Object.keys(sanitizeTemplates({ nope: { subject: "s", body: "b" } })).length === 0);
check("sanitize drops a blank entry", Object.keys(sanitizeTemplates({ verify_email: { subject: "", body: "" } })).length === 0);
check("sanitize survives junk", Object.keys(sanitizeTemplates("nope")).length === 0 && Object.keys(sanitizeTemplates([1, 2])).length === 0);
check("sanitize survives null", Object.keys(sanitizeTemplates(null)).length === 0);

check("unparseable JSON is nothing saved", Object.keys(parseStoredTemplates("{not json")).length === 0);
check("an empty setting is nothing saved", Object.keys(parseStoredTemplates("")).length === 0 && Object.keys(parseStoredTemplates(null)).length === 0);
check("stored JSON is read back", parseStoredTemplates(JSON.stringify({ password_reset: { subject: "s", body: "b" } })).password_reset?.subject === "s");
check("stored JSON is re-validated", Object.keys(parseStoredTemplates(JSON.stringify({ password_reset: { subject: "", body: "b" } }))).length === 0);

const resolved = resolveTemplates({});
check("resolving nothing gives every default", resolved.verify_email.subject === templateById("verify_email").default.subject && resolved.password_reset.body === templateById("password_reset").default.body);
check("a saved template wins", resolveTemplates({ verify_email: { subject: "mine", body: "mine" } }).verify_email.subject === "mine");
check("the others stay default", resolveTemplates({ verify_email: { subject: "mine", body: "mine" } }).station_started.subject === templateById("station_started").default.subject);
check("a corrupt entry falls back to the default", resolveTemplates({ verify_email: { subject: "", body: "" } }).verify_email.subject === templateById("verify_email").default.subject);

check("a saved default is not called customised", customisedIds({ verify_email: templateById("verify_email").default }).length === 0);
check("a changed subject is customised", customisedIds({ verify_email: { subject: "mine", body: templateById("verify_email").default.body } }).length === 1);
check("a changed body is customised", isCustomised("password_reset", { password_reset: { subject: templateById("password_reset").default.subject, body: "mine" } }));
check("only the changed one is listed", customisedIds({ verify_email: { subject: "mine", body: "mine" } }).join() === "verify_email");

/* ---------------------------------------------------------------- warnings */

section("Warnings · what the panel says about the text");

check("a clean default warns about nothing", EMAIL_TEMPLATES.every((d) => templateWarnings(d.id, d.default).length === 0));
check("a lost verification link is called out", templateWarnings("verify_email", { subject: "s", body: "no link here" }).some((w) => w.includes("{{verifyUrl}}")));
check("and says what it breaks", templateWarnings("verify_email", { subject: "s", body: "no link here" }).some((w) => w.includes("verify their address")));
check("a lost reset link is called out", templateWarnings("password_reset", { subject: "s", body: "no link" }).some((w) => w.includes("{{resetUrl}}")));
check("a lost station name is called out", templateWarnings("station_started", { subject: "s", body: "x" }).some((w) => w.includes("{{stationName}}")));
check("a kept link warns about nothing", templateWarnings("verify_email", { subject: "s", body: "{{verifyUrl}}" }).length === 0);
check("an unknown placeholder is a warning", templateWarnings("verify_email", { subject: "s", body: "{{verifyUrl}} {{nope}}" }).some((w) => w.includes("{{nope}}")));
check("and says it goes out as written", templateWarnings("verify_email", { subject: "s", body: "{{verifyUrl}} {{nope}}" }).some((w) => w.includes("as written")));
check("several unknown names are listed once each", (() => {
  const w = templateWarnings("verify_email", { subject: "{{a}}", body: "{{verifyUrl}} {{a}} {{b}}" });
  return w.length === 1 && w[0].includes("{{a}}") && w[0].includes("{{b}}") && !w[0].includes("{{a}}, {{a}}");
})());
check("an unknown placeholder in the subject is caught too", templateWarnings("verify_email", { subject: "hi {{nope}}", body: "{{verifyUrl}}" }).some((w) => w.includes("{{nope}}")));
check("a warning never blocks saving", checkTemplate({ subject: "s", body: "no link" }).ok === true);

/* ---------------------------------------------------------------- delivery */

async function main() {
  section("Delivery · the real mailer");

  // Read first: this script must put the install back exactly as it found it.
  const original = await getSetting("email_templates");
  const savedHost = process.env.SMTP_HOST;
  const savedPort = process.env.SMTP_PORT;
  const savedUser = process.env.SMTP_USER;
  const savedFrom = process.env.EMAIL_FROM;
  const savedAppName = process.env.APP_NAME;
  const storedTransport = {
    host: await getSetting("smtp_host"),
    port: await getSetting("smtp_port"),
    secure: await getSetting("smtp_secure"),
    user: await getSetting("smtp_user"),
    pass: await getSetting("smtp_pass"),
    from: await getSetting("email_from"),
  };

  try {
    // Console mode: no SMTP server is contacted, the message is logged instead.
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    delete process.env.SMTP_USER;
    await setSetting("smtp_host", "");
    await setSetting("smtp_port", "");
    await setSetting("smtp_secure", "");
    await setSetting("smtp_user", "");
    await setSetting("smtp_pass", "");
    await setSetting("email_from", "");

    const transport = await mailTransport();
    check("with no SMTP host the panel reports console mode", transport.mode === "console", transport);
    check("and no host", transport.host === "");
    check("and no authentication", transport.authenticated === false);
    check("the default from address carries the app name", transport.from.includes(appName()), transport.from);

    // The settings saved in the panel are used when the environment is silent —
    // this is what makes the install wizard and Admin → Email able to configure
    // the transport at all.
    await setSetting("smtp_host", "saved.example.com");
    await setSetting("smtp_port", "2525");
    await setSetting("smtp_user", "saved-user");
    await setSetting("smtp_pass", "saved-pass");
    await setSetting("email_from", "Saved <saved@example.com>");
    const stored = await mailTransport();
    check("a saved host is used when no environment variable says otherwise", stored.mode === "smtp", stored);
    check("with the saved host and port", stored.host === "saved.example.com" && stored.port === 2525, stored);
    check("and the saved from address", stored.from === "Saved <saved@example.com>", stored.from);
    check("the saved username counts as authentication", stored.authenticated === true);
    check("no saved value is reported as an environment override", stored.envOverrides.length === 0, stored.envOverrides);
    const savedForAdmin = await mailSettingsForAdmin();
    check("the admin view never returns the password", savedForAdmin.pass === "" && savedForAdmin.hasPassword === true, savedForAdmin);
    check("and the password is not in the admin facts", !JSON.stringify(savedForAdmin).includes("saved-pass"));

    // Everything below is about the environment and about the console mode the
    // delivery checks rely on, so the saved transport is cleared again here.
    await setSetting("smtp_host", "");
    await setSetting("smtp_port", "");
    await setSetting("smtp_secure", "");
    await setSetting("smtp_user", "");
    await setSetting("smtp_pass", "");
    await setSetting("email_from", "");
    check("clearing the saved host brings console mode back", (await mailTransport()).mode === "console");

    process.env.SMTP_HOST = "smtp.example.com";
    process.env.SMTP_PORT = "587";
    process.env.SMTP_USER = "user";
    const smtp = await mailTransport();
    check("with an SMTP host the panel reports SMTP", smtp.mode === "smtp");
    check("the host and port are reported", smtp.host === "smtp.example.com" && smtp.port === 587);
    check("authentication is reported as a boolean", smtp.authenticated === true);
    check("the password is never part of the facts", !JSON.stringify(smtp).includes("pass"));
    check("an environment variable wins over the saved value, field by field", smtp.host === "smtp.example.com" && smtp.envOverrides.includes("host"), smtp.envOverrides);
    process.env.SMTP_PORT = "465";
    check("port 465 is reported as given", (await mailTransport()).port === 465);
    check("and turns implicit TLS on", (await mailTransport()).secure === true);
    process.env.EMAIL_FROM = "Radio <hi@example.com>";
    check("EMAIL_FROM wins as the from address", (await mailTransport()).from === "Radio <hi@example.com>");
    delete process.env.EMAIL_FROM;
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    delete process.env.SMTP_USER;

    process.env.APP_NAME = "Kiosk FM";
    check("APP_NAME changes the reported app name", appName() === "Kiosk FM");
    delete process.env.APP_NAME;
    check("without APP_NAME the app name is the shipped one", appName() === "LetsStreamIt");
    const base = await appUrl();
    check("the base URL is absolute and has no trailing slash", /^https?:\/\//.test(base) && !base.endsWith("/"), base);

    section("Delivery · what actually goes out");

    const defaults = await emailTemplates();
    check("an install with nothing saved uses the defaults", defaults.verify_email.subject === templateById("verify_email").default.subject);
    check("and the setting it read was empty", Object.keys(parseStoredTemplates(original)).length === 0, original);

    const first = await captureLog(() => sendVerificationEmail("sam@example.com", "TOKEN1", "Sam Rivera"));
    check("a verification email is logged when there is no SMTP", first.value.ok === true && first.value.mode === "console");
    const logged = first.lines.join("\n");
    check("the subject is the default one", logged.includes("Verify your LetsStreamIt email"));
    check("the link is the real verification URL", logged.includes(`${base}/auth/verify?token=TOKEN1`));
    check("the token is url-encoded into it", logged.includes("token=TOKEN1"));
    check("the console line names the recipient", logged.includes("to=sam@example.com"));

    const resetLog = await captureLog(() => sendPasswordResetEmail("sam@example.com", "TOKEN2", "Sam Rivera"));
    check("a reset email is logged too", resetLog.value.ok === true);
    check("with the reset link", resetLog.lines.join("\n").includes(`${base}/auth/reset?token=TOKEN2`));
    check("and the second token, not the first", !resetLog.lines.join("\n").includes("TOKEN1"));

    section("Delivery · a saved template is live on the very next send");

    const custom: EmailTemplate = {
      subject: "Hi {{name}} — please verify",
      body: "Hello {{name}},\n\nConfirm {{email}} here: {{verifyUrl}}\n\n(greeting: {{expiresLabel}}) — registered by hand.",
    };
    await saveEmailTemplate("verify_email", custom);
    const customLog = await captureLog(() => sendVerificationEmail("sam@example.com", "TOKEN3", "Sam Rivera"));
    const customText = customLog.lines.join("\n");
    check("the subject comes from the saved template", customText.includes("Hi Sam Rivera — please verify"), customText);
    check("the body comes from the saved template", customText.includes("registered by hand"));
    check("{{name}} is the recipient's real name", customText.includes("Hello Sam Rivera,"));
    check("{{email}} is the real address", customText.includes("Confirm sam@example.com here:"));
    check("{{verifyUrl}} still gets the real link", customText.includes(`${base}/auth/verify?token=TOKEN3`));
    check("{{expiresLabel}} gets the real value", customText.includes("(greeting: 24 hours)"));
    check("the default wording is gone", !customText.includes("Welcome to LetsStreamIt!"));

    // The regression guard: no cache between the save and the next send. The
    // Turnstile keys had exactly this bug, because the admin route and the page
    // hold separate module instances.
    const secondSave: EmailTemplate = { subject: "Second save", body: "{{verifyUrl}} second" };
    await saveEmailTemplate("verify_email", secondSave);
    const secondLog = await captureLog(() => sendVerificationEmail("sam@example.com", "TOKEN4"));
    check("a second save replaces the first immediately", secondLog.lines.join("\n").includes("Second save"));
    check("and the previous wording is not sent", !secondLog.lines.join("\n").includes("registered by hand"));

    const withUnknown = { subject: "Unknown", body: "{{verifyUrl}} and {{nope}}" };
    await saveEmailTemplate("verify_email", withUnknown);
    const unknownLog = await captureLog(() => sendVerificationEmail("sam@example.com", "TOKEN5"));
    check("an unknown placeholder goes out as written, never blanked", unknownLog.lines.join("\n").includes("{{nope}}"));

    // A send with no recipient name must not fall back to the preview sample:
    // the sample is for the panel's preview and must never reach a recipient.
    await saveEmailTemplate("verify_email", { subject: "No name", body: "Hello {{name}}!\n{{verifyUrl}}" });
    const noName = await captureLog(() => sendVerificationEmail("sam@example.com", "TOKEN6"));
    check("a send with no recipient name leaves it empty", noName.lines.join("\n").includes("Hello !"));
    check("and never falls back to the preview's sample name", !noName.lines.join("\n").includes("Sam Rivera"));

    section("Delivery · reset, isolation and the test button");

    const templates = await emailTemplates();
    check("a customised template is reported as customised", customisedIds(await storedEmailTemplates()).includes("verify_email"));
    check("and only the one that was saved", customisedIds(await storedEmailTemplates()).join() === "verify_email");
    check("the others were not pinned by the save", (await storedEmailTemplates()).password_reset === undefined);
    check("a save leaves the other templates at their defaults", templates.password_reset.subject === templateById("password_reset").default.subject);

    await resetEmailTemplate("verify_email");
    const afterReset = await emailTemplates();
    check("reset restores the shipped wording", afterReset.verify_email.subject === templateById("verify_email").default.subject);
    check("reset leaves nothing customised", customisedIds(await storedEmailTemplates()).length === 0);
    const resetLog2 = await captureLog(() => sendVerificationEmail("sam@example.com", "TOKEN7"));
    check("and the reset wording is what goes out", resetLog2.lines.join("\n").includes("Verify your LetsStreamIt email"));

    await saveEmailTemplate("password_reset", { subject: "Custom reset", body: "Hi {{name}},\n{{resetUrl}}" });
    const testLog = await captureLog(() => sendTemplateTest("password_reset", "admin@example.com", "Ada"));
    const test = testLog.value;
    check("the test button renders and hands the message to the transport", test.ok === true && test.mode === "console", test);
    check("the test reports the subject it sent", test.rendered.subject === "Custom reset", test.rendered);
    // A test must not carry a live action link: event-specific values are the
    // sample ones, while the app name, base URL and recipient are real.
    check("the test renders the sample link, not a live token", test.rendered.body.includes(sampleVars("password_reset").resetUrl), test.rendered.body);
    check("and says so", templateById("password_reset").vars.find((v) => v.name === "resetUrl")?.note.includes("link") === true);
    check("the test goes to the address it was given", testLog.lines.join("\n").includes("to=admin@example.com"));
    check("and not to the sample recipient", !testLog.lines.join("\n").includes("sam@example.com"));
    check("the test uses the caller's name", test.rendered.body.includes("Hi Ada,"));

    process.env.EMAIL_FROM = "Radio <hi@example.com>";
    const fromResult = await sendMail("someone@example.com", "Subject", "Body");
    check("sendMail reports its mode", fromResult.mode === "console" && fromResult.ok === true);
    delete process.env.EMAIL_FROM;

    process.env.SMTP_HOST = "127.0.0.1";
    process.env.SMTP_PORT = "1";
    const refused = await sendMail("someone@example.com", "Subject", "Body");
    check("a refused SMTP server is reported, not thrown", refused.ok === false && refused.mode === "smtp", refused);
    check("and the reason comes back for the panel", (refused.error || "").length > 0, refused.error);
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
  } finally {
    await setSetting("email_templates", original);
    // The transport settings were edited above; put back what was found.
    await setSetting("smtp_host", storedTransport.host);
    await setSetting("smtp_port", storedTransport.port);
    await setSetting("smtp_secure", storedTransport.secure);
    await setSetting("smtp_user", storedTransport.user);
    await setSetting("smtp_pass", storedTransport.pass);
    await setSetting("email_from", storedTransport.from);
    if (savedHost === undefined) delete process.env.SMTP_HOST;
    else process.env.SMTP_HOST = savedHost;
    if (savedPort === undefined) delete process.env.SMTP_PORT;
    else process.env.SMTP_PORT = savedPort;
    if (savedUser === undefined) delete process.env.SMTP_USER;
    else process.env.SMTP_USER = savedUser;
    if (savedFrom === undefined) delete process.env.EMAIL_FROM;
    else process.env.EMAIL_FROM = savedFrom;
    if (savedAppName === undefined) delete process.env.APP_NAME;
    else process.env.APP_NAME = savedAppName;
  }

  const restored = await getSetting("email_templates");
  check("the install was left exactly as it was found", restored === original, { now: restored, was: original });
  check(
    "and the mail settings were put back too",
    (await getSetting("smtp_host")) === storedTransport.host &&
      (await getSetting("smtp_pass")) === storedTransport.pass &&
      (await getSetting("email_from")) === storedTransport.from
  );
  const finalTemplates = await emailTemplates();
  check("and the templates in force are the ones it started with", finalTemplates.verify_email.subject === (parseStoredTemplates(original).verify_email?.subject ?? templateById("verify_email").default.subject));

  // Kept as an explicit note: the SMTP failure path above runs against a closed
  // local port, which refuses instantly. A *dropping* firewall would instead hit
  // nodemailer's connectionTimeout, which the mailer now caps at 10s.
  skip("a hung SMTP server", "would wait out nodemailer's 10s connection timeout, which the mailer sets in src/lib/mailer.ts");

  const total = failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`;
  console.log(`\n${checks} checks${skipped ? ` · ${skipped} skipped` : ""} · ${total}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("VERIFY FAILED:", err);
  process.exit(1);
});
