import { CONFIG } from "./config";
import {
  ANSWER_QUALITY,
  BUILD_CHECK,
  CALL_PHASE,
  CERTAINTY,
  CERTAINTY_QUESTION,
  CHAMPION_TESTS,
  COMPETITOR_STATUS,
  ELEMENTS,
  ENTITY_TYPE,
  INTERNAL_BUILD,
  NEXT_STEP_ORDER,
  QUESTION_FORM,
  QUESTION_NONE,
  READ_BACK,
  STAKEHOLDER_ROLE,
  STATUS_QUO,
  STATUS_QUO_CHECK,
  VERDICT,
  COMPETING_ROLES,
  vendorRole,
  competitorQuestion,
  competitorStatusLabel,
  nextStepOptions,
  nextStepQuestion,
  type ElementDef,
} from "./rubrics";
import { candidateNames, mentions } from "./names";
import type { Decider, JevAnswer, JevQuestion, JevResponse } from "./jev";
import type {
  AskItem,
  CallAnalysis,
  Competitor,
  EngineSnapshot,
  ElementSnapshot,
  Finding,
  Line,
  ReadBackPoint,
  Speaker,
  Stakeholder,
  TranscriptLine,
  Utterance,
  Verdict,
} from "./types";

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

/** what Jev made of one transcript line (kept for the UI and for correction labels) */
interface LineNote {
  context: string;
  question?: { element: string | null; form: string | null };
  answer?: string | null;
  certainty?: string | null;
  /** the classifier's top element pick for this line, "none" included */
  top?: { element: string; p: number; kind: string | null };
}

interface Person {
  name: string;
  aliases: string[];
  contact: boolean;
  role: string | null;
  roleP: number;
  tests: Map<string, number>;
  dirty: boolean;
}

interface Rival {
  name: string;
  aliases: string[];
  /** what they use today for this problem — a fact about the relationship, kept unless a stance overrides it */
  incumbent: boolean;
  status: string;
  p: number;
  quote: string;
}

/** a one-click correction, saved as a labeled example */
export interface LabelRecord {
  at: string;
  action: "dismiss" | "move" | "file";
  speaker: Speaker;
  text: string;
  context: string;
  predicted: { element: string; kind: string | null; p: number; certainty: string | null } | null;
  corrected: { element: string; kind: string } | null;
}

export type Correction =
  | { action: "dismiss"; findingId: string }
  | { action: "move"; findingId: string; element: string; kind: string }
  | { action: "file"; lineId: number; element: string; kind: string };

const SPEAKERS: ReadonlySet<string> = new Set(["rep", "prospect", "call", "unknown"]);
const safeSpeaker = (s: unknown): Speaker => (typeof s === "string" && SPEAKERS.has(s) ? (s as Speaker) : "unknown");

const TAG_PREAMBLE =
  "This is from a live B2B sales discovery call (REP sells, PROSPECT buys) scored with the MEDDPICC qualification methodology. " +
  "Lines above '>>' are only context; a line marked 'Q>' is the rep's question that the final line replies to. " +
  "Classify ONLY the final line marked '>>', strictly by what it explicitly says. ";

const NONE_OPTION =
  "None of the MEDDPICC elements: pleasantries, company background, filler, logistics, or anything with no qualification value.";

const CONTACT_NAME = "Contact (on this call)";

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

/** a choice answer's winner and its probability, or null */
function top(a: JevAnswer | undefined): { choice: string; p: number } | null {
  if (!a || a.type !== "choice") return null;
  return { choice: a.choice, p: a.probabilities[a.choice] ?? a.confidence ?? 0 };
}

const noul = (a: JevAnswer | undefined): number => (a && a.type === "noul" ? a.noul : 0);

/** firsthand, non-red-flag evidence — the only kind that can check an element */
const isStrong = (f: Finding) =>
  f.kind !== "red_flag" && (f.confirmed || (f.certainty === "fact" && f.answer !== "confirmed_only"));

const lineText = (l: Utterance) => `${l.speaker.toUpperCase()}: ${l.text}`;

export class WingmanEngine {
  private lines: Line[] = [];
  private notes = new Map<number, LineNote>();
  private nextLineId = 1;
  private interim: { speaker: Speaker; text: string } | null = null;
  private elements: ElementRuntime[] = [];
  private listeners = new Set<(snap: EngineSnapshot) => void>();

  private fastTimer: ReturnType<typeof setTimeout> | null = null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private inFlight = false;
  private dirty = false;
  private lastFastAt = 0;

  // corrections (E)
  private dismissed: (Finding & { element: string; reason: string })[] = [];
  /** written analysis sent back by an MCP client; cleared with the call */
  private analysis: CallAnalysis | null = null;
  private corrections = 0;

  // ask-next (D)
  /** the ask-next slots on screen; each stays until answered or displaced by something more important */
  private askSlots: (AskItem & { id: string; importance: number; since: number })[] = [];
  /** smoothed Jev relevance per candidate question id */
  private askRel = new Map<string, number>();
  /** questions the rep has already asked on this call — not suggested again */
  private asked = new Set<string>();

  // names (C, G)
  private entities = new Map<string, string>(); // lowercased candidate → entity type
  private candidates: { name: string; aliases: string[] }[] = [];
  private people: Person[] = [];
  private rivals: Rival[] = [];

  // phase + next step (H), read-back (F)
  private phase: { current: string | null; p: number } = { current: null, p: 0 };
  private wrapUp = false;
  /**
   * the rep line where the read-back starts (the latest rep line when wrap-up was detected):
   * evidence stated before it can be read back; what the prospect says after it is the response
   */
  private wrapUpLineId = 0;
  /** the rep line classified as a read-back, once one is seen (overrides the phase-based anchor) */
  private readBackLineId = 0;
  private nextStep: { state: string; p: number } | null = null;
  private readBack = new Map<string, { findingId: string; status: "pending" | "confirmed" | "corrected" }>();

  // verdict (I)
  private verdict: Verdict | null = null;
  private ledgerVersion = 0;
  private verdictVersion = 0;
  private lastVerdictAt = 0;

  // stakeholder + verdict passes
  private auxTimer: ReturnType<typeof setTimeout> | null = null;
  private auxRunning = false;
  /** epoch of the aux run that owns auxRunning */
  private auxEpoch = 0;
  /** follow-up checks started outside the tag queue (read-back on wrap-up) */
  private followUps = 0;

  private cost = { calls: 0, inputTokens: 0, estUsd: 0 };
  private lastError: string | null = null;
  /** incremented by reset(); in-flight work from an older epoch discards its results */
  private epoch = 0;
  checkThreshold: number = CONFIG.checkThreshold;

  constructor(private decider: Decider) {
    this.initState();
  }

  private initState() {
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
    this.lines = [];
    this.notes = new Map();
    this.interim = null;
    this.dismissed = [];
    this.analysis = null;
    this.corrections = 0;
    this.askSlots = [];
    this.askRel = new Map();
    this.asked = new Set();
    this.entities = new Map();
    this.candidates = [];
    this.people = [{ name: CONTACT_NAME, aliases: [], contact: true, role: null, roleP: 0, tests: new Map(), dirty: false }];
    this.rivals = [];
    this.phase = { current: null, p: 0 };
    this.wrapUp = false;
    this.wrapUpLineId = 0;
    this.readBackLineId = 0;
    this.nextStep = null;
    this.readBack = new Map();
    this.verdict = null;
    this.ledgerVersion = 0;
    this.verdictVersion = 0;
    this.lastVerdictAt = 0;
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
    if (this.auxTimer) clearTimeout(this.auxTimer);
    this.sweepTimer = null;
    this.fastTimer = null;
    this.auxTimer = null;
  }

