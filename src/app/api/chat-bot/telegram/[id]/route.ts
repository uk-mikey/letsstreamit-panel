import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { isUuid } from "@/lib/studio-shared";
import { db } from "@/lib/db";
import {
  inboundContext,
  parseBotCommand,
  safeRunBotCommand,
  secretMatches,
  stationChatBots,
  telegramSendMessage,
} from "@/lib/chat-bot";

export const dynamic = "force-dynamic";

/**
 * Telegram webhook for one station's DJ bot.
 *
 * Telegram calls this with the secret header the owner registered through
 * Admin → Integrations → DJ chat bot (setWebhook with `secret_token`). The
 * header is the only credential here, so a request without it — or with another
 * station's secret — changes nothing.
 *
 * Before a chat is linked, the first chat that talks to the bot becomes its
 * control chat and announcement target; afterwards only that chat is answered.
 * That keeps a stranger who finds the bot's username from reading the station
 * or skipping its tracks.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return Response.json({ ok: true });
  const config = await inboundContext(id, "telegram");
  if (!config) return Response.json({ ok: true }); // unknown station, or the bot is switched off
  const { station, bot } = config;
  if (!bot.telegramBotToken || !bot.telegramSecret) return Response.json({ ok: true });

  if (!secretMatches(bot.telegramSecret, req.headers.get("x-telegram-bot-api-secret-token"))) {
    return Response.json({ ok: false, error: "Invalid secret." }, { status: 401 });
  }

  let update: { message?: { text?: unknown; chat?: { id?: unknown; username?: unknown } } };
  try {
    update = JSON.parse(await req.text());
  } catch {
    return Response.json({ ok: true });
  }
  const text = typeof update?.message?.text === "string" ? update.message.text.trim() : "";
  const rawChat = update?.message?.chat?.id;
  const chatUsername = typeof update?.message?.chat?.username === "string" ? update.message.chat.username : "";
  if (!text || (typeof rawChat !== "string" && typeof rawChat !== "number")) return Response.json({ ok: true });
  const chatId = String(rawChat);
  if (!/^-?\d{1,20}$/.test(chatId)) return Response.json({ ok: true });

  const linked = bot.telegramChatId.trim();
  const matchesChat =
    linked === chatId ||
    (linked.startsWith("@") && chatUsername !== "" && linked.toLowerCase() === `@${chatUsername}`.toLowerCase());
  if (linked && !matchesChat) return Response.json({ ok: true }); // another chat: stay silent

  if (!linked) {
    // First contact: link this chat so announcements and the test button have a target.
    await db()
      .update(stationChatBots)
      .set({ telegramChatId: chatId, updatedAt: new Date() })
      .where(and(eq(stationChatBots.id, bot.id), eq(stationChatBots.telegramChatId, "")));
  }

  const command = parseBotCommand(text);
  const reply = command
    ? await safeRunBotCommand(station, command)
    : text.startsWith("/")
      ? "Unknown command. Type /help for the list."
      : null;
  if (reply) await telegramSendMessage(bot.telegramBotToken, chatId, reply);
  return Response.json({ ok: true });
}
