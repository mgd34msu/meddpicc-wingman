/**
 * MEDDPICC element definitions: the Jev Score rubric (4 levels → score 0..3),
 * Noul fact checks, and suggested discovery questions surfaced while open.
 *
 * Scoring doctrine: levels are evidence-anchored — each level names the exact
 * kind of transcript evidence it requires, and the preamble forbids inference.
 * Evidence must come from the PROSPECT; the rep suggesting something does not
 * count. An element only *checks* when P(level ≥ 2) clears the threshold AND
 * its `gate` facts (if any) are established; see engine.ts.
 */

export interface FactDef {
  id: string;
  statement: string;
}

export interface ElementDef {
  key: string;
  letter: string;
  name: string;
  instructions: string;
  criteria: [string, string, string, string];
  facts: FactDef[];
  /**
   * this element's option in the per-utterance MEDDPICC Choice: elements compete
   * for each statement, so the description must say what does NOT belong here too
   */
  classify: string;
  /** evidence kinds within this element (second Choice), id → description */
  kinds: Record<string, string>;
  /** fact ids — at least ONE must be established before this element can check */
  gate?: string[];
  /**
   * depth ladder of curated discovery questions, in the order MEDDPICC digs
   * (e.g. Pain: problem → impact → cost → cost of inaction); each step seeks one
   * evidence kind and is filled once firsthand evidence of that kind exists, or of a
   * kind that presupposes it (`impliedBy`: naming who signs off identifies the buyer), or
   * once the step's fact is established (`fact`)
   */
  ladder: { kind: string; q: string; impliedBy?: string[]; fact?: string }[];
}

const PREAMBLE =
  "This is an excerpt from a live B2B sales discovery call transcript (REP is the seller, PROSPECT is the buyer). " +
  "Score STRICTLY from what is explicitly said in this excerpt. Never infer, assume, or extrapolate beyond the words present; " +
  "absence of explicit evidence means the lower level. Evidence must come from the PROSPECT's own statements — something the " +
  "REP says or suggests only counts if the prospect explicitly confirms it. Lines labeled CALL are mixed call audio that may " +
  "contain both parties: attribute a CALL statement to the prospect unless it is clearly the seller speaking (pitching, " +
  "asking discovery questions, or restating the buyer's words back to them). The excerpt may be a partial window of a longer " +
  "call — score only what this excerpt contains; earlier coverage is tracked separately. ";

