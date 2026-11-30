"use client";

import { useEffect, useRef, useState } from "react";
import { Alert, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";
import {
  EMAIL_TEMPLATES,
  MAX_BODY,
  MAX_SUBJECT,
  renderEmail,
  templateById,
  templateWarnings,
  type EmailTemplate,
  type EmailTemplateId,
} from "@/lib/email-templates";

type Transport = {
  mode: "smtp" | "console";
  host: string;
  port: number;
  secure: boolean;
  from: string;
  authenticated: boolean;
  /** Field names an environment variable is setting (so a save is not ignored). */
  envOverrides: string[];
};

type SavedMail = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  from: string;
  hasPassword: boolean;
};

type Status = {
  transport: Transport;
  /** What the panel has saved (never the password itself). */
  saved: SavedMail;
  appName: string;
  appUrl: string;
  /** The saved panel address, without the environment's value. */
  appUrlSaved: string;
  /** True when APP_URL is set and overrides the saved address. */
  appUrlFromEnv: boolean;
  adminEmail: string;
  templates: Record<EmailTemplateId, EmailTemplate>;
  customised: EmailTemplateId[];
  warnings: Record<string, string[]>;
  /** Preview values for this administrator (real app URL, their own name). */
  preview: Record<string, Record<string, string>>;
};

/**
 * Admin → Server settings → Email.
 *
 * The editor for the three messages the panel sends on its own behalf. Three
 * decisions shape it:
 *
 *   * **the preview is the real renderer.** It calls the same
 *     `renderEmail` the mailer calls, with the values the server handed over
 *     (this install's URL, this administrator's name), so what is on screen is
 *     what leaves the building — not a mock-up that can drift from the truth;
 *   * **warnings, not blockades.** A body that lost its `{{verifyUrl}}` is
 *     called out in a sentence that says what breaks, and still saved, because
 *     the text is the operator's;
 *   * **the test send is always to the signed-in admin**, so the button cannot
 *     be pointed at somebody else's inbox.
 */
