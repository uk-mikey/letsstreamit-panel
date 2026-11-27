"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Logo, Alert, Field, CopyButton } from "@/components/ui";
// The ports question (src/lib/panel-ports.ts) — a pure module, so the wizard
// offers exactly the choices the run-time listener can honour. The report type
// is imported type-only: the listener itself is server-side.
import {
  DEFAULT_INTERNAL_PORT,
  DEFAULT_PANEL_PORT_CHOICE,
  PANEL_PORT_OPTIONS,
  type PanelPortChoice,
  needsPrivilegedPort,
  normalizePanelPortChoice,
  portsLabel,
} from "@/lib/panel-ports";
import type { PanelPortsReport } from "@/lib/panel-listener";
import { SetupPortCheck } from "@/components/setup-port-check";

type Phase = "checking" | "error" | "locked" | "ready" | "running" | "done";

type SetupResult = { email: string; name: string; password?: string };

type StateCheck =
  | { ok: false; error: string }
  | {
      ok: true;
      available: boolean;
      checker: { hasAdmin: boolean; users: number; admins: number };
      panelPorts: PanelPortChoice;
      /** Whether this process can bind a port below 1024 (root or CAP_NET_BIND_SERVICE). */
      privileged: boolean;
    };

export default function SetupPage() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("checking");
  const [checkError, setCheckError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [customize, setCustomize] = useState(false);
  // Optional overrides — blank means "use the automatic defaults".
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [domainName, setDomainName] = useState("");
  // Outbound mail — optional here, and editable later in Admin → Server settings
  // → Email. Blank means "log messages instead of sending them".
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("");
  const [smtpUser, setSmtpUser] = useState("");
  const [smtpPass, setSmtpPass] = useState("");
  const [emailFrom, setEmailFrom] = useState("");
  const [result, setResult] = useState<SetupResult | null>(null);
  // Which ports the panel should answer on, and what the server made of it.
  // Some providers block port 3000, where the installer puts the panel, so this
  // is the one host setting the wizard asks about.
  const [panelPorts, setPanelPorts] = useState<PanelPortChoice>(DEFAULT_PANEL_PORT_CHOICE);
  // Default true: say nothing about the privilege until the server has said it
  // cannot bind a low port. A warning shown by default is a warning nobody reads.
  const [canBindPrivileged, setCanBindPrivileged] = useState(true);
  const [portOutcome, setPortOutcome] = useState<PanelPortsReport | null>(null);
  // Admin-account checker readout from GET /api/setup.
  const [checker, setChecker] = useState<{ hasAdmin: boolean; users: number; admins: number } | null>(null);

  // A failed check is an error, not proof that users exist: only a successful
  // response with `available: false` may lock setup.
  // Fetch-only (no setState) so an effect may call it; results are applied in
  // a .then callback. A failed check is an error, not proof that users exist:
  // only a successful response with `available: false` may lock setup.
  const fetchState = useCallback(async (): Promise<StateCheck> => {
    try {
      const res = await fetch("/api/setup", { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as {
        available?: boolean;
        hasAdmin?: boolean;
        admins?: number;
        users?: number;
        panelPorts?: string;
        privileged?: boolean;
        error?: string;
      };
      if (!res.ok) {
        return { ok: false, error: data.error || `The server replied with HTTP ${res.status}.` };
      }
      return {
        ok: true,
        available: !!data.available,
        checker: {
          hasAdmin: !!data.hasAdmin,
          users: typeof data.users === "number" ? data.users : 0,
          admins: typeof data.admins === "number" ? data.admins : 0,
        },
        panelPorts: normalizePanelPortChoice(data.panelPorts),
        privileged: data.privileged !== false,
      };
    } catch {
      return { ok: false, error: "Could not reach the server." };
    }
  }, []);

  const applyState = useCallback((r: StateCheck) => {
    if (!r.ok) {
      setCheckError(r.error);
      setPhase("error");
      return;
    }
    setChecker(r.checker);
    setPanelPorts(r.panelPorts);
    setCanBindPrivileged(r.privileged);
    setPhase(r.available ? "ready" : "locked");
  }, []);

  useEffect(() => {
    let alive = true;
    void fetchState().then((r) => {
      if (alive) applyState(r);
    });
    return () => {
      alive = false;
    };
  }, [fetchState, applyState]);

  async function run(e: React.FormEvent) {
    e.preventDefault();
    setPhase("running");
    setError(null);
    try {
      const payload: Record<string, string> = {};
      // Always sent, so the panel answers on the ports the operator chose the
      // moment setup finishes rather than after a restart.
      payload.panelPorts = panelPorts;
      if (name.trim()) payload.name = name.trim();
      if (email.trim()) payload.email = email.trim().toLowerCase();
      if (password) payload.password = password;
      if (domainName.trim()) payload.domainName = domainName.trim();
      if (smtpHost.trim()) {
        payload.smtpHost = smtpHost.trim();
        if (smtpPort.trim()) payload.smtpPort = smtpPort.trim();
        if (smtpUser.trim()) payload.smtpUser = smtpUser.trim();
        if (smtpPass) payload.smtpPass = smtpPass;
        if (emailFrom.trim()) payload.emailFrom = emailFrom.trim();
      }
      const res = await fetch("/api/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        email?: string;
        name?: string;
        password?: string;
        panelPorts?: PanelPortsReport | null;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setError(data.error || "Setup failed.");
        setPhase("ready");
        return;
      }
      setResult({ email: data.email || "", name: data.name || "", password: data.password });
      setPortOutcome(data.panelPorts ?? null);
      setPhase("done");
    } catch {
      setError("Network error — try again.");
      setPhase("ready");
    }
  }

  const shell = (children: React.ReactNode) => (
    <div className="ember-glow flex min-h-screen flex-col">
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between px-5 py-4">
        <Link href="/">
          <Logo />
        </Link>
        <div className="flex items-center gap-3">
          <Link
            href="/install"
            className="hidden text-sm text-muted hover:text-foreground sm:inline"
          >
            Installation guide
          </Link>
          <span className="hidden sm:inline-flex">
            <span className="badge badge-ember">First-run install</span>
          </span>
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-5 pb-16">
        {children}
      </main>
    </div>
  );

  if (phase === "error") {
    return shell(
      <div className="card p-8 text-center">
        <h1 className="text-2xl font-bold">Can&apos;t reach the server</h1>
        <p className="mt-2 text-sm text-muted">
          Setup could not check whether this server is already set up.
        </p>
        <div className="mt-4 text-left">
          <Alert>{checkError}</Alert>
        </div>
        <button
          className="btn btn-primary mt-6 !px-6 !py-3"
          onClick={() => {
            setCheckError(null);
            setChecker(null);
            setPhase("checking");
            void fetchState().then(applyState);
          }}
        >
          Try again
        </button>
      </div>
    );
  }

  if (phase === "checking") {
    return shell(<div className="card p-7 text-sm text-muted">Checking server state…</div>);
  }

  if (phase === "locked") {
    return shell(
      <div className="card p-8 text-center">
        <h1 className="text-2xl font-bold">Setup already complete</h1>
        <p className="mt-2 text-sm text-muted">
          Admin account check: this server has an active admin
          {checker
            ? ` (${checker.admins} admin, ${checker.users} account${checker.users === 1 ? "" : "s"})`
            : ""}{" "}
          — first-run setup is locked. Sign in with your email or username to continue.
        </p>
        <Link href="/auth/sign-in" className="btn btn-primary mt-6 !px-6 !py-3">
          Go to sign in
        </Link>
      </div>
    );
  }

  if (phase === "done" && result) {
    const generated = !!result.password;
    return shell(
      <div className="card p-8 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-ok/15">
          <span className="text-2xl text-ok">✓</span>
        </div>
        <h1 className="mt-5 text-2xl font-bold">Setup complete</h1>
        <p className="mt-2 text-sm text-muted">
          Database migrated, admin account created and you are signed in.
        </p>

        <div className="mx-auto mt-6 max-w-md space-y-2 rounded-lg border border-edge bg-raised p-4 text-left text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted">Username</span>
            <span className="flex items-center gap-2 font-medium">
              {result.name}
              <CopyButton value={result.name} />
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted">Email</span>
            <span className="flex items-center gap-2 font-medium">
              {result.email}
              <CopyButton value={result.email} />
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted">Password</span>
            <span className="flex items-center gap-2 font-mono font-medium">
              {generated ? result.password : "••••••••••"}
              {generated ? <CopyButton value={result.password!} /> : null}
            </span>
          </div>
        </div>

        {generated ? (
          <div className="mt-4 text-left">
            <Alert kind="ok">
              Save this password now — it is shown only once. You can sign in with the
              username or the email.
            </Alert>
          </div>
        ) : null}

        {/* Where the panel answers — worth saying here as well as in the
            wizard, because "I cannot reach it on port 3000" is usually
            discovered on this screen, not before it. */}
        <div className="mt-4 rounded-lg border border-edge bg-raised p-4 text-left text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted">Panel ports</span>
            <span className="font-medium">
              {portsLabel(portOutcome ? portOutcome.answering : [DEFAULT_INTERNAL_PORT])}
            </span>
          </div>
          {portOutcome && portOutcome.ok && portOutcome.extra.length > 0 ? (
            <p className="mt-2 text-xs leading-relaxed text-muted">
              {portOutcome.extra.some((one) => one.port === 443)
                ? "Ports "
                : "Port "}
              {portOutcome.extra
                .filter((one) => one.state === "listening")
                .map((one) => one.port)
                .join(" and ")}{" "}
              {portOutcome.extra.length > 1 ? "are" : "is"} served by the panel itself now —{" "}
              {portOutcome.extra.some((one) => one.port === 443)
                ? "http:// and https://your-domain/ both reach this panel, "
                : "http://your-server/ reaches this panel, "}
              and the address you are on keeps working.
            </p>
          ) : null}
          {portOutcome?.tls?.serving ? (
            <p className="mt-2 text-xs leading-relaxed text-muted">{portOutcome.tls.sentence}</p>
          ) : null}
          {portOutcome && !portOutcome.ok ? (
            <div className="mt-2 space-y-1.5 text-xs leading-relaxed text-muted">
              {portOutcome.extra
                .filter((one) => one.state !== "listening")
                .map((one) => (
                  <p key={one.port}>{one.detail}</p>
                ))}
              <p>Everything else works: this panel is answering on the address you are on.</p>
            </div>
          ) : null}
        </div>

        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <button
            className="btn btn-primary !px-6 !py-3"
            onClick={() => {
              router.push("/admin");
              router.refresh();
            }}
          >
            Open admin console
          </button>
          <Link href="/dashboard" className="btn btn-ghost">
            Go to dashboard
          </Link>
        </div>
      </div>
    );
  }

  // ready | running
  return shell(
    <div className="card p-7 sm:p-9">
      <div className="text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-ember/15">
          <span className="text-2xl text-ember">⚡</span>
        </div>
        <h1 className="mt-5 text-2xl font-bold">Auto setup</h1>
        <p className="mt-2 text-sm text-muted">
          One click provisions the database, creates the admin account and signs you in.
          Leave everything blank to accept the defaults below.
        </p>
      </div>

      <div className="mx-auto mt-5 max-w-md space-y-1.5 rounded-lg border border-edge bg-raised p-4 text-left text-xs text-muted">
        <div>✓ Run database migrations</div>
        <div>✓ Create the admin account — username <span className="text-foreground">Admin</span></div>
        <div>✓ Generate a strong password (shown once) and sign you in</div>
      </div>

      {checker ? (
        <div className="mx-auto mt-3 max-w-md rounded-lg border border-edge bg-raised px-4 py-2.5 text-left text-xs text-muted">
          Admin account check:{" "}
          <span className="text-foreground">{checker.hasAdmin ? "present" : "missing"}</span> ·{" "}
          {checker.users} account{checker.users === 1 ? "" : "s"} · {checker.admins} active admin
          {checker.admins === 1 ? "" : "s"}
          {!checker.hasAdmin && checker.users > 0
            ? " — an existing account will be promoted to admin."
            : ""}
        </div>
      ) : null}

      <form className="mt-6 space-y-4" onSubmit={run}>
        {error ? <Alert>{error}</Alert> : null}

        <button
          type="button"
          className="btn btn-ghost w-full !text-xs"
          onClick={() => setCustomize((v) => !v)}
        >
          {customize ? "Hide custom options" : "Customize (optional)"}
        </button>

        {customize ? (
          <div className="space-y-4">
            <Field label="Admin username" hint="Used to sign in. Default: Admin">
              <input
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Admin"
              />
            </Field>
            <Field label="Admin email" hint="Default: admin@<this host>, or ADMIN_EMAIL from the environment.">
              <input
                className="input"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@example.com"
              />
            </Field>
            <Field
              label="Password"
              hint="At least 10 characters with a letter and a number. Leave blank to generate one."
            >
              <input
                className="input"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Leave blank to generate"
              />
            </Field>
            <Field label="Domain name" hint="Where this panel is reachable, e.g. radio.example.com. Default: detected from the request.">
              <input
                className="input"
                value={domainName}
                onChange={(e) => setDomainName(e.target.value)}
                placeholder="radio.example.com"
              />
            </Field>
            <Field
              label="Mail server (optional)"
              hint="Verification and password-reset mail. Leave blank to write messages to the server log instead — you can configure this later under Admin → Server settings → Email."
            >
              <input
                className="input"
                value={smtpHost}
                onChange={(e) => setSmtpHost(e.target.value)}
                placeholder="smtp.example.com"
              />
            </Field>
            {smtpHost.trim() ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="SMTP port" hint="587 (STARTTLS) or 465 (implicit TLS).">
                  <input
                    className="input"
                    inputMode="numeric"
                    value={smtpPort}
                    onChange={(e) => setSmtpPort(e.target.value)}
                    placeholder="587"
                  />
                </Field>
                <Field label="SMTP username" hint="Optional; leave blank for a relay that takes no login.">
                  <input
                    className="input"
                    autoComplete="off"
                    value={smtpUser}
                    onChange={(e) => setSmtpUser(e.target.value)}
                    placeholder="optional"
                  />
                </Field>
                <Field label="SMTP password" hint="Stored on this server, never shown again.">
                  <input
                    className="input"
                    type="password"
                    autoComplete="new-password"
                    value={smtpPass}
                    onChange={(e) => setSmtpPass(e.target.value)}
                    placeholder="optional"
                  />
                </Field>
                <Field label="From address" hint="Defaults to <app name> <no-reply@letsstreamit.local>.">
                  <input
                    className="input"
                    value={emailFrom}
                    onChange={(e) => setEmailFrom(e.target.value)}
                    placeholder="Radio <hi@example.com>"
                  />
                </Field>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Ports. Visible rather than hidden behind Customize: a provider that
            blocks port 3000 is a first-run problem, and the operator has to
            answer it while looking at this page. Nothing is closed here — the
            panel can only add port 80 — so the choice is safe to change later
            in Admin → Server settings. */}
        <fieldset className="rounded-lg border border-edge bg-raised p-4">
          <legend className="px-1 text-sm font-semibold">Panel ports</legend>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            Some hosting providers block port 3000, where the installer puts the panel. Choose where
            this panel should answer — you can change it later in Admin → Server settings.
          </p>
          <div className="mt-3 grid gap-2">
            {PANEL_PORT_OPTIONS.map((option) => {
              const selected = panelPorts === option.id;
              return (
                <label
                  key={option.id}
                  className={`card cursor-pointer p-3 transition ${
                    selected ? "!border-ember bg-ember/5" : "hover:border-edge-strong"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="panel-ports"
                      className="h-4 w-4 accent-[#ff6a1a]"
                      checked={selected}
                      onChange={() => setPanelPorts(option.id)}
                    />
                    <span className="font-semibold">Ports {option.label}</span>
                    {option.id === DEFAULT_PANEL_PORT_CHOICE ? (
                      <span className="badge badge-stopped">default</span>
                    ) : (
                      <span className="badge badge-ember">if 3000 is blocked</span>
                    )}
                  </span>
                  <span className="mt-1 block text-xs text-muted">{option.detail}</span>
                </label>
              );
            })}
          </div>
          {/* The privilege only matters when this process does not have it: the
              installer's service runs as root, where this note was simply false. */}
          {needsPrivilegedPort(panelPorts) && !canBindPrivileged ? (
            <p className="mt-3 text-xs leading-relaxed text-muted">
              This panel is not running as root and does not hold CAP_NET_BIND_SERVICE, so it cannot
              open ports below 1024 itself. Setup still finishes — everything else keeps working, and
              a proxy in front can serve port 80.
            </p>
          ) : null}
        </fieldset>

        {/* The other half of the ports question: not "which ports should the
            panel answer on" but "will anything outside this machine reach
            them". The server can see its own listeners and its own firewall
            and nothing at all about the provider's security group, so the card
            also probes the panel's own ports from this browser. */}
        <SetupPortCheck choice={panelPorts} />

        <button className="btn btn-primary w-full !py-3" disabled={phase === "running"}>
          {phase === "running" ? "Setting up…" : "Run auto setup"}
        </button>
      </form>
    </div>
  );
}