export const ELEMENTS: ElementDef[] = [
  {
    key: "metrics",
    letter: "M",
    name: "Metrics",
    instructions:
      PREAMBLE +
      "MEDDPICC Metrics are the quantified business OUTCOMES the buyer expects from solving the problem — the measurable results they will use to judge success and justify the purchase (e.g. 'cut close from 9 days to 2', 'reduce churn 5 points', 'save $500k a year'). " +
      "Figures that only describe how bad things are today (current costs, hours wasted, error losses) are quantified PAIN, not Metrics, unless they are stated as part of a target. " +
      "How well does this excerpt establish the buyer's success metrics?",
    criteria: [
      "No desired outcome or success measure is stated (current-state costs alone do not count)",
      "A desired outcome is stated without numbers ('faster close', 'less manual work', 'better visibility')",
      "The prospect states an explicit quantified target or success measure (a number they want to reach, or a stated KPI they will judge success by)",
      "A quantified target is stated AND tied to business value or to who measures it (the KPI they or leadership are judged on, or the dollar value of hitting it)",
    ],
    facts: [
      {
        id: "metrics_target",
        statement:
          "The prospect stated a quantified target outcome they want to achieve (a specific number to reach) — figures describing only the current problem do not count",
      },
      {
        id: "metrics_kpi",
        statement:
          "The prospect said how success will be measured — the KPI or number they or their leadership are judged on",
      },
    ],
    gate: ["metrics_target"],
    classify:
      "The buyer's quantified business OUTCOME or success measure: a target number they want to reach, a before-to-after improvement, a KPI they or leadership will judge success by, or the dollar value of succeeding. NOT today's costs, hours, or losses (that is Identify Pain), and NOT company size or approval limits.",
    kinds: {
      target: "a specific number or improvement they want to reach",
      kpi: "the KPI or measure they or their leadership are judged on",
      value: "the business or dollar value of achieving the outcome",
      red_flag:
        "no measurable goal: they can't or don't quantify success, or only want things vaguely 'better' — a qualification gap",
    },
    ladder: [
      { kind: "target", q: "If this works, what number changes 6–12 months from now?", fact: "metrics_target" },
      { kind: "kpi", q: "How will you measure whether this was a success — and who looks at that number?", fact: "metrics_kpi" },
      { kind: "value", q: "What is hitting that number worth to the business?" },
    ],
  },
  {
    key: "economicBuyer",
    letter: "E",
    name: "Economic Buyer",
    instructions:
      PREAMBLE +
      "How well does this excerpt identify the person with final budget authority (the economic buyer) and a path to reach them?",
    criteria: [
      "No reference to budget ownership or final approval at all",
      "Budget or an approval process is referenced, but no specific person or role is identified",
      "The prospect explicitly identifies a specific person or role as holding the budget or final sign-off",
      "The economic buyer is explicitly identified AND a concrete step to involve them is discussed (a planned meeting or introduction)",
    ],
    facts: [
      {
        id: "eb_named",
        statement: "The prospect named a specific person or role holding final sign-off or budget authority",
      },
      {
        id: "eb_access",
        statement: "Getting the economic buyer into a meeting or next step was discussed",
      },
    ],
    gate: ["eb_named"],
    classify:
      "Who holds the budget or final sign-off for this purchase, their authority (e.g. spending limits), or getting that person involved.",
    kinds: {
      identified: "names the person or role with budget or final sign-off",
      authority: "describes their spending authority or approval limit",
      access: "a plan or step to involve the economic buyer",
      red_flag:
        "budget owner unknown or avoided: not sure who signs off, 'we'd figure that out later', or the contact isn't involved in budget decisions — a qualification gap",
    },
    ladder: [
      { kind: "identified", q: "Whose budget would this come out of?", fact: "eb_named", impliedBy: ["authority", "access"] },
      { kind: "authority", q: "Does that sign-off sit with them alone, or does it go higher above a certain amount?" },
      { kind: "access", q: "Could we get them into the next conversation?", fact: "eb_access" },
    ],
  },
  {
    key: "decisionCriteria",
    letter: "D",
    name: "Decision Criteria",
    instructions:
      PREAMBLE +
      "How well does this excerpt establish the criteria the prospect will use to evaluate and compare solutions — requirements a purchased product must meet? " +
      "Desired business outcomes (e.g. 'we want a faster close') are NOT decision criteria; only requirements on the solution itself count.",
    criteria: [
      "Nothing about evaluation requirements or what matters when comparing options",
      "A single vague preference or wish is mentioned, with no explicit solution requirements",
      "The prospect states two or more explicit solution requirements (named integrations, a security standard, a required capability, a pricing constraint)",
      "Explicit must-have requirements are stated AND how options will be compared is described (a formal process, scorecard, or required proof-of-concept)",
    ],
    facts: [
      {
        id: "dc_musthaves",
        statement:
          "The prospect stated specific requirements any purchased solution must meet (a named integration, security standard, compliance need, or capability) — desired business outcomes do not count",
      },
      {
        id: "dc_formal",
        statement: "A formal evaluation process (RFP, scorecard, required proof-of-concept) was mentioned",
      },
    ],
    gate: ["dc_musthaves", "dc_formal"],
    classify:
      "Requirements a purchased solution must meet (integrations, security or compliance certifications, required capabilities, pricing constraints) or how competing options will be evaluated and compared. NOT the business outcome they want (that is Metrics).",
    kinds: {
      requirement: "a must-have the product itself must satisfy",
      evaluation: "how options will be evaluated or compared (RFP, scorecard, proof-of-concept)",
      red_flag:
        "no clear requirements: anything would do, 'if it's good it's good', or they can't say what matters — a qualification gap",
    },
    ladder: [
      { kind: "requirement", q: "Any hard requirements — security, integrations, compliance?", fact: "dc_musthaves" },
      { kind: "evaluation", q: "How will you compare the options — is there a scorecard or a proof-of-concept?", fact: "dc_formal" },
    ],
  },
  {
    key: "decisionProcess",
    letter: "D",
    name: "Decision Process",
    instructions:
      PREAMBLE +
      "How well does this excerpt establish the steps, people, and timeline by which the prospect will make the PURCHASE DECISION? " +
      "Timeframes about business outcomes (e.g. 'improve X within six months') are NOT decision timelines; only when and how the buying decision gets made counts.",
    criteria: [
      "Nothing about how a decision like this gets made",
      "A stakeholder OR a vague timeframe for deciding is mentioned, but not a sequence or a date",
      "The prospect states both who is involved in the decision AND an explicit timeframe or target date for deciding",
      "Steps, stakeholders, and decision timeline are stated AND an explicit compelling event with a date (renewal, audit, launch, budget cycle) is driving it",
    ],
    facts: [
      {
        id: "dp_timeline",
        statement:
          "The prospect stated a timeline or target date for making the purchase decision — timeframes for business outcomes (like 'improve X in six months') do not count",
      },
      {
        id: "dp_event",
        statement:
          "The prospect mentioned a compelling event with a date (contract renewal, audit, launch, budget cycle) creating urgency to decide",
      },
    ],
    gate: ["dp_timeline", "dp_event"],
    classify:
      "How and when the PURCHASE DECISION gets made: who is involved in deciding, the approval steps, the decision timeline or deadline, or a compelling event forcing a decision. NOT contracting after the decision (that is Paper Process).",
    kinds: {
      stakeholders: "who participates in the decision",
      steps: "the concrete approval steps or sequence the purchase goes through — deferrals and vague maybes are red flags, not steps",
      timeline: "when the decision will be made",
      compelling_event: "a dated event creating urgency (renewal, audit, launch, budget cycle)",
      red_flag:
        "no defined process or timeline: 'we'd figure it out', 'no real timeline', 'lots of cooks', deferring ('maybe eventually', 'let me look at the materials first'), or dates unrelated to the purchase — a qualification gap",
    },
    ladder: [
      { kind: "stakeholders", q: "Who else weighs in before a decision gets made?", impliedBy: ["steps"] },
      { kind: "steps", q: "Walk me through what happens between now and a signed decision." },
      { kind: "timeline", q: "When do you need a decision made by?", fact: "dp_timeline", impliedBy: ["compelling_event"] },
      { kind: "compelling_event", q: "Is there an event driving that date — a renewal, an audit, a launch?", fact: "dp_event" },
    ],
  },
  {
    key: "paperProcess",
    letter: "P",
    name: "Paper Process",
    instructions:
      PREAMBLE +
      "How well does this excerpt establish the contracting path after a verbal yes — procurement, legal review, vendor security review, signatures? " +
      "Product requirements (e.g. 'it must be SOC 2 compliant') are decision criteria, NOT paper process; approval of the decision itself is decision process, NOT paper process. Only the buyer's contracting/procurement steps count.",
    criteria: [
      "No mention of contracting, procurement, legal, or security review",
      "Procurement or legal is acknowledged to exist, with no specifics",
      "The prospect names a specific contracting step (security review, MSA redlines, vendor onboarding) or states a typical duration",
      "The path from verbal yes to signature is explicitly mapped, with owners and rough durations",
    ],
    facts: [
      {
        id: "pp_security",
        statement:
          "The prospect described a security or risk review STEP in their purchasing process (vendor security review, questionnaire, risk assessment) — a product needing to be compliant or certified (like SOC 2) is a decision criterion and does not count",
      },
      {
        id: "pp_duration",
        statement: "The prospect mentioned how long procurement or legal typically takes",
      },
    ],
    gate: ["pp_security", "pp_duration"],
    classify:
      "The contracting path AFTER a decision: procurement, legal review, vendor security review, MSA or redlines, vendor onboarding, signatures, and how long those take. NOT product compliance requirements like needing SOC 2 (that is Decision Criteria).",
    kinds: {
      procurement_legal: "procurement or legal steps",
      security_review: "a vendor security or risk review step",
      duration: "how long contracting typically takes",
      red_flag:
        "contracting path unknown or avoided — a qualification gap",
    },
    ladder: [
      { kind: "procurement_legal", q: "Once you pick a vendor, what do procurement and legal look like?" },
      { kind: "security_review", q: "Does a security review apply to a purchase like this?", fact: "pp_security" },
      { kind: "duration", q: "How long did contracting take on your last purchase like this?", fact: "pp_duration" },
    ],
  },
  {
    key: "identifyPain",
    letter: "I",
    name: "Identify Pain",
    instructions:
      PREAMBLE +
      "How well does this excerpt articulate a concrete business problem — what is broken, who feels it, and what happens if nothing changes?",
    criteria: [
      "No business problem is stated",
      "A problem is stated generically, with no specifics about impact or who is affected",
      "The prospect describes a specific problem with explicit detail: what breaks, who feels it, or the current workaround",
      "A specific problem is described AND its cost is quantified, or the cost of inaction, a triggering event, or explicit urgency is stated",
    ],
    facts: [
      {
        id: "pain_quantified",
        statement:
          "The prospect quantified the current problem (what it costs today in money, hours, errors, or lost revenue)",
      },
      {
        id: "pain_trigger",
        statement: "The prospect described what triggered them to look for a solution now",
      },
      {
        id: "pain_cost_of_nothing",
        statement: "The consequences of doing nothing were discussed",
      },
    ],
    classify:
      "TODAY'S business problem: what is broken, what it costs today in money, hours, errors or losses, who feels it, the current workaround, what triggered the search now, or the consequence of doing nothing.",
    kinds: {
      problem: "what is broken or not working",
      quantified_cost: "a figure for what the problem costs today",
      impact: "who or what is affected and how",
      workaround: "how they cope with it today",
      trigger: "what made them look for a solution now",
      cost_of_inaction: "what happens if nothing changes",
      red_flag:
        "weak or denied pain: things are 'okay', 'not on fire', no impact they can name, or they don't track it — a qualification gap",
    },
    ladder: [
      { kind: "problem", q: "What's not working today?", impliedBy: ["impact", "quantified_cost", "workaround", "cost_of_inaction"] },
      { kind: "impact", q: "Who feels that most, and how does it show up?" },
      { kind: "quantified_cost", q: "What does that cost you — in hours, dollars, or errors?", fact: "pain_quantified" },
      { kind: "cost_of_inaction", q: "What happens if nothing changes this year?", fact: "pain_cost_of_nothing" },
      { kind: "trigger", q: "What made you take this call now?", fact: "pain_trigger" },
      { kind: "workaround", q: "How are you handling it today?" },
    ],
  },
  {
    key: "champion",
    letter: "C",
    name: "Champion",
    instructions:
      PREAMBLE +
      "How strong is the explicit evidence in this excerpt that our contact is a true champion — someone with influence and a personal stake who will act on our behalf internally? " +
      "Friendly engagement, politeness, or 'send me some info' is NOT champion evidence.",
    criteria: [
      "No evidence of an internal advocate beyond polite participation in the call",
      "The contact is engaged and answers willingly, but shows no influence, personal stake, or willingness to act",
      "The contact explicitly reveals influence or a personal stake (owns the problem, gains personally from solving it) or proactively offers internal information",
      "The contact explicitly commits to a concrete internal action on our behalf: scheduling stakeholders, introducing the economic buyer, or sharing internal documents",
    ],
    facts: [
      {
        id: "champ_action",
        statement:
          "The contact committed to a concrete internal action (an introduction, scheduling a meeting with stakeholders, sharing internal documents) — agreeing to receive materials does not count",
      },
      {
        id: "champ_stake",
        statement: "The contact expressed a personal stake in solving this problem",
      },
    ],
    gate: ["champ_action"],
    classify:
      "The SPEAKER'S OWN stake, influence, or commitment to act internally on our behalf: personal ownership of the problem or gain from solving it, internal influence, or concrete actions like introducing stakeholders, scheduling the decision-makers, or sharing internal documents. Merely agreeing to receive information or mentioning it casually does not count.",
    kinds: {
      stake: "personal stake: owns the problem or gains from solving it",
      influence: "internal influence or access to decision-makers",
      commitment:
        "a concrete, specific internal action on our behalf (setting up a named meeting, introducing a named person, sharing a specific internal document) — casual mentions or agreeing to receive information are red flags, not commitments",
      red_flag:
        "noncommittal contact: only agrees to receive information, casually promises to 'mention it', defers involving anyone, or shows no stake or influence — a qualification gap",
    },
    ladder: [
      { kind: "stake", q: "What would solving this mean for you personally?", fact: "champ_stake" },
      { kind: "influence", q: "Who listens to you on this internally — how have purchases like this gone before?" },
      { kind: "commitment", q: "Would you be willing to set up time with the other stakeholders?", fact: "champ_action" },
    ],
  },
  {
    key: "competition",
    letter: "C",
    name: "Competition",
    instructions:
      PREAMBLE +
      "How well does this excerpt establish the competitive landscape — other vendors, an internal build, an incumbent, or explicit status quo — according to the PROSPECT? " +
      "A vendor named only by the REP does not count, and if the prospect denies evaluating alternatives, that denial is level 0-1 evidence at most. " +
      "The prospect merely having a problem or 'looking for a solution' is NOT competition evidence.",
    criteria: [
      "No alternatives are mentioned by the prospect. Seeking a solution, or a rep-named vendor the prospect does not confirm, does not count",
      "The prospect explicitly states they are evaluating or talking to other options, but names none",
      "The prospect names at least one specific alternative they are actually considering: a vendor, a specific internal-build plan, a named incumbent, or an explicit intent to stay with the status quo",
      "The prospect names specific alternatives AND their status is explicit (demos seen, how far along, incumbent relationship), so our position can be assessed",
    ],
    facts: [
      {
        id: "comp_named",
        statement:
          "The PROSPECT named or explicitly confirmed a specific competing vendor, incumbent, or internal-build option they are considering — a vendor mentioned only by the rep, or one the prospect denies evaluating, does not count",
      },
      {
        id: "comp_status",
        statement: "The prospect described where they stand with other options (demos seen, trials running)",
      },
    ],
    gate: ["comp_named"],
    classify:
      "Alternatives the PROSPECT is actually considering: named competing vendors, an internal build, an incumbent tool, or explicitly staying with the status quo, and where they stand with them. Vendors named only by the rep, or tools they use for unrelated purposes, do not count.",
    kinds: {
      vendor: "a named competing vendor",
      internal_build: "building it themselves",
      incumbent_status_quo: "an incumbent tool or explicitly doing nothing",
      status: "where they stand with alternatives (demos, trials, preference)",
      red_flag:
        "denies or deflects alternatives: not looking at anyone, just gathering info — a qualification gap",
    },
    ladder: [
      { kind: "vendor", q: "Are you looking at other options for this?", fact: "comp_named", impliedBy: ["status", "internal_build", "incumbent_status_quo"] },
      { kind: "status", q: "Where are you with the other options — demos, trials?", fact: "comp_status" },
      { kind: "internal_build", q: "Is building it in-house on the table?" },
      { kind: "incumbent_status_quo", q: "What happens if you stick with what you have today?" },
    ],
  },
];

