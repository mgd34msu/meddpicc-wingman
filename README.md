# MEDDPICC Wingman

A realtime sales wingman for discovery calls. While the call is happening, it
scores the conversation against all eight MEDDPICC elements with
[TypeSafe Jev](https://typesafe.ai), a System One decision model: typed
questions go in and calibrated probabilities come out, with no free-text
generation. It checks off an element once there is evidence for it, files each
prospect statement under the element it supports, and tells the rep what to ask
next.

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

- **Per-utterance classification.** Each prospect statement goes through a Jev
  **Choice**: which MEDDPICC element does it provide evidence for, or none? The
  elements compete with each other, so a statement lands in the *right* element.
  The cost of a problem is Pain, not Metrics. SOC 2 is Decision Criteria, not
  Paper Process. A second Choice assigns an evidence kind within that element,
  such as `quantified_cost`, `compelling_event`, `commitment` or `red_flag`.
  Red flags like a noncommittal contact or "we'd figure it out" are kept as
  qualification gaps; they never count as coverage. On mixed call audio, a
  speaker Choice first drops anything the rep says.
- **Fast loop** (debounced to about 700ms, over the last ~2,200 characters):
  scores all 8 elements on graded **Score** rubrics, plus **Noul** fact checks
  for gate facts that aren't established yet.
- **Sweep loop** (every 45s): rescores the whole transcript. Jev takes up to 32K
  tokens, so evidence that came up once forty minutes ago still counts.
- **Latching.** For each element we keep the highest P(level ≥ 2) seen so far.
  An element checks when that probability clears 0.65 (adjustable live) **and**
  one of its gate facts is established. For example, Competition needs a
  competitor the prospect named, and Champion needs a concrete action. A checked
  element stays checked.

All of the methodology lives in `src/rubrics.ts`: element definitions,
classification descriptions, evidence kinds, rubrics, gate facts, and suggested
questions. That file is the product.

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
cp .env.example .env   # set JEV_API_KEY (or TYPESAFE_API_KEY)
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

With `ELEVENLABS_API_KEY` set, both sides are voiced (Eric as the rep, Sarah as
the prospect). Interim text streams in while each line plays, the way live STT
does, and the engine only gets the final line once its audio finishes. Clips are
cached in `.cache/tts/`, which is committed, so the demos play voiced on a fresh
clone with no ElevenLabs key. A key is needed only to voice new or edited lines;
`bun run tts:warm` pre-renders them. With no key and no cache, pacing comes from
the length of the text.

## Replay and evaluation

```sh
bun run replay examples/discovery-call.jsonl --speed 25 --out report.json
```

This prints when each element checks (by call clock), which facts were
established, and the final scorecard. Open elements come with the next question
to ask. It also prints every filed finding with its kind and probability, plus
the Jev spend. Use recorded calls to tune the rubrics and thresholds.

## Export

The **⬇ Export** button, or `GET /api/export?session=<id>`, returns a MEDDPICC
deal review: for each element, its status (COVERED or GAP), the verbatim
evidence with kinds, what is still unknown, and the next question. The full
snapshot and transcript come with it.

## Cost

Jev input costs $0.042 per million tokens, and output is free. A 5-minute call
runs about $0.002–0.003.

## Configuration

| Variable | Purpose |
|---|---|
| `JEV_API_KEY` / `TYPESAFE_API_KEY` | required; used through the official [`@typesafe-ai/sdk`](https://www.npmjs.com/package/@typesafe-ai/sdk) |
| `JEV_MODEL` | model pin (default `jev-1.13.0`) |
| `WHISPER_URL`, `WHISPER_MODEL` | Whisper endpoint for system-audio capture |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_REP`, `ELEVENLABS_VOICE_PROSPECT`, `ELEVENLABS_MODEL` | voices for the demo calls (optional) |
| `PORT` | default `3000` |

Engine tuning (thresholds, cadence, window sizes) lives in `src/config.ts`.

## Layout

```
src/
  rubrics.ts        MEDDPICC definitions, classification, rubrics, gates, questions
  engine.ts         fast/sweep scoring, per-utterance classification, latching, export
  jev.ts            Jev client (official SDK)
  server.ts         Bun.serve: UI, WebSocket sessions, demo/caption/export routes
  tts.ts            ElevenLabs demo voices, with a disk cache
  sources/          Whisper bridge, JSONL replay
  cli/              replay harness, TTS cache warmer
public/             UI (index.html + app.ts, bundled by Bun)
examples/           demo/eval calls (JSONL)
```
