import type { WingmanEngine } from "../engine";

/**
 * Whisper bridge for system-audio capture: buffers 16kHz mono Int16 PCM from
 * the browser, segments it on silence, and POSTs each segment as WAV to a
 * Whisper-compatible HTTP endpoint — by default a LOCAL whisper.cpp server
 * (WHISPER_URL). No third-party service is involved unless you point
 * WHISPER_URL at one. Mixed audio carries both call sides, so utterances are
 * tagged "call" (the scoring preamble handles attribution).
 */

const WHISPER_URL = process.env.WHISPER_URL ?? "http://127.0.0.1:8080/inference";
const WHISPER_MODEL = process.env.WHISPER_MODEL; // only for OpenAI-compatible servers

const SAMPLE_RATE = 16_000;
/** ms of trailing silence that ends a segment */
const SILENCE_END_MS = 700;
/** minimum voiced audio for a segment to be worth transcribing */
const MIN_SPEECH_MS = 250;
/** hard cap per segment */
const MAX_SEGMENT_MS = 8_000;
/** RMS (int16 scale) above which a chunk counts as speech */
const SPEECH_RMS = 300;

export class WhisperBridge {
  /** set after repeated failures — the holder should replace this bridge */
  dead = false;
  private buf: Int16Array[] = [];
  private speechMs = 0;
  private silenceMs = 0;
  private segmentMs = 0;
  private queue: Int16Array[][] = [];
  private busy = false;
  private failures = 0;

  constructor(
    private engine: WingmanEngine,
    private onError: (msg: string) => void,
  ) {}

  sendAudio(chunk: ArrayBuffer | Uint8Array) {
    if (this.dead) return;
    const bytes =
      chunk instanceof Uint8Array
        ? chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength)
        : chunk;
    if (bytes.byteLength < 2) return;
    const pcm = new Int16Array(bytes.slice(0, bytes.byteLength - (bytes.byteLength % 2)));
    const ms = (pcm.length / SAMPLE_RATE) * 1000;

    let sumSq = 0;
    for (let i = 0; i < pcm.length; i++) sumSq += pcm[i] * pcm[i];
    const rms = Math.sqrt(sumSq / Math.max(1, pcm.length));

    this.buf.push(pcm);
    this.segmentMs += ms;
    if (rms >= SPEECH_RMS) {
      this.speechMs += ms;
      this.silenceMs = 0;
    } else {
      this.silenceMs += ms;
    }

    if ((this.speechMs >= MIN_SPEECH_MS && this.silenceMs >= SILENCE_END_MS) || this.segmentMs >= MAX_SEGMENT_MS) {
      this.flush();
    }
  }

  /** closes out the current segment; called automatically and on close() */
  flush() {
    const hadSpeech = this.speechMs >= MIN_SPEECH_MS;
    const segment = this.buf;
    this.buf = [];
    this.speechMs = 0;
    this.silenceMs = 0;
    this.segmentMs = 0;
    if (!hadSpeech || segment.length === 0) return;
    if (this.queue.length >= 4) this.queue.shift(); // transcriber can't keep up — drop oldest
    this.queue.push(segment);
    void this.drain();
  }

  private async drain() {
    if (this.busy) return;
    const segment = this.queue.shift();
    if (!segment) return;
    this.busy = true;
    try {
      await this.transcribe(segment);
      this.failures = 0;
    } catch (e) {
      this.failures++;
      this.onError(
        `Whisper (${WHISPER_URL}): ${e instanceof Error ? e.message : e}` +
          (this.failures >= 3 ? " — giving up; toggle system audio to retry" : ""),
      );
      if (this.failures >= 3) this.dead = true;
    } finally {
      this.busy = false;
      if (!this.dead) void this.drain();
    }
  }

  private async transcribe(segment: Int16Array[]) {
    const wav = encodeWav(segment);
    const form = new FormData();
    form.append("file", new Blob([wav.buffer as ArrayBuffer], { type: "audio/wav" }), "segment.wav");
    form.append("response_format", "json");
    form.append("temperature", "0");
    if (WHISPER_MODEL) form.append("model", WHISPER_MODEL);
    const res = await fetch(WHISPER_URL, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 160);
      throw new Error(`${res.status} ${detail}`);
    }
    const json = (await res.json()) as { text?: string };
    const text = (json.text ?? "").trim();
    if (text) this.engine.addUtterance({ t: Date.now(), speaker: "call", text });
  }

  close() {
    this.flush();
  }
}

/** minimal 16kHz mono 16-bit PCM WAV encoder */
function encodeWav(segment: Int16Array[]): Uint8Array {
  const samples = segment.reduce((n, s) => n + s.length, 0);
  const dataBytes = samples * 2;
  const out = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(out);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, SAMPLE_RATE, true);
  v.setUint32(28, SAMPLE_RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  writeStr(36, "data");
  v.setUint32(40, dataBytes, true);
  let off = 44;
  for (const s of segment) {
    for (let i = 0; i < s.length; i++, off += 2) v.setInt16(off, s[i], true);
  }
  return new Uint8Array(out);
}
