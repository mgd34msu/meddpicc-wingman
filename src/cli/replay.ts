// Replay harness: feed a recorded call through the engine and watch
// elements check off. Usage:
//   bun run replay examples/discovery-call.jsonl [--speed 25] [--out report.json] [--add-people]
// --add-people confirms every suggested stakeholder name, as a rep clicking them would.

import { WingmanEngine } from "../engine";
import { createDecider } from "../jev";
import { runReplay } from "../sources/replay";

const args = process.argv.slice(2);
let path = "examples/discovery-call.jsonl";
let speed = 25;
let outPath: string | null = null;
let addPeople = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--speed") speed = Number(args[++i]) || 25;
  else if (args[i] === "--out") outPath = args[++i] ?? null;
  else if (args[i] === "--add-people") addPeople = true;
  else if (!args[i].startsWith("--")) path = args[i];
}

const engine = new WingmanEngine(createDecider());

const checkedAt = new Map<string, string>();
const factsMet = new Set<string>();
let clock = "0:00";

let wrapAt: string | null = null;
engine.onUpdate((snap) => {
  if (addPeople) for (const name of snap.stakeholders.candidates) engine.addStakeholder(name);
  if (snap.phase.wrapUp && !wrapAt) {
    wrapAt = clock;
    console.log(`  ⏱ [${clock}] call is wrapping up`);
  }
  for (const e of snap.elements) {
    if (e.checked && !checkedAt.has(e.key)) {
      checkedAt.set(e.key, clock);
      console.log(
        `  ✓ [${clock}] ${e.letter} — ${e.name} checked (P ${(e.pCovered * 100).toFixed(0)}%, score ${e.score.toFixed(2)})`,
      );
    }
    for (const f of e.facts) {
      if (f.met && !factsMet.has(f.id)) {
        factsMet.add(f.id);
        console.log(`    · [${clock}] fact: ${f.statement} (${(f.value * 100).toFixed(0)}%)`);
      }
    }
  }
});

console.log(`Replaying ${path} at ${speed}x (live Jev)\n`);

try {
  await runReplay(engine, path, speed, (u) => {
    const s = Math.floor(u.t / 1000);
    clock = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  });
} catch (e) {
  console.error(`replay error (results below may be partial): ${e instanceof Error ? e.message : e}`);
}

// wait for every queued tag call and in-flight scoring pass before reporting
await engine.idle();

const snap = engine.snapshot();
console.log("\n— Final MEDDPICC scorecard —");
for (const e of snap.elements) {
  const bar = "█".repeat(Math.round(e.pCovered * 12)).padEnd(12, "·");
  const mark = e.checked ? "✓" : "○";
  const gate = !e.gateMet && e.pCovered >= snap.checkThreshold ? " [gate unmet]" : "";
  console.log(
    `  ${mark} ${e.letter}  ${e.name.padEnd(18)} ${bar} P ${(e.pCovered * 100).toFixed(0).padStart(3)}%  score ${e.score.toFixed(2)}  ${
      checkedAt.has(e.key) ? `(checked at ${checkedAt.get(e.key)})` : `OPEN${gate}`
    }`,
  );
  if (!e.checked) console.log(`         ask next: "${e.suggestions[0]}"`);
  else if (!e.evidenceMet) console.log(`         no firsthand evidence yet`);
}
console.log("\n— Call notes (all findings, verbatim) —");
for (const e of snap.elements) {
  if (e.findings.length === 0) continue;
  console.log(`  ${e.letter} ${e.name}:`);
  for (const f of e.findings) {
    const tags = [
      f.kind ?? "?",
      f.certainty,
      f.answer && f.answer !== "answered" && !f.deflected ? f.answer : null,
      f.deflected ? "deflected" : null,
      f.confirmed ? "confirmed" : null,
      f.strong ? "STRONG" : null,
    ].filter(Boolean);
    console.log(`     ${f.kind === "red_flag" ? "⚠" : "•"} [${tags.join(", ")}] (${(f.p * 100).toFixed(0)}%) "${f.text}"`);
  }
}

console.log("\n— Rep questions —");
for (const l of engine.transcriptTail(10_000)) {
  if (l.question) console.log(`  Q ${l.question.element ?? "—"} / ${l.question.form ?? "?"}: "${l.text}"`);
  if (l.answer && l.answer !== "answered") console.log(`    ↳ ${l.answer}: "${l.text}"`);
}

console.log("\n— Stakeholders —");
for (const p of snap.stakeholders.people) {
  const passed = Object.entries(p.tests).filter(([, v]) => v >= 0.8).map(([k]) => k);
  console.log(`  ${p.name}: ${p.role ?? "?"} (${(p.roleP * 100).toFixed(0)}%) tests passed: ${passed.join(", ") || "none"}`);
}
if (snap.stakeholders.candidates.length) console.log(`  suggested: ${snap.stakeholders.candidates.join(", ")}`);

console.log("\n— Competition —");
for (const c of snap.competitors) console.log(`  ${c.name}: ${c.label} (${(c.p * 100).toFixed(0)}%) → ask "${c.question}"`);
if (!snap.competitors.length) console.log("  none named by the prospect");

console.log("\n— Wrap-up —");
console.log(`  phase: ${snap.phase.current} · wrapping up: ${snap.phase.wrapUp}`);
if (snap.nextStep) console.log(`  next step: ${snap.nextStep.state}${snap.nextStep.question ? ` → ask "${snap.nextStep.question}"` : ""}`);
for (const r of snap.readBack) console.log(`  read back ${r.name}: ${r.status} — "${r.quote}"`);

console.log("\n— Stage-gate verdict —");
if (snap.verdict) {
  const v = snap.verdict;
  console.log(`  ${v.verdict.toUpperCase()} (${(v.p * 100).toFixed(0)}%) · ${Object.entries(v.probabilities).map(([k, p]) => `${k} ${(p * 100).toFixed(0)}%`).join(" · ")}`);
  for (const d of v.drivers) console.log(`    driver (${(d.p * 100).toFixed(0)}%) ${d.element}/${d.kind}: "${d.text}"`);
} else console.log("  none");

console.log("\n— Ask next —");
for (const a of snap.askNext) console.log(`  ${a.completes ? "completes" : a.covered ? "deeper" : "open gap"} ${a.element}/${a.kind}: "${a.text}"`);

console.log(
  `\n  cost: ${snap.cost.calls} Jev calls · ${(snap.cost.inputTokens / 1000).toFixed(1)}k input tokens · ~$${snap.cost.estUsd.toFixed(4)}`,
);

if (outPath) {
  await Bun.write(outPath, JSON.stringify(engine.exportReport(), null, 2));
  console.log(`  report written to ${outPath}`);
}

engine.stop();
process.exit(0);
