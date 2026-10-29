import index from "../public/index.html";
import { CONFIG } from "./config";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { WingmanEngine, type Correction, type LabelRecord } from "./engine";
import { createDecider } from "./jev";
import { buildReportPdf, callData } from "./report";
import { WhisperBridge } from "./sources/whisper";
import { prewarm, synthesize, ttsAvailable } from "./tts";
import type { CallAnalysis, Speaker, Utterance } from "./types";
import type { ServerWebSocket } from "bun";

// ---------- sessions: one engine per client session ----------

interface WSData {
  sessionId: string;
  whisper?: WhisperBridge;
}

interface Session {
  engine: WingmanEngine;
  sockets: Set<ServerWebSocket<WSData>>;
  emitScheduled: boolean;
  lastSeen: number;
}

// fail fast at boot if the Jev key is missing/invalid-shaped — a server that
// boots but kills every WebSocket on open is far worse than one that won't start
try {
  createDecider();
} catch (e) {
  console.error(`FATAL: ${e instanceof Error ? e.message : e}`);
  console.error("Set TYPESAFE_API_KEY in .env or the environment, then restart.");
  process.exit(1);
}

// `bun --hot` re-runs this module on every server-side edit but keeps the process,
// and its already-open WebSockets, alive. Those sockets belong to the previous
// module's sessions, so new handlers would silently drop their messages. Retire
// the previous generation: stop its engines and timers, and close its sockets
// with 1012 (service restart) so clients reconnect to fresh engines on new code.
const hot = globalThis as typeof globalThis & {
  __wingman?: { sessions: Map<string, Session>; reaper: ReturnType<typeof setInterval> };
};
if (hot.__wingman) {
  clearInterval(hot.__wingman.reaper);
  for (const s of hot.__wingman.sessions.values()) {
    s.engine.stop();
    for (const ws of s.sockets) ws.close(1012, "server reloaded");
  }
}

const sessions = new Map<string, Session>();
let newestSessionId: string | null = null;

function getSession(id: string): Session {
  let s = sessions.get(id);
  if (!s) {
    const engine = new WingmanEngine(createDecider());
    engine.start();
    const created: Session = { engine, sockets: new Set(), emitScheduled: false, lastSeen: Date.now() };
    // throttle UI pushes to ~5/s per session
    engine.onUpdate(() => {
      if (created.emitScheduled) return;
      created.emitScheduled = true;
      setTimeout(() => {
        created.emitScheduled = false;
        broadcast(created);
      }, 200);
    });
    sessions.set(id, created);
    s = created;
  }
  s.lastSeen = Date.now();
  newestSessionId = id;
  return s;
}

function broadcast(s: Session) {
  const payload = JSON.stringify({
    type: "snapshot",
    snapshot: s.engine.snapshot(),
    transcript: s.engine.transcriptTail(60),
  });
  for (const ws of s.sockets) ws.send(payload);
}

/** session from ?session=, else the most recently active one (single-user convenience) */
function resolveSession(url: URL): Session | null {
  const id = url.searchParams.get("session") ?? newestSessionId;
  return id ? getSession(id) : null;
}

/** an existing session only (the MCP routes must never create an empty one): ?session=, else the newest */
function findSession(url: URL): { id: string; s: Session } | null {
  const id = url.searchParams.get("session") ?? newestSessionId;
  const s = id ? sessions.get(id) : undefined;
  return id && s ? { id, s } : null;
}

const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null);
const strList = (v: unknown) =>
  v === undefined ? [] : Array.isArray(v) && v.length <= 12 && v.every((x) => str(x, 600)) ? (v as string[]).map((x) => x.trim()) : null;

/** a written analysis from an MCP client, validated */
function parseAnalysis(b: any): CallAnalysis | string {
  if (!b || typeof b !== "object") return "body must be a JSON object";
  const author = str(b.author, 40);
  const summary = str(b.summary, 5000);
  if (!author) return "author is required (at most 40 characters)";
  if (!summary) return "summary is required (at most 5000 characters)";
  const sections = b.sections ?? [];
  if (!Array.isArray(sections) || sections.length > 12 || !sections.every((x: any) => str(x?.title, 120) && str(x?.body, 6000))) {
    return "sections must be at most 12 items of { title (≤120 chars), body (≤6000 chars) }";
  }
  const risks = strList(b.risks);
  const nextSteps = strList(b.nextSteps);
  const coaching = strList(b.coaching);
  if (!risks || !nextSteps || !coaching) return "risks, nextSteps and coaching must be lists of at most 12 strings (≤600 chars each)";
  return {
    author,
    summary,
    sections: sections.map((x: any) => ({ title: x.title.trim(), body: x.body.trim() })),
    risks,
    nextSteps,
    coaching,
    receivedAt: Date.now(),
  };
}

// reap sessions with no open sockets after 30 minutes idle
const reaper = setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (s.sockets.size === 0 && now - s.lastSeen > 30 * 60_000) {
      s.engine.stop();
      sessions.delete(id);
      if (newestSessionId === id) newestSessionId = sessions.keys().next().value ?? null;
    }
  }
}, 10 * 60_000);
hot.__wingman = { sessions, reaper };

