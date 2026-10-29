export const CONFIG = {
  port: Number(process.env.PORT ?? 3000),

  /** min gap between fast-loop Jev calls (debounced on new transcript) */
  fastIntervalMs: 700,
  /** sliding window for the fast loop — roughly the last minute of talk */
  fastWindowChars: 2200,

  /** full-transcript corroboration sweep cadence */
  sweepIntervalMs: 45_000,
  /** cap full-transcript state well inside Jev's 32K-token context */
  sweepWindowChars: 100_000,

  /**
   * P(level ≥ 2) at which an element counts as covered. Checking on probability
   * mass (not expected score) stops model uncertainty inflating into false
   * positives: expected score 1.8 can mean "unsure between 1 and 2", which must
   * NOT check an element.
   */
  checkThreshold: 0.65,
  /** noul probability at which a fact counts as established */
  factThreshold: 0.8,

  /** Choice probability at which the winning element files an utterance as a finding */
  classifyMin: 0.5,
  /** a runner-up element also files the utterance when its probability reaches this */
  classifySecondaryMin: 0.3,
  /** prior utterances included as context when tagging one utterance */
  tagContext: 2,
  /** concurrent utterance-tagging requests */
  tagConcurrency: 2,
  maxFindingsPerElement: 30,

  /** longest single transcript line kept (captions are unauthenticated input) */
  maxUtteranceChars: 2000,
  /** new candidate names judged per line (each adds two Choices to the tag call) */
  maxNamesPerLine: 6,
  /** P(discovery) that un-latches an early wrap-up before any read-back or next step */
  discoveryResumeMin: 0.8,

  /** ask-next panel: slots, how long a question stays before it can be displaced, and how much
   *  more important a question must be to displace one */
  askSlots: 3,
  askDwellMs: 10_000,
  askReplaceMargin: 0.3,
  /** importance a covered element's unanswered question gives up against open gaps elsewhere */
  askCoveredPenalty: 0.5,
  /** ...and per firsthand finding beyond its first (well-evidenced elements need no more digging) */
  askEvidenceDecay: 0.25,
  /** below this importance (before relevance) a question isn't needed and isn't shown */
  askMinImportance: 1.0,
  /** importance lost per ladder step (earlier steps matter more) */
  askStepPenalty: 0.15,
  /** smoothing for Jev's per-pass relevance, and its weight within a tier */
  askRelevanceAlpha: 0.3,
  askRelevanceWeight: 0.5,

  /** min probability for a Q→A, certainty, or entity Choice to be acted on */
  choiceMin: 0.5,
  /** Noul probability at which a named vendor counts as a real alternative */
  competitorMin: 0.6,
  /** P(wrap_up) at which the call is treated as wrapping up (latches) */
  wrapUpMin: 0.6,
  /** read-back Choice probability at which a point counts as confirmed */
  readBackConfirmMin: 0.6,
  /** a correction discards the old finding, so it needs more certainty */
  readBackCorrectMin: 0.8,
  /** lines of context for read-back and competitor-status checks */
  followUpContext: 6,
  /** most lines a read-back check looks back over */
  readBackMaxLines: 12,
  /** debounce for stakeholder + verdict passes after the ledger changes */
  auxDebounceMs: 2500,
  /** min gap between stage-gate verdicts */
  verdictMinIntervalMs: 6000,
  /** finding options offered to the verdict's "what drives it" Choice */
  maxDriverOptions: 60,

  /** one-click corrections are appended here as labeled examples (real call text — keep out of git) */
  labelsPath: "data/labels.jsonl",

  /** Jev input pricing, $ per million tokens (output is free) */
  pricePerMTok: 0.042,

  jevTimeoutMs: 10_000,
  jevRetries: 2,
} as const;