export function EmailSettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [active, setActive] = useState<EmailTemplateId>(EMAIL_TEMPLATES[0].id);
  const [draft, setDraft] = useState<EmailTemplate>(EMAIL_TEMPLATES[0].default);
  const [field, setField] = useState<"subject" | "body">("body");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const subjectRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const [mail, setMail] = useState({
    host: "",
    port: "",
    user: "",
    password: "",
    from: "",
    panelUrl: "",
    secure: false,
    clearPassword: false,
  });

  /** Fill the transport form from whatever the server says is in force. */
  function fillMail(next: Status) {
    const s = next.saved;
    setMail({
      host: s.host,
      port: s.port ? String(s.port) : "",
      user: s.user,
      password: "",
      from: s.from,
      panelUrl: next.appUrlSaved,
      secure: s.secure,
      clearPassword: false,
    });
  }

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/admin/email", { cache: "no-store" });
        const data = await res.json();
        if (!alive) return;
        if (!res.ok) {
          setError(data.error || "Could not read the email settings.");
        } else {
          const next = data as Status;
          // Open on the first customised template when there is one — that is
          // the one an admin came back to change — otherwise the first shipped.
          const first = next.customised[0] ?? EMAIL_TEMPLATES[0].id;
          setStatus(next);
          setActive(first);
          setDraft(next.templates[first] ?? templateById(first).default);
          fillMail(next);
        }
      } catch {
        if (alive) setError("Network error.");
      }
      if (alive) setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const def = templateById(active);
  const saved = status?.templates[active] ?? def.default;
  const dirty = draft.subject !== saved.subject || draft.body !== saved.body;
  const customised = !!status?.customised.includes(active);
  const sample = status?.preview[active] ?? {};
  const rendered = renderEmail(active, draft, sample);
  const warnings = templateWarnings(active, draft);

  function selectTemplate(id: EmailTemplateId) {
    if (!status) return;
    setActive(id);
    setDraft(status.templates[id] ?? templateById(id).default);
    setError(null);
    setOk(null);
  }

  /** Drop `{{name}}` in at the caret of the field the operator was last in. */
  function insertVar(name: string) {
    const token = `{{${name}}}`;
    const el = field === "subject" ? subjectRef.current : bodyRef.current;
    if (!el) {
      setDraft((d) => (field === "subject" ? { ...d, subject: d.subject + token } : { ...d, body: d.body + token }));
      return;
    }
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;
    const next = `${el.value.slice(0, start)}${token}${el.value.slice(end)}`;
    setDraft((d) => (field === "subject" ? { ...d, subject: next } : { ...d, body: next }));
    setField(field);
    // After React has written the new value, put the caret after what we added.
    requestAnimationFrame(() => {
      el.focus();
      const caret = start + token.length;
      el.setSelectionRange(caret, caret);
    });
  }

  async function act(action: "save" | "reset" | "test") {
    setBusy(action);
    setError(null);
    setOk(null);
    try {
      const res = await fetch("/api/admin/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          action === "save" ? { action, id: active, subject: draft.subject, body: draft.body } : { action, id: active }
        ),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "That did not go through.");
        return;
      }
      setStatus(data as Status);
      const fresh = (data as Status).templates[active];
      if (fresh) setDraft(fresh);
      setOk(data.message || "Saved.");
    } catch {
      setError("Network error — the change may not have been saved.");
    }
    setBusy(null);
  }

  /**
   * Save the mail server. Deliberately a form submit rather than a button next
   * to the template editor: it saves the network settings, not the wording, and
   * a message that says what is now in force makes the change unambiguous.
   */
  async function saveTransport(e: React.FormEvent) {
    e.preventDefault();
    setBusy("save-transport");
    setError(null);
    setOk(null);
    try {
      const res = await fetch("/api/admin/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save-transport",
          host: mail.host,
          port: mail.port,
          secure: mail.secure,
          user: mail.user,
          password: mail.password,
          clearPassword: mail.clearPassword,
          from: mail.from,
          appUrl: mail.panelUrl,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "That did not go through.");
        return;
      }
      const fresh = data as Status & { message?: string };
      setStatus(fresh);
      fillMail(fresh);
      setOk(fresh.message || "Saved.");
    } catch {
      setError("Network error — the change may not have been saved.");
    }
    setBusy(null);
  }

  if (loading) {
    return (
      <div className="card p-6">
        <p className="text-sm text-muted">Reading the email settings…</p>
      </div>
    );
  }

  const consoleMode = status?.transport.mode === "console";

  return (
    <div className="space-y-6">
      {error ? <Alert>{error}</Alert> : null}
      {ok ? <Alert kind="ok">{ok}</Alert> : null}

      <div className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="✉️" />Outbound mail</h2>
            <p className="mt-1 text-sm text-muted">
              Where these messages are sent from. The wording of each one is edited below; the mail
              server itself is configured here (or in the environment, which wins).
            </p>
          </div>
          <span className={consoleMode ? "badge badge-ember" : "badge badge-ok"}>
            {consoleMode ? "logged only" : "SMTP"}
          </span>
        </div>

        <dl className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div className="flex justify-between gap-3">
            <dt className="text-muted">Server</dt>
            <dd className="truncate font-mono text-xs">
              {consoleMode ? "not configured" : `${status?.transport.host}:${status?.transport.port}`}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted">From</dt>
            <dd className="truncate font-mono text-xs">{status?.transport.from}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted">Sign-in to the mail server</dt>
            <dd>{status?.transport.authenticated ? "username set" : "no username (open relay refused usually)"}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted">Panel URL</dt>
            <dd className="truncate font-mono text-xs">{status?.appUrl}</dd>
          </div>
        </dl>

        {consoleMode ? (
          <p className="mt-4 text-sm text-muted">
            No SMTP server is configured, so every message is written to the server log instead of
            being delivered — nothing is lost, and nothing leaves the box. Fill in the mail server
            below (or set <code className="code">SMTP_HOST</code> and friends in
            this server&apos;s own environment, which wins).
          </p>
        ) : null}

        {/* The same settings the install wizard asks for, editable here. An
            environment variable wins per field, and the form says which ones it
            is overriding rather than looking like it silently failed. */}
        <form onSubmit={saveTransport} className="mt-5 grid gap-3 border-t border-edge pt-4 sm:grid-cols-2">
          <label>
            <span className="mb-1 block text-sm font-semibold">SMTP server</span>
            <input
              className="input"
              placeholder="smtp.example.com"
              value={mail.host}
              onChange={(e) => setMail((m) => ({ ...m, host: e.target.value }))}
            />
          </label>
          <label>
            <span className="mb-1 block text-sm font-semibold">Port</span>
            <input
              className="input"
              inputMode="numeric"
              placeholder="587"
              value={mail.port}
              onChange={(e) => setMail((m) => ({ ...m, port: e.target.value }))}
            />
          </label>
          <label>
            <span className="mb-1 block text-sm font-semibold">Username</span>
            <input
              className="input"
              autoComplete="off"
              placeholder="optional"
              value={mail.user}
              onChange={(e) => setMail((m) => ({ ...m, user: e.target.value }))}
            />
          </label>
          <label>
            <span className="mb-1 block text-sm font-semibold">Password</span>
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              placeholder={status?.saved.hasPassword ? "saved — leave blank to keep" : "optional"}
              value={mail.password}
              onChange={(e) => setMail((m) => ({ ...m, password: e.target.value }))}
            />
            {status?.saved.hasPassword ? (
              <label className="mt-1 flex items-center gap-2 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={mail.clearPassword}
                  onChange={(e) => setMail((m) => ({ ...m, clearPassword: e.target.checked }))}
                />
                Remove the saved password
              </label>
            ) : null}
          </label>
          <label className="sm:col-span-2">
            <span className="mb-1 block text-sm font-semibold">From address</span>
            <input
              className="input"
              placeholder="Radio <hi@example.com>"
              value={mail.from}
              onChange={(e) => setMail((m) => ({ ...m, from: e.target.value }))}
            />
          </label>
          <label className="sm:col-span-2">
            <span className="mb-1 block text-sm font-semibold">Panel address</span>
            <input
              className="input"
              inputMode="url"
              autoComplete="url"
              spellCheck={false}
              placeholder="https://radio.example.com"
              value={mail.panelUrl}
              onChange={(e) => setMail((m) => ({ ...m, panelUrl: e.target.value }))}
            />
            <span className="mt-1 block text-xs text-muted">
              Public base URL used in verification, reset and digest links.
              {status?.appUrlFromEnv
                ? " APP_URL is set on this server, so it wins over this field."
                : status?.appUrlSaved
                  ? " Leave blank to fall back to the local address."
                  : ` Leave blank to use ${status?.appUrl || "the local address"}.`}
            </span>
          </label>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input
              type="checkbox"
              checked={mail.secure}
              onChange={(e) => setMail((m) => ({ ...m, secure: e.target.checked }))}
            />
            Implicit TLS (port 465) — leave off for STARTTLS on 587
          </label>
          {status && status.transport.envOverrides.length > 0 ? (
            <p className="sm:col-span-2 text-xs text-muted">
              {status.transport.envOverrides.join(", ")} come from the environment and win over anything saved
              here.
            </p>
          ) : null}
          <div className="sm:col-span-2">
            <button className="btn btn-primary" type="submit" disabled={busy !== null}>
              {busy === "save-transport" ? "Saving…" : "Save mail settings"}
            </button>
          </div>
        </form>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
        <nav aria-label="Email templates" className="card h-fit p-2">
          {EMAIL_TEMPLATES.map((t) => {
            const on = t.id === active;
            return (
              <button
                key={t.id}
                type="button"
                aria-current={on ? "true" : undefined}
                onClick={() => selectTemplate(t.id)}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm font-semibold transition-colors ${
                  on ? "bg-panel text-foreground" : "text-muted hover:bg-panel/60 hover:text-foreground"
                }`}
              >
                <span className="truncate">{t.label}</span>
                {status?.customised.includes(t.id) ? (
                  <span className="shrink-0 rounded-full border border-edge px-1.5 text-[10px] font-semibold text-ember">
                    edited
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        <div className="space-y-6">
          <div className="card p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="📧" />{def.label}</h2>
                <p className="mt-1 max-w-2xl text-sm text-muted">{def.when}</p>
                <p className="mt-1 text-xs text-muted">
                  Goes to: {def.recipient}
                </p>
              </div>
              <span className={customised ? "badge badge-ember" : "badge badge-stopped"}>
                {customised ? "customised" : "default wording"}
              </span>
            </div>

            <div className="mt-4 space-y-3">
              <Field label="Subject" hint={`${draft.subject.length} of ${MAX_SUBJECT} characters.`}>
                <input
                  ref={subjectRef}
                  className="input"
                  value={draft.subject}
                  maxLength={MAX_SUBJECT}
                  onFocus={() => setField("subject")}
                  onChange={(e) => setDraft((d) => ({ ...d, subject: e.target.value }))}
                  spellCheck={false}
                />
              </Field>

              <Field
                label="Body"
                hint={`Plain text — line breaks are kept, and ${draft.body.length} of ${MAX_BODY} characters.`}
              >
                <textarea
                  ref={bodyRef}
                  className="input min-h-[16rem] font-mono text-sm"
                  value={draft.body}
                  maxLength={MAX_BODY}
                  onFocus={() => setField("body")}
                  onChange={(e) => setDraft((d) => ({ ...d, body: e.target.value }))}
                  spellCheck={false}
                />
              </Field>
            </div>

            <div className="mt-4">
              <p className="text-xs font-semibold text-muted">
                Placeholders — click to insert into the {field === "subject" ? "subject" : "body"} at the cursor
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {def.vars.map((v) => (
                  <button
                    key={v.name}
                    type="button"
                    title={v.note}
                    onClick={() => insertVar(v.name)}
                    className="rounded-full border border-edge bg-raised px-2.5 py-1 font-mono text-[11px] text-muted transition-colors hover:border-edge-strong hover:text-foreground"
                  >
                    {`{{${v.name}}}`}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button className="btn btn-primary" disabled={busy !== null || !dirty} onClick={() => void act("save")}>
                {busy === "save" ? "Saving…" : "Save template"}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy !== null || (!customised && !dirty)}
                onClick={() => {
                  if (confirm(`Reset “${def.label}” to the shipped wording?`)) void act("reset");
                }}
              >
                {busy === "reset" ? "Resetting…" : "Reset to default"}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy !== null || dirty}
                title={dirty ? "Save first — the test sends what is stored." : undefined}
                onClick={() => void act("test")}
              >
                {busy === "test" ? "Sending…" : `Send test to ${status?.adminEmail ?? "me"}`}
              </button>
              {dirty ? <span className="text-xs text-muted">Unsaved changes.</span> : null}
            </div>
          </div>

          {warnings.length > 0 ? (
            <div className="space-y-3">
              {warnings.map((w) => (
                <Alert key={w}>{w}</Alert>
              ))}
            </div>
          ) : null}

          <div className="card p-6">
            <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="👁️" />Preview</h2>
            <p className="mt-1 text-sm text-muted">
              Rendered with this install&apos;s URL and sample values, using the same renderer the
              mailer uses. The test send uses these values too.
            </p>
            <div className="mt-4 rounded-lg border border-edge bg-raised p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Subject</p>
              <p className="mt-1 font-semibold">{rendered.subject}</p>
              <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-muted">Body</p>
              <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-sm">
                {rendered.body}
              </pre>
            </div>
            <p className="mt-3 text-xs text-muted">
              {`{{appName}}`}, {`{{appUrl}}`}, {`{{name}}`} and {`{{email}}`} are this install&apos;s
              and this administrator&apos;s — the test send goes to you, with your name in it. Every
              other value (a verification token, a station name) is the sample shown here, because a
              test must never carry a live action link.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
