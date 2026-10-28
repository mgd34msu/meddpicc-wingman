export type Speaker = "rep" | "prospect" | "call" | "unknown";

export interface Utterance {
  /** ms — epoch time live, or offset-from-start in replay files */
  t: number;
  speaker: Speaker;
  text: string;
}

/** one verbatim transcript utterance tagged as evidence for an element */
export interface Finding {
  t: number;
  speaker: Speaker;
  text: string;
  /** Choice probability that this utterance is evidence for the element */
  p: number;
  /** evidence kind within the element (e.g. "quantified_cost"), from the second Choice */
  kind: string | null;
}

export interface FactState {
  id: string;
  statement: string;
  /** latched max noul probability 0..1 */
  value: number;
  met: boolean;
}

export interface ElementSnapshot {
  key: string;
  letter: string;
  name: string;
  /** latched max expected score 0..3 (display only — checking uses pCovered) */
  score: number;
  /** most recent fast-loop expected score (what's being discussed right now) */
  liveScore: number;
  /** latched max P(level ≥ 2): probability that concrete evidence exists */
  pCovered: number;
  /** most recent fast-loop P(level ≥ 2) */
  livePCovered: number;
  confidence: number;
  /** pCovered cleared threshold AND gate facts (if any) are established */
  checked: boolean;
  /** false while a required gate fact is still unestablished */
  gateMet: boolean;
  /** fact ids that can satisfy the gate (empty = no gate) */
  gate: string[];
  facts: FactState[];
  /** every tagged utterance for this element, in call order — the call notes */
  findings: Finding[];
  suggestions: string[];
}

export interface CostState {
  calls: number;
  inputTokens: number;
  estUsd: number;
}

export interface EngineSnapshot {
  elements: ElementSnapshot[];
  transcriptChars: number;
  utteranceCount: number;
  /** epoch ms of the first utterance — base for call-clock display */
  startedAt: number | null;
  updatedAt: number;
  checkThreshold: number;
  cost: CostState;
  lastError: string | null;
}
