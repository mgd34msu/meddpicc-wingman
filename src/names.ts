/**
 * Candidate names from a transcript line: runs of capitalized words. Jev decides
 * what each candidate is (person / vendor / other) and whether a vendor is a real
 * alternative; this only proposes the strings, since Jev classifies but never
 * extracts text.
 */

const STOP = new Set(
  `a about after again all also always an and any anyone anything anytime are as at be because been before being beyond
  both but by can could did do does doing done each either even every everyone everything few for from fun get getting
  got great good ha had has have having he hello helpful her here hey hi him his honestly how however i i'd i'll i'm i've
  if in into is it it's its just last let let's like likewise love made make makes many maybe me more most much my never
  next no not nothing now of oh ok okay on once one only or other our ours ouch out over perfect perhaps probably quite
  really right same she should so some someone something sometimes sounds sure tell than thanks thank that that's the
  their them then there there's these they they're this those though three through to too took two understood until up
  us very was we we'd we'll we're we've well were what what's when where which while who whoever whose why will with
  would yeah yes yet you you'd you'll you're your yours actually basically certainly definitely obviously sooner busy
  buying hard send fair talk mostly usually generally currently recently finally hopefully ideally luckily
  unfortunately apparently clearly frankly literally seriously totally anyway otherwise besides meanwhile still
  overall sometimes often never always somehow regardless
  monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september
  october november december jan feb mar apr jun jul aug sep sept oct nov dec
  mr mrs ms dr ceo cfo cto coo cio cro vp svp evp it hr erp crm ats saas ai api msa rfp poc soc iso gdpr hipaa kpi roi
  sso sla nda`.split(/\s+/),
);

const EDGE = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;

export function candidateNames(text: string): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  const flush = () => {
    if (cur.length) out.push(cur.join(" "));
    cur = [];
  };
  for (const raw of text.split(/\s+/)) {
    const tok = raw.replace(EDGE, "").replace(/['’]s$/i, "");
    const isName =
      tok.length > 1 && /^\p{Lu}/u.test(tok) && !STOP.has(tok.toLowerCase()) && !/^Q[1-4]$/.test(tok);
    if (isName) cur.push(tok);
    else flush();
    // punctuation ends a name run ("Dana, our CFO" / "Numeric. We")
    if (/[,.;:!?)"”—–]$/.test(raw)) flush();
  }
  flush();
  return [...new Set(out)];
}

/** does the text mention any alias, as a whole word, case-insensitively? */
export function mentions(text: string, aliases: string[]): boolean {
  return aliases.some((a) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(a)}($|[^\\p{L}\\p{N}])`, "iu").test(text));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
