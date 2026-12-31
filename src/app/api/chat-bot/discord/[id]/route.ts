import { NextRequest } from "next/server";
import { isUuid } from "@/lib/studio-shared";
import {
  inboundContext,
  parseBotCommand,
  safeRunBotCommand,
  verifyDiscordSignature,
} from "@/lib/chat-bot";

export const dynamic = "force-dynamic";

/** Discord answers fast or shows "application did not respond"; keep replies inside that. */
const REPLY_DEADLINE_MS = 2500;

/**
 * Discord interactions endpoint for one station's DJ bot.
 *
 * Every request is signed by Discord with the application's Ed25519 key over
 * `timestamp + body`, so the signature is checked against the raw body before
 * anything is parsed. Type 1 is Discord's endpoint verification (PING); type 2
 * is a slash command. Other interaction types are not used by this bot.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return Response.json({ error: "invalid request signature" }, { status: 401 });
  const config = await inboundContext(id, "discord");
  if (!config || !config.bot.discordPublicKey) {
    return Response.json({ error: "invalid request signature" }, { status: 401 });
  }
  const { station, bot } = config;

  const raw = await req.text();
  const signature = req.headers.get("x-signature-ed25519");
  const timestamp = req.headers.get("x-signature-timestamp");
  if (!verifyDiscordSignature(bot.discordPublicKey, signature, timestamp, raw)) {
    return Response.json({ error: "invalid request signature" }, { status: 401 });
  }

  let body: { type?: unknown; data?: { name?: unknown } };
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  // PING: Discord's check that the endpoint URL and public key match.
  if (body.type === 1) return Response.json({ type: 1 });

  if (body.type !== 2) return Response.json({ error: "Unsupported interaction type." }, { status: 400 });
  const name = typeof body.data?.name === "string" ? body.data.name : "";
  const command = parseBotCommand(name);

  const reply = command
    ? await Promise.race([
        safeRunBotCommand(station, command),
        new Promise<string>((resolve) => {
          const timer = setTimeout(() => resolve("⚠️ The station did not answer in time. Try again."), REPLY_DEADLINE_MS);
          // Do not hold the process open for a timer that lost the race.
          (timer as unknown as { unref?: () => void }).unref?.();
        }),
      ])
    : "Unknown command. Type /help for the list.";

  return Response.json({
    type: 4,
    data: { content: reply.slice(0, 1900), allowed_mentions: { parse: [] } },
  });
}