  reset() {
    this.epoch++;
    this.tagQueue = [];
    if (this.auxTimer) clearTimeout(this.auxTimer);
    this.auxTimer = null;
    this.auxRunning = false; // an in-flight run from the old call discards its result by epoch
    this.cost = { calls: 0, inputTokens: 0, estUsd: 0 };
    this.lastError = null;
    this.initState();
    this.emit();
  }

  private charge(res: JevResponse) {
    this.cost.calls += 1;
    const inTok = res.usage?.input_tokens ?? 0;
    this.cost.inputTokens += inTok;
    this.cost.estUsd += (inTok * CONFIG.pricePerMTok) / 1_000_000;
  }

  // ---------- transcript ingestion ----------

  addUtterance(u: Utterance) {
    const speaker = safeSpeaker(u.speaker);
    const text = String(u.text ?? "").trim().slice(0, CONFIG.maxUtteranceChars);
    if (!text) return;
    const prior = this.lines.slice(-CONFIG.tagContext);
    const line: Line = { id: this.nextLineId++, t: Number(u.t) || Date.now(), speaker, text };
    this.lines.push(line);
    this.notes.set(line.id, { context: prior.map(lineText).join("\n") });
    if (this.interim && this.interim.speaker === speaker) this.interim = null;
    // rep lines carry no MEDDPICC evidence by doctrine; the reply's tag call judges the rep's question
    if (speaker !== "rep") this.enqueueTag(line, prior);
    // a question the rep just asked leaves the ask-next panel right away
    else this.trackFollowUp(this.checkAsked(line, prior));
    this.scheduleFast();
    this.emit();
  }

  /** volatile in-progress speech — scored live by the fast loop, never latched or stored */
  setInterim(speaker: Speaker, text: string) {
    const t = String(text ?? "").trim();
    this.interim = t ? { speaker: safeSpeaker(speaker), text: t } : null;
    if (this.interim) this.scheduleFast();
  }

