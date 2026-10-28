import { CONFIG } from "./config";
import { ELEMENTS, type ElementDef } from "./rubrics";
import type { Decider, JevQuestion, JevResponse } from "./jev";
import type { EngineSnapshot, ElementSnapshot, Finding, Utterance, Speaker } from "./types";

interface ElementRuntime {
  def: ElementDef;
  score: number;
  liveScore: number;
  /** latched max P(level ≥ 2) — the number that decides checking */
  pCov: number;
  livePCov: number;
  confidence: number;
  facts: Map<string, number>;
  findings: Finding[];
}

const SPEAKERS: ReadonlySet<string> = new Set(["rep", "prospect", "call", "unknown"]);
const safeSpeaker = (s: unknown): Speaker => (typeof s === "string" && SPEAKERS.has(s) ? (s as Speaker) : "unknown");

const TAG_PREAMBLE =
  "This is from a live B2B sales discovery call (REP sells, PROSPECT buys) scored with the MEDDPICC qualification methodology. " +
  "Lines above '>>' are only context; classify ONLY the final line marked '>>', strictly by what it explicitly says. ";

const NONE_OPTION =
  "None of the MEDDPICC elements: pleasantries, company background, filler, logistics, or anything with no qualification value.";

/** P(level ≥ floor) from a score answer's per-level probabilities */
function coveredProb(probabilities: Record<string, number> | undefined, floor: number, score: number): number {
  const entries = Object.entries(probabilities ?? {});
  if (entries.length === 0) {
    // no distribution reported — conservative fallback from expected score
    return Math.max(0, Math.min(1, (score - 1.25) / 1.5));
  }
  let p = 0;
  for (const [level, prob] of entries) if (Number(level) >= floor) p += prob;
  return Math.max(0, Math.min(1, p));
}

export class WingmanEngine {
  private utterances: Utterance[] = [];
  private interim: { speaker: Speaker; text: string } | null = null;
  private elements: ElementRuntime[] = [];
  private listeners = new Set<(snap: EngineSnapshot) => void>();

  private fastTimer: ReturnType<typeof setTimeout> | null = null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private inFlight = false;
  private dirty = false;
  private lastFastAt = 0;

  private cost = { calls: 0, inputTokens: 0, estUsd: 0 };
  private lastError: string | null = null;
  /** incremented by reset(); in-flight work from an older epoch discards its results */
  private epoch = 0;
  checkThreshold: number = CONFIG.checkThreshold;

  constructor(private decider: Decider) {
    this.initElements();
  }

  private initElements() {
    this.elements = ELEMENTS.map((def) => ({
      def,
      score: 0,
      liveScore: 0,
      pCov: 0,
      livePCov: 0,
      confidence: 0,
      facts: new Map(def.facts.map((f) => [f.id, 0])),
      findings: [],
    }));
  }

  start() {
    if (!this.sweepTimer) {
      this.sweepTimer = setInterval(() => {
        this.sweep().catch((e) => this.fail(e));
      }, CONFIG.sweepIntervalMs);
    }
  }

  stop() {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    if (this.fastTimer) clearTimeout(this.fastTimer);
    this.sweepTimer = null;
    this.fastTimer = null;
  }

  reset() {
    this.epoch++;
    this.utterances = [];
    this.interim = null;
    this.tagQueue = [];
    this.cost = { calls: 0, inputTokens: 0, estUsd: 0 };
    this.lastError = null;
    this.initElements();
    this.emit();
  }

  // ---------- transcript ingestion ----------

  addUtterance(u: Utterance) {
    const speaker = safeSpeaker(u.speaker);
    const text = String(u.text ?? "").trim();
    if (!text) return;
    u = { t: Number(u.t) || Date.now(), speaker, text };
    // capture tagging context before appending, so it ends just before this line
    const context = this.utterances
      .slice(-CONFIG.tagContext)
      .map((p) => `${p.speaker.toUpperCase()}: ${p.text}`)
      .join("\n");
    const stored = { ...u, text };
    this.utterances.push(stored);
    if (this.interim && this.interim.speaker === u.speaker) this.interim = null;
    // rep lines carry no MEDDPICC evidence by doctrine; tag everything else
    if (u.speaker !== "rep") this.enqueueTag(stored, context);
    this.scheduleFast();
    this.emit();
  }

  // ---------- per-utterance tagging: builds the findings ledger ----------

  private tagQueue: { u: Utterance; context: string }[] = [];
  private tagActive = 0;

  private enqueueTag(u: Utterance, context: string) {
    this.tagQueue.push({ u, context });
    void this.drainTags();
  }

  private async drainTags() {
    if (this.tagActive >= CONFIG.tagConcurrency) return;
    const item = this.tagQueue.shift();
    if (!item) return;
    this.tagActive++;
    try {
      await this.tagUtterance(item.u, item.context);
    } catch (e) {
      this.fail(e);
    } finally {
      this.tagActive--;
      void this.drainTags();
    }
  }

