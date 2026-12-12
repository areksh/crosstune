/**
 * Compare's audio plumbing: the analysis worker's client, decoding a song at
 * its own rate, and the excerpts and channels handed to the worker. DOM glue.
 */

import type { WorkerReply, WorkerRequest } from "../../ui/audio-analysis/worker-protocol.js";

type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;
type Request = WithoutId<WorkerRequest>;

export class AnalysisWorker {
  private readonly worker = new Worker("analysis-worker.js");
  private next = 1;
  private readonly pending = new Map<number, { done: (reply: WorkerReply) => void; fail: (e: Error) => void; step?: (s: string) => void }>();

  constructor() {
    this.worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      const reply = event.data;
      const waiting = this.pending.get(reply.id);
      if (waiting === undefined) return;
      if (reply.kind === "step") {
        waiting.step?.(reply.step);
        return;
      }
      this.pending.delete(reply.id);
      if (reply.kind === "error") waiting.fail(new Error(reply.message));
      else waiting.done(reply);
    };
    this.worker.onerror = (event) => {
      event.preventDefault();
      this.failAll(new Error("The analysis stopped"));
    };
  }

  /** Send a request, transferring `transfer` when the browser lets it (else copying). */
  send(request: Request, transfer: ArrayBuffer[] = [], step?: (s: string) => void): Promise<WorkerReply> {
    const id = this.next++;
    const message = { ...request, id } as WorkerRequest;
    return new Promise((done, fail) => {
      this.pending.set(id, { done, fail, ...(step !== undefined && { step }) });
      try {
        this.worker.postMessage(message, transfer);
      } catch {
        this.worker.postMessage(message);
      }
    });
  }

  private failAll(error: Error): void {
    for (const waiting of this.pending.values()) waiting.fail(error);
    this.pending.clear();
  }

  terminate(): void {
    this.worker.terminate();
    this.failAll(new Error("Closed"));
  }
}

/* ---- Decoding ------------------------------------------------------------ */

export const kHz = (rate: number): string => `${Number((rate / 1000).toFixed(1))} kHz`;

/**
 * A copy of `bytes`, made a few MB at a time: copying a 24/192 song's 140 MB
 * at once holds the page for a sixth of a second.
 */
async function copyGradually(bytes: Uint8Array): Promise<ArrayBuffer> {
  const out = new Uint8Array(bytes.length);
  const step = 4 << 20;
  for (let at = 0; at < bytes.length; at += step) {
    out.set(bytes.subarray(at, at + step), at);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return out.buffer;
}

/** Decode at `rate`, the file's own, from a copy (decoding takes the buffer it is given). */
export async function decodeAt(bytes: Uint8Array, rate: number, channels: number): Promise<AudioBuffer> {
  let context: OfflineAudioContext;
  try {
    context = new OfflineAudioContext(Math.max(1, channels), 1, rate);
  } catch {
    throw new Error(`This browser cannot decode audio at ${kHz(rate)}`);
  }
  try {
    return await context.decodeAudioData(await copyGradually(bytes));
  } catch {
    throw new Error(`This browser could not decode the file at ${kHz(rate)}`);
  }
}

export function exactBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer
    ? bytes.buffer
    : bytes.slice().buffer;
}

/** The first `seconds` of a buffer, mixed to mono, in an array of its own (so posting it copies only that). */
export function monoHead(buffer: AudioBuffer, seconds: number): Float32Array<ArrayBuffer> {
  const n = Math.min(buffer.length, Math.round(seconds * buffer.sampleRate));
  const out = new Float32Array(n);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) out[i] = out[i]! + data[i]! / buffer.numberOfChannels;
  }
  return out;
}

export function channelsOf(buffer: AudioBuffer): Float32Array[] {
  return Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
}
