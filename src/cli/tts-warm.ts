// Pre-generate ElevenLabs audio for every demo-call line into .cache/tts/.
// Usage: bun run tts:warm [path-to-transcript.jsonl]

import { synthesize, ttsAvailable } from "../tts";
import type { Utterance } from "../types";

if (!ttsAvailable()) {
  console.error("ELEVENLABS_API_KEY not set");
  process.exit(1);
}

const path = process.argv[2] ?? "examples/discovery-call.jsonl";
const lines: Utterance[] = (await Bun.file(path).text())
  .trim()
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l));

console.log(`Warming TTS cache for ${lines.length} lines from ${path}`);
let done = 0;
let failed = 0;
let bytes = 0;

const queue = lines.entries();
async function worker() {
  for (const [i, u] of queue) {
    try {
      const audio = await synthesize(u.text, u.speaker);
      bytes += audio.byteLength;
      done++;
      console.log(`  [${String(i).padStart(2)}] ${u.speaker.padEnd(8)} ${(audio.byteLength / 1024).toFixed(0)}kb  ${u.text.slice(0, 60)}…`);
    } catch (e) {
      failed++;
      console.error(`  [${String(i).padStart(2)}] FAILED: ${e instanceof Error ? e.message : e}`);
    }
  }
}
await Promise.all([worker(), worker()]); // concurrency 2 for rate limits

console.log(`\n${done}/${lines.length} cached (${(bytes / 1024 / 1024).toFixed(1)} MB), ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
