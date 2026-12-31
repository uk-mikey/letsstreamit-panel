/**
 * DJ chat bots (Discord and Telegram): the station's chat room, turned into a
 * remote control.
 *
 * DJs already live in a Discord server or a Telegram group, so the panel meets
 * them there: `/nowplaying`, `/listeners`, `/queue`, `/skip` and `/help` answer
 * from the same helpers the dashboard uses. The panel never polls the chat
 * providers — Telegram delivers updates to its webhook, Discord posts
 * interactions to its endpoint, and both are authenticated by the credential
 * the provider itself signs with (a secret header or an Ed25519 signature).
 *
 * The outgoing half is one message per go-live: `tickChatBot` compares each
 * station's status with the last status the bot saw and announces the change
 * into the running state only. A bot saved while the station is already live
 * therefore announces nothing until the station restarts.
 */
import crypto from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { boolean, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { NextRequest } from "next/server";
import { db } from "./db";
import { stations } from "./schema";
import { getNowPlaying } from "./nowplaying";
import { engineCommand, queueSnapshot } from "./radio-tools";
import { getSettings } from "./settings";
import { assertPublicHttpUrl } from "./net-guard";
import { panelOrigin } from "./panel-origin";

export const stationChatBots = pgTable(
  "station_chat_bots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(), // 'telegram' | 'discord'
    enabled: boolean("enabled").notNull().default(true),
    telegramBotToken: text("telegram_bot_token").notNull().default(""),
    telegramChatId: text("telegram_chat_id").notNull().default(""),
    telegramSecret: text("telegram_secret").notNull().default(""),
    discordApplicationId: text("discord_application_id").notNull().default(""),
    discordPublicKey: text("discord_public_key").notNull().default(""),
    discordBotToken: text("discord_bot_token").notNull().default(""),
    discordWebhookUrl: text("discord_webhook_url").notNull().default(""),
    lastStatus: text("last_status").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [uniqueIndex("station_chat_bots_station_platform_uq").on(t.stationId, t.platform)]
);

export type ChatBotRow = typeof stationChatBots.$inferSelect;
export type ChatPlatform = "telegram" | "discord";
export type BotStation = typeof stations.$inferSelect;

export const BOT_COMMANDS = ["help", "nowplaying", "listeners", "queue", "skip"] as const;
export type BotCommand = (typeof BOT_COMMANDS)[number];

/** What the card shows about one configured bot. Never a secret in full. */
export type ChatBotView = {
  platform: ChatPlatform;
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

function hintOf(value: string): string {
  const v = value.trim();
  if (!v) return "";
  return v.length <= 4 ? "••••" : `…${v.slice(-4)}`;
}

export function chatBotView(row: ChatBotRow): ChatBotView {
  const token = row.platform === "telegram" ? row.telegramBotToken : row.discordBotToken;
  return {
    platform: row.platform === "telegram" ? "telegram" : "discord",
    enabled: row.enabled,
    tokenSaved: token.length > 0,
    tokenHint: hintOf(token),
    chatId: row.telegramChatId,
    secretSaved: row.telegramSecret.length > 0,
    applicationId: row.discordApplicationId,
    publicKey: row.discordPublicKey,
    webhookSaved: row.discordWebhookUrl.length > 0,
    webhookHint: hintOf(row.discordWebhookUrl.split("/").pop() || ""),
  };
}

/* --------------------------------------------------------------------------
 * Credential formats
 * -------------------------------------------------------------------------- */

/** Telegram bot tokens are `<bot id>:<secret>`; cap the length, keep it loose. */
export function validTelegramToken(token: string): boolean {
  return /^\d{6,15}:[A-Za-z0-9_-]{20,100}$/.test(token);
}

/** A numeric chat id (`-100…` for channels and supergroups) or a public @name. */
export function validTelegramChat(chat: string): boolean {
  return /^-?\d{1,20}$/.test(chat) || /^@[A-Za-z0-9_]{5,32}$/.test(chat);
}

/** Discord snowflakes are 17–20 decimal digits. */
export function validDiscordId(id: string): boolean {
  return /^\d{17,20}$/.test(id);
}

/** Discord interaction public keys are 32 bytes, written as 64 hex characters. */
export function validDiscordPublicKey(key: string): boolean {
  return /^[0-9a-f]{64}$/i.test(key);
}

/** Only Discord's own webhook URLs: the panel is asked to POST to them. */
export function validDiscordWebhook(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      (parsed.hostname === "discord.com" ||
        parsed.hostname === "discordapp.com" ||
        parsed.hostname === "ptb.discord.com" ||
        parsed.hostname === "canary.discord.com") &&
      /^\/api\/(v\d+\/)?webhooks\/\d{17,20}\/[\w-]{20,}$/.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

/** The bot token used for registering application commands. */
export function validDiscordBotToken(token: string): boolean {
  return /^[A-Za-z0-9_.-]{20,200}$/.test(token);
}

/** Constant-time compare for the Telegram secret header. */
export function secretMatches(expected: string, given: string | null | undefined): boolean {
  if (!expected || !given) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(given, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function newTelegramSecret(): string {
  return crypto.randomBytes(32).toString("hex");
}

/* --------------------------------------------------------------------------
 * Discord request signatures
 * -------------------------------------------------------------------------- */

/**
 * Verify a Discord interaction signature (Ed25519 over `timestamp + body`).
 *
 * Node builds an SPKI key object from the raw 32-byte public key by prefixing
 * the fixed Ed25519 DER header. `crypto.verify(null, …)` selects Ed25519 from
 * the key itself. Anything malformed is simply "not verified".
 */
export function verifyDiscordSignature(
  publicKeyHex: string,
  signatureHex: string | null | undefined,
  timestamp: string | null | undefined,
  body: string
): boolean {
  try {
    if (!validDiscordPublicKey(publicKeyHex)) return false;
    if (!signatureHex || !/^[0-9a-f]{128}$/i.test(signatureHex)) return false;
    if (!timestamp || timestamp.length > 64) return false;
    const key = crypto.createPublicKey({
      key: Buffer.from("302a300506032b6570032100" + publicKeyHex, "hex"),
      format: "der",
      type: "spki",
    });
    return crypto.verify(
      null,
      Buffer.concat([Buffer.from(timestamp, "utf8"), Buffer.from(body, "utf8")]),
      key,
      Buffer.from(signatureHex, "hex")
    );
  } catch {
    return false;
  }
}

/* --------------------------------------------------------------------------
 * Commands
 * -------------------------------------------------------------------------- */

/**
 * Recognise a bot command in a chat message. Telegram writes `/skip@MyBot`
 * when the bot shares a group with other bots; Discord slash commands arrive as
 * a bare command name, which is accepted here too so both platforms share one
 * parser.
 */
export function parseBotCommand(text: string): BotCommand | null {
  const match = /^\s*\/?([a-z]+)(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.exec(text);
  if (!match) return null;
  const name = match[1].toLowerCase();
  return (BOT_COMMANDS as readonly string[]).includes(name) ? (name as BotCommand) : null;
}

function commandHelp(): string {
  return [
    "Commands:",
    "/nowplaying — the track on air",
    "/listeners — how many listeners are tuned in",
    "/queue — the tracks waiting in the priority queue",
    "/skip — skip the current AutoDJ track",
    "/help — this list",
  ].join("\n");
}

function describeTrack(np: Awaited<ReturnType<typeof getNowPlaying>>): string {
  if (!np.online) return "The stream engine is not answering right now.";
  if (np.sourceConnected === false) return "The station is on air, but nothing is publishing to it right now.";
  const title = (np.title || "").trim();
  const artist = (np.artist || "").trim();
  if (artist && title && !title.toLowerCase().includes(artist.toLowerCase())) return `${artist} — ${title}`;
  return title || "Nothing is playing yet.";
}

/**
 * Run one command against a station and return the reply text.
 *
 * Every command but `skip` is read-only. `skip` sends the same `panel.advance`
 * command the dashboard's Skip button sends, so it works only while the AutoDJ
 * is running and its control socket is reachable.
 */
export async function runBotCommand(station: BotStation, command: BotCommand): Promise<string> {
  if (command === "help") return commandHelp();
  if (command === "nowplaying") {
    const np = await getNowPlaying(station);
    return `🎵 ${station.name}: ${describeTrack(np)}`;
  }
  if (command === "listeners") {
    const np = await getNowPlaying(station);
    if (np.listeners === null) return "The engine did not answer the listener count. Try again in a moment.";
    const count = np.listeners;
    const onAir = station.status === "running";
    return `🎧 ${count} ${count === 1 ? "listener" : "listeners"} on ${station.name} (${onAir ? "on air" : "off air"}).`;
  }
  if (command === "queue") {
    const items = await queueSnapshot(station.id);
    if (items.length === 0) return "The priority queue is empty. The AutoDJ plays from its playlist rotation.";
    const lines = items.slice(0, 10).map((item, i) => {
      const who = item.artist ? `${item.artist} — ` : "";
      return `${i + 1}. ${who}${item.title}`;
    });
    const more = items.length > 10 ? `\n…and ${items.length - 10} more.` : "";
    return `Up next (${items.length} queued):\n${lines.join("\n")}${more}`;
  }
  // skip
  const result = await engineCommand(station.id, "panel.advance");
  if (!result.includes("Done.")) throw new Error(result || "The AutoDJ refused to skip the track.");
  return "⏭️ Skipped the current AutoDJ track.";
}

/** The same reply path for both platforms, with every error turned into text. */
export async function safeRunBotCommand(station: BotStation, command: BotCommand): Promise<string> {
  try {
    return await runBotCommand(station, command);
  } catch (err) {
    return `⚠️ ${(err as Error).message || "The command failed."}`;
  }
}

/* --------------------------------------------------------------------------
 * Outbound calls (Telegram Bot API, Discord webhook)
 * -------------------------------------------------------------------------- */

const HTTP_TIMEOUT_MS = 8000;

async function readError(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { description?: string; message?: string; error?: string };
    return data.description || data.message || data.error || `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

export async function telegramCall(
  token: string,
  method: string,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; error?: string }> {
  if (!validTelegramToken(token)) return { ok: false, error: "The Telegram bot token is not valid." };
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
    if (!res.ok || !data?.ok) return { ok: false, error: data?.description || `Telegram answered HTTP ${res.status}.` };
    return { ok: true };
  } catch (err) {
    const name = (err as Error).name;
    return {
      ok: false,
      error: name === "TimeoutError" ? "Telegram did not answer in time." : "The panel cannot reach Telegram.",
    };
  }
}

export function telegramSendMessage(token: string, chatId: string, text: string) {
  return telegramCall(token, "sendMessage", {
    chat_id: chatId,
    text: text.slice(0, 4000),
    disable_web_page_preview: true,
  });
}

/** Point Telegram at this panel's inbound route, with the stored secret header. */
export function telegramSetWebhook(token: string, url: string, secret: string) {
  return telegramCall(token, "setWebhook", {
    url,
    secret_token: secret,
    allowed_updates: ["message"],
  });
}

export function telegramDeleteWebhook(token: string) {
  return telegramCall(token, "deleteWebhook", { drop_pending_updates: true });
}

export async function postDiscordWebhook(url: string, content: string): Promise<{ ok: boolean; error?: string }> {
  const allowed = await assertPublicHttpUrl(url);
  if (!allowed.ok) return { ok: false, error: allowed.error };
  try {
    const res = await fetch(allowed.value, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: content.slice(0, 1900), allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, error: `Discord answered: ${await readError(res)}` };
    return { ok: true };
  } catch (err) {
    const name = (err as Error).name;
    return {
      ok: false,
      error: name === "TimeoutError" ? "Discord did not answer in time." : "The panel cannot reach Discord.",
    };
  }
}

/**
 * Put the slash commands on the Discord application so they appear in the
 * server's command picker. Needs the bot token (the developer portal has no
 * screen for this — it is an API call).
 */
export async function registerDiscordCommands(
  applicationId: string,
  botToken: string
): Promise<{ ok: boolean; error?: string }> {
  const descriptions: Record<BotCommand, string> = {
    help: "List the station bot commands",
    nowplaying: "Show the track on air",
    listeners: "Show the current listener count",
    queue: "Show the tracks waiting in the priority queue",
    skip: "Skip the current AutoDJ track",
  };
  try {
    const res = await fetch(`https://discord.com/api/v10/applications/${applicationId}/commands`, {
      method: "PUT",
      headers: { Authorization: `Bot ${botToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(BOT_COMMANDS.map((name) => ({ name, type: 1, description: descriptions[name] }))),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, error: `Discord answered: ${await readError(res)}` };
    return { ok: true };
  } catch (err) {
    const name = (err as Error).name;
    return {
      ok: false,
      error: name === "TimeoutError" ? "Discord did not answer in time." : "The panel cannot reach Discord.",
    };
  }
}

/* --------------------------------------------------------------------------
 * Go-live announcements
 * -------------------------------------------------------------------------- */

/** The panel's public origin when no request is at hand (scheduler tick). */
export async function configuredPanelUrl(): Promise<string> {
  const env = (process.env.APP_URL || "").trim().replace(/\/+$/, "");
  if (env) return env;
  const saved = await getSettings(["app_url", "domain_name", "public_ip"]);
  const app = (saved.app_url || "").trim().replace(/\/+$/, "");
  if (app) return app;
  const domain = (saved.domain_name || "").trim();
  if (domain) return /^https?:\/\//i.test(domain) ? domain.replace(/\/+$/, "") : `https://${domain}`;
  const ip = (saved.public_ip || "").trim();
  if (ip) return `http://${ip}:${process.env.PORT || "3000"}`;
  return panelOrigin(null);
}

/** The origin the owner's browser reached this panel on (for webhook URLs). */
export function requestOrigin(req: NextRequest): string {
  const env = (process.env.APP_URL || "").trim().replace(/\/+$/, "");
  if (env) return env;
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  if (host) {
    const forwarded = (req.headers.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
    const proto = forwarded === "http" || forwarded === "https" ? forwarded : req.nextUrl.protocol.replace(":", "");
    return `${proto}://${host.split(",")[0].trim()}`;
  }
  return panelOrigin(null);
}

export function telegramWebhookUrl(origin: string, stationId: string): string {
  return `${origin}/api/chat-bot/telegram/${stationId}`;
}

export function discordInteractionsUrl(origin: string, stationId: string): string {
  return `${origin}/api/chat-bot/discord/${stationId}`;
}

async function announceLive(bot: ChatBotRow, station: BotStation): Promise<void> {
  const base = await configuredPanelUrl();
  const page = `${base}/s/${station.slug || station.id}`;
  const text = `🔴 ${station.name} is live now: ${page}`;
  if (bot.platform === "telegram") {
    if (!bot.telegramBotToken || !bot.telegramChatId) return;
    const sent = await telegramSendMessage(bot.telegramBotToken, bot.telegramChatId, text);
    if (!sent.ok) console.error(`[chat-bot] telegram announce failed for ${station.id}: ${sent.error}`);
  } else if (bot.platform === "discord") {
    if (!bot.discordWebhookUrl) return;
    const sent = await postDiscordWebhook(bot.discordWebhookUrl, text);
    if (!sent.ok) console.error(`[chat-bot] discord announce failed for ${station.id}: ${sent.error}`);
  }
}

/**
 * One scheduler pass: announce stations that just went live to their linked
 * chats. Errors stay in the log for one station and never stop the pass.
 * The lead wires this into src/lib/scheduler.ts.
 */
export async function tickChatBot(): Promise<void> {
  let bots: ChatBotRow[] = [];
  try {
    bots = await db().select().from(stationChatBots).where(eq(stationChatBots.enabled, true));
  } catch (err) {
    console.error("[chat-bot] could not read bot settings:", (err as Error).message);
    return;
  }
  if (bots.length === 0) return;
  for (const bot of bots) {
    try {
      const [station] = await db().select().from(stations).where(eq(stations.id, bot.stationId)).limit(1);
      if (!station) continue;
      if (bot.lastStatus === station.status) continue;
      await db()
        .update(stationChatBots)
        .set({ lastStatus: station.status, updatedAt: new Date() })
        .where(eq(stationChatBots.id, bot.id));
      if (station.status === "running" && bot.lastStatus !== "running") await announceLive(bot, station);
    } catch (err) {
      console.error(`[chat-bot] station ${bot.stationId} (${bot.platform}):`, (err as Error).message);
    }
  }
}

/* --------------------------------------------------------------------------
 * Storage helpers
 * -------------------------------------------------------------------------- */

export async function listChatBots(stationId: string): Promise<ChatBotRow[]> {
  return db().select().from(stationChatBots).where(eq(stationChatBots.stationId, stationId));
}

export async function getChatBot(stationId: string, platform: ChatPlatform): Promise<ChatBotRow | null> {
  const rows = await db()
    .select()
    .from(stationChatBots)
    .where(and(eq(stationChatBots.stationId, stationId), eq(stationChatBots.platform, platform)))
    .limit(1);
  return rows[0] ?? null;
}

/** What the inbound webhook routes need: the station and its enabled bot row. */
export async function inboundContext(
  stationId: string,
  platform: ChatPlatform
): Promise<{ station: BotStation; bot: ChatBotRow } | null> {
  const [station] = await db().select().from(stations).where(eq(stations.id, stationId)).limit(1);
  if (!station) return null;
  const bot = await getChatBot(station.id, platform);
  if (!bot || !bot.enabled) return null;
  return { station, bot };
}
