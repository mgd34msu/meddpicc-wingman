/**
 * MCP server: lets Claude (Claude Code / Claude Desktop) or Codex read a call from a
 * running Wingman, write the call analysis and summary that Jev can't (Jev only
 * classifies), and send it back so the PDF report includes it.
 *
 *   bun run mcp                      (stdio; the client starts it — see README)
 *   WINGMAN_URL=http://localhost:3000 by default
 */

import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";

const BASE = (process.env.WINGMAN_URL ?? "http://localhost:3000").replace(/\/+$/, "");

const q = (session?: string) => (session ? `?session=${encodeURIComponent(session)}` : "");

async function wingman(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(BASE + path, init);
  } catch {
    throw new Error(`Wingman is not reachable at ${BASE}. Start it with \`bun run dev\` (or set WINGMAN_URL).`);
  }
}

async function json(path: string, init?: RequestInit): Promise<any> {
  const res = await wingman(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error ?? `Wingman returned ${res.status}`);
  return body;
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (e: unknown) => ({ ...text(e instanceof Error ? e.message : String(e)), isError: true });

const GUIDE = `How to analyze a MEDDPICC Wingman call:
1. Call get_call (no session = the most recent call). Read the transcript first, then the per-element evidence, verdict, people, competition, next step and metrics.
2. The labels (element, kind, certainty, answer quality, question form, verdict) are Jev classifications: calibrated probabilities, not ground truth. Use them, but where the transcript says otherwise, trust the transcript and say so.
3. Ground every claim in what was said. Quote the prospect's exact words for key points. Never invent numbers, names, dates or commitments; if something wasn't said, say it is unknown.
4. Then call submit_analysis. The report is visual and BRIEF — every field is short:
   - summary: two or three sentences for a sales manager: the deal, how qualified it is and why, the verdict.
   - captions: one or two sentences under each chart, saying what it means, not restating the numbers:
     meddpicc (elements over the call: qualified / gaps / red flags), conversation (talk split, question forms, how the prospect answered),
     people (economic buyer, champion strength), competition (where alternatives stand).
   - risks: up to three, each one line tied to what was or wasn't said.
   - nextSteps: up to three concrete actions, including the exact question to ask.
5. Tell the user the report is ready: the ⬇ Report (PDF) button, or save_report.`;

const server = new McpServer({ name: "meddpicc-wingman", version: "0.1.0" }, { instructions: GUIDE });

server.registerTool(
  "list_calls",
  {
    title: "List calls",
    description: "Calls held by the running MEDDPICC Wingman, most recent activity first, with verdict and whether an analysis was submitted.",
    inputSchema: z.object({}),
  },
  async () => {
    try {
      return text(JSON.stringify(await json("/api/sessions"), null, 2));
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "get_call",
  {
    title: "Get call",
    description:
      "The full call to analyze: annotated transcript, MEDDPICC evidence per element (verbatim quotes with Jev's labels), facts established, verdict and its drivers, people and Champion tests, competition, next step, read-back, and talk/question metrics. " +
      "Omit session for the most recent call. Then write the analysis and send it with submit_analysis.",
    inputSchema: z.object({ session: z.string().optional().describe("session id from list_calls; omit for the most recent call") }),
  },
  async ({ session }) => {
    try {
      const call = await json(`/api/call${q(session)}`);
      return text(`${GUIDE}\n\n--- CALL DATA ---\n${JSON.stringify(call)}`);
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "submit_analysis",
  {
    title: "Submit call analysis",
    description:
      "Send the call analysis back to Wingman. It appears in the PDF report: the summary at the top and a short read under each chart. Keep everything brief. Submitting again replaces the previous analysis. " +
      "Every claim must be grounded in the call data from get_call.",
    inputSchema: z.object({
      session: z.string().optional().describe("same session as get_call; omit for the most recent call"),
      author: z.string().max(40).describe('who wrote it, e.g. "Claude" or "Codex"'),
      summary: z.string().max(600).describe("two or three sentences"),
      captions: z
        .object({
          meddpicc: z.string().max(280).optional().describe("under the MEDDPICC-over-the-call chart"),
          conversation: z.string().max(280).optional().describe("under the talk split / questions / answers charts"),
          people: z.string().max(280).optional().describe("under the stakeholder chart"),
          competition: z.string().max(280).optional().describe("under the competition chart"),
        })
        .optional(),
      risks: z.array(z.string().max(200)).max(3).optional().describe("up to three, one line each"),
      nextSteps: z.array(z.string().max(200)).max(3).optional().describe("up to three, one line each"),
    }),
  },
  async ({ session, ...analysis }) => {
    try {
      const res = await json(`/api/analysis${q(session)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(analysis),
      });
      return text(`Analysis saved for session ${res.session}. Download the report with the ⬇ Report (PDF) button, or call save_report.`);
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "save_report",
  {
    title: "Save PDF report",
    description: "Save the call's PDF report (including any submitted analysis) to a file and return its path.",
    inputSchema: z.object({
      session: z.string().optional().describe("omit for the most recent call"),
      path: z.string().optional().describe("file or directory to save to; default ~/Downloads (or the home directory)"),
    }),
  },
  async ({ session, path }) => {
    try {
      const res = await wingman(`/api/report${q(session)}`);
      if (!res.ok) throw new Error(`Wingman returned ${res.status}: ${await res.text()}`);
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "meddpicc-call-report.pdf";
      const downloads = join(homedir(), "Downloads");
      let out = path ? (isAbsolute(path) ? path : resolve(path)) : join(existsSync(downloads) ? downloads : homedir(), name);
      if (!out.toLowerCase().endsWith(".pdf")) out = join(out, name);
      await Bun.write(out, await res.arrayBuffer());
      return text(`Report saved to ${out}`);
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerPrompt(
  "analyze_call",
  {
    title: "Analyze the call",
    description: "Read the most recent Wingman call, write a brief summary and a short read for each report chart, and submit it for the PDF report.",
  },
  () => ({
    messages: [{ role: "user" as const, content: { type: "text" as const, text: `Analyze the most recent MEDDPICC Wingman call.\n\n${GUIDE}` } }],
  }),
);

await server.connect(new StdioServerTransport());
