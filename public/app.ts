// Browser client: WebSocket to the engine, Web Speech mic capture,
// system-audio capture → 16kHz PCM → server → Whisper (WHISPER_URL, local by default).

interface FactState { id: string; statement: string; value: number; met: boolean }
interface Finding { t: number; speaker: string; text: string; p: number; kind: string | null }
interface ElementSnapshot {
  key: string; letter: string; name: string;
  score: number; liveScore: number; pCovered: number; livePCovered: number;
  confidence: number; checked: boolean; gateMet: boolean; gate: string[];
  facts: FactState[]; findings: Finding[]; suggestions: string[];
}
interface Snapshot {
  elements: ElementSnapshot[]; transcriptChars: number; utteranceCount: number;
  startedAt: number | null; updatedAt: number; checkThreshold: number;
  cost: { calls: number; inputTokens: number; estUsd: number };
  lastError: string | null;
}
interface Utterance { t: number; speaker: string; text: string }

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
    if (m.type === "snapshot") render(m.snapshot as Snapshot, m.transcript as Utterance[]);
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

function render(snap: Snapshot, transcript: Utterance[]) {
  $("cost").textContent =
    `${snap.cost.calls} calls · ${(snap.cost.inputTokens / 1000).toFixed(1)}k tok · $${snap.cost.estUsd.toFixed(4)}`;

  if (snap.lastError) showError(snap.lastError);

  // transcript pane
  const tr = $("transcript");
  const atBottom = tr.scrollTop + tr.clientHeight >= tr.scrollHeight - 40;
  tr.innerHTML =
    transcript.map((u) =>
      `<div class="u"><span class="spk ${esc(u.speaker)}">${esc(u.speaker.toUpperCase())}</span>${esc(u.text)}</div>`,
    ).join("") +
    (localInterim ? `<div class="u" id="interim">${esc(localInterim)}</div>` : "");
  if (atBottom) tr.scrollTop = tr.scrollHeight;

  // element cards
  $("elements").innerHTML = snap.elements.map((e) => {
    const pct = e.pCovered * 100;
    const livePct = Math.min(99.5, e.livePCovered * 100);
    const threshPct = snap.checkThreshold * 100;
    const gateBlocked = !e.gateMet && e.pCovered >= snap.checkThreshold;
    const clock = (t: number) => {
      if (snap.startedAt == null) return "";
      const s = Math.max(0, Math.round((t - snap.startedAt) / 1000));
      return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} `;
    };
    const fmt = (x: Finding, max: number) =>
      `${x.kind === "red_flag" ? "⚠" : "•"} ${clock(x.t)}${x.kind ? `[${x.kind.replace(/_/g, " ")}] ` : ""}(${(x.p * 100).toFixed(0)}%) ${x.text.length > max ? x.text.slice(0, max) + "…" : x.text}`;
    // strongest evidence first; hover shows the full list in call order
    const shown = [...e.findings].sort((a, b) => b.p - a.p).slice(0, 3);
    const earlier = e.findings.length - shown.length;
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
      ${shown.length
        ? `<div class="evidence" title="${esc(e.findings.map((x) => fmt(x, 500)).join("\n"))}">${shown
            .map((x) => esc(fmt(x, 110)))
            .join("<br/>")}${earlier > 0 ? `<br/><span style="opacity:.65">+${earlier} weaker (hover for all, in call order)</span>` : ""}</div>`
        : ""}
    </div>`;
  }).join("");

  // "ask next": gate-blocked elements first (one question from green), then lowest-P open elements
  const openEls = snap.elements.filter((e) => !e.checked);
  const blocked = openEls.filter((e) => !e.gateMet && e.pCovered >= snap.checkThreshold);
  const rest = openEls.filter((e) => !blocked.includes(e)).sort((a, b) => a.pCovered - b.pCovered);
  const open = [...blocked, ...rest].slice(0, 3);
  $("asknext").innerHTML =
    open.length === 0
      ? `<div class="q" style="border-left-color:var(--good)"><b>ALL COVERED</b><br/>Every element is checked — recap and confirm next steps.</div>`
      : open.map((e) => `<div class="q"><b>${e.letter} · ${e.name.toUpperCase()}${blocked.includes(e) ? " — ONE QUESTION FROM ✓" : ""}</b><br/>${esc(e.suggestions[0] ?? "")}</div>`).join("");

  // threshold control reflects server state
  ($("thresh") as HTMLInputElement).value = String(snap.checkThreshold);
  $("threshval").textContent = snap.checkThreshold.toFixed(2);
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const shortFact = (id: string) => id.split("_").slice(1).join(" ");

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
$("btnExport").onclick = () => { window.open(`/api/export?session=${encodeURIComponent(sessionId)}`, "_blank"); };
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
