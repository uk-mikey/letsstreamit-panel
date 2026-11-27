/**
 * AI voice providers (feature 9) — ElevenLabs, Cartesia, PlayHT, Resemble.
 *
 * Liner Studio needs speech; which engine you use is a preference (voice
 * quality, latency, price, language). This module owns that choice: the first
 * configured provider wins, callers just ask for audio bytes.
 *
 * The response is always MP3 so a generated liner drops into the media library
 * like any other file, and every failure is a value, never a throw.
 *
 * Keys come from Admin → Integrations (src/lib/integration-env.ts), or from the
 * server's own environment, which wins.
 */

import { integrationValue } from "./integration-env";

export type VoiceProvider = "elevenlabs" | "cartesia" | "playht" | "resemble";

/** One voice credential: the server's own environment first, then the panel. */
function credential(name: string): string {
  return integrationValue(name);
}

/** Provider order = quality/perf preference; first one with keys wins. */
export function voiceProviders(): VoiceProvider[] {
  return ["elevenlabs", "cartesia", "playht", "resemble"];
}

export function voiceProvider(): VoiceProvider | null {
  for (const p of voiceProviders()) if (providerConfigured(p)) return p;
  return null;
}

export function providerConfigured(provider: VoiceProvider): boolean {
  switch (provider) {
    case "elevenlabs":
      return credential("ELEVENLABS_API_KEY") !== "";
    case "cartesia":
      return credential("CARTESIA_API_KEY") !== "";
    case "playht":
      return credential("PLAYHT_USER_ID") !== "" && credential("PLAYHT_SECRET_KEY") !== "";
    case "resemble":
      return credential("RESEMBLE_API_KEY") !== "";
  }
}

export function voiceConfigured(): boolean {
  return voiceProvider() !== null;
}

/** Every provider with its configuration state, for the admin console. */
export function voiceProviderStatus(): { provider: VoiceProvider; configured: boolean }[] {
  return voiceProviders().map((provider) => ({ provider, configured: providerConfigured(provider) }));
}

/** Default voice for a provider (override with <PROVIDER>_VOICE_ID). */
export function defaultVoice(provider: VoiceProvider): string {
  switch (provider) {
    case "elevenlabs":
      return credential("ELEVENLABS_VOICE_ID") || "21m00Tcm4TlvDq8ikWAM";
    case "cartesia":
      return credential("CARTESIA_VOICE_ID") || "a0e99841-438c-4a64-b679-ae501e7d6091";
    case "playht":
      return credential("PLAYHT_VOICE_ID") || "s3://voice-cloning-zero-shot/d9ff78ba-d016-47f6-b0ef-dd630f59414e/female-cs/manifest.json";
    case "resemble":
      return credential("RESEMBLE_VOICE_ID") || "";
  }
}

export type SpeechResult = {
  ok: boolean;
  provider: VoiceProvider | null;
  audio?: Uint8Array;
  contentType?: string;
  error?: string;
};

async function bytes(res: Response): Promise<Uint8Array> {
  return new Uint8Array(await res.arrayBuffer());
}

async function elevenlabs(text: string, voiceId: string): Promise<SpeechResult> {
  const res = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`,
    {
      method: "POST",
      headers: {
        "xi-api-key": credential("ELEVENLABS_API_KEY"),
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text,
        model_id: credential("ELEVENLABS_MODEL_ID") || "eleven_multilingual_v2",
        voice_settings: { stability: 0.5, similarity_boost: 0.75 },
      }),
      signal: AbortSignal.timeout(60_000),
      cache: "no-store",
    }
  );
  if (!res.ok) return { ok: false, provider: "elevenlabs", error: `ElevenLabs error (HTTP ${res.status})` };
  return { ok: true, provider: "elevenlabs", audio: await bytes(res), contentType: "audio/mpeg" };
}

async function cartesia(text: string, voiceId: string): Promise<SpeechResult> {
  const res = await fetch("https://api.cartesia.ai/tts/bytes", {
    method: "POST",
    headers: {
      "X-API-Key": credential("CARTESIA_API_KEY"),
      "Cartesia-Version": credential("CARTESIA_VERSION") || "2024-06-10",
      "Content-Type": "application/json",
      Accept: "audio/mpeg",
    },
    body: JSON.stringify({
      model_id: credential("CARTESIA_MODEL_ID") || "sonic-2",
      transcript: text,
      voice: { mode: "id", id: voiceId },
      output_format: { container: "mp3", bit_rate: 128000, sample_rate: 44100 },
    }),
    signal: AbortSignal.timeout(60_000),
    cache: "no-store",
  });
  if (!res.ok) return { ok: false, provider: "cartesia", error: `Cartesia error (HTTP ${res.status})` };
  return { ok: true, provider: "cartesia", audio: await bytes(res), contentType: "audio/mpeg" };
}

async function playht(text: string, voiceId: string): Promise<SpeechResult> {
  const res = await fetch("https://api.play.ht/api/v2/tts/stream", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${credential("PLAYHT_SECRET_KEY")}`,
      "X-USER-ID": credential("PLAYHT_USER_ID"),
      "Content-Type": "application/json",
      Accept: "audio/mpeg",
    },
    body: JSON.stringify({ text, voice: voiceId, voice_engine: credential("PLAYHT_ENGINE") || "PlayHT2.0-turbo", output_format: "mp3" }),
    signal: AbortSignal.timeout(60_000),
    cache: "no-store",
  });
  if (!res.ok) return { ok: false, provider: "playht", error: `PlayHT error (HTTP ${res.status})` };
  return { ok: true, provider: "playht", audio: await bytes(res), contentType: "audio/mpeg" };
}