  /** resolves when no scoring, tagging, or follow-up work is queued or in flight */
  async idle(): Promise<void> {
    for (;;) {
      const quiet =
        !this.inFlight && !this.dirty && !this.fastTimer && this.tagActive === 0 && this.tagQueue.length === 0 &&
        !this.auxTimer && !this.auxRunning && this.followUps === 0;
      if (quiet) return;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  getTranscript(): Line[] {
    return this.lines;
  }

  /** the last n lines with what Jev made of each */
  transcriptTail(n: number): TranscriptLine[] {
    return this.lines.slice(-n).map((l) => {
      const note = this.notes.get(l.id);
      return {
        ...l,
        question: note?.question,
        answer: note?.answer,
        certainty: note?.certainty,
        filed: this.elements.filter((e) => e.findings.some((f) => f.lineId === l.id)).map((e) => e.def.key),
      };
    });
  }

  private transcriptText(maxChars: number, includeInterim: boolean): string {
    const lines = this.lines.map(lineText);
    if (includeInterim && this.interim) lines.push(lineText(this.interim as Utterance));
    return lines.join("\n").slice(-maxChars);
  }

  private changed() {
    this.ledgerVersion++;
    this.scheduleAux();
  }

  // ---------- per-utterance tagging: element, kind, certainty, Q→A, names ----------

  private trackFollowUp(work: Promise<void>) {
    this.followUps++;
    work.catch((e) => this.fail(e)).finally(() => this.followUps--);
  }

  /** which needed question, if any, the rep just asked (in any wording) */
  private async checkAsked(line: Line, prior: Line[]) {
    const needed = this.askCandidates(Number.MAX_SAFE_INTEGER);
    if (needed.size === 0) return;
    const criteria: Record<string, string> = {};
    for (const [id, a] of needed) criteria[id] = `"${a.text}"`;
    criteria.none = "None of these: the rep asks something else, or makes a statement";
    const state = [...prior.map(lineText), `>> ${lineText(line)}`].join("\n");
    const ep = this.epoch;
    const res = await this.decider.ask(state, {
      asked: {
        type: "choice",
        instructions:
          TAG_PREAMBLE.split("Classify ONLY")[0] +
          "Judge only the final REP line marked '>>'. Which of these questions does the rep ask in it, in any wording?",
        criteria,
      },
    });
    if (ep !== this.epoch) return;
    this.charge(res);
    const hit = top(res.answers.asked);
    if (!hit || hit.choice === "none" || hit.p < CONFIG.choiceMin || !needed.has(hit.choice)) return;
    this.asked.add(hit.choice);
    this.askSlots = this.askSlots.filter((s) => s.id !== hit.choice);
    this.emit();
  }

  private tagQueue: { line: Line; prior: Line[] }[] = [];
  private tagActive = 0;

  private enqueueTag(line: Line, prior: Line[]) {
    this.tagQueue.push({ line, prior });
    void this.drainTags();
  }

  private async drainTags() {
    if (this.tagActive >= CONFIG.tagConcurrency) return;
    const item = this.tagQueue.shift();
    if (!item) return;
    this.tagActive++;
    try {
      await this.tagUtterance(item.line, item.prior);
    } catch (e) {
      this.fail(e);
    } finally {
      this.tagActive--;
      void this.drainTags();
    }
  }

  private async tagUtterance(line: Line, prior: Line[]) {
    const prev = prior[prior.length - 1];
    const repQ = prev && prev.speaker === "rep" ? prev : null;
    const state = [
      ...prior.slice(0, repQ ? -1 : undefined).map(lineText),
      ...(repQ ? [`Q> ${lineText(repQ)}`] : []),
      `>> ${lineText(line)}`,
    ].join("\n");

    const options: Record<string, string> = {};
    for (const def of ELEMENTS) options[def.key] = `${def.name}: ${def.classify}`;
    options.none = NONE_OPTION;

    const questions: Record<string, JevQuestion> = {
      element: {
        type: "choice",
        instructions: TAG_PREAMBLE + "Which MEDDPICC element does this statement provide evidence for?",
        criteria: options,
      },
      certainty: {
        type: "choice",
        instructions: TAG_PREAMBLE + CERTAINTY_QUESTION,
        criteria: CERTAINTY,
      },
      alt_build: { type: "noul", instructions: TAG_PREAMBLE + BUILD_CHECK },
      alt_quo: { type: "noul", instructions: TAG_PREAMBLE + STATUS_QUO_CHECK },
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
    if (line.speaker === "call" || line.speaker === "unknown") {
      questions.speaker = {
        type: "choice",
        instructions: TAG_PREAMBLE + "Who is speaking in the final line?",
        criteria: {
          rep: "The seller: pitching, asking discovery questions, or restating the buyer's words back to them",
          prospect: "The buyer: describing their situation, problems, needs, people, plans, or alternatives",
        },
      };
    }
    // the rep's question and how this line answers it
    if (repQ) {
      const qOptions: Record<string, string> = {};
      for (const def of ELEMENTS) qOptions[def.key] = `${def.name}: ${def.classify}`;
      qOptions.none = QUESTION_NONE;
      questions.q_element = {
        type: "choice",
        instructions:
          TAG_PREAMBLE + "Judge the REP's line marked 'Q>'. Which MEDDPICC element is the rep's question asking about?",
        criteria: qOptions,
      };
      questions.q_form = {
        type: "choice",
        instructions: TAG_PREAMBLE + "Judge the REP's line marked 'Q>'. What form does the rep's question take?",
        criteria: QUESTION_FORM,
      };
      questions.answer = {
        type: "choice",
        instructions: TAG_PREAMBLE + "How does the final line answer the rep's question marked 'Q>'?",
        criteria: ANSWER_QUALITY,
      };
    }
    // names not seen before: what are they, and what role does a vendor play in this deal?
    // a name is settled once it's a confident person/other, or a vendor that's already a rival;
    // anything else (unsure, or a vendor not yet competing) is asked again when it comes up again
    const fresh = candidateNames(line.text)
      .filter((n) => {
        const known = this.entities.get(n.toLowerCase());
        if (!known) return true;
        return known === "vendor_product" && !this.rivals.some((r) => r.aliases.some((a) => a.toLowerCase() === n.toLowerCase()));
      })
      .slice(0, CONFIG.maxNamesPerLine);
    fresh.forEach((name, i) => {
      questions[`ent_${i}`] = {
        type: "choice",
        instructions: TAG_PREAMBLE + `In the final line, what does "${name}" refer to?`,
        criteria: ENTITY_TYPE,
      };
      questions[`vrole_${i}`] = {
        type: "choice",
        instructions: TAG_PREAMBLE + `What role does "${name}" play in this purchase, according to the PROSPECT?`,
        criteria: vendorRole(name),
      };
    });

    const ep = this.epoch;
    const res = await this.decider.ask(state, questions);
    if (ep !== this.epoch) return; // reset happened mid-flight — discard
    this.charge(res);

    const who = top(res.answers.speaker);
    if (who && who.choice === "rep") return;

    const note = this.notes.get(line.id) ?? { context: "" };
    const cert = top(res.answers.certainty);
    note.certainty = cert?.choice ?? null;

    // Q→A (A): label the rep's question, then how this line answered it
    let answer: string | null = null;
    let askedAbout: string | null = null;
    if (repQ) {
      const qe = top(res.answers.q_element);
      const qf = top(res.answers.q_form);
      askedAbout = qe && qe.choice !== "none" && qe.p >= CONFIG.choiceMin ? qe.choice : null;
      const repNote = this.notes.get(repQ.id);
      const form = qf && qf.p >= CONFIG.choiceMin ? qf.choice : null;
      if (repNote) repNote.question = { element: askedAbout, form };
      if (form === "read_back") this.markReadBack(repQ.id);
      const an = top(res.answers.answer);
      answer = an && an.choice !== "not_a_reply" && an.p >= CONFIG.choiceMin ? an.choice : null;
      note.answer = answer;
    }

    const el = res.answers.element;
    if (!el || el.type !== "choice") return;
    const kindOf = (key: string) => top(res.answers[`kind_${key}`])?.choice ?? null;
    const best = top(el);
    if (best) note.top = { element: best.choice, p: best.p, kind: best.choice === "none" ? null : kindOf(best.choice) };

    // elements compete: file under the winner, plus a runner-up only when it is also strong
    const ranked = Object.entries(el.probabilities)
      .filter(([k]) => k !== "none")
      .sort((a, b) => b[1] - a[1]);
    const picks = ranked.filter(
      ([, p], i) => (i === 0 && p >= CONFIG.classifyMin) || (i === 1 && p >= CONFIG.classifySecondaryMin),
    );

    let added = false;
    // the rep already filed this line by hand while it was being tagged: their call stands
    const repFiled = this.elements.some((x) => x.findings.some((f) => f.lineId === line.id && f.source === "rep"));
    for (const [key, p] of repFiled ? [] : picks) {
      const e = this.elements.find((x) => x.def.key === key);
      if (!e || e.findings.length >= CONFIG.maxFindingsPerElement) continue;
      if (e.findings.some((f) => f.lineId === line.id)) continue;
      e.findings.push(this.makeFinding(line, key, p, kindOf(key), note.certainty ?? null, answer, "jev"));
      added = true;
    }

    // a deflected or dodged question is a red flag on the element the rep asked about
    if (askedAbout && !repFiled && (answer === "deflected" || answer === "changed_subject")) {
      const e = this.elements.find((x) => x.def.key === askedAbout)!;
      const existing = e.findings.find((f) => f.lineId === line.id);
      if (existing) {
        existing.kind = "red_flag";
        existing.deflected = repQ!.text;
        existing.strong = false;
      } else if (e.findings.length < CONFIG.maxFindingsPerElement) {
        const f = this.makeFinding(line, askedAbout, top(res.answers.answer)!.p, "red_flag", note.certainty ?? null, answer, "jev");
        f.deflected = repQ!.text;
        e.findings.push(f);
      }
      added = true;
    }

    // names: stakeholders (C) and alternatives (G)
    const mentioned = new Set<string>();
    fresh.forEach((name, i) => {
      const type = top(res.answers[`ent_${i}`]);
      const kind = type && type.p >= CONFIG.choiceMin ? type.choice : "other";
      if (type && type.p >= CONFIG.choiceMin) this.entities.set(name.toLowerCase(), kind);
      if (kind === "person") this.addCandidate(name);
      const role = top(res.answers[`vrole_${i}`]);
      if (kind === "vendor_product" && role && COMPETING_ROLES.has(role.choice) && role.p >= CONFIG.choiceMin) {
        const same = (r: Rival) => mentions(name, r.aliases) || r.aliases.some((a) => mentions(a, [name]));
        if (!this.rivals.some(same)) {
          const incumbent = role.choice === "incumbent";
          this.rivals.push({
            name,
            aliases: [name],
            incumbent,
            status: incumbent ? "incumbent" : "unclear",
            p: incumbent ? role.p : 0,
            quote: line.text,
          });
          added = true;
        }
        mentioned.add(name);
      }
    });
    for (const r of this.rivals) if (mentions(line.text, r.aliases)) mentioned.add(r.name);
    if (noul(res.answers.alt_build) >= CONFIG.competitorMin) mentioned.add(this.ensureRival(INTERNAL_BUILD, line.text));
    if (noul(res.answers.alt_quo) >= CONFIG.competitorMin) mentioned.add(this.ensureRival(STATUS_QUO, line.text));

    // stakeholders whose evidence just grew get re-scored
    for (const person of this.people) {
      if (person.contact ? line.speaker !== "rep" : mentions(line.text, person.aliases)) person.dirty = true;
    }

    if (added) this.emit();
    this.changed();

    if (mentioned.size > 0) await this.scoreRivals(line, [...mentioned], ep);
    if (this.wrapUp) await this.checkReadBack(line, ep);
  }

  private makeFinding(
    line: Line,
    element: string,
    p: number,
    kind: string | null,
    certainty: string | null,
    answer: string | null,
    source: "jev" | "rep",
  ): Finding {
    const f: Finding = {
      id: `${line.id}:${element}`,
      lineId: line.id,
      t: line.t,
      speaker: line.speaker,
      text: line.text,
      p,
      kind,
      certainty,
      answer,
      deflected: null,
      source,
      confirmed: false,
      strong: false,
    };
    f.strong = isStrong(f);
    return f;
  }

  // ---------- one-click corrections (E) ----------

  /** apply a rep correction; returns the labeled example to persist, or null if it didn't apply */
  correct(c: Correction): LabelRecord | null {
    // corrections arrive over the wire: reject anything not shaped like one
    if (!c || typeof c !== "object") return null;
    if (c.action === "file" && typeof c.lineId !== "number") return null;
    if (c.action !== "file" && typeof c.findingId !== "string") return null;
    if (c.action !== "dismiss" && (typeof c.element !== "string" || typeof c.kind !== "string")) return null;
    const element = (key: string) => this.elements.find((e) => e.def.key === key);
    if (c.action === "file") {
      const line = this.lines.find((l) => l.id === c.lineId);
      const target = element(c.element);
      if (!line || line.speaker === "rep" || !target || !Object.hasOwn(target.def.kinds, c.kind)) return null;
      const note = this.notes.get(line.id);
      target.findings = target.findings.filter((f) => f.lineId !== line.id);
      // the rep vouches for a line Jev never judged; a judged hedge or hypothetical stays one
      target.findings.push(this.makeFinding(line, c.element, 1, c.kind, note?.certainty ?? "fact", note?.answer ?? null, "rep"));
      return this.recorded("file", line, note?.top ?? null, note?.certainty ?? null, { element: c.element, kind: c.kind });
    }

    const from = this.elements.find((e) => e.findings.some((f) => f.id === c.findingId));
    const finding = from?.findings.find((f) => f.id === c.findingId);
    if (!from || !finding) return null;
    const line = this.lines.find((l) => l.id === finding.lineId);
    if (!line) return null;
    const predicted = { element: from.def.key, kind: finding.kind, p: finding.p, certainty: finding.certainty };
    from.findings = from.findings.filter((f) => f !== finding);

    if (c.action === "dismiss") {
      this.dismissed.push({ ...finding, element: from.def.key, reason: "dismissed by rep" });
      return this.recorded("dismiss", line, predicted, finding.certainty, null);
    }
    const target = element(c.element);
    if (!target || !Object.hasOwn(target.def.kinds, c.kind)) {
      from.findings.push(finding); // invalid target: undo
      return null;
    }
    target.findings = target.findings.filter((f) => f.lineId !== line.id);
    const moved = this.makeFinding(line, c.element, 1, c.kind, finding.certainty, finding.answer, "rep");
    moved.confirmed = finding.confirmed;
    moved.deflected = finding.deflected;
    moved.strong = isStrong(moved);
    target.findings.push(moved);
    return this.recorded("move", line, predicted, finding.certainty, { element: c.element, kind: c.kind });
  }

  private recorded(
    action: LabelRecord["action"],
    line: Line,
    predicted: { element: string; kind: string | null; p: number; certainty?: string | null } | null,
    certainty: string | null,
    corrected: LabelRecord["corrected"],
  ): LabelRecord {
    this.corrections++;
    this.changed();
    this.emit();
    return {
      at: new Date().toISOString(),
      action,
      speaker: line.speaker,
      text: line.text,
      context: this.notes.get(line.id)?.context ?? "",
      predicted: predicted ? { element: predicted.element, kind: predicted.kind, p: round2(predicted.p), certainty } : null,
      corrected,
    };
  }

  // ---------- stakeholders (C) ----------

  private addCandidate(name: string) {
    const lower = name.toLowerCase();
    const first = lower.split(" ")[0];
    const full = name.includes(" ");
    // same person: an exact name match, or a bare first name against a full name with that first name
    // ("Dana" and "Dana Whitfield" are one person; "Dana Whitfield" and "Dana Smith" are two)
    const known = [...this.candidates, ...this.people].find((x) => {
      if ("contact" in x && x.contact) return false;
      const k = x.name.toLowerCase();
      if (k === lower) return true;
      if (full && !k.includes(" ")) return k === first;
      if (!full && k.includes(" ")) return k.split(" ")[0] === lower;
      return false;
    });
    if (known) {
      // a fuller name for someone known only by first name ("Dana" → "Dana Whitfield")
      if (full && !known.name.includes(" ")) {
        known.aliases = [...new Set([name, ...known.aliases])];
        known.name = name;
      }
      return;
    }
    this.candidates.push({ name, aliases: name.includes(" ") ? [name, name.split(" ")[0]] : [name] });
  }

  /** the rep confirms a suggested name, or adds one by hand */
  addStakeholder(raw: string) {
    const name = String(raw ?? "").trim().slice(0, 80);
    if (!name || this.people.some((p) => p.name.toLowerCase() === name.toLowerCase())) return;
    const cand = this.candidates.find((c) => c.name.toLowerCase() === name.toLowerCase());
    this.candidates = this.candidates.filter((c) => c !== cand);
    const aliases = cand?.aliases ?? (name.includes(" ") ? [name, name.split(" ")[0]] : [name]);
    this.people.push({ name: cand?.name ?? name, aliases, contact: false, role: null, roleP: 0, tests: new Map(), dirty: true });
    this.changed();
    this.emit();
  }

  removeStakeholder(name: string) {
    const before = this.people.length;
    this.people = this.people.filter((p) => p.contact || p.name !== name);
    if (this.people.length !== before) {
      this.changed();
      this.emit();
    }
  }

  /** the evidence about one person: lines that mention them (with neighbors), or the contact's whole call */
  private personState(p: Person): string {
    if (p.contact) return this.transcriptText(CONFIG.sweepWindowChars, false);
    const keep = new Set<number>();
    this.lines.forEach((l, i) => {
      if (mentions(l.text, p.aliases)) for (const j of [i - 1, i, i + 1]) if (j >= 0 && j < this.lines.length) keep.add(j);
    });
    return [...keep].sort((a, b) => a - b).map((i) => lineText(this.lines[i])).join("\n");
  }

  private async scoreStakeholder(p: Person, ep: number) {
    const state = this.personState(p);
    if (!state.trim()) return;
    const who = p.contact ? "The PROSPECT speaking on this call" : p.name;
    const pre = TAG_PREAMBLE.split("Classify ONLY")[0] + "Judge strictly by what is explicitly said. ";
    const questions: Record<string, JevQuestion> = {
      role: {
        type: "choice",
        instructions: pre + `What role does ${who} play in this buying decision?`,
        criteria: STAKEHOLDER_ROLE,
      },
    };
    for (const [test, statement] of Object.entries(CHAMPION_TESTS)) {
      if ((p.tests.get(test) ?? 0) >= CONFIG.factThreshold) continue; // already established
      questions[`test_${test}`] = { type: "noul", instructions: pre + statement(who) };
    }
    const res = await this.decider.ask(state, questions);
    if (ep !== this.epoch) return;
    this.charge(res);
    const role = top(res.answers.role);
    if (role) {
      p.role = role.choice;
      p.roleP = role.p;
    }
    for (const test of Object.keys(CHAMPION_TESTS)) {
      const v = noul(res.answers[`test_${test}`]);
      if (v > (p.tests.get(test) ?? 0)) p.tests.set(test, v);
    }
  }

  /** the named stakeholder Jev sees as the economic buyer, if any */
  private economicBuyer(): string | null {
    const eb = this.people
      .filter((p) => !p.contact && p.role === "economic_buyer" && p.roleP >= CONFIG.choiceMin)
      .sort((a, b) => b.roleP - a.roleP)[0];
    return eb?.name ?? null;
  }

  // ---------- alternatives (G) ----------

  private ensureRival(name: string, quote: string): string {
    if (!this.rivals.some((r) => r.name === name)) {
      this.rivals.push({ name, aliases: [], incumbent: false, status: "unclear", p: 0, quote });
    }
    return name;
  }

  private async scoreRivals(line: Line, names: string[], ep: number) {
    const idx = this.lines.findIndex((l) => l.id === line.id);
    const state = this.lines
      .slice(Math.max(0, idx - CONFIG.followUpContext + 1), idx + 1)
      .map((l) => (l.id === line.id ? `>> ${lineText(l)}` : lineText(l)))
      .join("\n");
    const criteria = Object.fromEntries(Object.entries(COMPETITOR_STATUS).map(([k, v]) => [k, v.desc]));
    const questions: Record<string, JevQuestion> = {};
    names.forEach((name, i) => {
      const subject =
        name === INTERNAL_BUILD ? "building it in-house" : name === STATUS_QUO ? "staying with the status quo (changing nothing)" : name;
      questions[`st_${i}`] = {
        type: "choice",
        instructions:
          TAG_PREAMBLE.split("Classify ONLY")[0] +
          `Based only on what the PROSPECT says, where does ${subject} stand in this buyer's evaluation?`,
        criteria,
      };
    });
    const res = await this.decider.ask(state, questions);
    if (ep !== this.epoch) return;
    this.charge(res);
    names.forEach((name, i) => {
      const r = this.rivals.find((x) => x.name === name);
      const st = top(res.answers[`st_${i}`]);
      if (!r || !st) return;
      r.quote = line.text;
      // the latest clear status wins; "unclear" never overwrites a known one, and an
      // incumbent stays the incumbent unless the prospect takes a stance on it
      if (st.choice === "incumbent" && st.p >= CONFIG.choiceMin) r.incumbent = true;
      const stance = st.choice === "preferred" || st.choice === "eliminated";
      if (r.incumbent && !stance) {
        r.status = "incumbent";
        if (st.choice === "incumbent") r.p = st.p;
      } else if (st.choice !== "unclear" && st.p >= CONFIG.choiceMin) {
        r.status = st.choice;
        r.p = st.p;
      } else if (r.p === 0) {
        r.status = "unclear";
      }
    });
    this.changed();
    this.emit();
  }

  // ---------- read-back (F) ----------

  /** the strongest firsthand finding of each checked element, read back to the prospect */
  private readBackPoints(): ReadBackPoint[] {
    if (!this.wrapUp) return [];
    const points: ReadBackPoint[] = [];
    for (const e of this.elements) {
      const state = this.readBack.get(e.def.key);
      const frozen = state && state.status !== "pending";
      if (!frozen && !this.isChecked(e)) continue;
      let f = frozen ? (this.findFinding(state!.findingId) ?? this.findingOnLine(state!.findingId)) : undefined;
      if (!frozen) {
        f = e.findings.filter((x) => x.strong && x.lineId < this.wrapUpLineId).sort((a, b) => b.p - a.p)[0];
        if (!f) continue;
        if (!state || state.findingId !== f.id) this.readBack.set(e.def.key, { findingId: f.id, status: "pending" });
      }
      const status = this.readBack.get(e.def.key)!.status;
      const quote = f?.text ?? this.dismissed.find((d) => d.id === state?.findingId)?.text ?? "";
      points.push({ element: e.def.key, name: e.def.name, findingId: this.readBack.get(e.def.key)!.findingId, quote, status });
    }
    return points;
  }

  /** the rep read back what they heard: that line anchors the read-back, and the call is wrapping up */
  private markReadBack(lineId: number) {
    if (this.readBackLineId) return; // the first read-back anchors it
    this.readBackLineId = lineId;
    this.wrapUpLineId = lineId;
    if (!this.wrapUp) {
      this.wrapUp = true;
      this.scheduleFast(); // next tick asks about the agreed next step
    }
  }

  /** the finding now on the same transcript line (after a rep moved it to another element) */
  private findingOnLine(id: string): Finding | undefined {
    const lineId = Number(id.split(":")[0]);
    for (const e of this.elements) {
      const f = e.findings.find((x) => x.lineId === lineId);
      if (f) return f;
    }
    return undefined;
  }

  private findFinding(id: string): Finding | undefined {
    for (const e of this.elements) {
      const f = e.findings.find((x) => x.id === id);
      if (f) return f;
    }
    return undefined;
  }

  private async checkReadBack(line: Line, ep: number) {
    const idx = this.lines.findIndex((l) => l.id === line.id);
    const wrapIdx = this.lines.findIndex((l) => l.id === this.wrapUpLineId);
    // from just before wrap-up began to this line: where the read-back and the prospect's answers are
    const from = Math.max(0, Math.min(idx - CONFIG.followUpContext + 1, wrapIdx - 1), idx - CONFIG.readBackMaxLines + 1);
    const window = this.lines.slice(from, idx + 1);
    // only evidence stated before the read-back began can be confirmed or corrected by it
    const pending = this.readBackPoints().filter(
      (p) => p.status === "pending" && Number(p.findingId.split(":")[0]) < this.wrapUpLineId,
    );
    if (pending.length === 0) return;
    const state = window.map(lineText).join("\n");
    const pre =
      TAG_PREAMBLE.split("Lines above")[0] +
      "Near the end of the call the rep may read back what they heard; judge whether the prospect confirmed or corrected each point. ";
    const questions: Record<string, JevQuestion> = {};
    pending.forEach((pt, i) => {
      questions[`rb_${i}`] = {
        type: "choice",
        instructions: pre + `What happened to the ${pt.name} point in the read-back? The prospect originally said: "${pt.quote}"`,
        criteria: READ_BACK,
      };
    });
    const res = await this.decider.ask(state, questions);
    if (ep !== this.epoch) return;
    this.charge(res);
    pending.forEach((pt, i) => {
      const outcome = top(res.answers[`rb_${i}`]);
      const rb = this.readBack.get(pt.element);
      const e = this.elements.find((x) => x.def.key === pt.element);
      // another check may have settled this point, or re-picked its evidence, while this one was in flight
      if (!rb || !e || !outcome || rb.status !== "pending" || rb.findingId !== pt.findingId) return;
      // a correction discards evidence, so it needs more certainty than a confirmation, and a
      // replacement: the prospect's correcting statement filed under this same element
      const replacement = e.findings.some((x) => x.lineId > this.wrapUpLineId && x.kind !== "red_flag");
      if (outcome.choice === "corrected" && outcome.p >= CONFIG.readBackCorrectMin && replacement) {
        // the prospect's correction replaces the old finding (the correcting line is filed by its own tag call)
        const f = e.findings.find((x) => x.id === pt.findingId);
        if (f) {
          e.findings = e.findings.filter((x) => x !== f);
          this.dismissed.push({ ...f, element: e.def.key, reason: "corrected by the prospect during read-back" });
        }
        rb.status = "corrected";
      } else if (outcome.choice === "confirmed" && outcome.p >= CONFIG.readBackConfirmMin) {
        const f = e.findings.find((x) => x.id === pt.findingId);
        if (f) {
          f.confirmed = true;
          f.strong = isStrong(f);
        }
        rb.status = "confirmed";
      }
    });
    this.changed();
    this.emit();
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
    const seenUpTo = this.lines[this.lines.length - 1]?.id ?? 0;
    const state = this.transcriptText(CONFIG.fastWindowChars, true);
    if (!state.trim()) {
      this.dirty = false; // nothing to score (an interim was cleared before the timer fired)
      return;
    }
    const ep = this.epoch;
    this.inFlight = true;
    this.dirty = false;
    this.lastFastAt = Date.now();
    try {
      const { questions, ask } = this.buildQuestions("fast");
      const res = await this.decider.ask(state, questions);
      if (ep !== this.epoch) return; // reset happened mid-flight — discard
      // interim text is a transcription guess: show it live, never latch from it
      this.applyAnswers(res, "fast", !hadInterim, ask, seenUpTo);
      this.lastError = null;
    } finally {
      this.inFlight = false;
      if (this.dirty) this.scheduleFast();
    }
    this.emit();
  }

  // ---------- slow sweep (full transcript corroboration) ----------

  async sweep(force = false) {
    if (this.lines.length === 0) return;
    const state = this.transcriptText(CONFIG.sweepWindowChars, false);
    if (!force && state.length < 400) return; // nothing worth a sweep yet
    const ep = this.epoch;
    const res = await this.decider.ask(state, this.buildQuestions("sweep").questions);
    if (ep !== this.epoch) return; // reset happened mid-flight — discard
    this.applyAnswers(res, "sweep");
    this.lastError = null;
    this.changed();
    this.emit();
  }

  // ---------- question building & answer application ----------

  /**
   * a ladder step is answered once firsthand evidence of its kind (or of a kind that presupposes it)
   * exists, or once the fact it asks about is established
   */
  private openSteps(e: ElementRuntime) {
    return e.def.ladder.filter(
      (s) =>
        !(s.fact && (e.facts.get(s.fact) ?? 0) >= CONFIG.factThreshold) &&
        !e.findings.some((f) => f.strong && (f.kind === s.kind || (f.kind !== null && s.impliedBy?.includes(f.kind)))),
    );
  }

  /**
   * D: candidate next questions — each element's next ladder step, two deep where the talk just was
   * (`depth` overrides that to list every open step, for refreshing questions already on screen).
   * A question is no longer needed once the step it asks about is answered; a covered element's
   * other, unanswered questions stay candidates and compete on importance.
   */
  private askCandidates(depth?: number): Map<string, AskItem> {
    const recentIds = new Set(this.lines.filter((l) => l.speaker !== "rep").slice(-3).map((l) => l.id));
    const out = new Map<string, AskItem>();
    for (const e of this.elements) {
      const covered = this.isChecked(e);
      const notAsked = (s: { kind: string }) => !this.asked.has(`${e.def.key}.${s.kind}`);
      const open = this.openSteps(e).filter(notAsked);
      // every step answered but still not checked (a gate fact or the probability is short):
      // keep its core question up rather than letting a real gap drop off the panel
      const steps = open.length || covered ? open : e.def.ladder.slice(0, 1).filter(notAsked);
      const recent = e.findings.some((f) => recentIds.has(f.lineId));
      // over the line but not checked: only the question for what's missing completes it — the
      // unmet gate fact, or (gate met) any question that brings firsthand evidence
      const nearly = !covered && e.pCov >= this.checkThreshold;
      const gateOpen = !this.gateMet(e);
      // an open gap offers its next two questions; a covered element one (two while it's the topic)
      const offered = steps.slice(0, depth ?? (!covered || recent ? 2 : 1));
      // the question that completes the element is always offered, wherever it sits in the ladder
      if (nearly && gateOpen) {
        for (const s of steps) if (s.fact && (e.def.gate ?? []).includes(s.fact) && !offered.includes(s)) offered.push(s);
      }
      for (const s of offered) {
        const completes = nearly && (gateOpen ? !!s.fact && (e.def.gate ?? []).includes(s.fact) : true);
        const item: AskItem = { element: e.def.key, kind: s.kind, text: s.q, p: 0, completes, covered };
        // a covered element with plenty of evidence doesn't need more digging
        if (this.askBase(item) < CONFIG.askMinImportance) continue;
        out.set(`${e.def.key}.${s.kind}`, item);
      }
    }
    return out;
  }

  /**
   * how much a question matters for qualifying the deal: completing an element beats an open gap,
   * which ranks a little above deepening a covered element (relevance to the moment can close that
   * difference); earlier ladder steps beat later ones
   */
  private askImportance(a: AskItem, rel: number): number {
    return this.askBase(a) + CONFIG.askRelevanceWeight * rel;
  }

  /**
   * importance before relevance to the moment: a covered element's deeper questions lose value
   * with every piece of firsthand evidence it already has (Pain with four findings needs no more)
   */
  private askBase(a: AskItem): number {
    const e = this.elements.find((x) => x.def.key === a.element)!;
    const strong = e.findings.filter((f) => f.strong).length;
    const tier = a.completes
      ? 3
      : a.covered
        ? 2 - CONFIG.askCoveredPenalty - CONFIG.askEvidenceDecay * Math.max(0, strong - 1)
        : 2;
    const step = Math.max(0, e.def.ladder.findIndex((l) => l.kind === a.kind));
    return tier - CONFIG.askStepPenalty * step;
  }

  /**
   * the panel reads top-down by importance; positions only swap when the gap is clear, so they
   * don't jitter, and a newcomer goes in at its rank
   */
  private orderAsk() {
    for (let pass = 0; pass < this.askSlots.length; pass++) {
      let swapped = false;
      for (let i = 0; i + 1 < this.askSlots.length; i++) {
        const [a, b] = [this.askSlots[i], this.askSlots[i + 1]];
        if (b.importance > a.importance + CONFIG.askReplaceMargin) {
          this.askSlots[i] = b;
          this.askSlots[i + 1] = a;
          swapped = true;
        }
      }
      if (!swapped) break;
    }
  }

  private insertAsk(slot: AskItem & { id: string; importance: number; since: number }) {
    const at = this.askSlots.findIndex((s) => slot.importance > s.importance);
    if (at === -1) this.askSlots.push(slot);
    else this.askSlots.splice(at, 0, slot);
  }

  /**
   * keep the panel readable: a question stays until it's answered or no longer needed, or a clearly
   * more important one displaces the least important — never within its dwell time
   */
  private updateAsk(cands: Map<string, AskItem>, probs: Record<string, number> | null) {
    // questions on screen but not offered this pass decay toward zero relevance too
    for (const id of new Set([...cands.keys(), ...this.askSlots.map((s) => s.id)])) {
      const prev = this.askRel.get(id) ?? 0;
      this.askRel.set(id, prev + CONFIG.askRelevanceAlpha * ((probs?.[id] ?? 0) - prev));
    }
    const scored = new Map(
      [...cands].map(([id, a]) => {
        const rel = this.askRel.get(id) ?? 0;
        return [id, { ...a, id, p: round2(rel), importance: this.askImportance(a, rel) }];
      }),
    );
    const now = Date.now();
    // only an answer frees a slot: a question still open stays even when the talk has moved on;
    // everything on screen gets its standing refreshed in place
    const open = this.askCandidates(Number.MAX_SAFE_INTEGER);
    this.askSlots = this.askSlots
      .filter((s) => open.has(s.id))
      .map((s) => {
        const rel = this.askRel.get(s.id) ?? 0;
        const cur = scored.get(s.id) ?? { ...open.get(s.id)!, id: s.id, p: round2(rel), importance: this.askImportance(open.get(s.id)!, rel) };
        return { ...cur, since: s.since };
      });
    // candidates were built when this pass started; anything answered or covered since is dropped
    const waiting = () =>
      [...scored.values()]
        .filter((c) => open.has(c.id) && !this.askSlots.some((s) => s.id === c.id))
        .sort((a, b) => b.importance - a.importance);
    this.orderAsk();
    // fill free slots with the most important waiting questions, each at its rank
    for (const c of waiting()) {
      if (this.askSlots.length >= CONFIG.askSlots) break;
      this.insertAsk({ ...c, since: now });
    }
    // displace the least important settled question only for a clearly more important one
    for (const c of waiting()) {
      const settled = this.askSlots.filter((s) => now - s.since >= CONFIG.askDwellMs);
      if (settled.length === 0) break;
      const weakest = settled.reduce((a, b) => (b.importance < a.importance ? b : a));
      if (c.importance < weakest.importance + CONFIG.askReplaceMargin) break;
      this.askSlots.splice(this.askSlots.indexOf(weakest), 1);
      this.insertAsk({ ...c, since: now });
    }
  }

  private buildQuestions(pass: "fast" | "sweep"): { questions: Record<string, JevQuestion>; ask: Map<string, AskItem> } {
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
    const ask = pass === "fast" ? this.askCandidates() : new Map<string, AskItem>();
    if (pass === "fast") {
      const pre =
        "This is the latest part of a live B2B sales discovery call (REP sells, PROSPECT buys), qualified with MEDDPICC. ";
      questions.phase = {
        type: "choice",
        instructions: pre + "Which phase is the call in right now, judging by the most recent lines?",
        criteria: CALL_PHASE,
      };
      if (ask.size > 1) {
        const name = (key: string) => ELEMENTS.find((d) => d.key === key)!.name;
        questions.ask = {
          type: "choice",
          instructions:
            pre +
            "Which question should the REP ask next? Prefer a natural follow-up that digs deeper into what the PROSPECT just said; " +
            "otherwise prefer the question that completes an element, then open gaps. Never pick something the prospect just answered.",
          criteria: Object.fromEntries(
            [...ask].map(([id, a]) => [
              id,
              `"${a.text}" — ${a.completes ? "completes" : a.covered ? "goes deeper on covered" : "fills open gap in"} ${name(a.element)} (${a.kind.replace(/_/g, " ")})`,
            ]),
          ),
        };
      }
      if (this.wrapUp) {
        questions.next_step = {
          type: "choice",
          instructions: pre + "What next step has been agreed between the rep and the prospect so far?",
          criteria: nextStepOptions(this.economicBuyer()),
        };
      }
    }
    return { questions, ask };
  }

  private applyAnswers(
    res: JevResponse,
    pass: "fast" | "sweep",
    latch = true,
    ask?: Map<string, AskItem>,
    seenUpTo = Number.MAX_SAFE_INTEGER,
  ) {
    this.charge(res);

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

    if (pass !== "fast") return;
    const ph = res.answers.phase;
    if (ph && ph.type === "choice") {
      this.phase = { current: ph.choice, p: ph.probabilities[ph.choice] ?? 0 };
      // an early "I have a hard stop at 3" must not end the call: discovery resuming clears it,
      // unless a read-back or an agreed next step already happened
      const agreedStep = this.nextStep && this.nextStep.state !== "none";
      if (
        latch && this.wrapUp && !this.readBackLineId && !agreedStep &&
        (ph.probabilities.discovery ?? 0) >= CONFIG.discoveryResumeMin
      ) {
        this.wrapUp = false;
        this.wrapUpLineId = 0;
        this.nextStep = null;
        this.readBack.clear();
      }
      if (latch && !this.wrapUp && (ph.probabilities.wrap_up ?? 0) >= CONFIG.wrapUpMin) {
        this.wrapUp = true;
        // the phase was judged on the transcript as it stood when this pass started
        if (!this.readBackLineId) {
          const lastRep = [...this.lines].reverse().find((l) => l.speaker === "rep" && l.id <= seenUpTo);
          this.wrapUpLineId = lastRep?.id ?? this.lines[this.lines.length - 1]?.id ?? 0;
        }
        this.scheduleFast(); // next tick asks about the agreed next step
        const lastReply = [...this.lines].reverse().find((l) => l.speaker !== "rep");
        if (lastReply) this.trackFollowUp(this.checkReadBack(lastReply, this.epoch));
      }
    }
    const askAns = res.answers.ask;
    if (ask) this.updateAsk(ask, askAns && askAns.type === "choice" ? askAns.probabilities : null);
    const ns = res.answers.next_step;
    if (latch && ns && ns.type === "choice") {
      const p = ns.probabilities[ns.choice] ?? 0;
      const rank = (s: string) => NEXT_STEP_ORDER.indexOf(s);
      if (p >= CONFIG.choiceMin && (!this.nextStep || rank(ns.choice) > rank(this.nextStep.state))) {
        this.nextStep = { state: ns.choice, p };
        this.changed();
      } else if (!this.nextStep) {
        this.nextStep = { state: "none", p: ns.probabilities.none ?? 0 };
      }
    }
  }

  // ---------- stakeholder + verdict passes ----------

  private scheduleAux(delay: number = CONFIG.auxDebounceMs) {
    if (this.auxTimer || this.auxRunning) return;
    this.auxTimer = setTimeout(() => {
      this.auxTimer = null;
      void this.runAux();
    }, delay);
  }

  private async runAux() {
    this.auxRunning = true;
    const ep = this.epoch;
    this.auxEpoch = ep;
    let retryIn: number | null = null;
    try {
      for (const p of this.people) {
        if (!p.dirty) continue;
        p.dirty = false;
        await this.scoreStakeholder(p, ep);
        if (ep !== this.epoch) return;
      }
      if (this.ledgerVersion !== this.verdictVersion) {
        const wait = this.lastVerdictAt + CONFIG.verdictMinIntervalMs - Date.now();
        if (wait > 0) retryIn = wait;
        else await this.scoreVerdict(ep);
      }
    } catch (e) {
      this.fail(e);
    } finally {
      // a run orphaned by reset() leaves the flag to the new call's runs
      if (this.auxEpoch === ep) this.auxRunning = false;
      if (ep === this.epoch) {
        if (retryIn !== null) this.scheduleAux(retryIn);
        else if (this.people.some((p) => p.dirty) || this.ledgerVersion !== this.verdictVersion) this.scheduleAux();
        this.emit();
      }
    }
  }

  /** the evidence ledger as plain text — the state for the stage-gate verdict */
  private ledgerText(driverIds: Map<string, Finding>): string {
    const covered = this.elements.filter((e) => this.isChecked(e)).length;
    const flags = this.elements.reduce((n, e) => n + e.findings.filter((f) => f.kind === "red_flag").length, 0);
    const out = [
      "MEDDPICC deal ledger from a live discovery call. Evidence is quoted verbatim from the prospect.",
      `Covered: ${covered} of 8 elements. Red flags: ${flags}.`,
    ];
    let n = 0;
    // every element gets a fair share of driver options, its red flags and strongest evidence first
    const perElement = Math.ceil(CONFIG.maxDriverOptions / this.elements.length);
    for (const e of this.elements) {
      out.push(`${e.def.name} — ${this.isChecked(e) ? "COVERED" : "NOT COVERED"}`);
      const eligible = new Set(
        [...e.findings]
          .sort((a, b) => Number(b.kind === "red_flag") - Number(a.kind === "red_flag") || Number(b.strong) - Number(a.strong) || b.p - a.p)
          .slice(0, perElement),
      );
      for (const f of e.findings) {
        const id = `F${++n}`;
        if (eligible.has(f)) driverIds.set(id, f);
        const tags = [
          f.kind?.replace(/_/g, " "),
          f.certainty && f.certainty !== "fact" ? f.certainty : null,
          f.answer === "confirmed_only" ? "only agreed with the rep" : null,
          f.deflected ? `deflected the question "${f.deflected}"` : null,
          f.confirmed ? "confirmed in read-back" : null,
        ].filter(Boolean);
        out.push(`  ${id} [${tags.join("; ")}] "${f.text}"`);
      }
    }
    if (this.rivals.length) {
      out.push("Alternatives: " + this.rivals.map((r) => `${r.name} — ${r.status.replace(/_/g, " ")}`).join("; "));
    }
    const people = this.people.filter((p) => p.role);
    if (people.length) {
      out.push(
        "Stakeholders: " +
          people
            .map((p) => {
              const passed = [...p.tests].filter(([, v]) => v >= CONFIG.factThreshold).map(([k]) => k.replace(/_/g, " "));
              return `${p.contact ? "our contact" : p.name} — ${p.role!.replace(/_/g, " ")}${passed.length ? ` (${passed.join(", ")})` : ""}`;
            })
            .join("; "),
      );
    }
    if (this.wrapUp) out.push(`Next step: ${(this.nextStep?.state ?? "none").replace(/_/g, " ")}`);
    return out.join("\n");
  }

  private async scoreVerdict(ep: number) {
    const version = this.ledgerVersion;
    const drivers = new Map<string, Finding>();
    const state = this.ledgerText(drivers);
    this.verdictVersion = version;
    this.lastVerdictAt = Date.now();
    if (drivers.size === 0) return; // nothing to judge yet
    const questions: Record<string, JevQuestion> = {
      verdict: {
        type: "choice",
        instructions: "Based on this MEDDPICC evidence ledger, what should happen with this opportunity?",
        criteria: VERDICT,
      },
    };
    if (drivers.size > 1) {
      questions.driver = {
        type: "choice",
        instructions: "Which single piece of evidence in this ledger most determines whether this deal should advance?",
        criteria: Object.fromEntries([...drivers].map(([id, f]) => [id, `${id}: "${f.text}"`])),
      };
    }
    const res = await this.decider.ask(state, questions);
    if (ep !== this.epoch) return;
    this.charge(res);
    const v = res.answers.verdict;
    if (!v || v.type !== "choice") return;
    const elementOf = (f: Finding) => this.elements.find((e) => e.findings.includes(f))?.def.key ?? "";
    const d = res.answers.driver;
    const ranked =
      d && d.type === "choice"
        ? Object.entries(d.probabilities).sort((a, b) => b[1] - a[1]).slice(0, 3)
        : [...drivers.keys()].map((id) => [id, 1] as [string, number]);
    this.verdict = {
      verdict: v.choice,
      p: round2(v.probabilities[v.choice] ?? 0),
      probabilities: Object.fromEntries(Object.entries(v.probabilities).map(([k, p]) => [k, round2(p)])),
      drivers: ranked
        .filter(([id]) => drivers.has(id))
        .map(([id, p]) => {
          const f = drivers.get(id)!;
          return { findingId: f.id, element: elementOf(f), kind: f.kind, text: f.text, p: round2(p) };
        }),
    };
  }

  private fail(e: unknown) {
    this.lastError = e instanceof Error ? e.message : String(e);
    this.emit();
  }

  // ---------- output ----------

  private gateMet(e: ElementRuntime) {
    // gate: at least one listed fact must be established before checking
    return !e.def.gate || e.def.gate.some((fid) => (e.facts.get(fid) ?? 0) >= CONFIG.factThreshold);
  }

  private isChecked(e: ElementRuntime) {
    return e.pCov >= this.checkThreshold && this.gateMet(e) && e.findings.some((f) => f.strong);
  }

  snapshot(): EngineSnapshot {
    const elements: ElementSnapshot[] = this.elements.map((e) => {
      const open = this.openSteps(e);
      return {
        key: e.def.key,
        letter: e.def.letter,
        name: e.def.name,
        score: round2(e.score),
        liveScore: round2(e.liveScore),
        pCovered: round2(e.pCov),
        livePCovered: round2(e.livePCov),
        confidence: round2(e.confidence),
        gateMet: this.gateMet(e),
        evidenceMet: e.findings.some((f) => f.strong),
        gate: e.def.gate ?? [],
        checked: this.isChecked(e),
        facts: e.def.facts.map((f) => {
          const v = e.facts.get(f.id) ?? 0;
          return { id: f.id, statement: f.statement, value: round2(v), met: v >= CONFIG.factThreshold };
        }),
        findings: [...e.findings].sort((a, b) => a.t - b.t || a.lineId - b.lineId),
        kinds: e.def.kinds,
        suggestions: (open.length ? open : e.def.ladder).map((s) => s.q),
      };
    });
    const eb = this.economicBuyer();
    const people: Stakeholder[] = this.people.map((p) => ({
      name: p.name,
      contact: p.contact,
      role: p.role,
      roleP: round2(p.roleP),
      tests: Object.fromEntries(Object.keys(CHAMPION_TESTS).map((k) => [k, round2(p.tests.get(k) ?? 0)])),
      mentions: p.contact
        ? this.lines.filter((l) => l.speaker !== "rep").length
        : this.lines.filter((l) => mentions(l.text, p.aliases)).length,
    }));
    const competitors: Competitor[] = this.rivals.map((r) => ({
      name: r.name,
      status: r.status,
      label: competitorStatusLabel(r.name, r.status),
      p: round2(r.p),
      question: competitorQuestion(r.name, r.status),
      quote: r.quote,
    }));
    return {
      elements,
      transcriptChars: this.lines.reduce((n, u) => n + u.text.length, 0),
      utteranceCount: this.lines.length,
      startedAt: this.lines[0]?.t ?? null,
      updatedAt: Date.now(),
      checkThreshold: this.checkThreshold,
      phase: { current: this.phase.current, p: round2(this.phase.p), wrapUp: this.wrapUp },
      // a question answered or an element covered since the last pass leaves the panel right away
      askNext: (() => {
        const open = this.askCandidates(Number.MAX_SAFE_INTEGER);
        return this.askSlots.filter((s) => open.has(s.id)).map(({ id: _id, importance: _imp, since: _since, ...a }) => a);
      })(),
      stakeholders: { people, candidates: this.candidates.map((c) => c.name) },
      competitors,
      nextStep: this.wrapUp
        ? {
            state: this.nextStep?.state ?? "none",
            p: round2(this.nextStep?.p ?? 0),
            question: nextStepQuestion(this.nextStep?.state ?? "none", eb),
            economicBuyer: eb,
          }
        : null,
      readBack: this.readBackPoints(),
      verdict: this.verdict,
      corrections: this.corrections,
      cost: { ...this.cost, estUsd: Number(this.cost.estUsd.toFixed(5)) },
      lastError: this.lastError,
    };
  }

  setAnalysis(a: CallAnalysis) {
    this.analysis = a;
  }

  getAnalysis(): CallAnalysis | null {
    return this.analysis;
  }

  exportReport() {
    const snapshot = this.snapshot();
    // MEDDPICC deal-review format: coverage, evidence, what we still don't know, what to ask
    const dealReview = snapshot.elements.map((e) => ({
      element: `${e.letter} — ${e.name}`,
      status: e.checked ? "COVERED" : "GAP",
      evidence: e.findings.map((f) => ({
        kind: f.kind,
        certainty: f.certainty,
        answer: f.answer,
        deflected: f.deflected,
        confirmed: f.confirmed,
        source: f.source,
        text: f.text,
      })),
      unknowns: e.facts.filter((f) => !f.met).map((f) => f.statement.split(" — ")[0]),
      nextQuestion: e.checked ? null : (e.suggestions[0] ?? null),
    }));
    return {
      generatedAt: new Date().toISOString(),
      verdict: snapshot.verdict,
      dealReview,
      stakeholders: snapshot.stakeholders.people,
      competitors: snapshot.competitors,
      nextStep: snapshot.nextStep,
      economicBuyer: this.economicBuyer(),
      readBack: snapshot.readBack,
      dismissed: this.dismissed,
      analysis: this.analysis,
      snapshot,
      transcript: this.transcriptTail(this.lines.length),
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
