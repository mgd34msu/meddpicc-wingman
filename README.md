# MEDDPICC Wingman

A realtime sales wingman for discovery calls. While the call is happening, it
scores the conversation against all eight MEDDPICC elements with
[TypeSafe Jev](https://typesafe.ai), a System One decision model: typed
questions go in and calibrated probabilities come out, with no free-text
generation. It checks off an element once there is evidence for it, files each
prospect statement under the element it supports, and tells the rep what to ask
next.

[![The full discovery demo call at the end: 7 of 8 elements checked, verdict Advance](docs/media/wingman-end-of-call.png)](docs/media/discovery-call-demo.mp4)

▶ **[Watch the full discovery demo call](docs/media/discovery-call-demo.mp4)**
(2:57, with audio). The 7/8 demo call plays through the live engine: the
transcript on the left with the next questions to ask, and the scorecard,
evidence and stage-gate verdict on the right.

| | Element | Counts as evidence |
|---|---|---|
| **M** | Metrics | a quantified target outcome or KPI the buyer will judge success by (not every number on the call) |
| **E** | Economic Buyer | the person with budget authority is named, their authority is confirmed, and there is access to them |
| **D** | Decision Criteria | must-haves, formal requirements, and how options will be evaluated (including compliance such as SOC 2) |
| **D** | Decision Process | who approves, the steps, the timeline, and a compelling event |
| **P** | Paper Process | procurement, legal, security review, and how long contracting takes |
| **I** | Identify Pain | the problem, its quantified cost, its impact, workarounds, the trigger, and the cost of doing nothing |
| **C** | Champion | an insider with a stake and influence who has *taken concrete action* for the deal |
| **C** | Competition | named vendors, an internal build, or the status quo, and only when the prospect names or confirms them |

## How it works

Three layers feed one latching scorecard:

- **Per-utterance classification.** Each prospect statement goes through Jev
  **Choices**:
  - **Element:** which MEDDPICC element the statement is evidence for, or none.
    The elements compete, so a statement lands in the *right* one. The cost of a
    problem is Pain, not Metrics. SOC 2 is Decision Criteria, not Paper Process.
  - **Kind:** the evidence kind within that element, such as `quantified_cost`,
    `compelling_event`, `commitment` or `red_flag`.
  - **Certainty:** whether the main claim is a firsthand fact, secondhand,
    hedged, or hypothetical.
  - **Q→A:** when the rep spoke just before, which element the rep's question
    was about, its form (open, closed, leading, stacked), and whether the
    prospect answered it, only agreed ("yeah"), answered part of it, deflected
    it, or changed the subject. A deflection becomes a red flag on the element
    that was asked about.
  - **Speaker:** on mixed call audio, anything the rep says is dropped.
- **Fast loop** (debounced to about 700ms, over the last ~2,200 characters):
  scores all 8 elements on graded **Score** rubrics, plus **Noul** checks for
  gate facts that aren't established yet. It also picks the next question and
  tracks the call phase.
- **Sweep loop** (every 45s): rescores the whole transcript, so evidence from
  forty minutes ago still counts.
- **Checking.** For each element we keep the highest P(level ≥ 2) seen so far.
  An element checks only when all three hold:
  - that probability clears 0.65 (adjustable live);
  - one of its gate facts is established, e.g. a competitor the prospect named
    for Competition, or a concrete action for Champion;
  - there is at least one piece of **firsthand evidence**: not a red flag, not
    hedged, secondhand or hypothetical, not a bare "yes" to the rep's question.
    Evidence the prospect confirms during the read-back counts as firsthand.

## Live coaching

- **Ask next.** Each element has a ladder of curated questions in the order
  MEDDPICC digs (Pain: problem → impact → cost → cost of doing nothing;
  Economic Buyer: named → authority → access). Up to three questions are
  shown, and the panel is built to be readable during a call:
  - the panel reads top-down by importance; a new, clearly more important
    question goes in at its rank and the least important drops off the
    bottom (never within its first 10 seconds);
  - a question leaves as soon as the rep asks it (in any wording — a Jev
    Choice on each rep line), what it asks about is answered (by the
    prospect directly, by deeper evidence that implies it, or by its fact
    being established), or it's no longer needed; an asked question isn't
    suggested again on that call;
  - "one question from ✓" marks only a question that would complete its
    element: the one for its missing gate fact, or, when only firsthand
    evidence is missing, any of its questions;
  - importance: a question that completes an element (one question from ✓)
    beats an open gap, which beats going deeper on a covered element; a
    covered element's deeper questions lose importance with each piece of
    firsthand evidence it already has, and drop out once it has plenty;
    earlier ladder steps beat later ones;
  - Jev's sense of what fits the current moment, smoothed over several passes,
    adjusts that ranking only slightly, so a passing remark can't push out a
    more important question.
- **Corrections.** On any finding: ✎ moves it to another element or kind, and ✕
  dismisses it. On any prospect line in the transcript: ＋ files it by hand.
  Every correction is appended to `data/labels.jsonl` as a labeled example,
  with what the classifier had predicted. That file holds real call text, so
  `data/` is ignored by git.
- **Stakeholders.** Names the prospect mentions are offered as one-click
  suggestions; you can also type a person or role. For each person, Jev
  classifies their role (economic buyer, champion, coach, technical evaluator,
  end user, blocker) and runs the Champion tests: power, influence, personal
  win, action. The contact on the call is always tracked.
- **Competition.** When the prospect names a vendor, a Choice decides its role
  in this deal: alternative, incumbent, integration or build platform, or
  unrelated. Alternatives and incumbents get a live row. Building in-house and
  staying with the status quo are detected on their own. Each row has a status
  (incumbent, evaluating, preferred, eliminated, price check, unclear) and the
  follow-up question for that status.
- **Next-step guard.** Jev detects when the call is wrapping up, then checks
  what next step was agreed: a dated meeting with the economic buyer, a dated
  meeting with only the current contact, something vague, or nothing. Until a
  meeting is dated, a banner shows the question to ask.
- **Read-back.** At wrap-up, a read-back script lists each covered element in
  the prospect's own words. As the prospect responds, each point is marked
  confirmed (upgraded to firsthand) or corrected (the old finding is replaced by
  the correction).
- **Stage-gate verdict.** A Jev Choice over the whole evidence ledger: advance,
  needs discovery, at risk, or disqualify. It shows the probability and the
  three findings that drive it most.

Everything here is Jev Choices, Scores and Nouls over fixed options and
curated questions. Nothing is generated. All of the methodology lives in
`src/rubrics.ts`: element definitions, classification descriptions, evidence
kinds, rubrics, gate facts, question ladders, and every option set above. That
file is the product.

## Transcript sources

These are pluggable; use any combination.

| Source | How | Hears |
|---|---|---|
| Mic | Web Speech API (Chrome/Edge) | the rep |
| System audio | `getDisplayMedia` → 16kHz PCM → Whisper at `WHISPER_URL` (by default a local whisper.cpp server, so no third party is involved) | both sides of any call app |
| Captions / notetaker | `POST /api/captions?session=<id>` with `{"speaker":"prospect","text":"..."}` | whatever your bot sends |
| Replay | `bun run replay <file.jsonl>` | recorded calls (this is the eval harness) |

## Run it

Requires [Bun](https://bun.sh).

```sh
bun install
cp .env.example .env   # set TYPESAFE_API_KEY
bun run dev            # http://localhost:3000
```

The app needs a Jev key and won't start without one. Jev receives only the
transcript and the fixed rubrics in `src/rubrics.ts`.

Each browser tab gets its own session and engine. The server keeps no user auth,
so for a team deployment put it behind your identity provider (an OIDC or SAML
reverse proxy). The Jev key stays on the server.

## Demo calls

The **▶ Demo** button plays a scripted call through the live engine. There are
four:

| Demo | File | What it tests |
|---|---|---|
| Full discovery | `examples/discovery-call.jsonl` | 7 of 8 covered; Paper Process is deliberately left open |
| Partial discovery | `examples/partial-call.jsonl` | real gaps and red flags to ask about |
| Adversarial: vague + decoys | `examples/adversarial-call.jsonl` | evasive answers and decoy keywords; nothing should check |
| Adversarial: hollow | `examples/hollow-call.jsonl` | an enthusiastic prospect who commits to nothing; nothing should check |

![One minute into the full discovery demo: Pain and Metrics checked, verdict Needs discovery, Champion one question from a check](docs/media/wingman-mid-call.png)

With `ELEVENLABS_API_KEY` set, both sides are voiced (Eric as the rep, Sarah as
the prospect). Interim text streams in while each line plays, the way live STT
does, and the engine only gets the final line once its audio finishes. Clips are
cached in `.cache/tts/`, and `bun run tts:warm` pre-renders them. Without the
key, pacing comes from the length of the text.

## Replay and evaluation

```sh
bun run replay examples/discovery-call.jsonl --speed 25 --out report.json
```

This prints when each element checks (by call clock), which facts were
established, and the final scorecard. Open elements come with the next question
to ask. It also prints:
- every finding, with its kind, certainty and answer quality
- the rep's questions, with deflected and only-agreed answers
- stakeholders, competition, wrap-up (next step and read-back), the verdict,
  the next questions, and the Jev spend

Add `--add-people` to confirm every suggested stakeholder, the way a rep
clicking them would. Use recorded calls to tune the rubrics and thresholds.

## Call report

The **⬇ Report (PDF)** button, or `GET /api/report?session=<id>`, downloads a
brief, visual call report:
- the stage-gate verdict and a two-to-three-sentence **summary**
- **MEDDPICC over the call**: each element's status, with every piece of
  evidence plotted on the call timeline (qualifying, weak, red flag / dodged)
- **Conversation**: talk split, rep question forms, how the prospect answered
- **People**: roles and the four Champion tests; **Competition**: where each
  alternative stands
- a short read under each chart, then up to three **risks** and **next steps**
- the annotated transcript as an appendix

Example: [`examples/discovery-call-report.pdf`](examples/discovery-call-report.pdf),
the full discovery demo call analyzed by Claude through the MCP server.

<a href="examples/discovery-call-report.pdf"><img src="docs/media/report-page-1.png" width="600" alt="Page 1 of the example call report: summary, MEDDPICC over the call, conversation"></a>

The summary, the reads and the risks/next steps come from Claude or Codex
through the MCP server (below). Without that, the report fills them from the
counts.

`GET /api/export?session=<id>` still returns the same data as JSON.

## Call analysis with Claude or Codex (MCP)

`src/mcp.ts` is an MCP server (stdio) that connects Claude Code or Codex to a
running Wingman. The client reads the call, writes the analysis, and sends it
back, and the PDF report includes it.

| Tool | What it does |
|---|---|
| `list_calls` | calls in memory, newest first, with verdict and whether an analysis exists |
| `get_call` | the annotated transcript, evidence per element, facts, verdict, people, competition, next step, read-back, metrics |
| `submit_analysis` | stores the brief summary, a short read per chart, and up to three risks and next steps |
| `save_report` | saves the PDF (default `~/Downloads`) |

There is also an `analyze_call` prompt. With no session given, every tool uses the most recent call.

**Claude Code:** `.mcp.json` in this repo registers the server. Open Claude Code
in the project, approve `meddpicc-wingman`, and ask it to "analyze the last
Wingman call" (or run `/mcp__meddpicc-wingman__analyze_call`).

**Codex:**

```sh
codex mcp add meddpicc-wingman --env WINGMAN_URL=http://localhost:3000 -- bun /path/to/meddpicc-wingman/src/mcp.ts
```

Codex asks before each MCP tool call. To skip that, add
`default_tools_approval_mode = "approve"` under `[mcp_servers.meddpicc-wingman]`
in `~/.codex/config.toml`.

Wingman must be running (`bun run dev`); `WINGMAN_URL` points the MCP server at
it. Calls live in Wingman's memory, so analyze before restarting it.

## Cost

Jev input costs $0.042 per million tokens, and output is free. A 5-minute call
runs about $0.005–0.008.

## Configuration

| Variable | Purpose |
|---|---|
| `TYPESAFE_API_KEY` | required; used through the official [`@typesafe-ai/sdk`](https://www.npmjs.com/package/@typesafe-ai/sdk) |
| `JEV_MODEL` | model pin (default `jev-1.13.0`) |
| `WHISPER_URL`, `WHISPER_MODEL` | Whisper endpoint for system-audio capture |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_REP`, `ELEVENLABS_VOICE_PROSPECT`, `ELEVENLABS_MODEL` | voices for the demo calls (optional) |
| `PORT` | default `3000` |

Engine tuning (thresholds, cadence, window sizes) lives in `src/config.ts`.

## Layout

```
src/
  rubrics.ts        MEDDPICC definitions, classification, rubrics, gates, question ladders, option sets
  engine.ts         scoring loops, classification, corrections, stakeholders, competition,
                    next step, read-back, verdict, export
  report.ts         the PDF call report (pdfkit), and the call data the MCP server serves
  mcp.ts            MCP server for Claude / Codex: read a call, submit its analysis, save the PDF
  names.ts          candidate names from a line (Jev decides what each one is)
  jev.ts            Jev client (official SDK)
  server.ts         Bun.serve: UI, WebSocket sessions, demo/caption/export/report routes
  tts.ts            ElevenLabs demo voices, with a disk cache
  sources/          Whisper bridge, JSONL replay
  cli/              replay harness, TTS cache warmer
public/             UI (index.html + app.ts, bundled by Bun)
examples/           demo/eval calls (JSONL), example call report (PDF)
docs/media/         README screenshots and the demo call video
```
