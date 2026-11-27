/**
 * Upload normalisation (feature 12) — Transloadit.
 *
 * A library built from DJs' uploads arrives in every bitrate, sample rate and
 * loudness. Loudness is the one that hurts: a quiet track followed by a hot one
 * makes listeners reach for the volume knob. This runs each upload through
 * `loudnorm` (EBU R128, -16 LUFS, like every streaming platform) and a
 * consistent 44.1 kHz stereo MP3 before it enters the library.
 *
 * Without credentials nothing changes: the file is stored exactly as uploaded.
 */
import { createHmac } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { integrationValue } from "./integration-env";

const API = "https://api2.transloadit.com";

function authKey(): string {
  return integrationValue("TRANSLOADIT_AUTH_KEY");
}

function authSecret(): string {
  return integrationValue("TRANSLOADIT_AUTH_SECRET");
}

export function transloaditConfigured(): boolean {
  return authKey() !== "" && authSecret() !== "";
}

export type AssemblyParams = {
  auth: { key: string; expires: string };
  steps: Record<string, unknown>;
};

/**
 * The assembly we run for every audio upload: one ffmpeg encode step that
 * loudness-normalises and standardises the format. Pure so it can be asserted
 * (and signed) without a network call.
 */
export function buildAssemblyParams(opts: { bitrate?: number; targetLufs?: number } = {}): AssemblyParams {
  const bitrate = opts.bitrate ?? 128;
  const target = opts.targetLufs ?? -16;
  const expires = new Date(Date.now() + 60 * 60_000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "+00:00");
  return {
    auth: { key: authKey(), expires },
    steps: {
      normalize: {
        robot: "/audio/encode",
        use: ":original",
        preset: "mp3",
        bitrate,
        ffmpeg_stack: "v6.0.0",
        ffmpeg: {
          // EBU R128 loudness normalisation (the same target the big platforms use).
          af: `loudnorm=I=${target}:TP=-1.5:LRA=11`,
          ar: "44100",
          ac: "2",
        },
      },
    },
  };
}

/** Transloadit requires the params to be signed with the account secret. */
export function signParams(params: AssemblyParams, secret = authSecret()): string {
  return createHmac("sha384", secret).update(JSON.stringify(params)).digest("hex");
}

/** Normalise one local audio file and return the processed bytes. */
export async function normalizeAudio(
  filePath: string,
  opts: { bitrate?: number; targetLufs?: number; attempts?: number; delayMs?: number } = {}
): Promise<{ ok: boolean; audio?: Uint8Array; mimeType?: string; error?: string }> {
  if (!transloaditConfigured()) {
    return {
      ok: false,
      error: "Upload normalisation is not configured — add its Transloadit key and secret in Admin → Integrations.",
    };
  }
  if (!fs.existsSync(filePath)) return { ok: false, error: "The uploaded file is missing." };

  const params = buildAssemblyParams(opts);
  const signed = { ...params, signature: signParams(params) };

  try {
    const form = new FormData();
    form.set("params", JSON.stringify(signed));
    const name = path.basename(filePath);
    const openAsBlob = (fs as unknown as { openAsBlob?: (p: string) => Promise<Blob> }).openAsBlob;
    const blob: Blob = openAsBlob
      ? await openAsBlob(filePath)
      : new Blob([new Uint8Array(fs.readFileSync(filePath))]);
    form.set("file", blob, name);

    const res = await fetch(`${API}/assemblies`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(120_000),
      cache: "no-store",
    });
    const assembly = (await res.json().catch(() => ({}))) as {
      ok?: string;
      message?: string;
      assembly_ssl_url?: string;
      assembly_url?: string;
      error?: string;
      results?: Record<string, { ssl_url?: string; url?: string; mime?: string }[]>;
    };
    if (!res.ok) {
      return { ok: false, error: assembly.message || assembly.error || `Transloadit error (HTTP ${res.status})` };
    }

    const statusUrl = assembly.assembly_ssl_url || assembly.assembly_url;
    if (assembly.ok === "ASSEMBLY_COMPLETED") {
      return downloadFirst(assembly);
    }
    if (!statusUrl) return { ok: false, error: "Transloadit did not return an assembly URL." };

    // Poll until the assembly finishes (uploads are usually seconds; be patient).
    const attempts = opts.attempts ?? 20;
    const delayMs = opts.delayMs ?? 1500;
    for (let i = 0; i < attempts; i++) {
      await new Promise((r) => setTimeout(r, delayMs));
      const poll = await fetch(statusUrl, { signal: AbortSignal.timeout(15_000), cache: "no-store" });
      const state = (await poll.json().catch(() => ({}))) as {
        ok?: string;
        error?: string;
        results?: Record<string, { ssl_url?: string; url?: string; mime?: string }[]>;
      };
      if (state.ok === "ASSEMBLY_COMPLETED") return downloadFirst(state);
      if (state.ok === "ASSEMBLY_ERROR" || state.ok === "ASSEMBLY_ABORTED") {
        return { ok: false, error: state.error || `Transloadit assembly ${state.ok}` };
      }
    }
    return { ok: false, error: "Transloadit is still processing this upload — try again shortly." };
  } catch (err) {
    return { ok: false, error: `Transloadit request failed: ${(err as Error).message}` };
  }
}

async function downloadFirst(state: {
  results?: Record<string, { ssl_url?: string; url?: string; mime?: string }[]>;
}): Promise<{ ok: boolean; audio?: Uint8Array; mimeType?: string; error?: string }> {
  const step = state.results?.normalize?.[0];
  const url = step?.ssl_url || step?.url;
  if (!url) return { ok: false, error: "Transloadit finished without a result file." };
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000), cache: "no-store" });
  if (!res.ok) return { ok: false, error: `Could not download the normalised file (HTTP ${res.status})` };
  return {
    ok: true,
    audio: new Uint8Array(await res.arrayBuffer()),
    mimeType: step?.mime || "audio/mpeg",
  };
}
