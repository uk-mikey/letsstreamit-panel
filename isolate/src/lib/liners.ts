import fs from "node:fs";
import path from "node:path";
import { db } from "./db";
import { mediaFiles, voiceTracks } from "./schema";
import { mediaDir } from "./streams";
import { integrationValue } from "./integration-env";
import {
  listVoices as listProviderVoices,
  synthesize,
  voiceConfigured,
  voiceProvider,
} from "./voice";

/**
 * AI station liners (feature 5) — type a line, get an MP3 that lands in the
 * station's media library *and* its voice-track rotation, so the existing
 * engine (F9) airs it every N tracks with no further setup.
 *
 * Speech comes from whichever provider has keys (src/lib/voice.ts): ElevenLabs,
 * Cartesia, PlayHT or Resemble — first configured wins. Without any of them the
 * panel reports "not configured" and nothing else breaks.
 *
 * The engine and its key are configured in Admin → Integrations (or come from
 * the server's environment): ELEVENLABS_API_KEY / CARTESIA_API_KEY /
 * PLAYHT_USER_ID + PLAYHT_SECRET_KEY / RESEMBLE_API_KEY, plus an optional
 * ELEVENLABS_VOICE_ID override.
 */

export function ttsConfigured(): boolean {
  return voiceConfigured();
}

export async function listVoices(): Promise<{ id: string; name: string }[]> {
  return listProviderVoices();
}

export type LinerResult =
  | { ok: true; mediaId: string; voiceTrackId: string; file: string }
  | { ok: false; error: string };

/**
 * Synthesize a liner and register it as a voice track. `intervalTracks` is the
 * cadence the rotation engine uses (how many music tracks between airings).
 */
export async function generateLiner(input: {
  stationId: string;
  text: string;
  voiceId?: string;
  label?: string;
  intervalTracks?: number;
}): Promise<LinerResult> {
  if (!ttsConfigured()) {
    return {
      ok: false,
      error:
        "AI voice is not configured — add a speech engine (ElevenLabs, Cartesia, PlayHT or Resemble) in Admin → Integrations.",
    };
  }
  const text = input.text.trim().slice(0, 500);
  if (!text) return { ok: false, error: "Write the line you want the voice to say." };

  // ElevenLabs falls back to the account's first voice (the provider default is
  // a public voice id that a given account may not have).
  let voiceId = input.voiceId;
  if (!voiceId && voiceProvider() === "elevenlabs" && !integrationValue("ELEVENLABS_VOICE_ID")) {
    voiceId = (await listVoices())[0]?.id;
  }

  try {
    const speech = await synthesize(text, { voiceId });
    if (!speech.ok || !speech.audio) {
      return { ok: false, error: speech.error || "The voice service returned no audio." };
    }
    const audio = Buffer.from(speech.audio);
    if (audio.length === 0) return { ok: false, error: "The voice service returned no audio." };

    const label = (input.label || text.slice(0, 40)).replace(/[^\w -]+/g, "").trim() || "liner";
    const dir = mediaDir(input.stationId);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `liner-${Date.now().toString(36)}-${label.slice(0, 30).replace(/\s+/g, "-")}.mp3`);
    fs.writeFileSync(file, audio);

    const [media] = await db()
      .insert(mediaFiles)
      .values({
        stationId: input.stationId,
        path: file,
        title: label.slice(0, 80),
        artist: "AI liner",
        sizeBytes: audio.length,
      })
      .returning();

    const [voice] = await db()
      .insert(voiceTracks)
      .values({
        stationId: input.stationId,
        mediaId: media.id,
        title: label.slice(0, 80),
        intervalTracks: Math.min(50, Math.max(1, input.intervalTracks || 5)),
      })
      .returning();

    return { ok: true, mediaId: media.id, voiceTrackId: voice.id, file: path.basename(file) };
  } catch (err) {
    return { ok: false, error: (err as Error).message.slice(0, 200) };
  }
}
