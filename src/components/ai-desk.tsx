"use client";

import { useRef, useState } from "react";
import { Alert, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";
import {
  AI_PROMPT_EXAMPLES,
  AI_READ_ONLY_NOTE,
  type AiCredentialView,
  type AiProviderOption,
} from "@/lib/ai-shared";

export type AdminAiRow = AiCredentialView & {
  id: string;
  userId: string;
  ownerName: string;
  ownerEmail: string;
};

type ChatProposalView = { action: string; stationId: string; stationName: string; label: string };

type ChatTurn = {
  role: "user" | "assistant";
  content: string;
  provider?: string;
  /** An AutoDJ action the model proposed. A person must confirm it. */
  proposal?: ChatProposalView | null;
  /** The result line after Confirm, so the bubble does not stay actionable. */
  actionResult?: string;
};

type Props = {
  mode: "admin" | "account";
  initialEnabled: boolean;
  providers: AiProviderOption[];
  initialCredential: AiCredentialView | null;
  /** Admin mode only: every account's stored key (masked). */
  initialCredentials?: AdminAiRow[];
  /** Stations offered as the chat's scope. */
  stations: { id: string; name: string }[];
  /** Admin mode only: the signed-in admin, so revoking their own key clears the banner. */
  currentUserId?: string;
};

/**
 * A fixed UTC timestamp.
 *
 * Not toLocaleString(): this text is rendered on the server and hydrated in the
 * browser, and two local time zones would produce different strings and a
 * hydration mismatch. UTC is also unambiguous for an operator checking logs.
 */
function timeLabel(iso: string | null): string {
  if (!iso) return "never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "never";
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * The AI section, used by both `/dashboard/ai` and `/admin/ai`.
 *
 * It does one job twice: an account saves its own provider key, then asks the
 * assistant about its stations. Admin mode adds two blocks the customer never
 * sees — the panel switch and the list of accounts that hold a key.
 *
 * The key is only ever sent *to* the server. What comes back is the provider,
 * the model and the last four characters, so the page can say “this is the key
 * you saved” without being able to show it.
 */
export function AiDesk({
  mode,
  initialEnabled,
  providers,
  initialCredential,
  initialCredentials = [],
  stations,
  currentUserId,
}: Props) {
  const allowed = providers.filter((p) => p.allowed);
  const [credential, setCredential] = useState<AiCredentialView | null>(initialCredential);
  // A plain string, not AiProviderId: the select's value is a string, and the
  // POST validates it, so narrowing here would only add casts.
  const [provider, setProvider] = useState<string>(
    initialCredential?.provider ?? allowed[0]?.id ?? providers[0]?.id ?? ""
  );
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState(
    initialCredential?.model || providers.find((p) => p.id === (initialCredential?.provider ?? allowed[0]?.id))?.model || ""
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveOk, setSaveOk] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [keyTest, setKeyTest] = useState<{ ok: boolean; text: string } | null>(null);

  const [messages, setMessages] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [stationId, setStationId] = useState("");
  const [stream, setStream] = useState(false);
  const [busyAction, setBusyAction] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);

  const [enabled, setEnabled] = useState(initialEnabled);
  const [allowedIds, setAllowedIds] = useState<string[]>(providers.filter((p) => p.allowed).map((p) => p.id));
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [settingsOk, setSettingsOk] = useState(false);

  const [rows, setRows] = useState<AdminAiRow[]>(initialCredentials);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const picked = providers.find((p) => p.id === provider) ?? null;
  const canChat = Boolean(credential) && enabled;

  function chooseProvider(id: string) {
    setProvider(id);
    setSaveError(null);
    setSaveOk(null);
    setKeyTest(null);
    const next = providers.find((p) => p.id === id);
    // A model id belongs to one provider. Switching provider therefore starts
    // from that provider's default rather than carrying a name the endpoint will
    // reject — the field stays editable.
    if (next && credential?.provider !== id) setModel(next.model);
  }

  async function saveKey(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    setSaveOk(null);
    setKeyTest(null);
    try {
      const res = await fetch("/api/ai/credentials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, apiKey, model }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSaveError(data.error || "The key could not be saved.");
      } else {
        setCredential(data.credential as AiCredentialView);
        setApiKey("");
        setModel((data.credential as AiCredentialView).model || model);
        setSaveOk("Saved. The assistant will use this key from now on.");
      }
    } catch {
      setSaveError("Network error — the key was not saved.");
    }
    setSaving(false);
  }

  async function removeKey() {
    setRemoving(true);
    setSaveError(null);
    setSaveOk(null);
    setKeyTest(null);
    try {
      const res = await fetch("/api/ai/credentials", { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setSaveError(data.error || "The key could not be removed.");
      } else {
        setCredential(null);
        setApiKey("");
        setMessages([]);
      }
    } catch {
      setSaveError("Network error — the key may still be stored.");
    }
    setRemoving(false);
  }

  /** One tiny request with the saved key. Nothing is stored on either side. */
  async function testKey() {
    if (!credential || testing) return;
    setTesting(true);
    setKeyTest(null);
    setSaveError(null);
    setSaveOk(null);
    try {
      const res = await fetch("/api/ai/test", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setKeyTest({ ok: false, text: data.error || "The key could not be tested." });
      } else {
        const took =
          typeof data.ms !== "number"
            ? "a moment"
            : data.ms < 1000
              ? `${Math.max(1, Math.round(data.ms))} ms`
              : `${(data.ms / 1000).toFixed(1)} s`;
        setKeyTest({
          ok: true,
          text: `${data.providerLabel} accepted the key for ${data.model} in ${took}.`,
        });
      }
    } catch {
      setKeyTest({ ok: false, text: "Network error — the key was not tested." });
    }
    setTesting(false);
  }

  /** Read `event:`/`data:` frames from the streamed answer and grow the bubble. */
  async function streamAnswer(next: ChatTurn[]) {
    const res = await fetch("/api/ai/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: next.map((m) => ({ role: m.role, content: m.content })),
        stationId: stationId || null,
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setChatError(data.error || "The assistant could not answer.");
      return;
    }
    const reader = res.body?.getReader();
    if (!reader) {
      setChatError("The browser could not read the answer.");
      return;
    }

    setMessages((prev) => [...prev, { role: "assistant", content: "", provider: "Assistant" }]);
    const patchLast = (patch: Partial<ChatTurn>) =>
      setMessages((prev) => prev.map((m, i) => (i === prev.length - 1 ? { ...m, ...patch } : m)));

    const decoder = new TextDecoder();
    let buffer = "";
    let full = "";
    let failure = "";
    let finished = false;
    let providerLabel = "Assistant";

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (;;) {
        const cut = buffer.indexOf("\n\n");
        if (cut < 0) break;
        const frame = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const event = /^event: (.+)$/m.exec(frame)?.[1] ?? "message";
        const dataLine = frame.split("\n").find((line) => line.startsWith("data:"));
        if (!dataLine) continue;
        let payload: { text?: string; error?: string; reply?: string; providerLabel?: string };
        try {
          payload = JSON.parse(dataLine.slice(5).trim());
        } catch {
          continue;
        }
        if (event === "meta") {
          providerLabel = payload.providerLabel || "Assistant";
          patchLast({ provider: providerLabel });
        } else if (event === "delta" && payload.text) {
          full += payload.text;
          patchLast({ content: full });
        } else if (event === "done") {
          finished = true;
          if (!full && payload.reply) {
            full = payload.reply;
            patchLast({ content: full, provider: providerLabel });
          }
        } else if (event === "error") {
          failure = payload.error || "The answer stopped early.";
        }
      }
    }

    if (!full) {
      setMessages((prev) => prev.slice(0, -1));
      setChatError(failure || "The assistant returned no text. Try again.");
    } else if (!finished) {
      // A dropped connection must not look like a finished answer.
      setChatError(failure || "The answer stopped before it finished. Try again.");
    }
  }

  async function send(text: string) {
    const question = text.trim();
    if (!question || sending || !canChat) return;
    const next: ChatTurn[] = [...messages, { role: "user", content: question }];
    setMessages(next);
    setInput("");
    setSending(true);
    setChatError(null);
    try {
      if (stream) {
        await streamAnswer(next);
      } else {
        const res = await fetch("/api/ai/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: next.map((m) => ({ role: m.role, content: m.content })),
            stationId: stationId || null,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setChatError(data.error || "The assistant could not answer.");
        } else {
          setMessages((prev) => [
            ...prev,
            {
              role: "assistant",
              content: String(data.reply ?? ""),
              provider: data.providerLabel,
              proposal: data.proposal ?? null,
            },
          ]);
        }
      }
    } catch {
      setChatError("Network error — the question was not sent.");
    }
    setSending(false);
    requestAnimationFrame(() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight }));
  }

  async function confirmAction(index: number, proposal: ChatProposalView) {
    setBusyAction(index);
    setChatError(null);
    try {
      const res = await fetch("/api/ai/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stationId: proposal.stationId, action: proposal.action }),
      });
      const data = await res.json().catch(() => ({}));
      setMessages((prev) =>
        prev.map((m, i) =>
          i === index
            ? {
                ...m,
                proposal: null,
                actionResult: res.ok
                  ? String(data.message ?? "Done.")
                  : `Not done: ${data.error || "the panel refused the action."}`,
              }
            : m
        )
      );
      if (!res.ok) setChatError(data.error || "The action was not done.");
    } catch {
      setChatError("Network error — the action was not done.");
    }
    setBusyAction(null);
  }

  function dismissProposal(index: number) {
    setMessages((prev) => prev.map((m, i) => (i === index ? { ...m, proposal: null } : m)));
  }

  async function reloadAdmin() {
    const res = await fetch("/api/admin/ai", { cache: "no-store" });
    const data = await res.json();
    if (res.ok) {
      setRows(data.credentials ?? []);
      setEnabled(Boolean(data.enabled));
      setAllowedIds(data.providers ?? []);
      setListError(null);
    } else {
      setListError(data.error || "Could not read the key list.");
    }
  }

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    setSettingsSaving(true);
    setSettingsError(null);
    setSettingsOk(false);
    try {
      const res = await fetch("/api/admin/ai", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, providers: allowedIds }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSettingsError(data.error || "The settings could not be saved.");
      } else {
        setEnabled(Boolean(data.enabled));
        setAllowedIds(data.providers ?? []);
        setSettingsOk(true);
      }
    } catch {
      setSettingsError("Network error — the settings were not saved.");
    }
    setSettingsSaving(false);
  }

  async function revoke(row: AdminAiRow) {
    setRevoking(row.id);
    setListError(null);
    try {
      const res = await fetch(`/api/admin/ai/credentials/${row.id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setListError(data.error || "That key could not be removed.");
      } else {
        await reloadAdmin();
        if (currentUserId && row.userId === currentUserId) setCredential(null);
      }
    } catch {
      setListError("Network error — the key may still be stored.");
    }
    setRevoking(null);
  }

  return (
    <div className="space-y-6">
      {/* ---------------------------------------------------- panel settings */}
      {mode === "admin" ? (
        <section className="card p-6">
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="⚙️" />
            Panel settings
          </h2>
          <p className="mt-1 text-sm text-muted">
            The AI section is on by default. Each account pays for its own questions with its own
            key. Switch the section off to hide it, or allow only some providers.
          </p>
          <form onSubmit={saveSettings} className="mt-4 space-y-4">
            {settingsError ? <Alert>{settingsError}</Alert> : null}
            {settingsOk ? <Alert kind="ok">Saved.</Alert> : null}
            <label className="flex items-start gap-2.5 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              <span>
                <strong>AI section is available</strong>
                <span className="block text-xs text-muted">
                  When off, the assistant refuses every question. Stored keys stay, so switching it
                  back on needs no new key.
                </span>
              </span>
            </label>
            <div>
              <div className="text-sm font-medium text-muted">Allowed providers</div>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {providers.map((p) => (
                  <label key={p.id} className="flex items-start gap-2.5 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={allowedIds.includes(p.id)}
                      onChange={(e) =>
                        setAllowedIds((prev) =>
                          e.target.checked ? [...prev, p.id] : prev.filter((id) => id !== p.id)
                        )
                      }
                    />
                    <span>
                      <strong>{p.label}</strong>
                      <span className="block text-xs text-muted">{p.company}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <button className="btn btn-primary" type="submit" disabled={settingsSaving}>
              {settingsSaving ? "Saving…" : "Save settings"}
            </button>
          </form>
        </section>
      ) : null}

      {!enabled ? (
        <Alert>
          The AI section is switched off by the panel administrator. Your key, if you saved one,
          stays stored. Ask the administrator to switch it on.
        </Alert>
      ) : null}

      {/* ------------------------------------------------------------ your key */}
      <section className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="✨" />
          Your AI key
        </h2>
        <p className="mt-1 text-sm text-muted">
          Pick a provider, then paste your own API key. Groq and OpenRouter have free plans. The panel
          stores the key encrypted and never shows it again. A paid provider bills you directly — the
          panel has no AI account of its own.
        </p>

        {credential ? (
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-edge bg-raised px-3 py-2 text-sm">
            <span className="badge badge-ok">{credential.providerLabel}</span>
            <code className="code">{`…${credential.keyHint || "saved"}`}</code>
            <span className="text-muted">{credential.model || "default model"}</span>
            <span className="text-xs text-muted">Last used: {timeLabel(credential.lastUsedAt)}</span>
            <button
              type="button"
              className="btn btn-ghost !py-1 !text-xs"
              title="Sends one tiny request to check the provider accepts the saved key."
              disabled={testing || removing}
              onClick={testKey}
            >
              {testing ? "Testing…" : "Test key"}
            </button>
            <button
              type="button"
              className="btn btn-danger !py-1 !text-xs"
              disabled={removing || testing}
              onClick={removeKey}
            >
              {removing ? "Removing…" : "Remove key"}
            </button>
          </div>
        ) : null}

        {credential && keyTest ? (
          <div className="mt-2">
            <Alert kind={keyTest.ok ? "ok" : "error"}>{keyTest.text}</Alert>
          </div>
        ) : null}

        <form onSubmit={saveKey} className="mt-5 grid gap-3 sm:grid-cols-2">
          {saveError ? (
            <div className="sm:col-span-2">
              <Alert>{saveError}</Alert>
            </div>
          ) : null}
          {saveOk ? (
            <div className="sm:col-span-2">
              <Alert kind="ok">{saveOk}</Alert>
            </div>
          ) : null}

          <Field label="Provider">
            <select className="input" value={provider} onChange={(e) => chooseProvider(e.target.value)}>
              {providers.map((p) => (
                <option key={p.id} value={p.id} disabled={!p.allowed}>
                  {p.label} — {p.company}
                  {p.allowed ? "" : " (not allowed)"}
                </option>
              ))}
            </select>
          </Field>

          <Field
            label={credential && credential.provider === provider ? "Replace the key (optional)" : "API key"}
            hint={
              picked ? (
                <>
                  {picked.note}{" "}
                  <a href={picked.keyUrl} target="_blank" rel="noreferrer" className="text-ember underline">
                    Get a {picked.label} key ↗
                  </a>
                </>
              ) : null
            }
          >
            <input
              className="input"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={picked?.keyPlaceholder ?? "Paste the key"}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>

          <Field
            label="Model"
            hint={`Leave the default if unsure. ${picked ? `${picked.label} answers on ${picked.model} when this is empty.` : ""}`}
          >
            <input
              className="input"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              list="ai-models"
              placeholder={picked?.model ?? ""}
              autoComplete="off"
              spellCheck={false}
            />
            <datalist id="ai-models">
              {(picked?.models ?? []).map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </Field>

          <div className="flex items-end">
            <button className="btn btn-primary" type="submit" disabled={saving || !provider}>
              {saving ? "Saving…" : credential ? "Save changes" : "Save key"}
            </button>
          </div>
          {credential && credential.provider !== provider ? (
            <p className="text-xs text-muted sm:col-span-2">
              A key only works with the provider that issued it. Paste the {picked?.label} key to
              switch.
            </p>
          ) : null}
        </form>
      </section>

      {/* --------------------------------------------------------------- chat */}
      <section className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="💬" />
            Ask the assistant
          </h2>
          {credential ? (
            <span className="text-xs text-muted">
              {credential.providerLabel} · {credential.model || "default model"}
            </span>
          ) : null}
        </div>
        <p className="mt-1 text-sm text-muted">{AI_READ_ONLY_NOTE}</p>

        <div className="mt-4">
          <Field label="What the assistant may read">
            <select className="input" value={stationId} onChange={(e) => setStationId(e.target.value)}>
              <option value="">
                {mode === "admin" ? "Every station on the panel" : "All my stations"}
              </option>
              {stations.map((s) => (
                <option key={s.id} value={s.id}>
                  Only {s.name}
                </option>
              ))}
            </select>
          </Field>
          <label className="mt-3 flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={stream}
              onChange={(e) => setStream(e.target.checked)}
            />
            <span>
              <strong>Stream replies</strong>
              <span className="block text-xs text-muted">
                Words appear as they are written. Streamed answers do not use extra look-ups or
                action buttons; turn this off for those.
              </span>
            </span>
          </label>
        </div>

        {messages.length > 0 ? (
          <div
            ref={scroller}
            className="mt-4 max-h-[28rem] space-y-3 overflow-y-auto rounded-lg border border-edge bg-raised p-3"
          >
            {messages.map((m, i) => (
              <div
                key={i}
                className={
                  m.role === "user"
                    ? "ml-auto max-w-[85%] rounded-2xl rounded-br-sm bg-ember/15 px-3 py-2 text-sm"
                    : "mr-auto max-w-[92%] rounded-2xl rounded-bl-sm bg-background px-3 py-2 text-sm"
                }
              >
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
                  {m.role === "user" ? "You" : m.provider || "Assistant"}
                </div>
                <div className="whitespace-pre-wrap break-words">{m.content}</div>
                {m.proposal ? (
                  <div className="mt-2 rounded-lg border border-ember/40 bg-ember/5 px-2.5 py-2">
                    <div className="text-xs text-muted">
                      {m.proposal.label} on {m.proposal.stationName}?
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        className="btn btn-primary !py-1 !text-xs"
                        disabled={busyAction === i}
                        onClick={() => void confirmAction(i, m.proposal as ChatProposalView)}
                      >
                        {busyAction === i ? "Working…" : "Confirm"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost !py-1 !text-xs"
                        disabled={busyAction === i}
                        onClick={() => dismissProposal(i)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : null}
                {m.actionResult ? <div className="mt-2 text-xs text-muted">{m.actionResult}</div> : null}
              </div>
            ))}
            {sending ? <div className="text-sm text-muted">Thinking…</div> : null}
          </div>
        ) : null}

        {chatError ? (
          <div className="mt-3">
            <Alert>{chatError}</Alert>
          </div>
        ) : null}

        {messages.length === 0 ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {AI_PROMPT_EXAMPLES.slice(0, 3).map((p) => (
              <button
                key={p}
                type="button"
                className="btn btn-ghost !py-1 !text-xs"
                disabled={!canChat || sending}
                onClick={() => send(p)}
              >
                {p}
              </button>
            ))}
          </div>
        ) : null}

        <form
          className="mt-4 flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void send(input);
          }}
        >
          <textarea
            className="input min-h-[46px] flex-1 resize-y"
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              canChat
                ? "Ask about listeners, tracks, the schedule or errors…"
                : credential
                  ? "The AI section is switched off."
                  : "Save your key above to start."
            }
            disabled={!canChat || sending}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send(input);
              }
            }}
          />
          <button className="btn btn-primary" type="submit" disabled={!canChat || sending || !input.trim()}>
            {sending ? "Sending…" : "Send"}
          </button>
        </form>
        <p className="mt-2 text-xs text-muted">
          The conversation is not saved. Each question sends your station data to the provider you
          chose, with your key.
        </p>
      </section>

      {/* ------------------------------------------------- admin: key records */}
      {mode === "admin" ? (
        <section className="card p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="👥" />
              Accounts with a key
            </h2>
            <span className="badge badge-ember !normal-case">{rows.length} stored</span>
          </div>
          <p className="mt-1 text-sm text-muted">
            Who has connected an AI provider, which one, and when the key was last used. The key
            itself is not shown to anyone, including administrators.
          </p>

          {listError ? (
            <div className="mt-3">
              <Alert>{listError}</Alert>
            </div>
          ) : null}

          <div className="mt-4 overflow-x-auto">
            <table className="data w-full">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Provider</th>
                  <th>Key</th>
                  <th>Model</th>
                  <th>Last used</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <div className="font-medium">{r.ownerName}</div>
                      <div className="text-xs text-muted">{r.ownerEmail}</div>
                    </td>
                    <td>{r.providerLabel}</td>
                    <td className="code">…{r.keyHint || "saved"}</td>
                    <td className="text-sm">{r.model || "default"}</td>
                    <td className="text-sm text-muted">{timeLabel(r.lastUsedAt)}</td>
                    <td className="text-right">
                      <button
                        type="button"
                        className="btn btn-danger !py-1 !text-xs"
                        disabled={revoking === r.id}
                        onClick={() => revoke(r)}
                      >
                        {revoking === r.id ? "Removing…" : "Revoke"}
                      </button>
                    </td>
                  </tr>
                ))}
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-muted">
                      No account has added a key yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