export const elementByKey = new Map(ELEMENTS.map((e) => [e.key, e]));

// ---------- per-statement evidence quality (Choice options) ----------

/** B: how certain a statement is — only firsthand facts can check an element */
export const CERTAINTY: Record<string, string> = {
  fact:
    "The main claim is stated as a fact, a firm goal, or a plan from the speaker's own knowledge ('Dana signs off on anything over ten grand', 'the goal is to close in two days', 'we're evaluating Numeric'). Approximate figures ('about', 'roughly', 'maybe five') do not make it less of a fact",
  secondhand:
    "The main claim only reports what someone else said, believes, or decided, and the speaker does not state it as their own knowledge ('my boss thinks…', 'I heard procurement wants…')",
  hedged:
    "The main claim itself is uncertain or a guess: 'I think the CFO signs', 'probably', 'I'm not sure', 'I'd have to check'. A hedged side detail does not make a firm main claim hedged",
  hypothetical:
    "The main claim is speculation about a scenario that may never happen, not a fact, goal, or plan: 'if we ever did…', 'it could be…', 'we might someday…'",
};

/** how certainty is asked: the main claim decides it, not side details */
export const CERTAINTY_QUESTION =
  "How certain is the MAIN claim of this statement, as the speaker states it? Judge the core claim, not side details or approximate numbers.";

