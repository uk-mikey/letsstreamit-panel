"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, CopyButton, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";

type Platform = "telegram" | "discord";
type BotView = {
  platform: Platform;
  enabled: boolean;
  tokenSaved: boolean;
  tokenHint: string;
  chatId: string;
  secretSaved: boolean;
  applicationId: string;
  publicKey: string;
  webhookSaved: boolean;
  webhookHint: string;
};
type Payload = {
  stationName: string;
  bots: BotView[];
  telegramUrl: string;
  discordUrl: string;
  commands: string[];
};

/**
 * DJ chat bot card (src/lib/chat-bot.ts): link a Telegram bot and a Discord
 * application to this station. Saved tokens are shown masked only — the buttons
 * that need a token (Connect Telegram, Test, Register Discord commands) run on
 * the server with the stored copy, so a secret never has to be copied out.
 */
export function ChatBotCard({ stationId }: { stationId: string }) {
  const endpoint = `/api/stations/${stationId}/chat-bot`;
  const [data, setData] = useState<Payload | null>(null);
  const [tg, setTg] = useState({ token: "", chatId: "", enabled: true });
  const [dc, setDc] = useState({ applicationId: "", publicKey: "", botToken: "", webhookUrl: "", enabled: true });
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch(endpoint, { cache: "no-store" });
      const body = (await res.json()) as Payload & { error?: string };
      if (!res.ok) {
        setError(body.error || "Could not load the chat bot settings.");
        return;
      }
      setData(body);
      const t = body.bots.find((b) => b.platform === "telegram");
      const d = body.bots.find((b) => b.platform === "discord");
      setTg({ token: "", chatId: t?.chatId ?? "", enabled: t?.enabled ?? true });
      setDc({
        applicationId: d?.applicationId ?? "",
        publicKey: d?.publicKey ?? "",
        botToken: "",
        webhookUrl: "",
        enabled: d?.enabled ?? true,
      });
    } catch {
      setError("Network error — try again.");
    }
  }, [endpoint]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  async function post(payload: Record<string, unknown>, reload = false): Promise<void> {
    setBusy(`${String(payload.action)}:${String(payload.platform)}`);
    setError("");
    setNotice("");
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
      if (!res.ok) {
        setError(body.error || "The request failed.");
        return;
      }
      setNotice(body.message || "Saved.");
      if (reload) await load();
    } catch {
      setError("Network error — try again.");
    } finally {
      setBusy("");
    }
  }

  const tgBot = data?.bots.find((b) => b.platform === "telegram");
  const dcBot = data?.bots.find((b) => b.platform === "discord");

  return (
    <div className="card p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="🤖" /> DJ chat bot
          </h2>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            Put the station in your DJ chat. The bot answers <span className="code">/nowplaying</span>,{" "}
            <span className="code">/listeners</span>, <span className="code">/queue</span> and{" "}
            <span className="code">/skip</span>, and posts a message when the station goes live. Anyone who can
            post in the linked chat can run these commands.
          </p>
        </div>
        <span className="badge badge-ember">Telegram · Discord</span>
      </div>

      {error ? (
        <div className="mt-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {notice ? (
        <div className="mt-4">
          <Alert kind="ok">{notice}</Alert>
        </div>
      ) : null}

      {!data ? (
        <p className="mt-4 text-sm text-muted">Loading the chat bot settings…</p>
      ) : (
        <>
          <div className="mt-5 grid gap-5 lg:grid-cols-2">
            {/* Telegram */}
            <section className="rounded-xl border border-edge bg-raised p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-bold">Telegram</h3>
                <span className="badge">
                  {tgBot?.tokenSaved ? (tgBot.enabled ? "On" : "Off") : "Not set up"}
                </span>
              </div>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs text-muted">
                <li>Create a bot with @BotFather and copy its token.</li>
                <li>Save the token here, then press “Connect Telegram”.</li>
                <li>
                  Send <span className="code">/help</span> to the bot — or add it to your DJ group and send{" "}
                  <span className="code">/help</span> there. That chat becomes the control chat.
                </li>
              </ol>
              <form
                className="mt-4 space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void post(
                    {
                      action: "save",
                      platform: "telegram",
                      enabled: tg.enabled,
                      telegramBotToken: tg.token || undefined,
                      telegramChatId: tg.chatId,
                    },
                    true
                  );
                }}
              >
                <Field
                  label="Bot token"
                  hint={tgBot?.tokenSaved ? `Saved (${tgBot.tokenHint}). Leave blank to keep it.` : "From @BotFather."}
                >
                  <input
                    className="input w-full"
                    type="password"
                    autoComplete="off"
                    placeholder={tgBot?.tokenSaved ? tgBot.tokenHint : "123456:ABC…"}
                    value={tg.token}
                    onChange={(e) => setTg({ ...tg, token: e.target.value })}
                  />
                </Field>
                <Field
                  label="Control chat ID (optional)"
                  hint="A numeric chat ID or a public @channel. Leave blank: the first chat that messages the bot becomes the control chat."
                >
                  <input
                    className="input w-full"
                    placeholder="-1001234567890"
                    value={tg.chatId}
                    onChange={(e) => setTg({ ...tg, chatId: e.target.value })}
                  />
                </Field>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={tg.enabled}
                    onChange={(e) => setTg({ ...tg, enabled: e.target.checked })}
                  />
                  Enabled
                </label>
                <div className="flex flex-wrap gap-2">
                  <button className="btn btn-primary !py-1.5 !text-sm" disabled={!!busy}>
                    {busy === "save:telegram" ? "Saving…" : "Save"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost !py-1.5 !text-sm"
                    disabled={!!busy || !tgBot?.tokenSaved}
                    onClick={() => void post({ action: "telegram-connect", platform: "telegram" })}
                  >
                    Connect Telegram
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost !py-1.5 !text-sm"
                    disabled={!!busy || !tgBot?.tokenSaved}
                    onClick={() => void post({ action: "test", platform: "telegram" })}
                  >
                    Test
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost !py-1.5 !text-sm"
                    disabled={!!busy || !tgBot?.tokenSaved}
                    onClick={() => void post({ action: "telegram-disconnect", platform: "telegram" })}
                  >
                    Disconnect
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger !py-1.5 !text-sm"
                    disabled={!!busy || !tgBot}
                    onClick={() => {
                      if (window.confirm("Remove the Telegram bot from this station?")) {
                        void post({ action: "delete", platform: "telegram" }, true);
                      }
                    }}
                  >
                    Remove
                  </button>
                </div>
              </form>
              <div className="mt-3 text-xs text-muted">
                Inbound webhook URL (the Connect button sends this to Telegram):
                <div className="mt-1 flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate font-mono text-xs">{data.telegramUrl}</code>
                  <CopyButton value={data.telegramUrl} />
                </div>
              </div>
            </section>

            {/* Discord */}
            <section className="rounded-xl border border-edge bg-raised p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-bold">Discord</h3>
                <span className="badge">
                  {dcBot?.publicKey ? (dcBot.enabled ? "On" : "Off") : "Not set up"}
                </span>
              </div>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs text-muted">
                <li>
                  Create an application in the Discord Developer Portal. Copy the Application ID and Public Key
                  from General Information, and reset and copy the Bot Token.
                </li>
                <li>Save them here, then press “Register commands”.</li>
                <li>
                  Paste the Interactions URL below into the portal&apos;s General Information page and save it.
                </li>
              </ol>
              <form
                className="mt-4 space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void post(
                    {
                      action: "save",
                      platform: "discord",
                      enabled: dc.enabled,
                      discordApplicationId: dc.applicationId,
                      discordPublicKey: dc.publicKey,
                      discordBotToken: dc.botToken || undefined,
                      discordWebhookUrl: dc.webhookUrl || undefined,
                    },
                    true
                  );
                }}
              >
                <Field label="Application ID">
                  <input
                    className="input w-full"
                    placeholder="123456789012345678"
                    value={dc.applicationId}
                    onChange={(e) => setDc({ ...dc, applicationId: e.target.value })}
                  />
                </Field>
                <Field label="Public key" hint="Developer Portal → General Information → Public Key (64 hex characters).">
                  <input
                    className="input w-full"
                    placeholder="a1b2c3…"
                    value={dc.publicKey}
                    onChange={(e) => setDc({ ...dc, publicKey: e.target.value })}
                  />
                </Field>
                <Field
                  label="Bot token"
                  hint={dcBot?.tokenSaved ? `Saved (${dcBot.tokenHint}). Leave blank to keep it.` : "Used only to register the slash commands."}
                >
                  <input
                    className="input w-full"
                    type="password"
                    autoComplete="off"
                    placeholder={dcBot?.tokenSaved ? dcBot.tokenHint : "Bot token"}
                    value={dc.botToken}
                    onChange={(e) => setDc({ ...dc, botToken: e.target.value })}
                  />
                </Field>
                <Field
                  label="Channel webhook URL (announcements)"
                  hint={
                    dcBot?.webhookSaved
                      ? `Saved (${dcBot.webhookHint}). Leave blank to keep it.`
                      : "Server Settings → Integrations → Webhooks. The bot posts the go-live message here."
                  }
                >
                  <input
                    className="input w-full"
                    type="password"
                    autoComplete="off"
                    placeholder={dcBot?.webhookSaved ? dcBot.webhookHint : "https://discord.com/api/webhooks/…"}
                    value={dc.webhookUrl}
                    onChange={(e) => setDc({ ...dc, webhookUrl: e.target.value })}
                  />
                </Field>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={dc.enabled}
                    onChange={(e) => setDc({ ...dc, enabled: e.target.checked })}
                  />
                  Enabled
                </label>
                <div className="flex flex-wrap gap-2">
                  <button className="btn btn-primary !py-1.5 !text-sm" disabled={!!busy}>
                    {busy === "save:discord" ? "Saving…" : "Save"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost !py-1.5 !text-sm"
                    disabled={!!busy || !dcBot?.applicationId || !dcBot?.tokenSaved}
                    onClick={() => void post({ action: "discord-register", platform: "discord" })}
                  >
                    Register commands
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost !py-1.5 !text-sm"
                    disabled={!!busy || !dcBot?.webhookSaved}
                    onClick={() => void post({ action: "test", platform: "discord" })}
                  >
                    Test
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger !py-1.5 !text-sm"
                    disabled={!!busy || !dcBot}
                    onClick={() => {
                      if (window.confirm("Remove the Discord bot from this station?")) {
                        void post({ action: "delete", platform: "discord" }, true);
                      }
                    }}
                  >
                    Remove
                  </button>
                </div>
              </form>
              <div className="mt-3 text-xs text-muted">
                Interactions endpoint URL (paste into the Discord Developer Portal):
                <div className="mt-1 flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate font-mono text-xs">{data.discordUrl}</code>
                  <CopyButton value={data.discordUrl} />
                </div>
              </div>
            </section>
          </div>
          <p className="mt-4 text-xs text-muted">
            Commands: {data.commands.map((c) => `/${c}`).join(" · ")}. A live announcement goes out when the
            station changes from stopped to running — not when the bot is saved.
          </p>
        </>
      )}
    </div>
  );
}
