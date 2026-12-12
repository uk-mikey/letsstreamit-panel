import type { AiProviderId } from "./ai-shared";

/**
 * Reading a provider's success reply.
 *
 * The four APIs all answer with JSON, but their success shapes differ in ways
 * that quietly break a real answer:
 *
 *   * Anthropic returns `content` as a list of blocks — `text`, but also
 *     `thinking`, `tool_use` and citation blocks. Only `text` blocks are the
 *     answer, joined in order; a refusal is HTTP 200 with an empty list and
 *     `stop_reason: "refusal"`.
 *   * OpenAI and xAI return `choices[0].message.content`. It is normally a
 *     string, but may be `null` when the model refused; xAI adds
 *     `reasoning_content`, which is the model's working, not the answer.
 *   * Gemini returns `candidates[0].content.parts[]`. Thinking models include
 *     parts marked `thought: true`, which must not be shown as the answer, and a
 *     blocked prompt is a 200 with no candidates and `promptFeedback.blockReason`.
 *
 * The functions here are pure: no fetch, no database, no clock. That is what
 * lets `scripts/verify-ai.ts` run them against recorded replies, including the
 * documented examples, instead of only exercising the error path.
 */

export type AiParsedReply = {
  /** The answer text, trimmed. Empty when the provider gave none. */
  text: string;
  /** The provider's own stop reason (`end_turn`, `stop`, `STOP`, …). */
  finishReason: string;
  /**
   * Why the provider declined, in its own words. Empty when it did not. A
   * refusal is a *successful* HTTP response, so it can only be found here.
   */
  refusal: string;
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function sentence(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** A content part that is a string, or an object carrying `text`. */
function partText(part: unknown): string {
  if (typeof part === "string") return part;
  const p = record(part);
  return p && typeof p.text === "string" ? p.text : "";
}

/** Anthropic Messages: `content[]` is the answer, `stop_reason` says why. */
export function parseAnthropicResponse(payload: unknown): AiParsedReply {
  const data = record(payload);
  const text = list(data?.content)
    .map(record)
    .filter((block): block is Record<string, unknown> => block !== null)
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => String(block.text))
    .join("\n")
    .trim();
  const finishReason = sentence(data?.stop_reason);
  const details = record(data?.stop_details);
  const refusal =
    finishReason === "refusal"
      ? sentence(details?.explanation) || "The provider declined this request."
      : "";
  return { text, finishReason, refusal };
}

/**
 * OpenAI Chat Completions, and xAI's compatible endpoint.
 *
 * `content` is a string in the documented shape. Some compatible gateways answer
 * with an array of parts, so both are read; `refusal` and
 * `finish_reason: "content_filter"` are reported rather than shown as a blank
 * answer.
 */
export function parseOpenAiResponse(payload: unknown): AiParsedReply {
  const data = record(payload);
  const choice = record(list(data?.choices)[0]);
  const message = record(choice?.message);
  const content = message?.content;
  const text = (
    typeof content === "string" ? content : list(content).map(partText).join("")
  ).trim();
  const finishReason = sentence(choice?.finish_reason);
  const refusal =
    sentence(message?.refusal) ||
    (finishReason === "content_filter" ? "The provider's content filter stopped this answer." : "");
  return { text, finishReason, refusal };
}

/**
 * Gemini `generateContent`.
 *
 * `thought: true` parts are the model's reasoning and are dropped. A blocked
 * prompt has no candidates at all, so `promptFeedback.blockReason` is the only
 * evidence that anything happened.
 */
export function parseGeminiResponse(payload: unknown): AiParsedReply {
  const data = record(payload);
  const feedback = record(data?.promptFeedback);
  const blockReason = sentence(feedback?.blockReason);
  if (blockReason && blockReason !== "BLOCK_REASON_UNSPECIFIED") {
    const detail = sentence(feedback?.blockReasonMessage);
    return {
      text: "",
      finishReason: "",
      refusal: detail || `the prompt was blocked (${blockReason})`,
    };
  }

  const candidate = record(list(data?.candidates)[0]);
  const content = record(candidate?.content);
  const text = list(content?.parts)
    .map(record)
    .filter((part): part is Record<string, unknown> => part !== null)
    .filter((part) => part.thought !== true && typeof part.text === "string")
    .map((part) => String(part.text))
    .join("")
    .trim();
  const finishReason = sentence(candidate?.finishReason);
  const refusal =
    !text && (finishReason === "SAFETY" || finishReason === "PROHIBITED_CONTENT")
      ? `the answer was blocked (${finishReason})`
      : "";
  return { text, finishReason, refusal };
}

export type ChatTurn = { role: "user" | "assistant"; content: string };

/**
 * Join consecutive turns with the same role.
 *
 * A failed question stays in the page and is followed by the next one, which
 * gives the provider two user turns in a row; Gemini rejects that outright, and
 * Anthropic silently merges them, so the two providers would disagree about the
 * same conversation. Merging here makes every provider see the same shape.
 */
export function mergeSameRoleTurns(turns: ChatTurn[]): ChatTurn[] {
  const out: ChatTurn[] = [];
  for (const turn of turns) {
    const last = out[out.length - 1];
    if (last && last.role === turn.role) {
      last.content = `${last.content}\n\n${turn.content}`;
    } else {
      out.push({ ...turn });
    }
  }
  return out;
}

/* ------------------------------------------------------------ directives */

/**
 * The model cannot call a function by itself, so it asks for data with a short
 * marker block. The server reads it, looks the data up, and asks again. One
 * protocol works for all four providers and for the non-streaming chat; the
 * streaming path turns look-ups off, because a marker would otherwise reach the
 * reader before the server could act on it.
 */
export type AiLookup = {
  tool: "station_detail" | "listener_series" | "library_search";
  args: Record<string, unknown>;
};

const LOOKUP_OPEN = "[[lookup]]";
const LOOKUP_CLOSE = "[[/lookup]]";

/** Read a lookup request from the start of a reply, or null when there is none. */
export function parseLookup(text: string): AiLookup | null {
  const start = text.trimStart();
  if (!start.startsWith(LOOKUP_OPEN)) return null;
  const end = start.indexOf(LOOKUP_CLOSE);
  if (end < 0) return null;
  let json: unknown;
  try {
    json = JSON.parse(start.slice(LOOKUP_OPEN.length, end).trim());
  } catch {
    return null;
  }
  const tool = (json as { tool?: unknown })?.tool;
  const args = (json as { args?: unknown })?.args;
  if (tool !== "station_detail" && tool !== "listener_series" && tool !== "library_search") return null;
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  return { tool, args: args as Record<string, unknown> };
}

/** True when a reply starts a lookup block, even an unfinished one. */
export function startsLookup(text: string): boolean {
  return text.trimStart().startsWith(LOOKUP_OPEN);
}

/** Remove directive blocks so a customer never sees the protocol. */
export function stripDirectives(text: string): string {
  return text
    .replace(/\[\[lookup\]\][\s\S]*?\[\[\/lookup\]\]/g, "")
    .replace(/\[\[action\]\][\s\S]*?\[\[\/action\]\]/g, "")
    .trim();
}

/** Actions the assistant may propose. A person still clicks Confirm. */
export type AiActionProposal = {
  action: "autodj_start" | "autodj_stop" | "autodj_restart";
  stationId: string;
};

/** Read an action proposal from anywhere in a reply, or null. */
export function parseActionProposal(text: string): AiActionProposal | null {
  const match = /\[\[action\]\]([\s\S]*?)\[\[\/action\]\]/.exec(text);
  if (!match) return null;
  let json: unknown;
  try {
    json = JSON.parse(match[1].trim());
  } catch {
    return null;
  }
  const action = (json as { action?: unknown })?.action;
  const stationId = (json as { stationId?: unknown })?.stationId;
  if (action !== "autodj_start" && action !== "autodj_stop" && action !== "autodj_restart") return null;
  if (typeof stationId !== "string" || !stationId.trim()) return null;
  return { action, stationId: stationId.trim() };
}

/* --------------------------------------------------------------- streaming */

/** The text carried by one server-sent event, for each provider's shape. */
export function streamTextDelta(provider: AiProviderId, payload: unknown): string {
  if (provider === "anthropic") {
    const event = payload as { type?: string; delta?: { type?: string; text?: unknown } };
    return event.type === "content_block_delta" && event.delta?.type === "text_delta" && typeof event.delta.text === "string"
      ? event.delta.text
      : "";
  }
  if (provider === "gemini") {
    const event = payload as { candidates?: { content?: { parts?: { text?: unknown; thought?: boolean }[] } }[] };
    const parts = event.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return "";
    return parts
      .filter((part) => !part.thought && typeof part.text === "string")
      .map((part) => part.text as string)
      .join("");
  }
  const event = payload as { choices?: { delta?: { content?: unknown } }[] };
  const content = event.choices?.[0]?.delta?.content;
  return typeof content === "string" ? content : "";
}

/** An error frame some providers send inside a 200 stream. */
export function streamError(payload: unknown): string | null {
  const event = payload as { error?: { message?: unknown } | string };
  if (typeof event.error === "string") return event.error;
  if (event.error && typeof event.error === "object" && typeof event.error.message === "string") {
    return event.error.message;
  }
  return null;
}

export function parseAiResponse(provider: AiProviderId, payload: unknown): AiParsedReply {
  if (provider === "anthropic") return parseAnthropicResponse(payload);
  if (provider === "gemini") return parseGeminiResponse(payload);
  return parseOpenAiResponse(payload);
}

/**
 * Gemini takes a bare model id in the URL. Its docs and console show ids with a
 * `models/` prefix, and pasting one produced `models/models/…` and a 404 — a
 * valid model refused before the request ever left the panel.
 */
export function normalizeGeminiModel(model: string): string {
  return String(model ?? "")
    .trim()
    .replace(/^models\//i, "")
    .trim();
}
