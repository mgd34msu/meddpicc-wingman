/**
 * The end-of-call PDF report: verdict, summary, MEDDPICC scorecard, call analysis,
 * evidence per element, people, competition, questions for the next call, and the
 * transcript. Everything in it is assembled from what Jev classified during the
 * call — quotes are the prospect's own words, nothing is generated.
 */

import PDFDocument from "pdfkit";
import type { WingmanEngine } from "./engine";
import { ANSWER_QUALITY, STAKEHOLDER_ROLE, VERDICT } from "./rubrics";
import type { CallAnalysis, ElementSnapshot, Finding, TranscriptLine } from "./types";

type Report = ReturnType<WingmanEngine["exportReport"]>;
type Doc = PDFKit.PDFDocument;

const C = {
  ink: "#1b2430",
  muted: "#5d6876",
  faint: "#8a94a1",
  rule: "#dde2e8",
  panel: "#f4f6f9",
  navy: "#14213d",
  accent: "#2f6fde",
  good: "#1e8e5a",
  warn: "#c98a0b",
  bad: "#c0392b",
  none: "#9aa3ae",
};

const VERDICT_NAME: Record<string, string> = {
  advance: "ADVANCE",
  needs_discovery: "NEEDS DISCOVERY",
  at_risk: "AT RISK",
  disqualify: "DISQUALIFY",
};
const VERDICT_COLOR: Record<string, string> = {
  advance: C.good,
  needs_discovery: C.accent,
  at_risk: C.warn,
  disqualify: C.bad,
};

const PAGE = { w: 612, h: 792, m: 50 };
const W = PAGE.w - PAGE.m * 2;
const BOTTOM = PAGE.h - PAGE.m - 18;

// the standard PDF fonts only carry the Windows-1252 character set
const CP1252 = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");
const clean = (s: string) =>
  s
    .replace(/[→⇒]/g, "->")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/[✓✔✅]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/./gu, (ch) => {
      const c = ch.codePointAt(0)!;
      return (c >= 0x20 && c < 0x7f) || (c >= 0xa0 && c <= 0xff) || CP1252.has(ch) ? ch : "?";
    });
const label = (s: string | null | undefined) => (s ?? "").replace(/_/g, " ");
const pct = (p: number) => `${Math.round(p * 100)}%`;
/** a fact statement as a reader-facing line: "The prospect said how…" → "Said how…" */
const factText = (s: string) =>
  s
    .split(" — ")[0]
    .replace(/\b[A-Z]{4,}\b/g, (w) => w.toLowerCase())
    .replace(/^the (prospect|contact)\s+/i, "")
    .replace(/^\w/, (c) => c.toUpperCase());
/** …and as a short scorecard note, without the examples in parentheses */
const shortFact = (s: string) => factText(s).replace(/\s*\([^)]*\)/g, "");
/** two-letter tags tell the two D's and two C's apart */
const ABBR: Record<string, string> = {
  metrics: "M", economicBuyer: "EB", decisionCriteria: "DC", decisionProcess: "DP",
  paperProcess: "PP", identifyPain: "IP", champion: "CH", competition: "CO",
};

// ---------- element status ----------

interface Status {
  key: "qualified" | "almost" | "red_flag" | "partial" | "none";
  label: string;
  color: string;
  note: string;
}

function elementStatus(e: ElementSnapshot, threshold: number): Status {
  const strong = e.findings.filter((f) => f.strong).length;
  if (e.checked) return { key: "qualified", label: "Qualified", color: C.good, note: `${strong} firsthand` };
  const flags = e.findings.filter((f) => f.kind === "red_flag" || f.deflected).length;
  if (e.pCovered >= threshold) {
    const missing = !e.gateMet ? "key fact not yet established" : "needs firsthand evidence";
    return { key: "almost", label: "Almost", color: C.accent, note: missing };
  }
  if (flags && !strong) return { key: "red_flag", label: "Red flag", color: C.bad, note: `${flags} red flag${flags > 1 ? "s" : ""}` };
  if (e.findings.length) return { key: "partial", label: "Partial", color: C.warn, note: `${e.findings.length} mention${e.findings.length > 1 ? "s" : ""}` };
  return { key: "none", label: "Not covered", color: C.none, note: "not discussed" };
}

/** the single best piece of evidence for an element: firsthand first, then most certain */
function bestFinding(e: ElementSnapshot): Finding | undefined {
  const usable = e.findings.filter((f) => f.kind !== "red_flag" && !f.deflected);
  return [...usable].sort((a, b) => Number(b.strong) - Number(a.strong) || Number(b.confirmed) - Number(a.confirmed) || b.p - a.p)[0];
}

// ---------- call statistics ----------

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

