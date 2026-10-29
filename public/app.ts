// Browser client: WebSocket to the engine, Web Speech mic capture,
// system-audio capture → 16kHz PCM → server → Whisper (WHISPER_URL, local by default).

interface FactState { id: string; statement: string; value: number; met: boolean }
interface Finding {
  id: string; lineId: number; t: number; speaker: string; text: string; p: number; kind: string | null;
  certainty: string | null; answer: string | null; deflected: string | null;
  source: "jev" | "rep"; confirmed: boolean; strong: boolean;
}
interface ElementSnapshot {
  key: string; letter: string; name: string;
  score: number; liveScore: number; pCovered: number; livePCovered: number;
  confidence: number; checked: boolean; gateMet: boolean; evidenceMet: boolean; gate: string[];
  facts: FactState[]; findings: Finding[]; kinds: Record<string, string>; suggestions: string[];
}
interface AskItem { element: string; kind: string; text: string; p: number; completes: boolean; covered: boolean }
interface Stakeholder { name: string; contact: boolean; role: string | null; roleP: number; tests: Record<string, number>; mentions: number }
interface Competitor { name: string; status: string; label: string; p: number; question: string; quote: string }
interface ReadBackPoint { element: string; name: string; findingId: string; quote: string; status: string }
interface Verdict {
  verdict: string; p: number; probabilities: Record<string, number>;
  drivers: { findingId: string; element: string; kind: string | null; text: string; p: number }[];
}
interface Snapshot {
  elements: ElementSnapshot[]; transcriptChars: number; utteranceCount: number;
  startedAt: number | null; updatedAt: number; checkThreshold: number;
  phase: { current: string | null; p: number; wrapUp: boolean };
  askNext: AskItem[];
  stakeholders: { people: Stakeholder[]; candidates: string[] };
  competitors: Competitor[];
  nextStep: { state: string; p: number; question: string | null; economicBuyer: string | null } | null;
  readBack: ReadBackPoint[];
  verdict: Verdict | null;
  corrections: number;
  cost: { calls: number; inputTokens: number; estUsd: number };
  lastError: string | null;
}
interface Line {
  id: number; t: number; speaker: string; text: string;
  question?: { element: string | null; form: string | null };
  answer?: string | null; certainty?: string | null; filed: string[];
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let ws: WebSocket;
let wsReady = false;

// stable per-tab session id so a page refresh reconnects to the same call
const sessionId = (() => {
  try {
    const existing = sessionStorage.getItem("wingman-session");
    if (existing) return existing;
    const fresh = crypto.randomUUID();
    sessionStorage.setItem("wingman-session", fresh);
    return fresh;
  } catch {
    return crypto.randomUUID();
  }
})();

function connect() {
  ws = new WebSocket(
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?session=${encodeURIComponent(sessionId)}`,
  );
  ws.binaryType = "arraybuffer";
  ws.onopen = () => { wsReady = true; };
  ws.onclose = () => { wsReady = false; setTimeout(connect, 1500); };
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === "snapshot") render(m.snapshot as Snapshot, m.transcript as Line[]);
    else if (m.type === "error") showError(m.message);
  };
}
connect();

const send = (obj: unknown) => { if (wsReady) ws.send(JSON.stringify(obj)); };

function showError(msg: string) {
  const el = $("error");
  el.textContent = msg;
  el.style.display = "block";
  setTimeout(() => { el.style.display = "none"; }, 8000);
}

// ---------- rendering ----------

let localInterim = "";
let last: { snap: Snapshot; transcript: Line[] } | null = null;
/** cards showing every finding instead of the strongest three */
const expanded = new Set<string>();

const label = (s: string | null | undefined) => (s ?? "").replace(/_/g, " ");
const CERT_TAG: Record<string, string> = { secondhand: "2nd-hand", hedged: "hedged", hypothetical: "if" };
const VERDICT_NAME: Record<string, string> = {
  advance: "ADVANCE", needs_discovery: "NEEDS DISCOVERY", at_risk: "AT RISK", disqualify: "DISQUALIFY",
};
const VERDICT_COLOR: Record<string, string> = {
  advance: "var(--good)", needs_discovery: "var(--accent)", at_risk: "var(--warm)", disqualify: "var(--bad)",
};

function findingTags(x: Finding): string {
  const tags: string[] = [];
  if (x.kind) tags.push(`<span class="tag ${x.kind === "red_flag" ? "bad" : ""}">${esc(label(x.kind))}</span>`);
  if (x.deflected) tags.push(`<span class="tag bad" title="${esc(`Rep asked: ${x.deflected}`)}">deflected</span>`);
  if (x.confirmed) tags.push(`<span class="tag strong">confirmed</span>`);
  else if (x.kind !== "red_flag") {
    if (x.answer === "confirmed_only") tags.push(`<span class="tag weak" title="only agreed with the rep">just "yes"</span>`);
    else if (x.certainty && CERT_TAG[x.certainty]) tags.push(`<span class="tag weak">${CERT_TAG[x.certainty]}</span>`);
    else if (x.strong) tags.push(`<span class="tag strong" title="firsthand evidence">✓</span>`);
  }
  if (x.source === "rep") tags.push(`<span class="tag you" title="filed or moved by you">you</span>`);
  return tags.join(" ");
}

function render(snap: Snapshot, transcript: Line[]) {
  last = { snap, transcript };
  $("cost").textContent =
    `${snap.cost.calls} calls · ${(snap.cost.inputTokens / 1000).toFixed(1)}k tok · $${snap.cost.estUsd.toFixed(4)}`;

  if (snap.lastError) showError(snap.lastError);
  const byKey = new Map(snap.elements.map((e) => [e.key, e]));
  const letterOf = (k: string | null) => (k ? (byKey.get(k)?.letter ?? "?") : "");
  const clock = (t: number) => {
    if (snap.startedAt == null) return "";
    const s = Math.max(0, Math.round((t - snap.startedAt) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };

  // transcript pane: what Jev made of each line; prospect lines can be filed by hand
  const tr = $("transcript");
  tr.innerHTML =
    transcript.map((u) => {
      const tags: string[] = [];
      if (u.question?.form && u.question.form !== "not_question") {
        const weak = u.question.form === "leading" || u.question.form === "stacked";
        tags.push(`<span class="tag ${weak ? "weak" : ""}" title="rep question">Q${u.question.element ? `·${letterOf(u.question.element)}` : ""} ${esc(label(u.question.form))}</span>`);
      }
      if (u.answer && u.answer !== "answered") {
        const cls = u.answer === "deflected" || u.answer === "changed_subject" ? "bad" : "weak";
        tags.push(`<span class="tag ${cls}">${esc(u.answer === "confirmed_only" ? 'just "yes"' : label(u.answer))}</span>`);
      }
      if (u.certainty && CERT_TAG[u.certainty]) tags.push(`<span class="tag weak">${CERT_TAG[u.certainty]}</span>`);
      for (const k of u.filed) tags.push(`<span class="tag strong">${esc(letterOf(k))}</span>`);
      const canFile = u.speaker !== "rep";
      return `<div class="u"><span class="spk ${esc(u.speaker)}">${esc(u.speaker.toUpperCase())}</span><span class="utext">${esc(u.text)}${
        tags.length ? `<span class="utags">${tags.join("")}</span>` : ""
      }</span>${canFile ? `<button class="ibtn file" data-act="file" data-line="${u.id}" title="File this line as evidence">＋</button>` : ""}</div>`;
    }).join("") +
    (localInterim ? `<div class="u" id="interim">${esc(localInterim)}</div>` : "");

  // stage-gate verdict
  const v = snap.verdict;
  $("verdict").innerHTML = v
    ? `<div class="verdict v-${esc(v.verdict)}">
        <div class="vtop"><span class="vname">${VERDICT_NAME[v.verdict] ?? esc(label(v.verdict))}</span>
          <span class="vprobs">${(v.p * 100).toFixed(0)}% · ${Object.entries(v.probabilities)
            .filter(([k]) => k !== v.verdict).sort((a, b) => b[1] - a[1])
            .map(([k, p]) => `${esc(label(k))} ${(p * 100).toFixed(0)}%`).join(" · ")}</span></div>
        <div class="vbar">${Object.entries(v.probabilities).map(([k, p]) =>
          `<span style="width:${p * 100}%;background:${VERDICT_COLOR[k] ?? "var(--muted)"}" title="${esc(label(k))}"></span>`).join("")}</div>
        ${v.drivers.length ? `<div class="vdrivers"><b>Moves it most:</b><br/>${v.drivers.map((d) =>
          `${esc(letterOf(d.element))} ${d.kind === "red_flag" ? "⚠" : "•"} ${esc(d.text.length > 120 ? d.text.slice(0, 120) + "…" : d.text)}`).join("<br/>")}</div>` : ""}
      </div>`
    : `<div class="verdict"><span class="vprobs">Stage-gate verdict appears once there is evidence to judge.</span></div>`;

  // element cards
  $("elements").innerHTML = snap.elements.map((e) => {
    const pct = e.pCovered * 100;
    const livePct = Math.min(99.5, e.livePCovered * 100);
    const threshPct = snap.checkThreshold * 100;
    const overThresh = e.pCovered >= snap.checkThreshold;
    const gateBlocked = !e.gateMet && overThresh;
    const evidenceBlocked = e.gateMet && overThresh && !e.evidenceMet;
    const all = expanded.has(e.key);
    // strongest evidence first; expanded shows everything in call order
    const shown = all ? e.findings : [...e.findings].sort((a, b) => b.p - a.p).slice(0, 3);
    const fmt = (x: Finding) => `<div class="f">
        <span class="ftext">${x.kind === "red_flag" ? "⚠" : "•"} ${clock(x.t)} ${findingTags(x)} ${esc(all || x.text.length <= 110 ? x.text : x.text.slice(0, 110) + "…")}</span>
        <span class="acts"><button class="ibtn" data-act="move" data-finding="${esc(x.id)}" title="Move to another element or kind">✎</button><button class="ibtn" data-act="dismiss" data-finding="${esc(x.id)}" title="Not evidence — dismiss">✕</button></span>
      </div>`;
    return `<div class="card ${e.checked ? "checked" : ""}">
      <div class="top">
        <span class="letter">${e.letter}</span>
        <span class="name">${e.name}</span>
        <span class="scorenum">${e.findings.length ? `${e.findings.length} noted · ` : ""}P ${(e.pCovered * 100).toFixed(0)}%</span>
        ${e.checked ? '<span class="check">✓</span>' : ""}
      </div>
      <div class="bar">
        <div class="latched" style="width:${pct}%"></div>
        <div class="thresh" style="left:${threshPct}%"></div>
        <div class="live" style="left:${livePct}%"></div>
      </div>
      <div class="facts">${e.facts.map((f) =>
        `<span class="fact ${f.met ? "met" : ""}" title="${esc(f.statement)}">${f.met ? "✓ " : ""}${esc(shortFact(f.id))}${f.met ? "" : ` ${(f.value * 100).toFixed(0)}%`}</span>`,
      ).join("")}</div>
      ${gateBlocked
        ? `<div class="gatewait">⏳ won't check until: ${esc(
            e.facts.filter((f) => e.gate.includes(f.id) && !f.met).map((f) => f.statement.split(" — ")[0]).join(" OR "),
          )}</div>`
        : ""}
      ${evidenceBlocked ? `<div class="gatewait">⏳ won't check until there is firsthand evidence (what's noted is hedged, second-hand, a red flag, or just "yes")</div>` : ""}
      ${shown.length
        ? `<div class="evidence">${shown.map(fmt).join("")}${
            e.findings.length > 3
              ? `<span class="more" data-act="expand" data-el="${e.key}">${all ? "show strongest 3 ▴" : `show all ${e.findings.length} ▾`}</span>`
              : ""}</div>`
        : ""}
    </div>`;
  }).join("");

  // stakeholders (C)
  const sh = snap.stakeholders;
  $("stakeholders").innerHTML = `<h3>Stakeholders</h3>${sh.people.map((p) => {
    const tests = Object.entries(p.tests).map(([k, val]) =>
      `<span class="tag ${val >= 0.8 ? "strong" : ""}" title="${esc(label(k))}: ${(val * 100).toFixed(0)}%">${val >= 0.8 ? "✓ " : ""}${esc(label(k))}</span>`).join("");
    return `<div class="person"><div class="row"><span class="nm">${esc(p.name)}</span>
        <span class="role">${p.role ? `${esc(label(p.role))} ${(p.roleP * 100).toFixed(0)}%` : "role not established"}</span>
        <span class="spacer"></span>${p.contact ? "" : `<button class="ibtn" data-act="unperson" data-name="${esc(p.name)}" title="Remove">✕</button>`}</div>
      <div class="tests">${tests}</div></div>`;
  }).join("")}
    ${sh.candidates.length ? `<div class="sub">Mentioned — click to add:</div><div class="chips">${sh.candidates.map((c) =>
      `<span class="chip" data-act="person" data-name="${esc(c)}">＋ ${esc(c)}</span>`).join("")}</div>` : ""}`;

  // alternatives (G)
  $("competitors").innerHTML = `<h3>Competition</h3>${snap.competitors.length
    ? snap.competitors.map((c) => `<div class="rival"><div class="row"><span class="nm">${esc(c.name)}</span>
        <span class="role">${esc(c.label)}${c.p ? ` ${(c.p * 100).toFixed(0)}%` : ""}</span></div>
        <div class="sub">“${esc(c.quote.length > 110 ? c.quote.slice(0, 110) + "…" : c.quote)}”</div>
        <div class="ask">Ask: ${esc(c.question)}</div></div>`).join("")
    : `<div class="sub">No alternative named by the prospect yet.</div>`}`;

  // wrap-up: next-step guard (H) and read-back (F)
  const ns = snap.nextStep;
  let wrap = "";
  if (ns) {
    const eb = ns.economicBuyer;
    if (ns.state === "dated_with_eb") wrap += `<div class="banner ok"><b>✓ NEXT STEP DATED${eb ? ` WITH ${esc(eb.toUpperCase())}` : " WITH THE ECONOMIC BUYER"}</b></div>`;
    else if (ns.state === "dated_contact_only") wrap += `<div class="banner info"><b>NEXT MEETING IS DATED, BUT WITHOUT THE ECONOMIC BUYER</b><br/>${esc(ns.question ?? "")}</div>`;
    else wrap += `<div class="banner warn"><b>⚑ NO DATED NEXT STEP${ns.state === "vague" ? " — ONLY VAGUE" : ""}</b><br/>${esc(ns.question ?? "")}</div>`;
  }
  if (snap.readBack.length) {
    wrap += `<div class="banner info readback"><b>READ BACK BEFORE YOU HANG UP</b><br/>“Let me make sure I have this right —”<ul>${snap.readBack.map((r) =>
      `<li>${esc(r.name)}: “${esc(r.quote)}”<span class="st tag ${r.status === "confirmed" ? "strong" : r.status === "corrected" ? "bad" : ""}">${esc(r.status)}</span></li>`).join("")}</ul></div>`;
  }
  $("wrap").innerHTML = wrap;

  // ask next (D): stable slots from the engine (a question stays until answered or outranked);
  // before the first scoring pass, gate-blocked then weakest
  let ask: string;
  if (snap.askNext.length) {
    ask = snap.askNext.map((a) => {
      const e = byKey.get(a.element);
      const why = a.completes ? "ONE QUESTION FROM ✓" : a.covered ? "go deeper" : "open gap";
      return `<div class="q"><b>${e?.letter ?? ""} · ${esc((e?.name ?? a.element).toUpperCase())}</b> <span class="why">${why} · ${esc(label(a.kind))}</span><br/>${esc(a.text)}</div>`;
    }).join("");
  } else {
    const openEls = snap.elements.filter((e) => !e.checked);
    const blocked = openEls.filter((e) => !e.gateMet && e.pCovered >= snap.checkThreshold);
    const rest = openEls.filter((e) => !blocked.includes(e)).sort((a, b) => a.pCovered - b.pCovered);
    const open = [...blocked, ...rest].slice(0, 3);
    ask = open.length === 0
      ? `<div class="q" style="border-left-color:var(--good)"><b>ALL COVERED</b><br/>Every element is checked — read back and confirm next steps.</div>`
      : open.map((e) => `<div class="q"><b>${e.letter} · ${e.name.toUpperCase()}${blocked.includes(e) ? " — ONE QUESTION FROM ✓" : ""}</b><br/>${esc(e.suggestions[0] ?? "")}</div>`).join("");
  }
  $("asknext").innerHTML = ask;

  // threshold control reflects server state
  ($("thresh") as HTMLInputElement).value = String(snap.checkThreshold);
  $("threshval").textContent = snap.checkThreshold.toFixed(2);

  // follow the conversation after everything is drawn (the wrap-up and ask-next panels resize the
  // transcript pane), unless the rep has scrolled up to read
  if (followTranscript) tr.scrollTop = tr.scrollHeight;
}

/** true unless the rep scrolled the transcript up themselves */
let followTranscript = true;
$("transcript").addEventListener("scroll", () => {
  const tr = $("transcript");
  followTranscript = tr.scrollTop + tr.clientHeight >= tr.scrollHeight - 40;
});

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const shortFact = (id: string) => id.split("_").slice(1).join(" ");

// ---------- one-click corrections (E) and stakeholder edits (C) ----------

/** what the picker is editing: an existing finding, or a transcript line to file */
let picking: { findingId?: string; lineId?: number } | null = null;

function openPicker(ev: MouseEvent, target: { findingId?: string; lineId?: number }, text: string, element?: string, kind?: string | null) {
  if (!last) return;
  picking = target;
  const els = last.snap.elements;
  const elSel = $("pickEl") as HTMLSelectElement;
  elSel.innerHTML = els.map((e) => `<option value="${e.key}">${e.letter} · ${esc(e.name)}</option>`).join("");
  elSel.value = element ?? els[0].key;
  fillKinds(kind ?? undefined);
  $("pickText").textContent = text;
  const pk = $("picker");
  pk.style.display = "block";
  pk.style.left = `${Math.max(8, Math.min(ev.clientX - 140, innerWidth - 300))}px`;
  pk.style.top = `${Math.max(8, Math.min(ev.clientY + 12, innerHeight - pk.offsetHeight - 8))}px`;
}

function fillKinds(selected?: string) {
  const e = last?.snap.elements.find((x) => x.key === ($("pickEl") as HTMLSelectElement).value);
  const kSel = $("pickKind") as HTMLSelectElement;
  kSel.innerHTML = Object.entries(e?.kinds ?? {}).map(([k, d]) => `<option value="${k}" title="${esc(d)}">${esc(label(k))}</option>`).join("");
  if (selected && e && Object.hasOwn(e.kinds, selected)) kSel.value = selected;
}

const closePicker = () => { picking = null; $("picker").style.display = "none"; };
($("pickEl") as HTMLSelectElement).onchange = () => fillKinds();
$("pickCancel").onclick = closePicker;
$("pickSave").onclick = () => {
  if (!picking) return;
  const element = ($("pickEl") as HTMLSelectElement).value;
  const kind = ($("pickKind") as HTMLSelectElement).value;
  if (picking.findingId) send({ type: "correct", correction: { action: "move", findingId: picking.findingId, element, kind } });
  else if (picking.lineId != null) send({ type: "correct", correction: { action: "file", lineId: picking.lineId, element, kind } });
  closePicker();
};

const findFinding = (id: string) => {
  for (const e of last?.snap.elements ?? []) {
    const f = e.findings.find((x) => x.id === id);
    if (f) return { e, f };
  }
  return null;
};

document.addEventListener("click", (ev) => {
  const t = (ev.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!t) {
    if (!(ev.target as HTMLElement).closest("#picker")) closePicker();
    return;
  }
  const act = t.dataset.act;
  if (act === "dismiss" && t.dataset.finding) {
    send({ type: "correct", correction: { action: "dismiss", findingId: t.dataset.finding } });
  } else if (act === "move" && t.dataset.finding) {
    const hit = findFinding(t.dataset.finding);
    if (hit) openPicker(ev, { findingId: hit.f.id }, hit.f.text, hit.e.key, hit.f.kind);
  } else if (act === "file" && t.dataset.line) {
    const line = last?.transcript.find((l) => l.id === Number(t.dataset.line));
    if (line) openPicker(ev, { lineId: line.id }, line.text);
  } else if (act === "expand" && t.dataset.el) {
    if (expanded.has(t.dataset.el)) expanded.delete(t.dataset.el);
    else expanded.add(t.dataset.el);
    if (last) render(last.snap, last.transcript);
  } else if (act === "person" && t.dataset.name) {
    send({ type: "stakeholder", action: "add", name: t.dataset.name });
  } else if (act === "unperson" && t.dataset.name) {
    send({ type: "stakeholder", action: "remove", name: t.dataset.name });
  } else if (act === "addperson") {
    const input = $("personName") as HTMLInputElement;
    if (input.value.trim()) send({ type: "stakeholder", action: "add", name: input.value.trim() });
    input.value = "";
  }
});
document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape") closePicker();
  if (ev.key === "Enter" && (ev.target as HTMLElement).id === "personName") {
    const input = ev.target as HTMLInputElement;
    if (input.value.trim()) send({ type: "stakeholder", action: "add", name: input.value.trim() });
    input.value = "";
  }
});

// ---------- controls ----------

// ---------- demo call: ElevenLabs voices, engine advances just after each line is spoken ----------

/** token of the active demo run; bumping it stops the run at its next checkpoint */
let demoToken = 0;
let demoRunning = false;
let abortCurrentLine: (() => void) | null = null;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// populate the demo picker
void fetch("/api/demo/list")
  .then((r) => r.json())
  .then((demos: { key: string; label: string }[]) => {
    ($("demoSel") as HTMLSelectElement).innerHTML = demos
      .map((d) => `<option value="${d.key}">${esc(d.label)}</option>`)
      .join("");
  })
  .catch(() => {});

function playLine(token: number, demo: string, line: { i: number; speaker: string; text: string }): Promise<boolean> {
  return new Promise((resolve) => {
    const audio = new Audio(`/api/demo/audio/${demo}/${line.i}`);
    // stream progressive interim text in step with playback, like live STT would
    const timer = setInterval(() => {
      if (token !== demoToken) return;
      if (audio.duration > 0 && !audio.paused) {
        const frac = Math.min(1, audio.currentTime / audio.duration);
        localInterim = line.text.slice(0, Math.floor(line.text.length * frac));
        send({ type: "interim", speaker: line.speaker, text: localInterim });
      }
    }, 500);
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      abortCurrentLine = null;
      localInterim = "";
      send({ type: "interim", speaker: line.speaker, text: "" });
      resolve(ok);
    };
    abortCurrentLine = () => {
      audio.pause();
      done(false);
    };
    audio.onended = () => done(true);
    audio.onerror = () => done(false);
    audio.play().catch(() => done(false));
  });
}

async function runDemo() {
  const token = ++demoToken;
  demoRunning = true;
  $("btnDemo").classList.add("active");
  $("btnDemo").textContent = "■ Stop demo";
  try {
    // each demo is its own scenario — start from a clean scorecard
    send({ type: "control", action: "reset" });
    const demo = ($("demoSel") as HTMLSelectElement).value || "full";
    const man = await fetch(`/api/demo/manifest?demo=${encodeURIComponent(demo)}`).then((r) => r.json());
    if (!man.tts) showError("ELEVENLABS_API_KEY not set — demo pacing from text length instead of speech.");
    for (const line of man.lines as { i: number; speaker: string; text: string }[]) {
      if (token !== demoToken) return;
      const spoken = man.tts ? await playLine(token, demo, line) : false;
      if (token !== demoToken) return;
      // no audio (or it failed): pace by natural reading time (~15 chars/sec)
      if (!spoken) await sleep(Math.max(1200, line.text.length * 65));
      // brief beat after the line lands, like real STT finalization
      await sleep(350);
      if (token !== demoToken) return;
      send({ type: "utterance", speaker: line.speaker, text: line.text });
    }
    if (token === demoToken) send({ type: "control", action: "sweep" });
  } catch (e) {
    showError(`Demo failed: ${e instanceof Error ? e.message : e}`);
  } finally {
    if (token === demoToken) {
      demoRunning = false;
      $("btnDemo").classList.remove("active");
      $("btnDemo").textContent = "▶ Demo call";
    }
  }
}

$("btnDemo").onclick = () => {
  if (demoRunning) {
    demoToken++; // invalidates the running loop at its next checkpoint
    demoRunning = false;
    abortCurrentLine?.();
    $("btnDemo").classList.remove("active");
    $("btnDemo").textContent = "▶ Demo call";
    return;
  }
  void runDemo();
};
$("btnSweep").onclick = () => send({ type: "control", action: "sweep" });
$("btnReset").onclick = () => send({ type: "control", action: "reset" });
$("btnExport").onclick = () => { window.open(`/api/report?session=${encodeURIComponent(sessionId)}`, "_blank"); };
($("thresh") as HTMLInputElement).oninput = (ev) => {
  const v = Number((ev.target as HTMLInputElement).value);
  $("threshval").textContent = v.toFixed(2);
  send({ type: "config", checkThreshold: v });
};

// ---------- mic source (Web Speech API — hears the rep) ----------

let rec: any = null;
let micOn = false;

$("btnMic").onclick = () => {
  if (micOn) { micOn = false; rec?.stop(); $("btnMic").classList.remove("active"); localInterim = ""; return; }
  const SR = (window as any).webkitSpeechRecognition || (window as any).SpeechRecognition;
  if (!SR) { showError("Web Speech API not available in this browser — use Chrome/Edge, or system audio."); return; }
  rec = new SR();
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = "en-US";
  rec.onresult = (e: any) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      const text = r[0].transcript.trim();
      if (!text) continue;
      if (r.isFinal) send({ type: "utterance", speaker: "rep", text });
      else interim += text + " ";
    }
    localInterim = interim.trim();
    send({ type: "interim", speaker: "rep", text: localInterim });
  };
  rec.onend = () => { if (micOn) try { rec.start(); } catch { /* restarting too fast */ } };
  rec.onerror = (e: any) => {
    if (["not-allowed", "audio-capture", "service-not-allowed"].includes(e.error)) {
      micOn = false; // fatal — stop the onend restart loop
      $("btnMic").classList.remove("active");
      showError(`Microphone unavailable: ${e.error}`);
    } else if (e.error !== "no-speech") {
      showError(`Speech recognition: ${e.error}`);
    }
  };
  rec.start();
  micOn = true;
  $("btnMic").classList.add("active");
};

// ---------- system-audio source (getDisplayMedia → PCM → Whisper) ----------

let sysCtx: AudioContext | null = null;
let sysStream: MediaStream | null = null;

$("btnSys").onclick = async () => {
  if (sysCtx) { stopSystemAudio(); return; }
  try {
    sysStream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    const audioTracks = sysStream.getAudioTracks();
    if (audioTracks.length === 0) {
      sysStream.getTracks().forEach((t) => t.stop());
      sysStream = null;
      showError("No audio shared — pick a tab/screen and enable 'Share audio'.");
      return;
    }
    sysStream.getVideoTracks().forEach((t) => t.stop());
    sysCtx = new AudioContext({ sampleRate: 16000 });
    const src = sysCtx.createMediaStreamSource(new MediaStream(audioTracks));
    const proc = sysCtx.createScriptProcessor(4096, 1, 1);
    const ratio = sysCtx.sampleRate / 16000;
    proc.onaudioprocess = (ev) => {
      const f32 = ev.inputBuffer.getChannelData(0);
      const outLen = Math.floor(f32.length / ratio);
      const int16 = new Int16Array(outLen);
      for (let i = 0; i < outLen; i++) {
        const s = Math.max(-1, Math.min(1, f32[Math.floor(i * ratio)]));
        int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      if (wsReady) ws.send(int16.buffer);
    };
    src.connect(proc);
    proc.connect(sysCtx.destination);
    audioTracks[0].onended = stopSystemAudio;
    $("btnSys").classList.add("active");
  } catch (e) {
    showError(`System audio capture failed: ${e instanceof Error ? e.message : e}`);
    stopSystemAudio();
  }
};

function stopSystemAudio() {
  sysStream?.getTracks().forEach((t) => t.stop());
  sysStream = null;
  sysCtx?.close();
  sysCtx = null;
  send({ type: "control", action: "stopAudio" });
  $("btnSys").classList.remove("active");
}