  private async tagUtterance(u: Utterance, context: string) {
    const state = `${context ? context + "\n" : ""}>> ${u.speaker.toUpperCase()}: ${u.text}`;
    const options: Record<string, string> = {};
    for (const def of ELEMENTS) options[def.key] = `${def.name}: ${def.classify}`;
    options.none = NONE_OPTION;

    const questions: Record<string, JevQuestion> = {
      element: {
        type: "choice",
        instructions: TAG_PREAMBLE + "Which MEDDPICC element does this statement provide evidence for?",
        criteria: options,
      },
    };
    // evidence kind per element, evaluated in parallel; only the winners' are used
    for (const def of ELEMENTS) {
      questions[`kind_${def.key}`] = {
        type: "choice",
        instructions: TAG_PREAMBLE + `Treating this statement as ${def.name} evidence, what kind of evidence is it?`,
        criteria: def.kinds,
      };
    }
    // mixed system audio: decide who is speaking; seller lines carry no prospect evidence
    if (u.speaker === "call" || u.speaker === "unknown") {
      questions.speaker = {
        type: "choice",
        instructions: TAG_PREAMBLE + "Who is speaking in the final line?",
        criteria: {
          rep: "The seller: pitching, asking discovery questions, or restating the buyer's words back to them",
          prospect: "The buyer: describing their situation, problems, needs, people, plans, or alternatives",
        },
      };
    }

    const ep = this.epoch;
    const res = await this.decider.ask(state, questions);
    if (ep !== this.epoch) return; // reset happened mid-flight — discard
    this.cost.calls += 1;
    const inTok = res.usage?.input_tokens ?? 0;
    this.cost.inputTokens += inTok;
    this.cost.estUsd += (inTok * CONFIG.pricePerMTok) / 1_000_000;

    const who = res.answers.speaker;
    if (who && who.type === "choice" && who.choice === "rep") return;

    const el = res.answers.element;
    if (!el || el.type !== "choice") return;
    // elements compete: file under the winner, plus a runner-up only when it is also strong
    const ranked = Object.entries(el.probabilities)
      .filter(([k]) => k !== "none")
      .sort((a, b) => b[1] - a[1]);
    const picks = ranked.filter(
      ([, p], i) => (i === 0 && p >= CONFIG.classifyMin) || (i === 1 && p >= CONFIG.classifySecondaryMin),
    );

    let added = false;
    for (const [key, p] of picks) {
      const e = this.elements.find((x) => x.def.key === key);
      if (!e || e.findings.length >= CONFIG.maxFindingsPerElement) continue;
      const k = res.answers[`kind_${key}`];
      const kind = k && k.type === "choice" ? k.choice : null;
      e.findings.push({ t: u.t, speaker: u.speaker, text: u.text, p, kind });
      added = true;
    }
    if (added) this.emit();
  }


  /** volatile in-progress speech — scored live by the fast loop, never latched or stored */
  setInterim(speaker: Speaker, text: string) {
    const t = String(text ?? "").trim();
    this.interim = t ? { speaker: safeSpeaker(speaker), text: t } : null;
    if (this.interim) this.scheduleFast();
  }