/** A: what the rep's question (the line marked 'Q>') was about */
export const QUESTION_NONE = "The rep's line asks no qualification question: small talk, pitching, a statement, or a closing remark";

/** A: the form of the rep's question — leading questions produce weak evidence */
export const QUESTION_FORM: Record<string, string> = {
  open: "An open question that lets the buyer answer in their own words ('What happens if…?', 'How do you…?')",
  closed: "A closed yes/no or short-answer question that does not suggest the answer",
  leading: "A leading question that puts the answer in the buyer's mouth ('So the CFO signs off, right?', 'I assume that costs a lot?')",
  stacked: "Several questions asked at once, so it is unclear which one is being answered",
  read_back:
    "A read-back: the rep summarizes several things the buyer said earlier and asks them to confirm it is right",
  not_question: "Not a question at all: a statement, pitch, or pleasantry",
};

/** A: how the prospect's line answers the rep's question (the line marked 'Q>') */
export const ANSWER_QUALITY: Record<string, string> = {
  answered: "Answers the question directly, with their own specifics",
  confirmed_only:
    "Only agrees with or repeats what the rep said ('yeah', 'right', 'exactly'), adding no information of their own",
  partial: "Answers part of the question, or answers vaguely, leaving the core of it unanswered",
  deflected:
    "Avoids answering: postpones it ('we'd figure that out later'), says it isn't their area, or gives a non-answer",
  changed_subject: "Ignores the question and talks about something else",
  not_a_reply: "The rep's line asked nothing, so there is nothing to answer",
};

