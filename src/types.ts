export type Speaker = "rep" | "prospect" | "call" | "unknown";

export interface Utterance {
  /** ms — epoch time live, or offset-from-start in replay files */
  t: number;
  speaker: Speaker;
  text: string;
}

/** a stored transcript line; ids let corrections and findings point at it */
export interface Line extends Utterance {
  id: number;
}

/** one verbatim transcript utterance filed as evidence for an element */
export interface Finding {
  /** `${lineId}:${elementKey}` */
  id: string;
  lineId: number;
  t: number;
  speaker: Speaker;
  text: string;
  /** Choice probability that this utterance is evidence for the element (1 when the rep filed it) */
  p: number;
  /** evidence kind within the element (e.g. "quantified_cost"), from the second Choice */
  kind: string | null;
  /** fact / secondhand / hedged / hypothetical */
  certainty: string | null;
  /** how this line answered the rep's preceding question (answered, confirmed_only, partial, deflected, …) */
  answer: string | null;
  /** the rep question this line deflected, when it did */
  deflected: string | null;
  /** "rep" when filed or moved by a one-click correction */
  source: "jev" | "rep";
  /** the prospect confirmed it during the read-back */
  confirmed: boolean;
  /** counts toward checking: not a red flag, and a firsthand fact (or confirmed in read-back), not a bare "yes" */
  strong: boolean;
}

/** a transcript line as the UI shows it, with what Jev made of it */
export interface TranscriptLine extends Line {
  /** rep lines: what the question was about and its form */
  question?: { element: string | null; form: string | null };
  /** prospect lines: how they answered the rep's question */
  answer?: string | null;
  certainty?: string | null;
  /** element keys this line is filed under */
  filed: string[];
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
  /** pCovered cleared threshold AND gate facts (if any) are established AND firsthand evidence exists */
  checked: boolean;
  /** false while a required gate fact is still unestablished */
  gateMet: boolean;
  /** at least one strong (firsthand, non-red-flag) finding */
  evidenceMet: boolean;
  /** fact ids that can satisfy the gate (empty = no gate) */
  gate: string[];
  facts: FactState[];
  /** every finding for this element, in call order — the call notes */
  findings: Finding[];
  /** evidence kinds (id → description), for correcting a finding's kind */
  kinds: Record<string, string>;
  /** unfilled ladder questions in depth order (all of them once the ladder is full) */
  suggestions: string[];
}

export interface AskItem {
  element: string;
  kind: string;
  text: string;
  p: number;
  /** true when the element is over the line but not checked: this question can complete it */
  completes: boolean;
  /** true when its element is already checked: the question goes deeper on it */
  covered: boolean;
}

export interface Stakeholder {
  name: string;
  /** the prospect on this call (evidence = their own lines) */
  contact: boolean;
  role: string | null;
  roleP: number;
  /** latched Champion tests: power, influence, personal_win, action → probability */
  tests: Record<string, number>;
  mentions: number;
}

export interface Competitor {
  name: string;
  status: string;
  /** the status as worded for display ("on the table" for doing nothing) */
  label: string;
  p: number;
  question: string;
  /** latest prospect line about it */
  quote: string;
}

export interface ReadBackPoint {
  element: string;
  name: string;
  findingId: string;
  quote: string;
  status: "pending" | "confirmed" | "corrected";
}

export interface NextStep {
  state: string;
  p: number;
  question: string | null;
  economicBuyer: string | null;
}

export interface Verdict {
  verdict: string;
  p: number;
  probabilities: Record<string, number>;
  drivers: { findingId: string; element: string; kind: string | null; text: string; p: number }[];
}

/** the written analysis an MCP client (Claude, Codex) sends back after reading the call */
export interface CallAnalysis {
  /** who wrote it, e.g. "Claude" or "Codex" */
  author: string;
  /** brief summary: two or three sentences */
  summary: string;
  /** the short read under each report visual */
  captions: { meddpicc?: string; conversation?: string; people?: string; competition?: string };
  /** at most three each */
  risks: string[];
  nextSteps: string[];
  /** epoch ms */
  receivedAt: number;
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
  phase: { current: string | null; p: number; wrapUp: boolean };
  askNext: AskItem[];
  stakeholders: { people: Stakeholder[]; candidates: string[] };
  competitors: Competitor[];
  nextStep: NextStep | null;
  readBack: ReadBackPoint[];
  verdict: Verdict | null;
  corrections: number;
  cost: CostState;
  lastError: string | null;
}