  /** resolves when no scoring or tagging work is queued or in flight */
  async idle(): Promise<void> {
    for (;;) {
      if (!this.inFlight && !this.dirty && !this.fastTimer && this.tagActive === 0 && this.tagQueue.length === 0) return;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  getTranscript(): Utterance[] {
    return this.utterances;
  }

  tailTranscript(n: number): Utterance[] {
    return this.utterances.slice(-n);
  }

  private transcriptText(maxChars: number, includeInterim: boolean): string {
    const lines = this.utterances.map((u) => `${u.speaker.toUpperCase()}: ${u.text}`);
    if (includeInterim && this.interim) {
      lines.push(`${this.interim.speaker.toUpperCase()}: ${this.interim.text}`);
    }
    return lines.join("\n").slice(-maxChars);
  }

  // ---------- fast loop ----------

  private scheduleFast() {
    this.dirty = true;
    if (this.inFlight || this.fastTimer) return;
    const wait = Math.max(0, this.lastFastAt + CONFIG.fastIntervalMs - Date.now());
    this.fastTimer = setTimeout(() => {
      this.fastTimer = null;
      this.fastTick().catch((e) => this.fail(e));
    }, wait);
  }

  private async fastTick() {
    if (this.inFlight) return;
    const hadInterim = this.interim !== null;
    const state = this.transcriptText(CONFIG.fastWindowChars, true);
    if (!state.trim()) return;
    const ep = this.epoch;
    this.inFlight = true;
    this.dirty = false;
    this.lastFastAt = Date.now();
    try {
      const res = await this.decider.ask(state, this.buildQuestions());
      if (ep !== this.epoch) return; // reset happened mid-flight — discard
      // interim text is a transcription guess: show it live, never latch from it
      this.applyAnswers(res, "fast", !hadInterim);
      this.lastError = null;
    } finally {
      this.inFlight = false;
      if (this.dirty) this.scheduleFast();
    }
    this.emit();
  }

  // ---------- slow sweep (full transcript corroboration) ----------

  async sweep(force = false) {
    if (this.utterances.length === 0) return;
    const state = this.transcriptText(CONFIG.sweepWindowChars, false);
    if (!force && state.length < 400) return; // nothing worth a sweep yet
    const ep = this.epoch;
    const res = await this.decider.ask(state, this.buildQuestions());
    if (ep !== this.epoch) return; // reset happened mid-flight — discard
    this.applyAnswers(res, "sweep");
    this.lastError = null;
    this.emit();
  }

  // ---------- question building & answer application ----------

  private buildQuestions(): Record<string, JevQuestion> {
    const questions: Record<string, JevQuestion> = {};
    for (const e of this.elements) {
      questions[`score_${e.def.key}`] = {
        type: "score",
        instructions: e.def.instructions,
        criteria: [...e.def.criteria],
      };
      for (const f of e.def.facts) {
        const latched = e.facts.get(f.id) ?? 0;
        if (latched >= CONFIG.factThreshold) continue; // already established
        questions[`fact_${f.id}`] = { type: "noul", instructions: f.statement };
      }
    }
    return questions;
  }

  private applyAnswers(res: JevResponse, pass: "fast" | "sweep", latch = true) {
    this.cost.calls += 1;
    const inTok = res.usage?.input_tokens ?? 0;
    this.cost.inputTokens += inTok;
    this.cost.estUsd += (inTok * CONFIG.pricePerMTok) / 1_000_000;

    for (const e of this.elements) {
      const a = res.answers[`score_${e.def.key}`];
      if (a && a.type === "score") {
        const p2 = coveredProb(a.probabilities, 2, a.score);
        if (pass === "fast") {
          e.liveScore = a.score;
          e.livePCov = p2;
        }
        e.confidence = a.confidence;
        if (latch) {
          if (a.score > e.score) e.score = Math.min(3, a.score);
          if (p2 > e.pCov) e.pCov = p2;
        }
      }
      if (latch) {
        for (const f of e.def.facts) {
          const fa = res.answers[`fact_${f.id}`];
          if (fa && fa.type === "noul") {
            const prev = e.facts.get(f.id) ?? 0;
            if (fa.noul > prev) e.facts.set(f.id, fa.noul);
          }
        }
      }
    }
  }

  private fail(e: unknown) {
    this.lastError = e instanceof Error ? e.message : String(e);
    this.emit();
  }

  // ---------- output ----------

  snapshot(): EngineSnapshot {
    const elements: ElementSnapshot[] = this.elements.map((e) => {
      // gate: at least one listed fact must be established before checking
      const gateMet =
        !e.def.gate || e.def.gate.some((fid) => (e.facts.get(fid) ?? 0) >= CONFIG.factThreshold);
      return {
        key: e.def.key,
        letter: e.def.letter,
        name: e.def.name,
        score: round2(e.score),
        liveScore: round2(e.liveScore),
        pCovered: round2(e.pCov),
        livePCovered: round2(e.livePCov),
        confidence: round2(e.confidence),
        gateMet,
        gate: e.def.gate ?? [],
        checked: e.pCov >= this.checkThreshold && gateMet,
        facts: e.def.facts.map((f) => {
          const v = e.facts.get(f.id) ?? 0;
          return { id: f.id, statement: f.statement, value: round2(v), met: v >= CONFIG.factThreshold };
        }),
        findings: [...e.findings].sort((a, b) => a.t - b.t),
        suggestions: e.def.suggestions,
      };
    });
    return {
      elements,
      transcriptChars: this.utterances.reduce((n, u) => n + u.text.length, 0),
      utteranceCount: this.utterances.length,
      startedAt: this.utterances[0]?.t ?? null,
      updatedAt: Date.now(),
      checkThreshold: this.checkThreshold,
      cost: { ...this.cost, estUsd: Number(this.cost.estUsd.toFixed(5)) },
      lastError: this.lastError,
    };
  }

  exportReport() {
    const snapshot = this.snapshot();
    // MEDDPICC deal-review format: coverage, evidence, what we still don't know, what to ask
    const dealReview = snapshot.elements.map((e) => ({
      element: `${e.letter} — ${e.name}`,
      status: e.checked ? "COVERED" : "GAP",
      evidence: e.findings.map((f) => ({ kind: f.kind, text: f.text })),
      unknowns: e.facts.filter((f) => !f.met).map((f) => f.statement.split(" — ")[0]),
      nextQuestion: e.checked ? null : (e.suggestions[0] ?? null),
    }));
    return {
      generatedAt: new Date().toISOString(),
      dealReview,
      snapshot,
      transcript: this.utterances,
    };
  }

  onUpdate(fn: (snap: EngineSnapshot) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    const snap = this.snapshot();
    for (const fn of this.listeners) fn(snap);
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;
