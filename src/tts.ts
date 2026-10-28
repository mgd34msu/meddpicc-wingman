import { existsSync } from "node:fs";
import { rename } from "node:fs/promises";
import type { Speaker } from "./types";

/**
 * ElevenLabs TTS for the demo call: two distinct voices (rep vs prospect),
 * synthesized server-side and cached on disk so repeat demos are free.
 */

const API_KEY = process.env.ELEVENLABS_API_KEY ?? "";
const MODEL = process.env.ELEVENLABS_MODEL ?? "eleven_turbo_v2_5";
const CACHE_DIR = ".cache/tts";

/** a key synthesizes new clips; without one, the committed cache still plays (voices.json + clips) */
export const ttsAvailable = () => API_KEY.length > 0 || existsSync(`${CACHE_DIR}/voices.json`);

interface VoicePair {
  rep: string;
  prospect: string;
  /** fingerprint of the API key that resolved this pair — a new key re-resolves */
  k?: string;
}

const keyFingerprint = () => new Bun.CryptoHasher("sha1").update(API_KEY).digest("hex").slice(0, 12);

/**
 * Voice IDs vary per ElevenLabs account, so resolve them from the account's
 * voice list at first use: env overrides win, then name match (Eric for the
 * rep, Sarah for the prospect), then any male/female premade pair.
 */
let voicesPromise: Promise<VoicePair> | null = null;
function resolveVoices(): Promise<VoicePair> {
  if (!voicesPromise) {
    voicesPromise = (async () => {
      const envRep = process.env.ELEVENLABS_VOICE_REP;
      const envProspect = process.env.ELEVENLABS_VOICE_PROSPECT;
      if (envRep && envProspect) return { rep: envRep, prospect: envProspect };

      // reuse a previously resolved pair so cached audio plays without an API round trip;
      // a single env override still applies on top
      const saved = Bun.file(`${CACHE_DIR}/voices.json`);
      if (await saved.exists()) {
        const pair = (await saved.json()) as VoicePair;
        if (!API_KEY || pair.k === keyFingerprint()) {
          return { rep: envRep ?? pair.rep, prospect: envProspect ?? pair.prospect };
        }
        // key changed since this pair was resolved — re-resolve from the account
      }

      const res = await fetch("https://api.elevenlabs.io/v1/voices", {
        headers: { "xi-api-key": API_KEY },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`ElevenLabs voices ${res.status}`);
      const data = (await res.json()) as {
        voices?: { voice_id: string; name?: string; category?: string; labels?: Record<string, string> }[];
      };
      const voices = data.voices ?? [];
      const byName = (n: string) => voices.find((v) => v.name?.toLowerCase().startsWith(n));
      const byGender = (g: string, exclude?: string) =>
        voices.find((v) => v.category === "premade" && v.labels?.gender === g && v.voice_id !== exclude);

      const rep = envRep ?? (byName("eric") ?? byGender("male") ?? voices[0])?.voice_id;
      const prospect =
        envProspect ??
        (byName("sarah") ?? byGender("female", rep) ?? voices.find((v) => v.voice_id !== rep))?.voice_id;
      if (!rep || !prospect) throw new Error("no usable ElevenLabs voices on this account");
      console.log(`[tts] demo voices — rep: ${rep}, prospect: ${prospect}`);
      const pair: VoicePair = { rep, prospect, k: keyFingerprint() };
      await Bun.write(`${CACHE_DIR}/voices.json`, JSON.stringify(pair));
      return pair;
    })();
    voicesPromise.catch(() => {
      voicesPromise = null; // allow retry after a failure
    });
  }
  return voicesPromise;
}

function cachePath(voiceId: string, text: string): string {
  const hash = new Bun.CryptoHasher("sha1").update(`${MODEL}\n${voiceId}\n${text}`).digest("hex");
  return `${CACHE_DIR}/${hash}.mp3`;
}

export async function synthesize(text: string, speaker: Speaker): Promise<Uint8Array> {
  const pair = await resolveVoices();
  const voiceId = speaker === "rep" ? pair.rep : pair.prospect;
  const path = cachePath(voiceId, text);
  const cached = Bun.file(path);
  if (await cached.exists()) return new Uint8Array(await cached.arrayBuffer());
  if (!API_KEY) throw new Error("clip not cached and ELEVENLABS_API_KEY not set");

  const res = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`,
    {
      method: "POST",
      headers: { "xi-api-key": API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ text, model_id: MODEL }),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 200);
    throw new Error(`ElevenLabs ${res.status}: ${detail}`);
  }
  const audio = new Uint8Array(await res.arrayBuffer());
  // atomic cache write: a concurrent reader must never see a truncated file
  const tmp = `${path}.tmp-${Math.random().toString(36).slice(2)}`;
  await Bun.write(tmp, audio);
  await rename(tmp, path);
  return audio;
}

/** Pre-generate clips ahead of playback (concurrency 2 to respect rate limits). */
let prewarming = false;
export function prewarm(lines: { speaker: Speaker; text: string }[]): void {
  if (!API_KEY || prewarming) return;
  prewarming = true;
  const queue = [...lines];
  const worker = async () => {
    for (let u = queue.shift(); u; u = queue.shift()) {
      await synthesize(u.text, u.speaker).catch((e) =>
        console.warn(`[tts] prewarm failed: ${e instanceof Error ? e.message : e}`),
      );
    }
  };
  void Promise.all([worker(), worker()]).finally(() => {
    prewarming = false;
  });
}