function callStats(r: Report) {
  const lines = r.transcript;
  const rep = lines.filter((l) => l.speaker === "rep");
  const prospect = lines.filter((l) => l.speaker === "prospect" || l.speaker === "call");
  const repWords = rep.reduce((n, l) => n + words(l.text), 0);
  const prospectWords = prospect.reduce((n, l) => n + words(l.text), 0);
  const forms: Record<string, number> = { open: 0, closed: 0, leading: 0, stacked: 0, read_back: 0 };
  for (const l of rep) if (l.question?.form && l.question.form in forms) forms[l.question.form]++;
  const asked = Object.values(forms).reduce((a, b) => a + b, 0);
  const answers: Record<string, number> = { answered: 0, partial: 0, confirmed_only: 0, deflected: 0, changed_subject: 0 };
  for (const l of prospect) if (l.answer && l.answer in answers) answers[l.answer]++;
  const replies = Object.values(answers).reduce((a, b) => a + b, 0);
  const t0 = lines[0]?.t ?? 0;
  const duration = lines.length > 1 ? lines[lines.length - 1].t - t0 : 0;
  const findings = r.snapshot.elements.flatMap((e) => e.findings);
  const certainty: Record<string, number> = { fact: 0, secondhand: 0, hedged: 0, hypothetical: 0 };
  for (const f of findings) if (f.certainty && f.certainty in certainty) certainty[f.certainty]++;
  return { rep, prospect, repWords, prospectWords, forms, asked, answers, replies, duration, t0, certainty };
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

// ---------- drawing helpers ----------

class Writer {
  constructor(public doc: Doc) {}

  get y() {
    return this.doc.y;
  }

  space(h: number) {
    if (this.doc.y + h > BOTTOM) this.newPage();
  }

  newPage() {
    this.doc.addPage();
    this.doc.y = PAGE.m;
  }

  gap(h: number) {
    this.doc.y += h;
  }

  /** text at the left margin (or x), wrapping to width; returns its height */
  text(s: string, o: { x?: number; width?: number; font?: string; size?: number; color?: string; gap?: number; align?: "left" | "right" | "center" } = {}) {
    const d = this.doc;
    d.font(o.font ?? "Helvetica").fontSize(o.size ?? 9.5).fillColor(o.color ?? C.ink);
    const x = o.x ?? PAGE.m;
    const width = o.width ?? W - (x - PAGE.m);
    d.text(clean(s), x, d.y, { width, lineGap: o.gap ?? 2, align: o.align ?? "left" });
  }

  height(s: string, width: number, font = "Helvetica", size = 9.5, gap = 2) {
    return this.doc.font(font).fontSize(size).heightOfString(clean(s), { width, lineGap: gap });
  }

  /** need: room the section's first block takes, so a heading never ends a page */
  section(title: string, sub?: string, need = 70) {
    this.space(need);
    const d = this.doc;
    this.gap(8);
    d.font("Helvetica-Bold").fontSize(13).fillColor(C.navy).text(clean(title), PAGE.m, d.y, { width: W });
    if (sub) d.font("Helvetica").fontSize(8.5).fillColor(C.muted).text(clean(sub), PAGE.m, d.y + 1, { width: W });
    const y = d.y + 5;
    d.moveTo(PAGE.m, y).lineTo(PAGE.m + W, y).lineWidth(0.8).strokeColor(C.rule).stroke();
    d.y = y + 10;
  }

  label(s: string, color: string = C.muted) {
    this.space(30);
    this.doc.font("Helvetica-Bold").fontSize(7.5).fillColor(color).text(clean(s.toUpperCase()), PAGE.m, this.doc.y, { width: W, characterSpacing: 0.8 });
    this.gap(4);
  }

  pill(text: string, x: number, y: number, color: string, opts: { size?: number; filled?: boolean } = {}) {
    const d = this.doc;
    const size = opts.size ?? 7.5;
    d.font("Helvetica-Bold").fontSize(size);
    const t = clean(text.toUpperCase());
    const w = d.widthOfString(t, { characterSpacing: 0.5 }) + 12;
    const h = size + 7;
    if (opts.filled === false) d.roundedRect(x, y, w, h, h / 2).lineWidth(0.9).strokeColor(color).stroke();
    else d.roundedRect(x, y, w, h, h / 2).fill(color);
    d.fillColor(opts.filled === false ? color : "#ffffff").text(t, x + 6, y + 3.6, { lineBreak: false, characterSpacing: 0.5 });
    return w;
  }

  bar(x: number, y: number, w: number, p: number, color: string, h = 6, tick?: number) {
    const d = this.doc;
    d.roundedRect(x, y, w, h, h / 2).fill(C.panel);
    if (p > 0) d.roundedRect(x, y, Math.max(h, w * Math.min(1, p)), h, h / 2).fill(color);
    if (tick !== undefined) {
      d.moveTo(x + w * tick, y - 2).lineTo(x + w * tick, y + h + 2).lineWidth(1).strokeColor(C.ink).stroke();
    }
  }

  check(x: number, y: number, ok: boolean) {
    const d = this.doc;
    if (ok) {
      d.circle(x + 4.5, y + 4.5, 4.5).fill(C.good);
      d.moveTo(x + 2.4, y + 4.7).lineTo(x + 3.9, y + 6.2).lineTo(x + 6.7, y + 3).lineWidth(1.2).strokeColor("#ffffff").stroke();
    } else {
      d.circle(x + 4.5, y + 4.5, 4).lineWidth(1).strokeColor(C.none).stroke();
    }
  }

  bullet(s: string, o: { color?: string; indent?: number; font?: string } = {}) {
    const x = PAGE.m + (o.indent ?? 0);
    const width = W - (o.indent ?? 0) - 12;
    this.space(this.height(s, width) + 4);
    const y = this.doc.y;
    this.doc.circle(x + 2.5, y + 4.6, 1.8).fill(o.color ?? C.accent);
    this.text(s, { x: x + 12, width, font: o.font });
    this.gap(3);
  }

  /** written text from the analysis: paragraphs, with "- " lines as bullets and markdown emphasis dropped */
  prose(s: string, o: { color?: string; size?: number } = {}) {
    const lines = s.replace(/\*\*|__|`/g, "").replace(/^#+\s*/gm, "").split(/\n/);
    let para: string[] = [];
    const flush = () => {
      if (!para.length) return;
      const t = para.join(" ");
      this.space(this.height(t, W, "Helvetica", o.size ?? 9.5, 2.5) + 4);
      this.text(t, { size: o.size, color: o.color, gap: 2.5 });
      this.gap(6);
      para = [];
    };
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) flush();
      else if (/^([-*•]|\d+[.)])\s+/.test(line)) {
        flush();
        this.bullet(line.replace(/^([-*•]|\d+[.)])\s+/, ""));
      } else para.push(line);
    }
    flush();
  }

  /** a prospect quote with a colored rule and optional tags underneath */
  quote(text: string, meta: string, color: string, indent = 0) {
    const x = PAGE.m + indent + 10;
    const width = W - indent - 10;
    const h = this.height(`"${text}"`, width, "Helvetica-Oblique", 9.5) + (meta ? 12 : 0);
    this.space(h + 6);
    const y = this.doc.y;
    this.doc.rect(PAGE.m + indent, y, 2.5, h - 1).fill(color);
    this.text(`“${text}”`, { x, width, font: "Helvetica-Oblique" });
    if (meta) {
      this.gap(1);
      this.text(meta, { x, width, size: 7.5, color: C.faint });
    }
    this.gap(6);
  }
}

// ---------- the report ----------

export async function buildReportPdf(r: Report): Promise<Uint8Array<ArrayBuffer>> {
  const doc = new PDFDocument({
    size: "LETTER",
    margins: { top: PAGE.m, bottom: PAGE.m, left: PAGE.m, right: PAGE.m },
    bufferPages: true,
    info: { Title: "MEDDPICC Call Report", Creator: "MEDDPICC Wingman" },
  });
  const chunks: Uint8Array[] = [];
  doc.on("data", (c: Uint8Array) => chunks.push(c));
  const done = new Promise<void>((res) => doc.on("end", () => res()));

  const w = new Writer(doc);
  const snap = r.snapshot;
  const stats = callStats(r);
  const threshold = snap.checkThreshold;
  const statuses = new Map(snap.elements.map((e) => [e.key, elementStatus(e, threshold)]));
  const qualified = snap.elements.filter((e) => e.checked);
  const gaps = snap.elements.filter((e) => !e.checked);
  const generated = new Date(r.generatedAt);
  // live calls carry epoch times; replayed files carry offsets from zero
  const callDate = stats.t0 > 1e11 ? new Date(stats.t0) : generated;
  const when = (t: number) => clock(t - stats.t0);

  // ----- header band -----
  doc.rect(0, 0, PAGE.w, 118).fill(C.navy);
  doc.font("Helvetica-Bold").fontSize(8).fillColor("#9fb3d9").text("MEDDPICC WINGMAN", PAGE.m, 34, { characterSpacing: 1.5 });
  doc.font("Helvetica-Bold").fontSize(22).fillColor("#ffffff").text("Discovery Call Report", PAGE.m, 48);
  const dateStr = callDate.toLocaleDateString("en-US", { weekday: "short", year: "numeric", month: "short", day: "numeric" });
  const meta = [
    dateStr,
    stats.duration ? `${clock(stats.duration)} long` : null,
    `${r.transcript.length} transcript lines`,
    `${qualified.length} of 8 elements qualified`,
  ].filter(Boolean).join("   ·   ");
  doc.font("Helvetica").fontSize(9).fillColor("#c9d3e6").text(meta, PAGE.m, 80);

  // verdict block on the right of the band
  const v = r.verdict;
  const vName = v ? (VERDICT_NAME[v.verdict] ?? label(v.verdict).toUpperCase()) : "NO VERDICT";
  const vColor = v ? (VERDICT_COLOR[v.verdict] ?? C.accent) : C.none;
  doc.font("Helvetica-Bold").fontSize(7).fillColor("#9fb3d9").text("STAGE-GATE VERDICT", PAGE.w - PAGE.m - 160, 34, { width: 160, align: "right", characterSpacing: 1 });
  doc.font("Helvetica-Bold").fontSize(11);
  const vw = doc.widthOfString(vName, { characterSpacing: 0.6 }) + 22;
  doc.roundedRect(PAGE.w - PAGE.m - vw, 50, vw, 24, 12).fill(vColor);
  doc.fillColor("#ffffff").text(vName, PAGE.w - PAGE.m - vw + 11, 57, { lineBreak: false, characterSpacing: 0.6 });
  if (v) {
    doc.font("Helvetica").fontSize(8).fillColor("#c9d3e6").text(`${pct(v.p)} confidence`, PAGE.w - PAGE.m - 160, 80, { width: 160, align: "right" });
  }
  doc.y = 140;

  // ----- summary -----
  const an = r.analysis as CallAnalysis | null;
  w.section("Summary");
  if (an?.summary) {
    w.prose(an.summary);
    w.text(`Written by ${an.author} from this call's transcript and Jev scoring.`, { size: 7.5, color: C.faint });
    w.gap(10);
  }
  if (v) {
    w.text(VERDICT[v.verdict] ?? "", { color: C.muted, font: "Helvetica-Oblique" });
    w.gap(8);
  }
  const names = (list: ElementSnapshot[]) => list.map((e) => e.name).join(", ");
  w.text(
    qualified.length
      ? `${qualified.length} of 8 MEDDPICC elements are qualified with firsthand evidence: ${names(qualified)}.` +
          (gaps.length ? ` Still open: ${names(gaps)}.` : " Every element is qualified.")
      : `No MEDDPICC element was qualified with firsthand evidence on this call. Open: ${names(gaps)}.`,
  );
  w.gap(10);

  // what we learned: the strongest evidence per element, in MEDDPICC order
  const learned = snap.elements
    .map((e) => ({ e, f: bestFinding(e) }))
    .filter((x): x is { e: ElementSnapshot; f: Finding } => !!x.f && (x.f.strong || x.e.checked));
  if (learned.length) {
    w.label("What we learned");
    for (const { e, f } of learned) {
      w.quote(f.text, `${e.name}${f.kind ? ` · ${label(f.kind)}` : ""}${f.confirmed ? " · confirmed in read-back" : ""} · ${when(f.t)}`, statuses.get(e.key)!.color);
    }
  }

  // red flags: deflections, red-flag evidence, read-back corrections
  // one entry per line, even when it was filed as a red flag under several elements
  const flagLines = new Map<number, { f: Finding; elements: string[] }>();
  for (const e of snap.elements) {
    for (const f of e.findings) {
      if (!f.deflected && f.kind !== "red_flag") continue;
      const entry = flagLines.get(f.lineId) ?? { f, elements: [] };
      if (f.deflected && !entry.f.deflected) entry.f = f;
      entry.elements.push(e.name);
      flagLines.set(f.lineId, entry);
    }
  }
  const flags: { text: string; meta: string }[] = [...flagLines.values()]
    .sort((a, b) => a.f.t - b.f.t || a.f.lineId - b.f.lineId)
    .map(({ f, elements }) => ({
      text: f.text,
      meta: `${elements.join(", ")} · ${f.deflected ? `dodged "${f.deflected}"` : "red flag"} · ${when(f.t)}`,
    }));
  for (const d of r.dismissed.filter((d) => d.reason.startsWith("corrected"))) {
    flags.push({ text: d.text, meta: `${d.element} · corrected by the prospect during read-back` });
  }
  if (flags.length) {
    w.label("Red flags", C.bad);
    for (const f of flags.slice(0, 8)) w.quote(f.text, f.meta, C.bad);
    if (flags.length > 8) {
      w.text(`+ ${flags.length - 8} more in the element detail below.`, { size: 8, color: C.muted });
      w.gap(8);
    }
  }

  if (v?.drivers.length) {
    w.label("What drives the verdict");
    for (const d of v.drivers) {
      const el = snap.elements.find((e) => e.key === d.element);
      w.quote(d.text, `${el?.name ?? d.element}${d.kind ? ` · ${label(d.kind)}` : ""}`, vColor);
    }
  }

  // next step
  w.space(60);
  w.label("Next step");
  const ns = r.nextStep;
  const eb = r.economicBuyer;
  const nsText: Record<string, string> = {
    dated_with_eb: `A dated next meeting was agreed, including the economic buyer${eb ? ` (${eb})` : ""}.`,
    dated_contact_only: `A dated next meeting was agreed, but without the economic buyer${eb ? ` (${eb})` : ""}.`,
    vague: "Next steps were left vague: no specific day or time was agreed.",
    none: "No next step was agreed before the call ended.",
  };
  w.bullet(ns ? (nsText[ns.state] ?? label(ns.state)) : "The call did not reach a wrap-up, so the next step was not assessed.", {
    color: ns?.state === "dated_with_eb" ? C.good : ns?.state === "dated_contact_only" ? C.warn : C.bad,
  });
  if (ns?.question) w.bullet(`Ask: "${ns.question}"`, { color: C.accent });

  // ----- scorecard -----
  // ----- written analysis (from the MCP client) -----
  w.section("Call analysis", an ? `Written by ${an.author} from the transcript and Jev scoring.` : undefined);
  if (!an) {
    w.text(
      "No written analysis for this call yet. Ask Claude or Codex, connected to the Wingman MCP server, to analyze this call, then download the report again.",
      { color: C.muted },
    );
    w.gap(6);
  } else {
    for (const sec of an.sections) {
      w.space(60);
      w.text(sec.title, { font: "Helvetica-Bold", size: 10.5, color: C.navy });
      w.gap(4);
      w.prose(sec.body);
      w.gap(4);
    }
    const list = (title: string, items: string[], color: string) => {
      if (!items.length) return;
      w.label(title, color);
      for (const it of items) w.bullet(it, { color });
      w.gap(6);
    };
    list("Risks", an.risks, C.bad);
    list("Recommended next steps", an.nextSteps, C.good);
    list("Coaching for the rep", an.coaching, C.accent);
  }

  w.section("MEDDPICC scorecard", `An element is qualified when its coverage clears ${pct(threshold)} (the tick), its key fact is established, and at least one firsthand statement backs it.`, 150);
  {
    const cols = { tile: PAGE.m, name: PAGE.m + 30, status: PAGE.m + 175, bar: PAGE.m + 262, ev: PAGE.m + 372, need: PAGE.m + 420 };
    doc.font("Helvetica-Bold").fontSize(7).fillColor(C.faint);
    const hy = doc.y;
    doc.text("ELEMENT", cols.name, hy, { lineBreak: false });
    doc.text("STATUS", cols.status, hy, { lineBreak: false });
    doc.text("COVERAGE", cols.bar, hy, { lineBreak: false });
    doc.text("EVIDENCE", cols.ev, hy, { lineBreak: false });
    doc.text("STILL UNKNOWN", cols.need, hy, { lineBreak: false });
    doc.y = hy + 14;
    for (const e of snap.elements) {
      const st = statuses.get(e.key)!;
      // the required fact when it's missing, else the first fact still open
      const open = e.facts.filter((f) => !f.met);
      const key = open.find((f) => e.gate.includes(f.id)) ?? open[0];
      const unknownText = e.checked || !key ? "—" : shortFact(key.statement);
      const rowH = Math.max(28, w.height(unknownText, W - (cols.need - PAGE.m), "Helvetica", 7.5, 1) + 12);
      w.space(rowH);
      const y = doc.y;
      doc.roundedRect(cols.tile, y + 2, 22, 22, 4).fill(st.color);
      doc.font("Helvetica-Bold").fontSize(11).fillColor("#ffffff").text(e.letter, cols.tile, y + 8, { width: 22, align: "center", lineBreak: false });
      doc.font("Helvetica-Bold").fontSize(9.5).fillColor(C.ink).text(e.name, cols.name, y + 4, { width: 140, lineBreak: false });
      doc.font("Helvetica").fontSize(7.5).fillColor(C.muted).text(clean(st.note), cols.name, y + 16, { width: 140, lineBreak: false, ellipsis: true });
      w.pill(st.label, cols.status, y + 6, st.color, { filled: st.key !== "none" });
      w.bar(cols.bar, y + 10, 80, e.pCovered, st.color, 6, threshold);
      doc.font("Helvetica").fontSize(7.5).fillColor(C.muted).text(pct(e.pCovered), cols.bar + 85, y + 9, { lineBreak: false });
      const strong = e.findings.filter((f) => f.strong).length;
      doc.font("Helvetica").fontSize(8).fillColor(C.ink).text(`${strong} / ${e.findings.length}`, cols.ev, y + 9, { lineBreak: false });
      doc.font("Helvetica").fontSize(7.5).fillColor(C.muted).text(clean(unknownText), cols.need, y + 5, { width: W - (cols.need - PAGE.m), lineGap: 1 });
      doc.moveTo(PAGE.m, y + rowH).lineTo(PAGE.m + W, y + rowH).lineWidth(0.5).strokeColor(C.rule).stroke();
      doc.y = y + rowH + 2;
    }
    w.gap(2);
    w.text("Evidence: firsthand statements that count toward qualifying / everything filed under the element.", { size: 7.5, color: C.faint });
  }

  // ----- call analysis -----
  w.section("Call metrics", "How the conversation went: who talked, how the rep asked, how the prospect answered.", 140);
  {
    const total = stats.repWords + stats.prospectWords || 1;
    const openRate = stats.asked ? stats.forms.open / stats.asked : 0;
    const answeredRate = stats.replies ? stats.answers.answered / stats.replies : 0;
    const tiles: [string, string, string][] = [
      ["Duration", stats.duration ? clock(stats.duration) : "—", `${r.transcript.length} lines`],
      ["Prospect talk share", pct(stats.prospectWords / total), `${stats.prospectWords} of ${total} words`],
      ["Rep questions", String(stats.asked), `${pct(openRate)} open-ended`],
      ["Direct answers", pct(answeredRate), `${stats.answers.deflected + stats.answers.changed_subject} dodged`],
    ];
    w.space(60);
    const ty = doc.y;
    const tw = (W - 3 * 10) / 4;
    tiles.forEach(([k, val, sub], i) => {
      const x = PAGE.m + i * (tw + 10);
      doc.roundedRect(x, ty, tw, 52, 6).fill(C.panel);
      doc.font("Helvetica-Bold").fontSize(6.8).fillColor(C.faint).text(k.toUpperCase(), x + 10, ty + 8, { width: tw - 20, characterSpacing: 0.6, lineBreak: false });
      doc.font("Helvetica-Bold").fontSize(17).fillColor(C.navy).text(val, x + 10, ty + 19, { width: tw - 20, lineBreak: false });
      doc.font("Helvetica").fontSize(7.5).fillColor(C.muted).text(sub, x + 10, ty + 38, { width: tw - 20, lineBreak: false });
    });
    doc.y = ty + 66;

    // talk split bar
    w.label("Talk split");
    const sy = doc.y;
    const repShare = stats.repWords / total;
    doc.rect(PAGE.m, sy, W * repShare, 10).fill(C.accent);
    doc.rect(PAGE.m + W * repShare, sy, W * (1 - repShare), 10).fill(C.good);
    doc.font("Helvetica").fontSize(7.5).fillColor(C.muted);
    doc.text(`Rep ${pct(repShare)}`, PAGE.m, sy + 14, { lineBreak: false });
    doc.text(`Prospect ${pct(1 - repShare)}`, PAGE.m, sy + 14, { width: W, align: "right" });
    doc.y = sy + 30;

    // two breakdowns side by side
    const colW = (W - 24) / 2;
    const breakdown = (title: string, x: number, y0: number, rows: [string, number, string][], denom: number) => {
      doc.font("Helvetica-Bold").fontSize(7.5).fillColor(C.muted).text(title.toUpperCase(), x, y0, { characterSpacing: 0.8, lineBreak: false });
      let y = y0 + 15;
      for (const [name, n, color] of rows) {
        doc.font("Helvetica").fontSize(8.5).fillColor(C.ink).text(name, x, y, { width: 95, lineBreak: false });
        w.bar(x + 98, y + 2, colW - 130, denom ? n / denom : 0, color, 6);
        doc.font("Helvetica-Bold").fontSize(8.5).fillColor(C.ink).text(String(n), x + colW - 25, y, { width: 25, align: "right", lineBreak: false });
        y += 16;
      }
      return y;
    };
    w.space(120);
    const by = doc.y;
    const y1 = breakdown("Rep question form", PAGE.m, by, [
      ["Open", stats.forms.open, C.good],
      ["Closed", stats.forms.closed, C.accent],
      ["Leading", stats.forms.leading, C.warn],
      ["Stacked", stats.forms.stacked, C.warn],
      ["Read-back", stats.forms.read_back, C.navy],
    ], stats.asked);
    const y2 = breakdown("Prospect answers", PAGE.m + colW + 24, by, [
      ["Answered", stats.answers.answered, C.good],
      ["Partial", stats.answers.partial, C.warn],
      ["Just agreed", stats.answers.confirmed_only, C.warn],
      ["Deflected", stats.answers.deflected, C.bad],
      ["Changed subject", stats.answers.changed_subject, C.bad],
    ], stats.replies);
    doc.y = Math.max(y1, y2) + 8;

    // evidence quality
    const findings = snap.elements.flatMap((e) => e.findings);
    if (findings.length) {
      const cert = stats.certainty;
      w.label("Evidence quality");
      w.text(
        `${findings.length} statements were filed as MEDDPICC evidence: ${cert.fact} stated as firsthand fact, ${cert.secondhand} secondhand, ` +
          `${cert.hedged} hedged, ${cert.hypothetical} hypothetical. ${findings.filter((f) => f.strong).length} count toward qualifying; ` +
          `${findings.filter((f) => f.confirmed).length} were confirmed by the prospect in the read-back.`,
      );
      w.gap(8);
    }

    // observations, each tied to a count above
    const obs: string[] = [];
    if (stats.forms.leading) obs.push(`${stats.forms.leading} leading question${stats.forms.leading > 1 ? "s" : ""}: a bare "yes" to a leading question is recorded as weak evidence and does not qualify an element.`);
    if (stats.forms.stacked) obs.push(`${stats.forms.stacked} stacked question${stats.forms.stacked > 1 ? "s" : ""}: several questions at once make it unclear which one was answered.`);
    const dodged = stats.answers.deflected + stats.answers.changed_subject;
    if (dodged) obs.push(`The prospect dodged ${dodged} question${dodged > 1 ? "s" : ""} — each is listed under Red flags and is worth raising again.`);
    if (stats.answers.confirmed_only) obs.push(`${stats.answers.confirmed_only} answer${stats.answers.confirmed_only > 1 ? "s were" : " was"} only agreement with the rep's wording, with no specifics of the prospect's own.`);
    if (stats.repWords > stats.prospectWords) obs.push(`The rep spoke more words than the prospect (${pct(stats.repWords / total)}). Discovery evidence comes from the prospect's words.`);
    if (!stats.forms.read_back) obs.push("No read-back was detected: the rep did not summarize what they heard back to the prospect for confirmation.");
    if (obs.length) {
      w.label("Observations");
      for (const o of obs) w.bullet(o, { color: C.warn });
    }

    // read-back
    if (r.readBack.some((p) => p.status !== "pending")) {
      w.label("Read-back");
      for (const p of r.readBack) {
        w.space(w.height(p.quote, W - 110) + 8);
        const y = doc.y;
        const color = p.status === "confirmed" ? C.good : p.status === "corrected" ? C.bad : C.none;
        w.pill(p.status === "pending" ? "not read back" : p.status, PAGE.m, y, color, { filled: p.status !== "pending", size: 6.5 });
        doc.y = y;
        w.text(`${p.name}: “${p.quote}”`, { x: PAGE.m + 100, width: W - 100, size: 8.5 });
        w.gap(5);
      }
    }
  }

  // ----- people -----
  const people = r.stakeholders.filter((p) => !p.contact || p.role || Object.values(p.tests).some((x) => x >= 0.5));
  if (people.length) {
    w.section("People", "Everyone named in the call, their role in this decision, and the four Champion tests.", 110);
    const cols = { name: PAGE.m, role: PAGE.m + 140, tests: PAGE.m + 310 };
    const testNames = ["power", "influence", "personal_win", "action"];
    doc.font("Helvetica-Bold").fontSize(7).fillColor(C.faint);
    const hy = doc.y;
    doc.text("NAME", cols.name, hy, { lineBreak: false });
    doc.text("ROLE", cols.role, hy, { lineBreak: false });
    testNames.forEach((t, i) => doc.text(label(t).toUpperCase(), cols.tests + i * 52, hy, { width: 50, align: "center", lineBreak: false }));
    doc.y = hy + 14;
    for (const p of people) {
      w.space(34);
      const y = doc.y;
      doc.font("Helvetica-Bold").fontSize(9.5).fillColor(C.ink).text(clean(p.contact ? "Contact on this call" : p.name), cols.name, y + 4, { width: 135, lineBreak: false, ellipsis: true });
      doc.font("Helvetica").fontSize(7.5).fillColor(C.muted).text(p.contact ? "the prospect" : `named ${p.mentions}×`, cols.name, y + 16, { lineBreak: false });
      const roleName = p.role ? label(p.role) : "not established";
      doc.font(p.role ? "Helvetica-Bold" : "Helvetica").fontSize(8.5).fillColor(p.role === "blocker" ? C.bad : p.role === "economic_buyer" || p.role === "champion" ? C.good : C.ink)
        .text(roleName.replace(/^\w/, (c) => c.toUpperCase()) + (p.role ? `  ${pct(p.roleP)}` : ""), cols.role, y + 4, { width: 165, lineBreak: false });
      if (p.role) doc.font("Helvetica").fontSize(7).fillColor(C.muted).text(clean(STAKEHOLDER_ROLE[p.role] ?? ""), cols.role, y + 16, { width: 165, height: 18, ellipsis: true });
      testNames.forEach((t, i) => w.check(cols.tests + i * 52 + 21, y + 7, (p.tests[t] ?? 0) >= 0.5));
      doc.moveTo(PAGE.m, y + 32).lineTo(PAGE.m + W, y + 32).lineWidth(0.5).strokeColor(C.rule).stroke();
      doc.y = y + 35;
    }
  }

  // ----- competition -----
  if (r.competitors.length) {
    w.section("Competition", "Alternatives the prospect named — including building it themselves or doing nothing — and where each stands.");
    for (const c of r.competitors) {
      const qh = c.quote ? w.height(`“${c.quote}”`, W - 10, "Helvetica-Oblique", 9) : 0;
      w.space(qh + 40);
      const y = doc.y;
      doc.font("Helvetica-Bold").fontSize(10).fillColor(C.ink).text(clean(c.name), PAGE.m, y, { lineBreak: false });
      const nw = doc.widthOfString(clean(c.name));
      const color = c.status === "preferred" ? C.bad : c.status === "eliminated" ? C.good : c.status === "unclear" ? C.none : C.warn;
      w.pill(c.label, PAGE.m + nw + 8, y - 1, color, { size: 6.5 });
      doc.y = y + 16;
      if (c.quote) w.quote(c.quote, "", color);
      w.text(`Ask: "${c.question}"`, { size: 8.5, color: C.accent });
      w.gap(8);
    }
  }

  // ----- next call -----
  w.section("Questions for the next call", "The open questions for each element that isn't qualified yet, in the order MEDDPICC digs.");
  {
    const open = gaps.filter((e) => e.suggestions.length);
    if (!open.length) w.text("Every element is qualified — confirm the decision process and paper process dates with the economic buyer.", { color: C.muted });
    for (const e of open) {
      const st = statuses.get(e.key)!;
      w.space(50);
      const y = doc.y;
      doc.roundedRect(PAGE.m, y, 16, 16, 3).fill(st.color);
      doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#ffffff").text(e.letter, PAGE.m, y + 4.5, { width: 16, align: "center", lineBreak: false });
      doc.font("Helvetica-Bold").fontSize(10).fillColor(C.ink).text(e.name, PAGE.m + 24, y + 3, { lineBreak: false });
      doc.font("Helvetica").fontSize(8).fillColor(C.muted).text(clean(st.note), PAGE.m + 24 + doc.font("Helvetica-Bold").fontSize(10).widthOfString(e.name) + 8, y + 4.5, { lineBreak: false });
      doc.y = y + 22;
      for (const q of e.suggestions.slice(0, 3)) w.bullet(q, { indent: 24 });
      w.gap(4);
    }
  }

  // ----- evidence by element -----
  w.section("Evidence by element", "Every statement filed under each element, in call order, with how it was said.", 140);
  for (const e of snap.elements) {
    const st = statuses.get(e.key)!;
    w.space(80);
    const y = doc.y;
    doc.roundedRect(PAGE.m, y, 22, 22, 4).fill(st.color);
    doc.font("Helvetica-Bold").fontSize(11).fillColor("#ffffff").text(e.letter, PAGE.m, y + 6, { width: 22, align: "center", lineBreak: false });
    doc.font("Helvetica-Bold").fontSize(11.5).fillColor(C.ink).text(e.name, PAGE.m + 30, y + 5, { lineBreak: false });
    const nameW = doc.widthOfString(e.name);
    w.pill(st.label, PAGE.m + 30 + nameW + 10, y + 4, st.color, { filled: st.key !== "none", size: 6.5 });
    doc.y = y + 30;

    // facts
    for (const f of e.facts) {
      const s = factText(f.statement) + (e.gate.includes(f.id) ? "  (required)" : "");
      w.space(14);
      const fy = doc.y;
      w.check(PAGE.m + 4, fy + 0.5, f.met);
      w.text(s, { x: PAGE.m + 18, width: W - 18, size: 8.5, color: f.met ? C.ink : C.muted });
      w.gap(2);
    }
    w.gap(5);

    if (!e.findings.length) {
      w.text("Nothing was said about this element.", { size: 8.5, color: C.faint, x: PAGE.m + 10 });
      w.gap(12);
      continue;
    }
    for (const f of e.findings) {
      const tags = [
        when(f.t),
        f.speaker === "rep" ? "said by the rep" : null,
        f.kind ? label(f.kind) : null,
        f.certainty && f.certainty !== "fact" ? label(f.certainty) : null,
        f.answer && f.answer !== "answered" && f.answer !== "not_a_reply" ? label(f.answer) : null,
        f.deflected ? `dodged "${f.deflected}"` : null,
        f.confirmed ? "confirmed in read-back" : null,
        f.source === "rep" ? "filed by the rep" : null,
        f.strong ? "counts toward qualifying" : null,
      ].filter(Boolean).join(" · ");
      const color = f.kind === "red_flag" || f.deflected ? C.bad : f.strong ? C.good : C.warn;
      w.quote(f.text, tags, color, 10);
    }
    w.gap(8);
  }

  // ----- transcript -----
  w.section("Transcript", `Tags mark the elements each line was filed under: ${snap.elements.map((e) => `${ABBR[e.key] ?? e.letter} ${e.name}`).join(" · ")}.`);
  {
    const textX = PAGE.m + 92;
    const textW = W - 92 - 40;
    for (const l of r.transcript as TranscriptLine[]) {
      const notes = [
        l.question?.form && l.question.form !== "not_question" ? label(l.question.form) + " question" : null,
        l.answer && l.answer !== "answered" && l.answer !== "not_a_reply" ? (ANSWER_QUALITY[l.answer] ? label(l.answer) : null) : null,
      ].filter(Boolean).join(" · ");
      const h = w.height(l.text, textW, "Helvetica", 8.5, 1.5) + (notes ? 10 : 0);
      w.space(h + 5);
      const y = doc.y;
      const isRep = l.speaker === "rep";
      doc.font("Helvetica").fontSize(7.5).fillColor(C.faint).text(when(l.t), PAGE.m, y + 1, { width: 30, lineBreak: false });
      doc.font("Helvetica-Bold").fontSize(7.5).fillColor(isRep ? C.accent : C.good).text(isRep ? "REP" : l.speaker === "prospect" ? "PROSPECT" : l.speaker.toUpperCase(), PAGE.m + 34, y + 1, { lineBreak: false });
      doc.font("Helvetica").fontSize(8.5).fillColor(C.ink).text(clean(l.text), textX, y, { width: textW, lineGap: 1.5 });
      if (notes) doc.font("Helvetica-Oblique").fontSize(7).fillColor(C.faint).text(notes, textX, doc.y + 1, { width: textW, lineBreak: false });
      let lx = PAGE.m + W;
      for (const k of [...l.filed].reverse()) {
        const st = statuses.get(k)!;
        lx -= 18;
        doc.roundedRect(lx, y, 16, 12, 2.5).fill(st.color);
        doc.font("Helvetica-Bold").fontSize(6.5).fillColor("#ffffff").text(ABBR[k] ?? "?", lx, y + 3.2, { width: 16, align: "center", lineBreak: false });
      }
      doc.y = y + h + 5;
    }
    if (!r.transcript.length) w.text("No transcript.", { color: C.muted });
  }

  // ----- footers -----
  const range = doc.bufferedPageRange();
  const stamp = generated.toLocaleString("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const fy = PAGE.h - 34;
    doc.moveTo(PAGE.m, fy - 6).lineTo(PAGE.m + W, fy - 6).lineWidth(0.5).strokeColor(C.rule).stroke();
    doc.font("Helvetica").fontSize(7).fillColor(C.faint);
    doc.text(`MEDDPICC Wingman · scored live by TypeSafe Jev · generated ${stamp}`, PAGE.m, fy, { lineBreak: false });
    doc.text(`${i - range.start + 1} / ${range.count}`, PAGE.m, fy, { width: W, align: "right", lineBreak: false });
    doc.page.margins.bottom = bottom;
  }

  doc.end();
  await done;
  const out: Uint8Array<ArrayBuffer> = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

// ---------- call data for an MCP client to analyze ----------

/** the call as an LLM reads it: compact, labeled, every quote verbatim */
export function callData(r: Report) {
  const snap = r.snapshot;
  const stats = callStats(r);
  const when = (t: number) => clock(t - stats.t0);
  const names = new Map(snap.elements.map((e) => [e.key, e.name]));
  return {
    generatedAt: r.generatedAt,
    timeFormat: "every `at` and `duration` is minutes:seconds from the start of the call",
    duration: clock(stats.duration),
    verdict: r.verdict && {
      verdict: r.verdict.verdict,
      probability: r.verdict.p,
      meaning: VERDICT[r.verdict.verdict],
      drivers: r.verdict.drivers.map((d) => ({ element: names.get(d.element), kind: d.kind, quote: d.text })),
    },
    elements: snap.elements.map((e) => {
      const st = elementStatus(e, snap.checkThreshold);
      return {
        element: e.name,
        status: st.label,
        note: st.note,
        coverage: e.pCovered,
        facts: e.facts.map((f) => ({ fact: factText(f.statement), established: f.met, required: e.gate.includes(f.id) })),
        evidence: e.findings.map((f) => ({
          at: when(f.t),
          speaker: f.speaker,
          quote: f.text,
          kind: f.kind,
          certainty: f.certainty,
          answer: f.answer,
          dodged: f.deflected,
          countsTowardQualifying: f.strong,
          confirmedInReadBack: f.confirmed,
        })),
        openQuestions: e.checked ? [] : e.suggestions,
      };
    }),
    people: r.stakeholders.map((p) => ({
      name: p.contact ? "the contact on this call" : p.name,
      role: p.role,
      roleProbability: p.roleP,
      championTests: p.tests,
    })),
    competition: r.competitors.map((c) => ({ name: c.name, status: c.label, quote: c.quote })),
    nextStep: r.nextStep ? { state: r.nextStep.state, economicBuyer: r.economicBuyer } : "call did not reach a wrap-up",
    readBack: r.readBack.map((p) => ({ element: p.name, quote: p.quote, status: p.status })),
    metrics: {
      repWords: stats.repWords,
      prospectWords: stats.prospectWords,
      repQuestionForms: stats.forms,
      prospectAnswers: stats.answers,
      evidenceCertainty: stats.certainty,
    },
    transcript: (r.transcript as TranscriptLine[]).map((l) => ({
      at: when(l.t),
      speaker: l.speaker,
      text: l.text,
      ...(l.question?.form && l.question.form !== "not_question" ? { questionForm: l.question.form } : {}),
      ...(l.answer && l.answer !== "not_a_reply" ? { answer: l.answer } : {}),
      ...(l.filed.length ? { filedUnder: l.filed.map((k) => names.get(k)) } : {}),
    })),
    previousAnalysis: r.analysis,
  };
}
