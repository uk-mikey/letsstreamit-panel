#!/usr/bin/env tsx
/**
 * Checks for the AI section's success-reply parsing.
 *
 *   npx tsx scripts/verify-ai.ts
 *
 * The first release only proved the error path — a bad key correctly produced
 * “rejected the key”. That says nothing about a *good* answer. This script feeds
 * the providers' documented success replies (plus the shapes that differ in
 * practice: thinking blocks, content arrays, refusals, blocked prompts) into the
 * pure parsers in `src/lib/ai-response.ts` and asserts the text a customer would
 * actually see.
 *
 * Every fixture is labelled with the documentation page it came from, so a
 * provider changing its shape can be traced to the check that broke.
 */

import { AI_PROVIDERS, aiProvider, isAiProvider, parseAiProviders } from "../src/lib/ai-shared";
import {
  mergeSameRoleTurns,
  normalizeGeminiModel,
  parseActionProposal,
  parseAiResponse,
  parseAnthropicResponse,
  parseGeminiResponse,
  parseLookup,
  parseOpenAiResponse,
  startsLookup,
  streamError,
  streamTextDelta,
  stripDirectives,
} from "../src/lib/ai-response";
import {
  AI_RATE_LIMIT,
  AI_RATE_WINDOW_MS,
  checkAiRateLimit,
  resetAiRateLimits,
} from "../src/lib/ai-rate-limit";
import {
  PANEL_LICENSE_API_BASES,
  PANEL_LICENSE_HOME_URL,
  PANEL_LICENSE_SECONDARY_HOME_URL,
  PANEL_LICENSE_SERVERS,
  PanelLicenseError,
  isProPanelLicensePlan,
  licensePost,
  panelLicenseInfoFromActivation,
  panelLicenseInfoFromValidation,
  panelLicensePlan,
  panelLicenseWriteToken,
  panelLicenseReasonMessage,
  panelLicenseStatusUrl,
  panelLicenseTier,
  panelPlanUnlocksPro,
} from "../src/lib/panel-license";

let checks = 0;
let failures = 0;

