import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { db } from "@/lib/db";
import { isUuid } from "@/lib/studio-shared";
import {
  BOT_COMMANDS,
  chatBotView,
  discordInteractionsUrl,
  getChatBot,
  listChatBots,
  newTelegramSecret,
  postDiscordWebhook,
  registerDiscordCommands,
  requestOrigin,
  stationChatBots,
  telegramDeleteWebhook,
  telegramSendMessage,
  telegramSetWebhook,
  telegramWebhookUrl,
  validDiscordBotToken,
  validDiscordId,
  validDiscordPublicKey,
  validDiscordWebhook,
  validTelegramChat,
  validTelegramToken,
  type ChatPlatform,
} from "@/lib/chat-bot";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

function fail(message: string, status = 400) {
  return Response.json({ error: message }, { status, headers: NO_STORE });
}

function platformOf(value: unknown): ChatPlatform | null {
  return value === "telegram" || value === "discord" ? value : null;
}

/** A trimmed string field, or `undefined` when the request did not name it. */
function field(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === "string" ? value.trim() : undefined;
}

/**
 * Owner card backing for the DJ chat bot (src/lib/chat-bot.ts).
 *
 * GET returns the saved configuration with every token masked, plus the two
 * inbound URLs the chat provider must be pointed at. POST saves one platform,
 * removes it, sends a test message, or performs the provider-side step the
 * owner cannot do by pasting a URL (Telegram's setWebhook, Discord's command
 * registration) using the token that was saved here — so no token ever has to
 * be copied out of the panel.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return fail("Station not found.", 404);
  const access = await requireStationApi(id, { owner: true });
  if (isResponse(access)) return access;
  const st = access.st;
  const rows = await listChatBots(st.id);
  const origin = requestOrigin(req);
  return Response.json(
    {
      stationId: st.id,
      stationName: st.name,
      bots: rows.map(chatBotView),
      telegramUrl: telegramWebhookUrl(origin, st.id),
      discordUrl: discordInteractionsUrl(origin, st.id),
      commands: [...BOT_COMMANDS],
    },
    { headers: NO_STORE }
  );
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return fail("Station not found.", 404);
  const access = await requireStationApi(id, { owner: true });
  if (isResponse(access)) return access;
  const st = access.st;

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    body = parsed as Record<string, unknown>;
  } catch {
    return fail("Invalid JSON body.");
  }

  const action = typeof body.action === "string" ? body.action : "";
  const platform = platformOf(body.platform);

  if (action === "save") {
    if (!platform) return fail("Choose Telegram or Discord.");
    const existing = await getChatBot(st.id, platform);
    const enabled = typeof body.enabled === "boolean" ? body.enabled : (existing?.enabled ?? true);
    const now = new Date();

    // Start from what is saved, then overlay only the fields this request named,
    // so a form that leaves a masked secret blank keeps the stored one.
    let telegramBotToken = existing?.telegramBotToken ?? "";
    let telegramChatId = existing?.telegramChatId ?? "";
    let telegramSecret = existing?.telegramSecret ?? "";
    let discordApplicationId = existing?.discordApplicationId ?? "";
    let discordPublicKey = existing?.discordPublicKey ?? "";
    let discordBotToken = existing?.discordBotToken ?? "";
    let discordWebhookUrl = existing?.discordWebhookUrl ?? "";

    if (platform === "telegram") {
      const token = field(body, "telegramBotToken");
      if (token) {
        if (!validTelegramToken(token)) return fail("That does not look like a Telegram bot token (expected a form like 123456:ABC…).");
        telegramBotToken = token;
      }
      const chat = field(body, "telegramChatId");
      if (chat !== undefined) {
        if (chat && !validTelegramChat(chat)) return fail("Use a numeric chat ID (for example -1001234567890) or a public @channel name.");
        telegramChatId = chat;
      }
      if (!telegramSecret) telegramSecret = newTelegramSecret();
    } else {
      const appId = field(body, "discordApplicationId");
      if (appId !== undefined) {
        if (appId && !validDiscordId(appId)) return fail("The Discord application ID is a 17–20 digit number from the Developer Portal.");
        discordApplicationId = appId;
      }
      const key = field(body, "discordPublicKey");
      if (key !== undefined) {
        if (key && !validDiscordPublicKey(key)) return fail("The Discord public key is 64 hex characters (Developer Portal → General Information → Public Key).");
        discordPublicKey = key;
      }
      const botToken = field(body, "discordBotToken");
      if (botToken) {
        if (!validDiscordBotToken(botToken)) return fail("That does not look like a Discord bot token.");
        discordBotToken = botToken;
      }
      const webhook = field(body, "discordWebhookUrl");
      if (webhook !== undefined) {
        if (webhook && !validDiscordWebhook(webhook)) return fail("Paste a Discord channel webhook URL (Server Settings → Integrations → Webhooks).");
        discordWebhookUrl = webhook;
      }
    }

    const values = {
      stationId: st.id,
      platform,
      enabled,
      telegramBotToken,
      telegramChatId,
      telegramSecret,
      discordApplicationId,
      discordPublicKey,
      discordBotToken,
      discordWebhookUrl,
      // Saving never announces the station's current state — only a later
      // transition into 'running' does.
      lastStatus: st.status,
      updatedAt: now,
    };
    const [saved] = await db()
      .insert(stationChatBots)
      .values(values)
      .onConflictDoUpdate({
        target: [stationChatBots.stationId, stationChatBots.platform],
        set: {
          enabled,
          telegramBotToken,
          telegramChatId,
          telegramSecret,
          discordApplicationId,
          discordPublicKey,
          discordBotToken,
          discordWebhookUrl,
          lastStatus: st.status,
          updatedAt: now,
        },
      })
      .returning();
    return Response.json({ ok: true, bot: chatBotView(saved) }, { headers: NO_STORE });
  }

  if (!platform) return fail("Choose Telegram or Discord.");
  const bot = await getChatBot(st.id, platform);

  if (action === "delete") {
    if (platform === "telegram" && bot?.telegramBotToken) await telegramDeleteWebhook(bot.telegramBotToken);
    await db()
      .delete(stationChatBots)
      .where(and(eq(stationChatBots.stationId, st.id), eq(stationChatBots.platform, platform)));
    return Response.json({ ok: true }, { headers: NO_STORE });
  }

  if (action === "test") {
    if (!bot) return fail("Save the bot settings first.");
    const text = `✅ Test message from ${st.name}. Commands: ${BOT_COMMANDS.map((c) => `/${c}`).join(", ")}`;
    const sent =
      platform === "telegram"
        ? !bot.telegramBotToken
          ? { ok: false, error: "Save a Telegram bot token first." }
          : !bot.telegramChatId
            ? { ok: false, error: "Send /help to the bot from the chat that should receive messages first (or save a chat ID)." }
            : await telegramSendMessage(bot.telegramBotToken, bot.telegramChatId, text)
        : !bot.discordWebhookUrl
          ? { ok: false, error: "Save a Discord channel webhook URL first." }
          : await postDiscordWebhook(bot.discordWebhookUrl, text);
    if (!sent.ok) return Response.json({ error: sent.error || "The test message failed." }, { status: 502, headers: NO_STORE });
    return Response.json({ ok: true, message: "Test message sent." }, { headers: NO_STORE });
  }

  if (action === "telegram-connect") {
    if (!bot || !bot.telegramBotToken) return fail("Save a Telegram bot token first.");
    if (!bot.enabled) return fail("Switch the Telegram bot on first.");
    const url = telegramWebhookUrl(requestOrigin(req), st.id);
    if (!url.startsWith("https://")) {
      return fail("Telegram only sends updates to an HTTPS address. Open this panel over HTTPS (or set APP_URL), then connect.");
    }
    const result = await telegramSetWebhook(bot.telegramBotToken, url, bot.telegramSecret);
    if (!result.ok) return Response.json({ error: result.error || "Telegram refused the webhook." }, { status: 502, headers: NO_STORE });
    return Response.json({ ok: true, message: "Telegram now sends messages to this panel." }, { headers: NO_STORE });
  }

  if (action === "telegram-disconnect") {
    if (!bot || !bot.telegramBotToken) return fail("Save a Telegram bot token first.");
    const result = await telegramDeleteWebhook(bot.telegramBotToken);
    if (!result.ok) return Response.json({ error: result.error || "Telegram refused to remove the webhook." }, { status: 502, headers: NO_STORE });
    return Response.json({ ok: true, message: "Telegram no longer sends messages to this panel." }, { headers: NO_STORE });
  }

  if (action === "discord-register") {
    if (!bot || !bot.discordApplicationId || !bot.discordBotToken) return fail("Save the Discord application ID and bot token first.");
    if (!bot.enabled) return fail("Switch the Discord bot on first.");
    const result = await registerDiscordCommands(bot.discordApplicationId, bot.discordBotToken);
    if (!result.ok) return Response.json({ error: result.error || "Discord refused the commands." }, { status: 502, headers: NO_STORE });
    return Response.json(
      {
        ok: true,
        message: bot.discordPublicKey
          ? "Slash commands registered. They can take a few minutes to appear in Discord."
          : "Slash commands registered. Add the Interactions URL and public key in the Discord Developer Portal so Discord can deliver them.",
      },
      { headers: NO_STORE }
    );
  }

  return fail("Unknown action.");
}