// ---------- names: stakeholders (C) and competitors (G) ----------

/** what a capitalized name in a prospect statement refers to */
export const ENTITY_TYPE: Record<string, string> = {
  person: "A specific individual person, referred to by their first or full name",
  vendor_product: "A company, vendor, software product, or tool",
  other: "Something else: a place, team, department, job title, acronym, event, or ordinary word",
};

/**
 * what a named vendor/product is in THIS deal — the roles compete, so a required
 * integration or a build platform can't masquerade as a competitor
 */
export const vendorRole = (n: string): Record<string, string> => ({
  alternative: `${n} is a competing vendor or product the prospect is evaluating or considering instead of us`,
  incumbent: `${n} is what they use today for the specific problem this purchase solves, and the prospect ties it to that problem (the system or contract this would replace) — appearing in a list of tools the team uses day to day does not count`,
  integration_or_platform: `${n} is a system the new solution must work with, or a platform they would build an in-house solution on`,
  unrelated: `${n} does a different job than this purchase, or is only named in a list of tools the team uses without being tied to this problem, or only the rep mentioned it`,
});

/** vendor roles that make a named vendor competition */
export const COMPETING_ROLES = new Set(["alternative", "incumbent"]);

/** Nouls for the two alternatives that have no vendor name */
export const BUILD_CHECK =
  "The PROSPECT says they or their team are considering building this themselves in-house instead of buying";
