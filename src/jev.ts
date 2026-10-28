import { TypeSafeClient, type Questions } from "@typesafe-ai/sdk";
import { CONFIG } from "./config";

// ---------- engine-facing contract (kept stable regardless of SDK changes) ----------

export type JevQuestion =
  | { type: "score"; instructions: string; criteria: string[] }
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "noul"; instructions: string; criteria?: { true: string; false: string } };

export interface JevScoreAnswer {
  type: "score";
  score: number;
  confidence: number;
  probabilities: Record<string, number>;
  legend?: Record<string, string>;
}
export interface JevChoiceAnswer {
  type: "choice";
  choice: string;
  confidence: number;
  probabilities: Record<string, number>;
}
export interface JevNoulAnswer {
  type: "noul";
  noul: number;
}
export type JevAnswer = JevScoreAnswer | JevChoiceAnswer | JevNoulAnswer;

export interface JevResponse {
  model?: string;
  answers: Record<string, JevAnswer>;
  usage?: { input_tokens?: number; output_tokens?: number };
}

export interface Decider {
  ask(state: string, questions: Record<string, JevQuestion>): Promise<JevResponse>;
}

// ---------- live client (official @typesafe-ai/sdk, TypeSafe direct API) ----------

const JEV_MODEL = process.env.JEV_MODEL ?? "jev-1.13.0";

/**
 * Bun quirk: the SDK buffers responses by draining a clone() and taking a
 * reader lock on the original, which Bun then reports as "Body already used"
 * when the SDK later calls res.text(). Pre-buffer the body here and shadow
 * `body` to null so the SDK's draining step is a no-op. Remove once the
 * Bun/SDK incompatibility is resolved upstream.
 */
const bunCompatibleFetch = async (input: string, init?: RequestInit): Promise<Response> => {
  const res = await fetch(input, init);
  const bodyless = res.status === 204 || res.status === 304;
  const buf = bodyless ? null : await res.arrayBuffer();
  const wrapped = new Response(buf, { status: res.status, statusText: res.statusText, headers: res.headers });
  Object.defineProperty(wrapped, "body", { value: null });
  return wrapped;
};

export class JevClient implements Decider {
  private client: TypeSafeClient;

  constructor(apiKey: string) {
    this.client = new TypeSafeClient({
      apiKey,
      defaultModel: JEV_MODEL,
      timeout: CONFIG.jevTimeoutMs,
      retry: { maxRetries: CONFIG.jevRetries },
      // zstd body compression is Node-version-gated in the SDK; disabled under Bun
      compression: false,
      fetch: bunCompatibleFetch,
    });
  }

  async ask(state: string, questions: Record<string, JevQuestion>): Promise<JevResponse> {
    const res = await this.client.systemOne({ state, questions: questions as unknown as Questions });
    return {
      model: res.model,
      answers: res.answers as unknown as Record<string, JevAnswer>,
      usage: {
        input_tokens: res.usage.input_tokens ?? 0,
        output_tokens: res.usage.output_tokens ?? 0,
      },
    };
  }
}

export function createDecider(): Decider {
  const key = (process.env.JEV_API_KEY || process.env.TYPESAFE_API_KEY || "").trim();
  if (!key) {
    throw new Error("JEV_API_KEY (or TYPESAFE_API_KEY) is required — this app does not run without Jev.");
  }
  return new JevClient(key);
}
