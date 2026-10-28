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

  /** Jev input pricing, $ per million tokens (output is free) */
  pricePerMTok: 0.042,

  jevTimeoutMs: 10_000,
  jevRetries: 2,
} as const;