export const STATUS_QUO_CHECK =
  "The PROSPECT explicitly names keeping their current setup or doing nothing as an option they are weighing against buying (for example 'there's a case for sticking with what we have'). Low urgency, a lack of pain, or not looking at vendors is NOT this — those are pain and timeline gaps";

/** G: where an alternative stands in the evaluation, each with the follow-up to ask */
export const COMPETITOR_STATUS: Record<string, { desc: string; ask: (name: string) => string }> = {
  incumbent: {
    desc: "the incumbent: what they use today and would be replacing",
    ask: () => "What's working well with them today, and what isn't?",
  },
  evaluating: {
    desc: "actively being considered: demos, a trial, or talks in progress — or, for building in-house or doing nothing, the prospect is weighing it as a real option",
    ask: () => "How are you comparing the options you're looking at?",
  },
  preferred: {
    desc: "preferred or leading: the buyer explicitly leans toward it or speaks favorably about choosing it",
    ask: () => "What do you like about their approach?",
  },
  eliminated: {
    desc: "eliminated or rejected: ruled out, or the buyer is skeptical and moving away from it",
    ask: () => "What ruled them out?",
  },
  price_check: {
    desc: "used only as a price check or benchmark, not a serious contender",
    ask: () => "If price were equal, what would decide it?",
  },
  unclear: {
    desc: "where it stands is not established by what was said",
    ask: (name) => `Where does ${name} stand in your evaluation?`,
  },
};