async function resemble(text: string, voiceId: string): Promise<SpeechResult> {
  if (!voiceId) return { ok: false, provider: "resemble", error: "RESEMBLE_VOICE_ID is required." };
  const res = await fetch("https://f.cluster.resemble.ai/stream", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${credential("RESEMBLE_API_KEY")}`,
      "Content-Type": "application/json",
      Accept: "audio/mpeg",
    },
    body: JSON.stringify({ voice_uuid: voiceId, data: text, sample_rate: 44100 }),
    signal: AbortSignal.timeout(60_000),
    cache: "no-store",
  });
  if (!res.ok) return { ok: false, provider: "resemble", error: `Resemble error (HTTP ${res.status})` };
  return { ok: true, provider: "resemble", audio: await bytes(res), contentType: "audio/mpeg" };
}

/**
 * Synthesize speech with the configured provider (or a named one). Fails with a
 * clear message when no provider has keys, so Liner Studio can say what to set.
 */
export async function synthesize(
  text: string,
  opts: { provider?: VoiceProvider; voiceId?: string } = {}
): Promise<SpeechResult> {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: false, provider: null, error: "Nothing to say." };
  const provider = opts.provider ?? voiceProvider();
  if (!provider) {
    return {
      ok: false,
      provider: null,
      error:
        "AI voice is not configured — add a speech engine (ElevenLabs, Cartesia, PlayHT or Resemble) in Admin → Integrations.",
    };
  }
  if (!providerConfigured(provider)) {
    return { ok: false, provider, error: `${provider} is not configured.` };
  }
  const voiceId = opts.voiceId || defaultVoice(provider);
  try {
    switch (provider) {
      case "elevenlabs":
        return await elevenlabs(trimmed, voiceId);
      case "cartesia":
        return await cartesia(trimmed, voiceId);
      case "playht":
        return await playht(trimmed, voiceId);
      case "resemble":
        return await resemble(trimmed, voiceId);
    }
  } catch (err) {
    return { ok: false, provider, error: `${provider} request failed: ${(err as Error).message}` };
  }
}

/** Voices offered by the configured provider, for the liner studio picker. */
export async function listVoices(provider?: VoiceProvider): Promise<{ id: string; name: string }[]> {
  const p = provider ?? voiceProvider();
  if (!p) return [];
  try {
    if (p === "elevenlabs") {
      const res = await fetch("https://api.elevenlabs.io/v1/voices", {
        headers: { "xi-api-key": credential("ELEVENLABS_API_KEY") },
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { voices?: { voice_id: string; name: string }[] };
      return (data.voices ?? []).map((v) => ({ id: v.voice_id, name: v.name }));
    }
    if (p === "cartesia") {
      const res = await fetch("https://api.cartesia.ai/voices", {
        headers: {
          "X-API-Key": credential("CARTESIA_API_KEY"),
          "Cartesia-Version": credential("CARTESIA_VERSION") || "2024-06-10",
        },
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { id?: string; name?: string }[];
      return (Array.isArray(data) ? data : []).map((v) => ({ id: String(v.id), name: String(v.name ?? v.id) }));
    }
    if (p === "playht") {
      const res = await fetch("https://api.play.ht/api/v2/voices", {
        headers: { Authorization: `Bearer ${credential("PLAYHT_SECRET_KEY")}`, "X-USER-ID": credential("PLAYHT_USER_ID") },
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { id?: string; name?: string }[];
      return (Array.isArray(data) ? data : []).map((v) => ({ id: String(v.id), name: String(v.name ?? v.id) }));
    }
    const id = defaultVoice("resemble");
    return id ? [{ id, name: "Default voice" }] : [];
  } catch {
    return [];
  }
}
