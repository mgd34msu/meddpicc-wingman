import type { WingmanEngine } from "../engine";
import type { Utterance } from "../types";

let replaying = false;

/**
 * Feed a JSONL transcript ({t, speaker, text} per line, t = ms from call start)
 * into the engine, preserving relative timing scaled by `speed`.
 */
export async function runReplay(
  engine: WingmanEngine,
  path: string,
  speed = 10,
  onUtterance?: (u: Utterance) => void,
): Promise<void> {
  if (replaying) return;
  replaying = true;
  try {
    const text = await Bun.file(path).text();
    const lines: Utterance[] = text
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    let prev = lines[0]?.t ?? 0;
    for (const u of lines) {
      const delay = Math.max(0, (u.t - prev) / Math.max(speed, 0.01));
      prev = u.t;
      if (delay > 0) await Bun.sleep(delay);
      engine.addUtterance({ t: Date.now(), speaker: u.speaker, text: u.text });
      onUtterance?.(u);
    }
    // final full-transcript corroboration pass; a failure here must not lose the run
    try {
      await engine.sweep(true);
    } catch (e) {
      console.warn(`[replay] final sweep failed: ${e instanceof Error ? e.message : e}`);
    }
  } finally {
    replaying = false;
  }
}