// ---------- demo registry ----------

const DEMOS: Record<string, { file: string; label: string }> = {
  full: { file: "examples/discovery-call.jsonl", label: "Full discovery (7/8 covered)" },
  partial: { file: "examples/partial-call.jsonl", label: "Partial discovery (gaps to ask about)" },
  adversarial: { file: "examples/adversarial-call.jsonl", label: "Adversarial: vague + decoys" },
  hollow: { file: "examples/hollow-call.jsonl", label: "Adversarial: enthusiastic but hollow" },
};
const demoCache = new Map<string, Utterance[]>();
async function loadDemoLines(name: string): Promise<Utterance[] | null> {
  if (!Object.hasOwn(DEMOS, name)) return null;
  const demo = DEMOS[name];
  let lines = demoCache.get(name);
  if (!lines) {
    const text = await Bun.file(demo.file).text();
    lines = text.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    demoCache.set(name, lines);
  }
  return lines;
}

// ---------- server ----------

const server = Bun.serve<WSData>({
  port: CONFIG.port,
  routes: {
    "/": index,

    /** external caption/notetaker feed (Zoom/Meet/Teams bots, Gong, etc.) */
    "/api/captions": {
      POST: async (req: Request) => {
        const s = resolveSession(new URL(req.url));
        if (!s) return Response.json({ ok: false, error: "no active session" }, { status: 409 });
        const body = (await req.json()) as { speaker?: Speaker; text?: string };
        if (typeof body.text !== "string" || !body.text.trim()) {
          return Response.json({ ok: false, error: "text required" }, { status: 400 });
        }
        s.engine.addUtterance({ t: Date.now(), speaker: body.speaker ?? "prospect", text: body.text });
        return Response.json({ ok: true });
      },
    },

    "/api/export": (req: Request) => {
      const s = resolveSession(new URL(req.url));
      if (!s) return Response.json({ error: "no active session" }, { status: 404 });
      return Response.json(s.engine.exportReport());
    },

    /** calls in memory, newest activity first (for the MCP server) */
    "/api/sessions": () =>
      Response.json(
        [...sessions.entries()]
          .map(([id, s]) => {
            const snap = s.engine.snapshot();
            return {
              session: id,
              newest: id === newestSessionId,
              lines: snap.utteranceCount,
              startedAt: snap.startedAt,
              lastActivity: s.lastSeen,
              openInBrowser: s.sockets.size > 0,
              verdict: snap.verdict?.verdict ?? null,
              qualified: snap.elements.filter((e) => e.checked).map((e) => e.name),
              hasAnalysis: !!s.engine.getAnalysis(),
            };
          })
          .sort((a, b) => b.lastActivity - a.lastActivity),
      ),

    /** one call, compact, for an LLM to analyze */
    "/api/call": (req: Request) => {
      const found = findSession(new URL(req.url));
      if (!found) return Response.json({ error: "no such session" }, { status: 404 });
      return Response.json({ session: found.id, ...callData(found.s.engine.exportReport()) });
    },

    /** the written analysis an MCP client sends back; it goes into the PDF report */
    "/api/analysis": {
      POST: async (req: Request) => {
        const found = findSession(new URL(req.url));
        if (!found) return Response.json({ ok: false, error: "no such session" }, { status: 404 });
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return Response.json({ ok: false, error: "body must be JSON" }, { status: 400 });
        }
        const a = parseAnalysis(body);
        if (typeof a === "string") return Response.json({ ok: false, error: a }, { status: 400 });
        found.s.engine.setAnalysis(a);
        return Response.json({ ok: true, session: found.id });
      },
    },

    /** the end-of-call report as a PDF */
    "/api/report": async (req: Request) => {
      const s = resolveSession(new URL(req.url));
      if (!s) return new Response("no active session", { status: 404 });
      const pdf = await buildReportPdf(s.engine.exportReport());
      const d = new Date();
      const two = (n: number) => String(n).padStart(2, "0");
      const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
      return new Response(pdf, {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="meddpicc-call-report-${stamp}.pdf"`,
        },
      });
    },

    /** list of available demo calls */
    "/api/demo/list": () =>
      Response.json(Object.entries(DEMOS).map(([key, d]) => ({ key, label: d.label }))),

    /** demo-call script; kicks off TTS pre-generation so playback starts promptly */
    "/api/demo/manifest": async (req: Request) => {
      const name = new URL(req.url).searchParams.get("demo") ?? "full";
      const lines = await loadDemoLines(name);
      if (!lines) return new Response("unknown demo", { status: 404 });
      if (ttsAvailable()) prewarm(lines);
      return Response.json({
        tts: ttsAvailable(),
        demo: name,
        lines: lines.map((u, i) => ({ i, speaker: u.speaker, text: u.text })),
      });
    },

    /** one spoken line of a demo call */
    "/api/demo/audio/:demo/:i": async (req: Bun.BunRequest<"/api/demo/audio/:demo/:i">) => {
      const lines = await loadDemoLines(req.params.demo);
      if (!lines) return new Response("unknown demo", { status: 404 });
      const u = lines[Number(req.params.i)];
      if (!u) return new Response("no such line", { status: 404 });
      if (!ttsAvailable()) return new Response("ELEVENLABS_API_KEY not set", { status: 503 });
      try {
        const audio = await synthesize(u.text, u.speaker);
        // audio is a full-length view over its own buffer (see synthesize)
        return new Response(audio.buffer as ArrayBuffer, {
          headers: { "Content-Type": "audio/mpeg", "Cache-Control": "max-age=86400" },
        });
      } catch (e) {
        return new Response(e instanceof Error ? e.message : String(e), { status: 502 });
      }
    },
  },

  fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      const sessionId = url.searchParams.get("session") || crypto.randomUUID();
      if (srv.upgrade(req, { data: { sessionId } as WSData })) return undefined;
      return new Response("upgrade failed", { status: 400 });
    }
    return new Response("not found", { status: 404 });
  },

  websocket: {
    open(ws) {
      try {
        const s = getSession(ws.data.sessionId);
        s.sockets.add(ws);
        ws.send(
          JSON.stringify({
            type: "snapshot",
            session: ws.data.sessionId,
            snapshot: s.engine.snapshot(),
            transcript: s.engine.transcriptTail(60),
          }),
        );
      } catch (e) {
        console.error(`[ws open] ${e instanceof Error ? e.message : e}`);
        try {
          ws.send(JSON.stringify({ type: "error", message: `server error: ${e instanceof Error ? e.message : e}` }));
        } catch {
          /* socket already gone */
        }
        ws.close(1011);
      }
    },
    close(ws) {
      const s = sessions.get(ws.data.sessionId);
      if (s) {
        s.sockets.delete(ws);
        s.lastSeen = Date.now();
      }
      ws.data.whisper?.close();
    },
    message(ws, msg) {
      try {
        handleMessage(ws, msg);
      } catch (e) {
        console.error(`[ws message] ${e instanceof Error ? e.message : e}`);
        try {
          ws.send(JSON.stringify({ type: "error", message: `server error: ${e instanceof Error ? e.message : e}` }));
        } catch {
          /* socket already gone */
        }
      }
    },
  },
});

/** corrections from real calls, appended as JSONL labeled examples */
async function saveLabel(label: LabelRecord) {
  try {
    await mkdir(dirname(CONFIG.labelsPath), { recursive: true });
    await appendFile(CONFIG.labelsPath, JSON.stringify(label) + "\n");
  } catch (e) {
    console.error(`[labels] could not save correction: ${e instanceof Error ? e.message : e}`);
  }
}

function handleMessage(ws: ServerWebSocket<WSData>, msg: string | Buffer) {
  const s = sessions.get(ws.data.sessionId);
  if (!s) return;
  const engine = s.engine;

      // binary frames are PCM audio for the Whisper bridge
      if (typeof msg !== "string") {
        if (ws.data.whisper?.dead) ws.data.whisper = undefined;
        if (!ws.data.whisper) {
          ws.data.whisper = new WhisperBridge(engine, (err) =>
            ws.send(JSON.stringify({ type: "error", message: err })),
          );
        }
        ws.data.whisper.sendAudio(msg);
        return;
      }
      let m: any;
      try {
        m = JSON.parse(msg);
      } catch {
        return;
      }
      switch (m.type) {
        case "utterance":
          engine.addUtterance({ t: Date.now(), speaker: (m.speaker as Speaker) ?? "rep", text: String(m.text ?? "") });
          break;
        case "interim":
          engine.setInterim((m.speaker as Speaker) ?? "rep", String(m.text ?? ""));
          break;
        case "correct": {
          // one-click correction: apply it, then keep it as a labeled example
          const c = m.correction as Correction;
          const label = c && typeof c === "object" ? engine.correct(c) : null;
          if (label) void saveLabel(label);
          break;
        }
        case "stakeholder":
          if (m.action === "add" && typeof m.name === "string") engine.addStakeholder(m.name);
          else if (m.action === "remove" && typeof m.name === "string") engine.removeStakeholder(m.name);
          break;
        case "control":
          if (m.action === "reset") engine.reset();
          else if (m.action === "sweep") engine.sweep(true).catch(() => {});
          else if (m.action === "stopAudio") {
            ws.data.whisper?.close();
            ws.data.whisper = undefined;
          }
          break;
        case "config":
          if (typeof m.checkThreshold === "number" && m.checkThreshold >= 0.3 && m.checkThreshold <= 0.95) {
            engine.checkThreshold = m.checkThreshold;
            engine.emit();
          }
          break;
      }
}

console.log(`MEDDPICC Wingman listening on http://localhost:${server.port}`);
console.log("  Jev: live via official @typesafe-ai/sdk");
console.log(`  system-audio STT: Whisper at ${process.env.WHISPER_URL ?? "http://127.0.0.1:8080/inference (default; run a local whisper.cpp server)"}`);
console.log(`  demo voices: ${ttsAvailable() ? "ElevenLabs ready" : "text-paced fallback (set ELEVENLABS_API_KEY)"}`);
