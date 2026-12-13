/**
 * The AI section, shared by the server and the browser.
 *
 * A customer brings their own key from one of six providers and asks the panel
 * questions about their stations. The panel calls the provider directly with
 * that key; it has no AI account of its own and pays for no tokens. Two of the
 * providers, Groq and OpenRouter, have free plans, so a customer can start
 * without a bill.
 *
 * This module is the catalogue: who the providers are, the default model each
 * one answers on, what an allowed-provider setting means, and the prompt
 * examples the page offers. It imports nothing, so a client component can use it
 * — and the server and the page cannot describe two different lists.
 */

export type AiProviderId = "anthropic" | "openai" | "gemini" | "xai" | "groq" | "openrouter";

export type AiProvider = {
  id: AiProviderId;
  /** The product name a customer recognises. */
  label: string;
  company: string;
  /** Used when the account has stored no model of its own. */
  model: string;
  /** Suggestions for the model field; any model id the provider accepts works. */
  models: string[];
  /** The Chat Completions endpoint, for the OpenAI-compatible providers. */
  chatUrl?: string;
  /** True when the provider has a free plan or free models. */
  free?: boolean;
  /** Example shape of a key, so a paste of the wrong thing is obvious. */
  keyPlaceholder: string;
  /** Where the customer creates a key. */
  keyUrl: string;
  /** One sentence about the key. */
  note: string;
};

/** A provider plus whether this panel allows it — what the page renders. */
export type AiProviderOption = AiProvider & { allowed: boolean };

/** What a stored key looks like outside the server. Never the key itself. */
export type AiCredentialView = {
  provider: AiProviderId;
  providerLabel: string;
  model: string;
  /** The last four characters, so the owner can tell two keys apart. */
  keyHint: string;
  lastUsedAt: string | null;
  updatedAt: string;
};

export const AI_PROVIDERS: AiProvider[] = [
  {
    id: "anthropic",
    label: "Claude",
    company: "Anthropic",
    model: "claude-sonnet-4-5",
    models: ["claude-sonnet-4-5", "claude-opus-4-1", "claude-haiku-4-5"],
    keyPlaceholder: "sk-ant-…",
    keyUrl: "https://console.anthropic.com/settings/keys",
    note: "An Anthropic API key. Claude answers with the Anthropic Messages API.",
  },
  {
    id: "openai",
    label: "ChatGPT",
    company: "OpenAI",
    model: "gpt-4.1-mini",
    models: ["gpt-4.1-mini", "gpt-4.1", "gpt-4o-mini"],
    chatUrl: "https://api.openai.com/v1/chat/completions",
    keyPlaceholder: "sk-…",
    keyUrl: "https://platform.openai.com/api-keys",
    note: "An OpenAI API key. ChatGPT models answer with the OpenAI Chat Completions API.",
  },
  {
    id: "gemini",
    label: "Gemini",
    company: "Google",
    model: "gemini-2.5-flash",
    models: ["gemini-2.5-flash", "gemini-2.5-pro"],
    keyPlaceholder: "AIza…",
    keyUrl: "https://aistudio.google.com/app/apikey",
    note: "A Google AI Studio key. Gemini answers with the Generative Language API.",
  },
  {
    id: "xai",
    label: "Grok",
    company: "xAI",
    model: "grok-3-mini",
    models: ["grok-3-mini", "grok-3", "grok-4"],
    chatUrl: "https://api.x.ai/v1/chat/completions",
    keyPlaceholder: "xai-…",
    keyUrl: "https://console.x.ai/",
    note: "An xAI API key. Grok answers with the xAI Chat Completions API.",
  },
  {
    id: "groq",
    label: "Groq (free)",
    company: "Groq",
    model: "openai/gpt-oss-120b",
    models: ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"],
    chatUrl: "https://api.groq.com/openai/v1/chat/completions",
    free: true,
    keyPlaceholder: "gsk_…",
    keyUrl: "https://console.groq.com/keys",
    note: "A free Groq API key. Its free plan allows a limited number of requests and tokens each day.",
  },
  {
    id: "openrouter",
    label: "OpenRouter (free)",
    company: "OpenRouter",
    model: "openrouter/free",
    models: [
      "openrouter/free",
      "meta/muse-ember-1.1:free",
      "google/gemma-4-31b-it:free",
      "nvidia/nemotron-3-ultra-550b-a55b:free",
    ],
    chatUrl: "https://openrouter.ai/api/v1/chat/completions",
    free: true,
    keyPlaceholder: "sk-or-v1-…",
    keyUrl: "https://openrouter.ai/keys",
    note: "An OpenRouter API key. Its :free models cost nothing, and the free plan allows a small number of requests each day.",
  },
];

export function isAiProvider(value: unknown): value is AiProviderId {
  return AI_PROVIDERS.some((p) => p.id === value);
}

export function aiProvider(id: string): AiProvider | null {
  return AI_PROVIDERS.find((p) => p.id === id) ?? null;
}

export function aiProviderLabel(id: string): string {
  return aiProvider(id)?.label ?? id;
}

/** The providers an administrator allows, in catalogue order. */
export function parseAiProviders(input: unknown): AiProviderId[] {
  const raw = Array.isArray(input) ? input : String(input ?? "").split(",");
  const wanted = new Set(raw.map((v) => String(v).trim().toLowerCase()).filter(isAiProvider));
  return AI_PROVIDERS.map((p) => p.id).filter((id) => wanted.has(id));
}

/** The last four characters of a pasted key, for the stored hint. */
export function aiKeyHint(key: string): string {
  const value = String(key ?? "").trim();
  return value.length >= 8 ? value.slice(-4) : "";
}

/**
 * Prompts the context in src/lib/ai-assistant.ts can actually answer: status,
 * what is on air, the 7-day listener average and peak, this month's top tracks,
 * and the last error. A prompt the data cannot answer teaches the customer that
 * the assistant is unreliable, so this list is kept to those five.
 */
export const AI_PROMPT_EXAMPLES: string[] = [
  "Which of my stations are on air, and how many listeners does each have?",
  "What is playing right now, and is a source connected?",
  "How busy were my stations this week?",
  "Which tracks are played most this month?",
  "Which station has the latest error, and what does it say?",
];

/** The sentence under the chat box, so nobody expects more than it can do. */
export const AI_READ_ONLY_NOTE =
  "The assistant can read station data, explain errors and draft text. It can propose an AutoDJ start, stop or restart, but it runs only after you confirm. Every other change stays in the panel.";
