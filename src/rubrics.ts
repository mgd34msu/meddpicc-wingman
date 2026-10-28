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
  suggestions: string[];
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
    suggestions: [
      "If this works, what number changes 6–12 months from now?",
      "How will you measure whether this was a success?",
      "What is that improvement worth to the business?",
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
    suggestions: [
      "Whose budget would this come out of?",
      "Who signed off the last time you bought something like this?",
      "Could we get them into the next conversation?",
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
    suggestions: [
      "When you compare options, what matters most?",
      "Any hard requirements — security, integrations, compliance?",
      "Is there a formal evaluation or scorecard on your side?",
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
    suggestions: [
      "If this goes well, what happens next on your side?",
      "Who else weighs in before a decision gets made?",
      "Is there a date this needs to be solved by?",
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
    suggestions: [
      "Once you pick a vendor, what does procurement look like?",
      "Does a security review apply to a purchase like this?",
      "How long did legal take on your last SaaS purchase?",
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
    suggestions: [
      "What made you take this call now?",
      "How are you handling this today?",
      "What happens if nothing changes this year?",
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
    suggestions: [
      "Would you be open to introducing us to the other stakeholders?",
      "What would success here mean for you personally?",
      "Could you share the internal doc you mentioned?",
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
    suggestions: [
      "Are you looking at other options for this?",
      "Is building in-house or doing nothing on the table?",
      "Anyone you've already seen a demo from?",
    ],
  },
];

export const elementByKey = new Map(ELEMENTS.map((e) => [e.key, e]));