/** built-in alternatives that have no vendor name */
export const INTERNAL_BUILD = "Internal build";
export const STATUS_QUO = "Status quo (do nothing)";

/** follow-ups for the built-in alternatives — vendor questions ("their approach") don't fit them */
const BUILTIN_ASK: Record<string, Record<string, string>> = {
  [STATUS_QUO]: {
    incumbent: "What does sticking with the current process cost you over the next year?",
    evaluating: "What happens if you keep things as they are?",
    preferred: "What would have to be true for changing this to be worth it?",
    eliminated: "What made staying as-is a non-option?",
    price_check: "What would make the switch worth the cost?",
    unclear: "What happens if you change nothing?",
  },
  [INTERNAL_BUILD]: {
    incumbent: "How much time goes into maintaining what you built today?",
    evaluating: "Who would build and maintain it, and what else would they not be doing?",
    preferred: "What makes building it yourselves more attractive?",
    eliminated: "What ruled out building it yourselves?",
    price_check: "How does the cost of building compare, once maintenance is included?",
    unclear: "Is building it yourselves a real option?",
  },
};

/** how a status reads for the built-ins, where vendor wording ("evaluating") doesn't fit */
const BUILTIN_LABEL: Record<string, string> = {
  incumbent: "current approach",
  evaluating: "on the table",
  preferred: "preferred",
  eliminated: "ruled out",
  price_check: "cost benchmark",
  unclear: "unclear",
};

/** the status as shown for one alternative */
export const competitorStatusLabel = (name: string, status: string): string =>
  BUILTIN_ASK[name] ? (BUILTIN_LABEL[status] ?? status) : status.replace(/_/g, " ");

/** the follow-up to ask about one alternative, given where it stands */
export const competitorQuestion = (name: string, status: string): string =>
  BUILTIN_ASK[name]?.[status] ?? (COMPETITOR_STATUS[status] ?? COMPETITOR_STATUS.unclear).ask(name);

/** C: a person's role in this buying decision */
export const STAKEHOLDER_ROLE: Record<string, string> = {
  economic_buyer: "Holds the budget or final sign-off for this purchase",
  champion: "Sells for us internally: has influence and a personal stake, and takes action to move this deal forward",
  coach: "Gives inside information and guidance, but lacks the power or the will to drive the deal",
  technical_evaluator: "Evaluates technical fit: integrations, security, requirements",
  end_user: "Will use the product day to day",
  blocker: "Opposes this purchase, prefers an alternative, or slows it down",
  unknown: "Their role in this decision is not established by what was said",
};

