/**
 * The end-of-call PDF report: verdict, summary, MEDDPICC scorecard, call analysis,
 * evidence per element, people, competition, questions for the next call, and the
 * transcript. Everything in it is assembled from what Jev classified during the
 * call — quotes are the prospect's own words, nothing is generated.
 */

import PDFDocument from "pdfkit";
import type { WingmanEngine } from "./engine";
import { VERDICT } from "./rubrics";
import type { CallAnalysis, ElementSnapshot, TranscriptLine } from "./types";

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

}

// ---------- the report ----------

const short = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, "") + "…" : s);

/** the read under each visual, from the counts (used when no client analysis supplies one) */
function defaultCaptions(r: Report, stats: ReturnType<typeof callStats>, statuses: Map<string, Status>) {
  const els = r.snapshot.elements;
  const named = (k: Status["key"]) => els.filter((e) => statuses.get(e.key)!.key === k).map((e) => e.name);
  const list = (xs: string[]) => xs.join(", ");
  const q = els.filter((e) => e.checked).length;
  const meddpicc = [
    `${q} of 8 elements qualified.`,
    named("almost").length ? `${list(named("almost"))} one fact short.` : "",
    named("red_flag").length ? `Red flags on ${list(named("red_flag"))}.` : "",
    named("none").length ? `Never discussed: ${list(named("none"))}.` : "",
  ].filter(Boolean).join(" ");

  const total = stats.repWords + stats.prospectWords || 1;
  const dodged = stats.answers.deflected + stats.answers.changed_subject;
  const conversation =
    `Prospect spoke ${pct(stats.prospectWords / total)} of the words. ${stats.forms.open} of ${stats.asked} questions were open-ended` +
    (stats.forms.leading ? `, ${stats.forms.leading} leading` : "") +
    (dodged ? `; ${dodged} dodged` : "; none dodged") +
    "." +
    (stats.forms.read_back ? "" : " No read-back.");

  const people = r.stakeholders;
  const eb = people.find((p) => p.role === "economic_buyer" && !p.contact);
  const champ = people.find((p) => p.role === "champion");
  const passed = (p: (typeof people)[number]) => Object.values(p.tests).filter((x) => x >= 0.5).length;
  const peopleCap = [
    eb ? `Economic buyer: ${eb.name}.` : "No economic buyer identified.",
    champ ? `Champion: ${champ.contact ? "the contact" : champ.name}, passing ${passed(champ)} of 4 tests.` : "No champion established.",
  ].join(" ");

  const comps = r.competitors;
  const preferred = comps.filter((c) => c.status === "preferred").map((c) => c.name);
  const active = comps.filter((c) => c.status === "evaluating").map((c) => c.name);
  const competition = !comps.length
    ? "No alternatives named."
    : preferred.length
      ? `${list(preferred)} preferred — the deal is behind.`
      : active.length
        ? `Active evaluation: ${list(active)}.`
        : "No alternative in active evaluation.";
  return { meddpicc, conversation, people: peopleCap, competition };
}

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
  const an = r.analysis as CallAnalysis | null;
  const auto = defaultCaptions(r, stats, statuses);
  const caption = (k: keyof typeof auto) => an?.captions?.[k] || auto[k];
  const generated = new Date(r.generatedAt);
  // live calls carry epoch times; replayed files carry offsets from zero
  const callDate = stats.t0 > 1e11 ? new Date(stats.t0) : generated;
  const when = (t: number) => clock(t - stats.t0);

  /** a visual's title, then (after it's drawn) its short read */
  const title = (t: string, need: number) => {
    w.space(need);
    w.gap(6);
    doc.font("Helvetica-Bold").fontSize(11.5).fillColor(C.navy).text(clean(t), PAGE.m, doc.y, { width: W });
    w.gap(6);
  };
  const read = (s: string) => {
    const h = w.height(s, W - 18, "Helvetica", 9, 2) + 12;
    w.space(h);
    const y = doc.y;
    doc.roundedRect(PAGE.m, y, W, h, 4).fill(C.panel);
    doc.rect(PAGE.m, y, 3, h).fill(C.accent);
    doc.y = y + 6;
    w.text(s, { x: PAGE.m + 12, width: W - 18, size: 9, color: C.ink });
    doc.y = y + h + 8;
  };

  // ----- header band -----
  doc.rect(0, 0, PAGE.w, 110).fill(C.navy);
  doc.font("Helvetica-Bold").fontSize(8).fillColor("#9fb3d9").text("MEDDPICC WINGMAN", PAGE.m, 32, { characterSpacing: 1.5 });
  doc.font("Helvetica-Bold").fontSize(22).fillColor("#ffffff").text("Discovery Call Report", PAGE.m, 46);
  const dateStr = callDate.toLocaleDateString("en-US", { weekday: "short", year: "numeric", month: "short", day: "numeric" });
  const meta = [dateStr, stats.duration ? `${clock(stats.duration)} long` : null, `${qualified.length} of 8 elements qualified`]
    .filter(Boolean)
    .join("   ·   ");
  doc.font("Helvetica").fontSize(9).fillColor("#c9d3e6").text(meta, PAGE.m, 77);
  const v = r.verdict;
  const vName = v ? (VERDICT_NAME[v.verdict] ?? label(v.verdict).toUpperCase()) : "NO VERDICT";
  const vColor = v ? (VERDICT_COLOR[v.verdict] ?? C.accent) : C.none;
  doc.font("Helvetica-Bold").fontSize(7).fillColor("#9fb3d9").text("STAGE-GATE VERDICT", PAGE.w - PAGE.m - 160, 32, { width: 160, align: "right", characterSpacing: 1 });
  doc.font("Helvetica-Bold").fontSize(11);
  const vw = doc.widthOfString(vName, { characterSpacing: 0.6 }) + 22;
  doc.roundedRect(PAGE.w - PAGE.m - vw, 47, vw, 24, 12).fill(vColor);
  doc.fillColor("#ffffff").text(vName, PAGE.w - PAGE.m - vw + 11, 54, { lineBreak: false, characterSpacing: 0.6 });
  if (v) doc.font("Helvetica").fontSize(8).fillColor("#c9d3e6").text(`${pct(v.p)} confidence`, PAGE.w - PAGE.m - 160, 77, { width: 160, align: "right" });
  doc.y = 128;

  // ----- summary -----
  doc.font("Helvetica-Bold").fontSize(7.5).fillColor(C.muted).text("SUMMARY", PAGE.m, doc.y, { characterSpacing: 0.8 });
  w.gap(4);
  const open = snap.elements.filter((e) => !e.checked).map((e) => e.name);
  const stepText: Record<string, string> = {
    dated_with_eb: "a dated next meeting with the economic buyer",
    dated_contact_only: "a dated next meeting, without the economic buyer",
    vague: "no dated next step",
    none: "no next step",
  };
  const summary =
    an?.summary ??
    [
      v ? `${(VERDICT[v.verdict] ?? "").split(":")[0]}.` : "",
      `${qualified.length} of 8 MEDDPICC elements qualified${open.length ? `; open: ${open.join(", ")}` : ""}.`,
      r.nextStep ? `The call ended with ${stepText[r.nextStep.state] ?? label(r.nextStep.state)}.` : "",
    ].filter(Boolean).join(" ");
  w.text(summary, { size: 10.5, gap: 3 });
  if (an) {
    w.gap(2);
    w.text(`Analysis by ${an.author}, from the transcript and Jev scoring.`, { size: 7, color: C.faint });
  }
  w.gap(6);

  // ----- visual 1: MEDDPICC over the call -----
  title("MEDDPICC over the call", 200);
  {
    const nameX = PAGE.m + 28;
    const trackX = PAGE.m + 132;
    const trackW = W - 132 - 112;
    const statX = trackX + trackW + 14;
    const D = Math.max(1, stats.duration);
    const xAt = (t: number) => trackX + (trackW * Math.min(D, Math.max(0, t - stats.t0))) / D;
    for (const e of snap.elements) {
      const st = statuses.get(e.key)!;
      const y = doc.y;
      doc.roundedRect(PAGE.m, y, 18, 18, 3).fill(st.color);
      doc.font("Helvetica-Bold").fontSize(9).fillColor("#ffffff").text(e.letter, PAGE.m, y + 5, { width: 18, align: "center", lineBreak: false });
      doc.font("Helvetica-Bold").fontSize(9).fillColor(C.ink).text(e.name, nameX, y + 5, { width: 100, lineBreak: false });
      doc.moveTo(trackX, y + 9).lineTo(trackX + trackW, y + 9).lineWidth(0.6).strokeColor(C.rule).stroke();
      for (const f of e.findings) {
        const bad = f.kind === "red_flag" || !!f.deflected;
        doc.circle(xAt(f.t), y + 9, f.strong ? 4 : 3).fill(bad ? C.bad : f.strong ? C.good : C.warn);
      }
      w.pill(st.label, statX, y + 2, st.color, { filled: st.key !== "none", size: 6.5 });
      doc.y = y + 22;
    }
    // time axis and legend
    const ay = doc.y;
    doc.font("Helvetica").fontSize(7).fillColor(C.faint);
    for (let i = 0; i <= 4; i++) {
      const x = trackX + (trackW * i) / 4;
      doc.text(clock((D * i) / 4), x - 15, ay, { width: 30, align: "center", lineBreak: false });
    }
    const legend: [string, string][] = [[C.good, "qualifying evidence"], [C.warn, "weak evidence"], [C.bad, "red flag / dodged"]];
    let lx = trackX;
    doc.y = ay + 12;
    for (const [c, t] of legend) {
      doc.circle(lx + 3, doc.y + 3.5, 3).fill(c);
      doc.font("Helvetica").fontSize(7).fillColor(C.muted).text(t, lx + 9, doc.y, { lineBreak: false });
      lx += doc.widthOfString(t) + 24;
    }
    doc.y = ay + 26;
    read(caption("meddpicc"));
  }

  // ----- visual 2: conversation -----
  title("Conversation", 170);
  {
    const total = stats.repWords + stats.prospectWords || 1;
    const repShare = stats.repWords / total;
    const sy = doc.y;
    doc.rect(PAGE.m, sy, W * repShare, 12).fill(C.accent);
    doc.rect(PAGE.m + W * repShare, sy, W * (1 - repShare), 12).fill(C.good);
    doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#ffffff");
    if (repShare > 0.12) doc.text(`REP ${pct(repShare)}`, PAGE.m + 6, sy + 3, { lineBreak: false });
    if (repShare < 0.88) doc.text(`PROSPECT ${pct(1 - repShare)}`, PAGE.m, sy + 3, { width: W - 6, align: "right", lineBreak: false });
    doc.y = sy + 22;

    const colW = (W - 24) / 2;
    const breakdown = (head: string, x: number, y0: number, rows: [string, number, string][], denom: number) => {
      doc.font("Helvetica-Bold").fontSize(7).fillColor(C.muted).text(head.toUpperCase(), x, y0, { characterSpacing: 0.8, lineBreak: false });
      let y = y0 + 13;
      for (const [name, n, color] of rows) {
        doc.font("Helvetica").fontSize(8).fillColor(C.ink).text(name, x, y, { width: 80, lineBreak: false });
        w.bar(x + 82, y + 2, colW - 108, denom ? n / denom : 0, color, 6);
        doc.font("Helvetica-Bold").fontSize(8).fillColor(C.ink).text(String(n), x + colW - 22, y, { width: 22, align: "right", lineBreak: false });
        y += 13;
      }
      return y;
    };
    const by = doc.y;
    const y1 = breakdown("Rep questions", PAGE.m, by, [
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
    doc.y = Math.max(y1, y2) + 6;
    read(caption("conversation"));
  }

  // ----- visual 3: people -----
  const people = r.stakeholders.filter((p) => !p.contact || p.role || Object.values(p.tests).some((x) => x >= 0.5));
  if (people.length) {
    title("People", 60 + people.length * 22);
    const roleX = PAGE.m + 150;
    const testX = PAGE.m + W - 4 * 50;
    const tests = ["power", "influence", "personal_win", "action"];
    doc.font("Helvetica-Bold").fontSize(6.5).fillColor(C.faint);
    const hy = doc.y;
    tests.forEach((t, i) => doc.text(label(t).toUpperCase(), testX + i * 50, hy, { width: 50, align: "center", lineBreak: false }));
    doc.y = hy + 11;
    for (const p of people) {
      const y = doc.y;
      doc.font("Helvetica-Bold").fontSize(9).fillColor(C.ink).text(clean(p.contact ? "Contact on this call" : p.name), PAGE.m, y + 4, { width: 145, lineBreak: false, ellipsis: true });
      const roleColor = p.role === "blocker" ? C.bad : p.role === "economic_buyer" || p.role === "champion" ? C.good : p.role ? C.accent : C.none;
      w.pill(p.role ? label(p.role) : "role unknown", roleX, y + 2, roleColor, { filled: !!p.role, size: 6.5 });
      tests.forEach((t, i) => w.check(testX + i * 50 + 20.5, y + 4, (p.tests[t] ?? 0) >= 0.5));
      doc.moveTo(PAGE.m, y + 20).lineTo(PAGE.m + W, y + 20).lineWidth(0.4).strokeColor(C.rule).stroke();
      doc.y = y + 22;
    }
    doc.y += 4;
    read(caption("people"));
  }

  // ----- visual 4: competition -----
  if (r.competitors.length) {
    title("Competition", 70);
    let x = PAGE.m;
    let y = doc.y;
    for (const c of r.competitors) {
      const color = c.status === "preferred" ? C.bad : c.status === "eliminated" ? C.good : c.status === "unclear" ? C.none : C.warn;
      doc.font("Helvetica-Bold").fontSize(9);
      const nw = doc.widthOfString(clean(c.name));
      doc.font("Helvetica-Bold").fontSize(6.5);
      const pw = doc.widthOfString(clean(c.label.toUpperCase()), { characterSpacing: 0.5 }) + 12;
      const cw = nw + pw + 26;
      if (x + cw > PAGE.m + W) {
        x = PAGE.m;
        y += 26;
      }
      doc.roundedRect(x, y, cw, 21, 10.5).lineWidth(0.8).strokeColor(C.rule).stroke();
      doc.font("Helvetica-Bold").fontSize(9).fillColor(C.ink).text(clean(c.name), x + 10, y + 6, { lineBreak: false });
      w.pill(c.label, x + nw + 16, y + 3.5, color, { size: 6.5 });
      x += cw + 8;
    }
    doc.y = y + 30;
    read(caption("competition"));
  }

  // ----- risks and next steps -----
  {
    const flags: string[] = [];
    const seen = new Set<number>();
    for (const e of snap.elements) {
      for (const f of e.findings) {
        if ((f.kind !== "red_flag" && !f.deflected) || seen.has(f.lineId)) continue;
        seen.add(f.lineId);
        flags.push(`${e.name}: “${short(f.text, 90)}”`);
      }
    }
    const fallback = [
      ...flags,
      ...(r.nextStep && ["none", "vague"].includes(r.nextStep.state) ? ["No dated next step was agreed."] : []),
      ...snap.elements.filter((e) => !e.checked).map((e) => `${e.name} not established.`),
    ];
    const risks = an?.risks.length ? an.risks : fallback;
    const steps: string[] = an?.nextSteps.length ? an.nextSteps : [];
    if (!steps.length) {
      if (r.nextStep?.question) steps.push(`Ask: “${r.nextStep.question}”`);
      for (const e of snap.elements.filter((x) => !x.checked && x.suggestions.length)) steps.push(`${e.name}: “${e.suggestions[0]}”`);
    }
    const colW = (W - 24) / 2;
    const col = (head: string, items: string[], x: number, color: string) => {
      let y = doc.y;
      doc.font("Helvetica-Bold").fontSize(11.5).fillColor(C.navy).text(head, x, y, { lineBreak: false });
      y += 20;
      for (const it of items.slice(0, 3)) {
        doc.circle(x + 3, y + 4.5, 2).fill(color);
        doc.font("Helvetica").fontSize(8.5).fillColor(C.ink).text(clean(it), x + 11, y, { width: colW - 11, lineGap: 1.5 });
        y = doc.y + 5;
      }
      return y;
    };
    w.space(130);
    w.gap(6);
    const top = doc.y;
    const y1 = col("Risks", risks, PAGE.m, C.bad);
    doc.y = top;
    const y2 = col("Next steps", steps, PAGE.m + colW + 24, C.good);
    doc.y = Math.max(y1, y2) + 4;
  }

  // ----- appendix: transcript -----
  w.newPage();
  doc.font("Helvetica-Bold").fontSize(11.5).fillColor(C.navy).text("Appendix: transcript", PAGE.m, doc.y);
  doc.font("Helvetica").fontSize(7.5).fillColor(C.muted).text(
    clean(`Tags: ${snap.elements.map((e) => `${ABBR[e.key] ?? e.letter} ${e.name}`).join(" · ")}`),
    PAGE.m, doc.y + 2, { width: W },
  );
  w.gap(10);
  {
    const textX = PAGE.m + 80;
    const textW = W - 80 - 40;
    for (const l of r.transcript as TranscriptLine[]) {
      const h = w.height(l.text, textW, "Helvetica", 8, 1.5);
      w.space(h + 4);
      const y = doc.y;
      const isRep = l.speaker === "rep";
      doc.font("Helvetica").fontSize(7).fillColor(C.faint).text(when(l.t), PAGE.m, y + 1, { width: 28, lineBreak: false });
      doc.font("Helvetica-Bold").fontSize(7).fillColor(isRep ? C.accent : C.good).text(isRep ? "REP" : l.speaker === "prospect" ? "PROSPECT" : l.speaker.toUpperCase(), PAGE.m + 30, y + 1, { lineBreak: false });
      doc.font("Helvetica").fontSize(8).fillColor(C.ink).text(clean(l.text), textX, y, { width: textW, lineGap: 1.5 });
      let lx = PAGE.m + W;
      for (const k of [...l.filed].reverse()) {
        lx -= 18;
        doc.roundedRect(lx, y, 16, 11, 2.5).fill(statuses.get(k)!.color);
        doc.font("Helvetica-Bold").fontSize(6).fillColor("#ffffff").text(ABBR[k] ?? "?", lx, y + 3, { width: 16, align: "center", lineBreak: false });
      }
      doc.y = y + h + 4;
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