function check(label: string, ok: boolean, detail?: unknown) {
  checks += 1;
  if (ok) {
    console.log(`  ok  ${label}`);
    return;
  }
  failures += 1;
  console.log(`  FAIL ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail).slice(0, 300)}`}`);
}

function section(title: string) {
  console.log(`\n${title}`);
}

/* ------------------------------------------------------------------ fixtures */

// https://platform.claude.com/docs/en/api/messages-examples — documented reply.
const ANTHROPIC_DOC = {
  id: "msg_01XFDUDYJgAACzvnptvVoYEL",
  type: "message",
  role: "assistant",
  content: [{ type: "text", text: "Hello!" }],
  model: "claude-opus-5-5",
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 12, output_tokens: 6 },
};

// A real reply from a model with extended thinking, plus two text blocks.
const ANTHROPIC_THINKING = {
  id: "msg_01ABC",
  type: "message",
  role: "assistant",
  content: [
    { type: "thinking", thinking: "The listener count is in the panel data.", signature: "abc" },
    { type: "redacted_thinking", data: "xyz" },
    { type: "text", text: "Station A is on air with 12 listeners.", citations: null },
    { type: "text", text: "Station B is stopped." },
  ],
  stop_reason: "end_turn",
};

// https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback
const ANTHROPIC_REFUSAL = {
  id: "msg_01XFUDYJgAACzvnptvVoYEL",
  type: "message",
  role: "assistant",
  model: "claude-fable-5",
  content: [],
  stop_reason: "refusal",
  stop_details: {
    type: "refusal",
    category: "cyber",
    explanation: "This request was declined because it could enable cyber harm.",
  },
  usage: { input_tokens: 412, output_tokens: 0 },
};

// https://developers.openai.com/api/reference/resources/chat/subresources/completions — documented reply.
const OPENAI_DOC = {
  id: "chatcmpl-B9MBs8CjcvOU2jLn4n570S5qMJKcT",
  object: "chat.completion",
  created: 1741569952,
  model: "gpt-4.1-mini",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: "Hello! How can I assist you today?",
        refusal: null,
        annotations: [],
      },
      logprobs: null,
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 19, completion_tokens: 10, total_tokens: 29 },
};

// A gateway that returns content as parts instead of a string.
const OPENAI_PARTS = {
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "Station A is live. " },
          { type: "text", text: "Station B is stopped." },
        ],
      },
      finish_reason: "stop",
    },
  ],
};

const OPENAI_REFUSAL = {
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: null, refusal: "I can't help with that request." },
      finish_reason: "stop",
    },
  ],
};

const OPENAI_FILTERED = {
  choices: [
    { index: 0, message: { role: "assistant", content: null, refusal: null }, finish_reason: "content_filter" },
  ],
};

// https://docs.x.ai/developers/rest-api-reference/inference/chat-completions — documented reply.
const GROK_DOC = {
  id: "a733959b-03c4-4944-b53a-af900075ba57",
  object: "chat.completion",
  created: 1743770302,
  model: "grok-3-mini",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: "101 multiplied by 3 equals 303.",
        reasoning_content: "First, the user asked: What is 101*3? 101 times 3 is 303.",
        refusal: null,
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 32, completion_tokens: 9, total_tokens: 135 },
};

// https://ai.google.dev/api/generate-content — documented reply.
const GEMINI_DOC = {
  candidates: [
    {
      content: { parts: [{ text: "Hello! How can I help you today?" }], role: "model" },
      finishReason: "STOP",
      index: 0,
    },
  ],
  usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 10, totalTokenCount: 19 },
  modelVersion: "gemini-2.5-flash",
};

// A thinking model: the reasoning part is marked `thought: true`.
const GEMINI_THINKING = {
  candidates: [
    {
      content: {
        parts: [
          { text: "Let me check the station data first.", thought: true, thoughtSignature: "sig" },
          { text: "Station A has 12 listeners. " },
          { text: "Station B is stopped." },
        ],
        role: "model",
      },
      finishReason: "STOP",
    },
  ],
};

// https://ai.google.dev/api/generate-content#PromptFeedback — blocked prompt, no candidates.
const GEMINI_BLOCKED = {
  promptFeedback: {
    blockReason: "SAFETY",
    safetyRatings: [{ category: "HARM_CATEGORY_DANGEROUS_CONTENT", probability: "HIGH" }],
  },
};

const GEMINI_BLOCKED_MESSAGE = {
  promptFeedback: {
    blockReason: "PROHIBITED_CONTENT",
    blockReasonMessage: "The prompt contains prohibited content.",
  },
};

// A candidate stopped by safety, with no content at all.
const GEMINI_CANDIDATE_SAFETY = {
  candidates: [{ finishReason: "SAFETY", safetyRatings: [{ category: "HARM_CATEGORY_HARASSMENT" }] }],
};

// -------------------------------------------------------------------- Claude

section("Claude · Anthropic Messages");

const anthropicDoc = parseAnthropicResponse(ANTHROPIC_DOC);
check("the documented reply reads as its text block", anthropicDoc.text === "Hello!", anthropicDoc);
check("its stop reason is kept", anthropicDoc.finishReason === "end_turn", anthropicDoc.finishReason);
check("and it is not a refusal", anthropicDoc.refusal === "");

const anthropicThinking = parseAnthropicResponse(ANTHROPIC_THINKING);
check(
  "thinking blocks are dropped, not shown as the answer",
  anthropicThinking.text === "Station A is on air with 12 listeners.\nStation B is stopped.",
  anthropicThinking.text
);
check(
  "and the reasoning text never reaches the customer",
  !anthropicThinking.text.includes("listener count is in the panel data")
);

const anthropicRefusal = parseAnthropicResponse(ANTHROPIC_REFUSAL);
check("a refusal is recognised from an empty 200 reply", anthropicRefusal.text === "" && anthropicRefusal.refusal.includes("cyber harm"), anthropicRefusal);
check("with the documented stop reason", anthropicRefusal.finishReason === "refusal");

const anthropicTruncated = parseAnthropicResponse({
  content: [{ type: "text", text: "Station A is on air" }],
  stop_reason: "max_tokens",
});
check("a truncated answer keeps the text it did produce", anthropicTruncated.text === "Station A is on air");

check("a body with no content does not throw", parseAnthropicResponse({}).text === "");
check("nor does a null body", parseAnthropicResponse(null).text === "");

// -------------------------------------------------------------- ChatGPT / Grok

section("ChatGPT · OpenAI Chat Completions");

const openaiDoc = parseOpenAiResponse(OPENAI_DOC);
check("the documented reply reads as message.content", openaiDoc.text === "Hello! How can I assist you today?", openaiDoc);
check("its finish reason is kept", openaiDoc.finishReason === "stop");
check("a null refusal is not a refusal", openaiDoc.refusal === "");

const openaiParts = parseOpenAiResponse(OPENAI_PARTS);
check(
  "content sent as parts is joined, not dropped",
  openaiParts.text === "Station A is live. Station B is stopped.",
  openaiParts.text
);

const openaiRefusal = parseOpenAiResponse(OPENAI_REFUSAL);
check("message.refusal is reported as a refusal", openaiRefusal.refusal.includes("can't help"), openaiRefusal);

const openaiFiltered = parseOpenAiResponse(OPENAI_FILTERED);
check("a content_filter stop is reported, not shown as empty", openaiFiltered.refusal.includes("content filter"), openaiFiltered);

const openaiLength = parseOpenAiResponse({
  choices: [{ message: { content: "Station A has 1" }, finish_reason: "length" }],
});
check("a length-limited answer keeps its partial text", openaiLength.text === "Station A has 1");

check("an empty choices array does not throw", parseOpenAiResponse({ choices: [] }).text === "");

section("Grok · xAI Chat Completions");

const grokDoc = parseOpenAiResponse(GROK_DOC);
check("the documented reply reads as message.content", grokDoc.text === "101 multiplied by 3 equals 303.", grokDoc);
check(
  "reasoning_content is not used as the answer",
  !grokDoc.text.includes("First, the user asked")
);
check("the shared OpenAI parser handles it", parseAiResponse("xai", GROK_DOC).text === grokDoc.text);

// --------------------------------------------------------------------- Gemini

section("Gemini · generateContent");

const geminiDoc = parseGeminiResponse(GEMINI_DOC);
check("the documented reply reads as candidates[0].content.parts", geminiDoc.text === "Hello! How can I help you today?", geminiDoc);
check("its finishReason is kept", geminiDoc.finishReason === "STOP");
check("and it is not a refusal", geminiDoc.refusal === "");

const geminiThinking = parseGeminiResponse(GEMINI_THINKING);
check(
  "thought parts are dropped and the text parts joined",
  geminiThinking.text === "Station A has 12 listeners. Station B is stopped.",
  geminiThinking.text
);
check("the thought text never reaches the customer", !geminiThinking.text.includes("check the station data"));

const geminiBlocked = parseGeminiResponse(GEMINI_BLOCKED);
check("a blocked prompt is a refusal, not an empty answer", geminiBlocked.text === "" && geminiBlocked.refusal.includes("SAFETY"), geminiBlocked);
const geminiBlockedMessage = parseGeminiResponse(GEMINI_BLOCKED_MESSAGE);
check(
  "blockReasonMessage is used when the provider sends one",
  geminiBlockedMessage.refusal.includes("prohibited content"),
  geminiBlockedMessage
);
const geminiSafety = parseGeminiResponse(GEMINI_CANDIDATE_SAFETY);
check("a SAFETY candidate with no content is a refusal", geminiSafety.refusal.includes("SAFETY"), geminiSafety);
check(
  "BLOCK_REASON_UNSPECIFIED is not treated as a block",
  parseGeminiResponse({ promptFeedback: { blockReason: "BLOCK_REASON_UNSPECIFIED" }, candidates: [{ content: { parts: [{ text: "fine" }] } }] }).text === "fine"
);

const geminiTruncated = parseGeminiResponse({
  candidates: [{ content: { parts: [{ text: "Station A is live" }] }, finishReason: "MAX_TOKENS" }],
});
check("a MAX_TOKENS answer keeps its partial text", geminiTruncated.text === "Station A is live");
check("an empty candidates array does not throw", parseGeminiResponse({}).text === "");

section("Model ids · what the URL can carry");

check("a models/ prefix is removed", normalizeGeminiModel("models/gemini-2.5-flash") === "gemini-2.5-flash");
check("the prefix is matched without case", normalizeGeminiModel("MODELS/gemini-2.5-pro") === "gemini-2.5-pro");
check("surrounding whitespace is trimmed", normalizeGeminiModel("  gemini-2.5-flash  ") === "gemini-2.5-flash");
check("a bare id is unchanged", normalizeGeminiModel("gemini-2.5-flash") === "gemini-2.5-flash");
check("an empty id stays empty", normalizeGeminiModel("") === "");

section("Messages · the shape every provider accepts");

const merged = mergeSameRoleTurns([
  { role: "user", content: "First try" },
  { role: "user", content: "Retry after an error" },
  { role: "assistant", content: "Answer" },
  { role: "user", content: "Follow-up" },
]);
check("two user turns in a row are joined", merged.length === 3 && merged[0].content === "First try\n\nRetry after an error", merged);
check("the answer stays where it was", merged[1].role === "assistant" && merged[1].content === "Answer");
check("and the follow-up is the last turn", merged[2].role === "user" && merged[2].content === "Follow-up");
check(
  "already-alternating turns are unchanged",
  mergeSameRoleTurns([
    { role: "user", content: "a" },
    { role: "assistant", content: "b" },
    { role: "user", content: "c" },
  ]).length === 3
);
check("the input array is not mutated", (() => {
  const input = [{ role: "user" as const, content: "a" }, { role: "user" as const, content: "b" }];
  mergeSameRoleTurns(input);
  return input.length === 2 && input[0].content === "a";
})());
check("an empty list stays empty", mergeSameRoleTurns([]).length === 0);

section("Look-ups · the model asks, the server fetches");

const lookup = parseLookup('[[lookup]]{"tool":"listener_series","args":{"stationId":"abc","days":7}}[[/lookup]]');
check("a station lookup is read", lookup?.tool === "listener_series" && lookup.args.days === 7, lookup);
check(
  "a library search is read",
  parseLookup('[[lookup]]{"tool":"library_search","args":{"query":"jazz"}}[[/lookup]]')?.tool === "library_search"
);
check(
  "an unknown tool is not a lookup",
  parseLookup('[[lookup]]{"tool":"delete_station","args":{}}[[/lookup]]') === null
);
check("broken JSON is not a lookup", parseLookup("[[lookup]]{nope[[/lookup]]") === null);
check(
  "a lookup after prose is not a lookup",
  parseLookup('Here you go. [[lookup]]{"tool":"station_detail","args":{"stationId":"abc"}}[[/lookup]]') === null
);
check("an unclosed block is still spotted", startsLookup('[[lookup]]{"tool":"station_detail"'));
check("a normal answer is not a lookup", !startsLookup("Station A is live."));

section("Directives · never shown to the customer");

check(
  "a lookup block is removed from the text",
  stripDirectives('Hello.\n[[lookup]]{"tool":"library_search","args":{"query":"x"}}[[/lookup]]\nBye.') === "Hello.\n\nBye."
);
const actionText = 'The AutoDJ needs your confirmation.\n[[action]]{"action":"autodj_restart","stationId":"abc"}[[/action]]';
check("the action block is removed", stripDirectives(actionText) === "The AutoDJ needs your confirmation.");
check("the action is read", parseActionProposal(actionText)?.action === "autodj_restart");
check(
  "an unknown action is refused",
  parseActionProposal('[[action]]{"action":"delete","stationId":"abc"}[[/action]]') === null
);
check("a missing station is refused", parseActionProposal('[[action]]{"action":"autodj_stop"}[[/action]]') === null);
check("plain text has no proposal", parseActionProposal("All good.") === null);

section("Streaming · one text delta at a time");

check(
  "anthropic text_delta",
  streamTextDelta("anthropic", { type: "content_block_delta", delta: { type: "text_delta", text: "Hi" } }) === "Hi"
);
check("anthropic start frames add no text", streamTextDelta("anthropic", { type: "message_start", message: {} }) === "");
check("openai delta content", streamTextDelta("openai", { choices: [{ delta: { content: "Hi" } }] }) === "Hi");
check("xai uses the same frame", streamTextDelta("xai", { choices: [{ delta: { content: "Hi" } }] }) === "Hi");
check(
  "gemini text parts are joined",
  streamTextDelta("gemini", { candidates: [{ content: { parts: [{ text: "Hi" }, { text: " there" }] } }] }) === "Hi there"
);
check(
  "gemini thought parts are dropped",
  streamTextDelta("gemini", { candidates: [{ content: { parts: [{ text: "thinking", thought: true }, { text: "answer" }] } }] }) === "answer"
);
check("a tool-only frame adds no text", streamTextDelta("openai", { choices: [{ delta: { tool_calls: [{ id: "x" }] } }] }) === "");
check("an in-stream error is read", streamError({ error: { message: "quota" } }) === "quota");
check("a normal frame has no error", streamError({ choices: [] }) === null);

section("Rate limit · a small budget per account");

resetAiRateLimits();
const t0 = 1_800_000_000_000;
let allowed = 0;
for (let i = 0; i < AI_RATE_LIMIT; i += 1) {
  if (checkAiRateLimit("acct-a", t0).ok) allowed += 1;
}
check(`the first ${AI_RATE_LIMIT} calls pass`, allowed === AI_RATE_LIMIT);

const refused = checkAiRateLimit("acct-a", t0);
check("the next call is refused", !refused.ok);
check("and it says how long to wait", !refused.ok && refused.retryAfterSeconds >= 1);
check("a second account has its own budget", checkAiRateLimit("acct-b", t0).ok);

resetAiRateLimits();
const firstCount = checkAiRateLimit("acct-c", t0);
const secondCount = checkAiRateLimit("acct-c", t0);
check(
  "remaining counts down",
  firstCount.ok && secondCount.ok && secondCount.remaining === AI_RATE_LIMIT - 2
);

resetAiRateLimits();
check("a new account starts at the full budget", (() => {
  const result = checkAiRateLimit("acct-e", t0);
  return result.ok && result.remaining === AI_RATE_LIMIT - 1;
})());

resetAiRateLimits();
for (let i = 0; i < AI_RATE_LIMIT; i += 1) checkAiRateLimit("acct-d", t0);
check("one millisecond before the window ends is still refused", !checkAiRateLimit("acct-d", t0 + AI_RATE_WINDOW_MS - 1).ok);
check("the next window passes", checkAiRateLimit("acct-d", t0 + AI_RATE_WINDOW_MS).ok);

resetAiRateLimits();
for (let i = 0; i < AI_RATE_LIMIT; i += 1) checkAiRateLimit("acct-f", t0);
const midway = checkAiRateLimit("acct-f", t0 + AI_RATE_WINDOW_MS / 2);
check("the wait is the rest of the window", !midway.ok && midway.retryAfterSeconds === 30);

section("Dispatch · one entry point for all four");

check("anthropic dispatches to its parser", parseAiResponse("anthropic", ANTHROPIC_DOC).text === "Hello!");
check("openai dispatches to the chat-completions parser", parseAiResponse("openai", OPENAI_DOC).text.startsWith("Hello!"));
check("xai uses the same parser", parseAiResponse("xai", GROK_DOC).text.startsWith("101"));
check("gemini dispatches to its parser", parseAiResponse("gemini", GEMINI_DOC).text.startsWith("Hello!"));

section("Free providers · Groq and OpenRouter answer with the OpenAI shape");

check("six providers are listed", AI_PROVIDERS.length === 6, AI_PROVIDERS.map((p) => p.id));
check("Groq is a provider", isAiProvider("groq"));
check("OpenRouter is a provider", isAiProvider("openrouter"));
check(
  "the two free providers are marked free",
  AI_PROVIDERS.filter((p) => p.free).map((p) => p.id).join(",") === "groq,openrouter"
);
check(
  "Groq suggests free models",
  (aiProvider("groq")?.models.length ?? 0) >= 3 &&
    aiProvider("groq")?.model === "openai/gpt-oss-120b",
  aiProvider("groq")?.models
);
check(
  "every OpenRouter suggestion is a free model",
  (aiProvider("openrouter")?.models ?? []).every(
    (m) => m === "openrouter/free" || m.endsWith(":free")
  ),
  aiProvider("openrouter")?.models
);
check(
  "both free providers use Chat Completions",
  aiProvider("groq")?.chatUrl === "https://api.groq.com/openai/v1/chat/completions" &&
    aiProvider("openrouter")?.chatUrl === "https://openrouter.ai/api/v1/chat/completions"
);
check("Groq reads an OpenAI reply", parseAiResponse("groq", OPENAI_DOC).text.startsWith("Hello!"));
check(
  "OpenRouter reads an OpenAI reply",
  parseAiResponse("openrouter", OPENAI_DOC).text.startsWith("Hello!")
);
check(
  "the allow-list can hold the free providers",
  parseAiProviders("groq,openrouter").join(",") === "groq,openrouter",
  parseAiProviders("groq,openrouter")
);
check("an unknown provider is still refused", !isAiProvider("free-llm"));

section("Pro plan · AI and Red5 Pro are for Pro licences");

check("Pro is Pro", isProPanelLicensePlan("Pro"));
check("case and a label do not matter", isProPanelLicensePlan("tier: PRO"));
check("Professional is Pro", isProPanelLicensePlan("Professional"));
check("an entitlement object is Pro", isProPanelLicensePlan('{"tier":"pro"}'));
check("Free is not Pro", !isProPanelLicensePlan("Free"));
check("Growth is not Pro", !isProPanelLicensePlan("Growth"));
check("the strict plan test says a missing plan is not a Pro plan", !isProPanelLicensePlan(null) && !isProPanelLicensePlan(""));
check(
  "but the gate treats an unreported plan as Pro, so a valid key is not locked out",
  panelPlanUnlocksPro(null) && panelPlanUnlocksPro(undefined) && panelPlanUnlocksPro("  ")
);
check("a reported Pro plan passes the gate", panelPlanUnlocksPro("Pro") && panelPlanUnlocksPro("Professional"));
check("a reported Free or Growth plan stays locked", !panelPlanUnlocksPro("Free") && !panelPlanUnlocksPro("Growth"));
check(
  "the plan is read from the licence details",
  panelLicensePlan([
    { label: "Status", value: "Active" },
    { label: "Plan", value: "Pro" },
  ]) === "Pro"
);
check(
  "an entitlement field counts too",
  panelLicensePlan([{ label: "Entitlements", value: "tier=pro" }]) === "tier=pro"
);
check(
  "a page without a plan says so",
  panelLicensePlan([{ label: "Product", value: "LetsStreamIt Panel" }]) === ""
);

check(
  "both licence servers are asked, primary first",
  PANEL_LICENSE_SERVERS.length === 2 &&
    PANEL_LICENSE_SERVERS[0] === PANEL_LICENSE_HOME_URL &&
    PANEL_LICENSE_SERVERS[1] === PANEL_LICENSE_SECONDARY_HOME_URL
);
check(
  "both servers expose the JSON API, primary first",
  PANEL_LICENSE_API_BASES.length === 2 &&
    PANEL_LICENSE_API_BASES[0] === `${PANEL_LICENSE_HOME_URL}/api/v1` &&
    PANEL_LICENSE_API_BASES[1] === `${PANEL_LICENSE_SECONDARY_HOME_URL}/api/v1`
);
check(
  "the second server has its own status form",
  panelLicenseStatusUrl(PANEL_LICENSE_SECONDARY_HOME_URL) ===
    `${PANEL_LICENSE_SECONDARY_HOME_URL}/license-status`
);
check(
  "an unknown server falls back to the primary status form",
  panelLicenseStatusUrl("https://example.com") === `${PANEL_LICENSE_HOME_URL}/license-status`
);

// The activation reply, in the shape the server's client example uses:
// license.product.name, activations_used, activation_limit, and the tier the
// key was issued with under entitlements.
const ACTIVATION = {
  license: {
    product: { name: "LetsStreamIt Panel" },
    entitlements: { tier: "pro", features: ["ai", "red5"] },
    expires_at: "2099-01-01T00:00:00.000Z",
  },
  activations_used: 1,
  activation_limit: 3,
};
const KEY = "LSI-00000-00000-00000-00000";
const activationInfo = panelLicenseInfoFromActivation(
  ACTIVATION,
  KEY,
  PANEL_LICENSE_HOME_URL
);
check("an activation names the server that accepted it", activationInfo.server === PANEL_LICENSE_HOME_URL);
check("it is active", activationInfo.status === "Active");
check("its plan comes from entitlements.tier", activationInfo.plan === "pro", activationInfo.plan);
check("its Pro gate passes", panelPlanUnlocksPro(activationInfo.plan));
check("its features are kept", activationInfo.features.join(",") === "ai,red5", activationInfo.features);
check(
  "its seats are shown",
  activationInfo.fields.some((field) => field.label === "Seats" && field.value === "1 of 3 in use"),
  activationInfo.fields
);
check("its expiry is shown", activationInfo.expiresAt?.startsWith("2099-01-01") === true, activationInfo.expiresAt);
check("the full key is not in its details", !JSON.stringify(activationInfo).includes(KEY));

const customerActivation = panelLicenseInfoFromActivation(
  {
    license: {
      product: { name: "LetStreamIt Pro License" },
      entitlements: { tier: "Pro" },
      customer_name: "Kim Jones",
      customer_email: "kim@example.com",
    },
  },
  KEY
);
check(
  "the customer name is read from the licence",
  customerActivation.customerName === "Kim Jones",
  customerActivation.customerName
);
check(
  "the customer email is read from the licence",
  customerActivation.customerEmail === "kim@example.com",
  customerActivation.customerEmail
);
check(
  "the customer is shown on the licence page",
  customerActivation.fields.some(
    (field) => field.label === "Customer" && field.value === "Kim Jones"
  ),
  customerActivation.fields
);
check(
  "a customer object beside the licence is read too",
  panelLicenseInfoFromActivation(
    {
      license: { product: { name: "LetsStreamIt Panel" } },
      customer: { name: "Ann Lee", email: "ann@example.com" },
    },
    KEY
  ).customerEmail === "ann@example.com"
);
check(
  "a validation that omits the customer keeps the saved one",
  panelLicenseInfoFromValidation(
    { valid: true, license: { product: { name: "LetsStreamIt Panel" } } },
    KEY,
    PANEL_LICENSE_HOME_URL,
    { customerName: "Kim Jones", customerEmail: "kim@example.com" }
  ).customerName === "Kim Jones"
);
check("the tier of a new key follows the licence plan", panelLicenseTier("Pro") === "pro");
check("a Free licence fixes a free tier", panelLicenseTier("Free") === "free");
check("spaces in a plan do not break the tier", panelLicenseTier("Pro Annual") === "pro-annual");
check("a licence with no plan fixes no tier", panelLicenseTier(null) === "" && panelLicenseTier("  ") === "");

const activationWithWriteToken = { ...ACTIVATION, write_token: "lsk_live_write_token_12345" };
check(
  "a write token beside the licence is read",
  panelLicenseWriteToken(activationWithWriteToken) === "lsk_live_write_token_12345",
  panelLicenseWriteToken(activationWithWriteToken)
);
const activationWithApiKey = {
  ...ACTIVATION,
  license: { ...ACTIVATION.license, api_key: "lsk_live_licence_key_12345" },
};
check(
  "a write token inside the licence is read",
  panelLicenseWriteToken(activationWithApiKey) === "lsk_live_licence_key_12345",
  panelLicenseWriteToken(activationWithApiKey)
);
const activationWithBareToken = { ...ACTIVATION, token: "lsk_live_bare_token_12345" };
check(
  "a bare token with the write prefix is read",
  panelLicenseWriteToken(activationWithBareToken) === "lsk_live_bare_token_12345",
  panelLicenseWriteToken(activationWithBareToken)
);
const activationWithLicenceToken = { ...ACTIVATION, token: "eyJhbGciOiJIUzI1NiJ9.payload.signature" };
check(
  "a bare token without the write prefix is not saved",
  panelLicenseWriteToken(activationWithLicenceToken) === ""
);
const activationWithKey = { ...ACTIVATION, token: KEY };
check("the licence key is never saved as a write token", panelLicenseWriteToken(activationWithKey) === "");

const freeInfo = panelLicenseInfoFromValidation(
  {
    valid: true,
    license: {
      product: { name: "LetsStreamIt Panel" },
      entitlements: { tier: "Free" },
    },
  },
  KEY
);
check("a valid reply that names Free is read", freeInfo.plan === "Free", freeInfo.plan);
check("and its Pro gate stays locked", !panelPlanUnlocksPro(freeInfo.plan));

const freeLicenseInfo = panelLicenseInfoFromValidation(
  {
    valid: true,
    license: {
      product: { name: "LetStreamIt Free License" },
      entitlements: { tier: "Free" },
    },
  },
  KEY
);
check("the server's Free Licence product unlocks the panel", freeLicenseInfo.status === "Active", freeLicenseInfo);
check("and keeps AI and Red5 Pro locked", !panelPlanUnlocksPro(freeLicenseInfo.plan));

const proLicenseInfo = panelLicenseInfoFromValidation(
  {
    valid: true,
    license: {
      product: { name: "LetStreamIt Pro License" },
      entitlements: { tier: "Pro" },
    },
  },
  KEY
);
check(
  "the server's Pro Licence product unlocks the Pro features",
  proLicenseInfo.plan === "Pro" && panelPlanUnlocksPro(proLicenseInfo.plan),
  proLicenseInfo.plan
);

const oldPanelProduct = panelLicenseInfoFromValidation(
  { valid: true, license: { product: { name: "LetsStreamIt Panel" } } },
  KEY
);
check("a key named the old way still unlocks the panel", oldPanelProduct.status === "Active");

const noPlanInfo = panelLicenseInfoFromValidation(
  { valid: true, license: { product: { name: "LetsStreamIt Panel" } } },
  KEY
);
check("a licence with no plan still unlocks the panel", noPlanInfo.plan === null);
check("and its Pro gate treats it as Pro", panelPlanUnlocksPro(noPlanInfo.plan));

const carriedInfo = panelLicenseInfoFromValidation(
  { valid: true, license: { features: ["ai"] } },
  KEY,
  PANEL_LICENSE_HOME_URL,
  {
    product: "LetsStreamIt Panel",
    plan: "pro",
    expiresAt: "2099-01-01T00:00:00.000Z",
    features: [],
  }
);
check(
  "a validation that omits product and plan keeps the saved ones",
  carriedInfo.plan === "pro" &&
    carriedInfo.fields.some((field) => field.label === "Product") &&
    carriedInfo.features.join(",") === "ai",
  carriedInfo
);

const lifetimeInfo = panelLicenseInfoFromValidation(
  {
    valid: true,
    license: {
      product: { name: "LetsStreamIt Panel" },
      entitlements: { tier: "pro" },
      expires_at: null,
    },
  },
  KEY,
  PANEL_LICENSE_HOME_URL,
  {
    product: "LetsStreamIt Panel",
    plan: "pro",
    expiresAt: "2099-01-01T00:00:00.000Z",
    features: [],
  }
);
check(
  "an explicit no-expiry reply does not keep the old expiry",
  lifetimeInfo.expiresAt === null,
  lifetimeInfo.expiresAt
);

function refusal(run: () => unknown): PanelLicenseError | null {
  try {
    run();
    return null;
  } catch (err) {
    return err instanceof PanelLicenseError ? err : null;
  }
}

const notFound = refusal(() =>
  panelLicenseInfoFromValidation({ valid: false, reason: "license_not_found" }, KEY)
);
check(
  "a 200 that says invalid is a refusal",
  notFound?.code === "rejected" && /No licence matches/.test(notFound.message),
  notFound?.message
);
const expired = refusal(() =>
  panelLicenseInfoFromValidation(
    {
      valid: true,
      license: {
        product: { name: "LetsStreamIt Panel" },
        expires_at: "2001-01-01T00:00:00Z",
      },
    },
    KEY
  )
);
check("an expired licence is refused", expired?.code === "rejected" && /expired/.test(expired.message), expired?.message);
const otherProduct = refusal(() =>
  panelLicenseInfoFromValidation(
    { valid: true, license: { product: { name: "Another Product" } } },
    KEY
  )
);
check(
  "a key for another product is refused",
  otherProduct?.code === "rejected" && /Another Product/.test(otherProduct.message),
  otherProduct?.message
);
const noProduct = refusal(() => panelLicenseInfoFromValidation({ valid: true, license: {} }, KEY));
check("a reply without a product is unverified", noProduct?.code === "unverified", noProduct?.code);
check("a seat limit is explained", /no free seats/.test(panelLicenseReasonMessage("activation_limit_reached")));
check("a revoked licence is explained", /no longer active/.test(panelLicenseReasonMessage("license_revoked")));
check("an unactivated install is explained", /not active on this panel/.test(panelLicenseReasonMessage("instance_not_activated")));

/* --------------------------------------------------------- the retry rules */

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function apiChecks() {
  const realFetch = globalThis.fetch;
  let calls: string[] = [];

  function mockFetch(handler: (index: number) => Response | Error) {
    calls = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push(url);
      const reply = handler(calls.length - 1);
      if (reply instanceof Error) throw reply;
      return reply;
    }) as typeof fetch;
  }

  try {
    mockFetch((index) =>
      index === 0
        ? jsonResponse(404, {
            error: { code: "license_not_found", message: "No license matches that key." },
          })
        : jsonResponse(200, { data: { ok: true } })
    );
    const moved = await licensePost<{ ok: boolean }>("/license/validate", {}, true);
    check(
      "a key unknown to the primary server is asked of the second",
      calls.length === 2 &&
        calls[1].startsWith(PANEL_LICENSE_SECONDARY_HOME_URL) &&
        moved.server === PANEL_LICENSE_SECONDARY_HOME_URL,
      calls
    );

    mockFetch((index) =>
      index === 0
        ? jsonResponse(500, { error: { message: "upstream failed" } })
        : jsonResponse(200, { data: { ok: true } })
    );
    const recovered = await licensePost<{ ok: boolean }>("/license/validate", {}, true);
    check(
      "a temporary server error moves to the second server",
      calls.length === 2 && recovered.server === PANEL_LICENSE_SECONDARY_HOME_URL
    );

    mockFetch((index) => {
      if (index === 0) return new TypeError("fetch failed");
      return jsonResponse(200, { data: { ok: true } });
    });
    const network = await licensePost<{ ok: boolean }>("/license/validate", {}, true);
    check(
      "a network failure moves to the second server",
      calls.length === 2 && network.server === PANEL_LICENSE_SECONDARY_HOME_URL
    );

    mockFetch((index) => {
      if (index === 0) {
        return jsonResponse(200, { data: { valid: false, reason: "license_not_found" } });
      }
      return jsonResponse(200, {
        data: { valid: true, license: { product: { name: "LetsStreamIt Panel" } } },
      });
    });
    const retried = await licensePost<{ valid: boolean }>("/license/validate", {}, true);
    check(
      "validation retries the other server when it says not found",
      calls.length === 2 && retried.server === PANEL_LICENSE_SECONDARY_HOME_URL
    );

    mockFetch(() =>
      jsonResponse(422, {
        error: { message: "license key must be at least 8 characters." },
      })
    );
    let badInput: unknown = null;
    try {
      await licensePost("/license/validate", {}, true);
    } catch (err) {
      badInput = err;
    }
    check(
      "a bad key is a final input error, not a retry",
      calls.length === 1 &&
        badInput instanceof PanelLicenseError &&
        badInput.code === "input" &&
        /at least 8/.test(badInput.message),
      badInput instanceof Error ? badInput.message : badInput
    );

    mockFetch(() => jsonResponse(429, { error: { message: "slow down" } }));
    let busy: unknown = null;
    try {
      await licensePost("/license/validate", {}, true);
    } catch (err) {
      busy = err;
    }
    check(
      "two busy servers end as unreachable",
      calls.length === 2 && busy instanceof PanelLicenseError && busy.code === "unreachable",
      busy instanceof Error ? busy.message : busy
    );

    mockFetch(() => new Response(null, { status: 204 }));
    const released = await licensePost("/license/deactivate", {}, false, true);
    check(
      "a 204 release counts as done",
      calls.length === 1 &&
        released.server === PANEL_LICENSE_HOME_URL &&
        released.data === undefined
    );
  } finally {
    globalThis.fetch = realFetch;
  }
}

async function main() {
  await apiChecks();
  console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