/** C: the classic Champion tests, applied to every stakeholder (Noul statements) */
export const CHAMPION_TESTS: Record<string, (who: string) => string> = {
  power: (who) => `${who} has power over this decision: budget, final say, or a formal role in approving it`,
  influence: (who) => `${who} has influence: others follow their lead, or they shape the evaluation`,
  personal_win: (who) => `${who} personally gains if this problem is solved: their goals, role, or reputation depend on it`,
  action: (who) =>
    `${who} has taken or committed to a concrete action that moves this deal forward: an introduction, scheduling a meeting with stakeholders, or sharing internal documents — agreeing to receive information does not count`,
};

// ---------- call phase and next step (H) ----------

export const CALL_PHASE: Record<string, string> = {
  opening: "Opening: introductions, small talk, setting the agenda",
  discovery: "Discovery: questions and answers about the buyer's situation, needs, people, and process",
  wrap_up:
    "Wrapping up: running out of time, discussing next steps, summarizing, or saying goodbye ('we're about out of time', 'what are next steps', 'I have a hard stop')",
};

/** what next step has been agreed; options name the economic buyer when known */
export const nextStepOptions = (eb: string | null): Record<string, string> => {
  const who = eb ? `${eb} (the economic buyer)` : "the economic buyer";
  return {
    dated_with_eb: `A next meeting with a specific day or date has been agreed, and it includes ${who}`,
    dated_contact_only: `A next meeting with a specific day or date has been agreed, but without ${who}`,
    vague: "Next steps are only vague: 'touch base', 'send info', 'circle back', 'talk soon', with no specific day or date",
    none: "No next step has been agreed",
  };
};

/** ordered weakest → strongest; the strongest agreed state latches */
export const NEXT_STEP_ORDER = ["none", "vague", "dated_contact_only", "dated_with_eb"];

export const nextStepQuestion = (state: string, eb: string | null): string | null => {
  const who = eb ?? "whoever signs off";
  switch (state) {
    case "none":
      return "Before we wrap — can we get our next conversation on the calendar now?";
    case "vague":
      return "Can we put a specific day and time on that now?";
    case "dated_contact_only":
      return `Could we include ${who} in that meeting?`;
    default:
      return null;
  }
};

// ---------- read-back (F) ----------

/** what happened to one read-back point — options compete, so silence isn't read as agreement */
export const READ_BACK: Record<string, string> = {
  confirmed:
    "The rep read back the core of it — in any wording, even a shortened version that leaves out details — and the prospect confirmed it as accurate, individually or as part of 'everything else is right'",
  corrected: "The rep read back the core of it and the prospect corrected, contradicted, or changed it",
  not_read_back:
    "Nothing the rep read back covers the core of this point, or the prospect has not responded to it yet",
  said_during_read_back:
    "This quote is itself something the prospect said in response to the read-back (such as their correction), not a point the rep read back to them",
};

// ---------- stage-gate verdict (I) ----------

export const VERDICT: Record<string, string> = {
  advance:
    "Qualified to advance to the next stage: real, quantified pain, an identified economic buyer, a contact who has taken action, and a defined decision process — remaining gaps are minor",
  needs_discovery:
    "A real opportunity that is under-qualified: the prospect acknowledges a real problem, but key elements are still unknown rather than negative, so more discovery is needed before advancing",
  at_risk:
    "A real opportunity — the prospect acknowledges a real, specific problem and some qualification exists — but red flags threaten it: deflected questions, an unknown or unreachable economic buyer, a noncommittal contact, no timeline, or a preferred competitor",
  disqualify:
    "Not a real opportunity: the prospect does not acknowledge a real, costly problem, and there is no defined process, no access to the buyer, and no commitment — continuing would waste selling time",
};
