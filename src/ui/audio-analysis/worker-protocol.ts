/**
 * The messages between Compare and its analysis worker, and the worker's
 * handling of each (pure: the worker file only wires it to `onmessage`).
 * Samples travel as Float32Arrays; results come back with their buffers
 * listed for transfer.
 */

import { findOffset } from "./align.js";
import { analyse, analysisTransfers, differenceOf, type DifferenceResult, type SongAnalysis } from "./analyse.js";

export type WorkerRequest =
  | { kind: "analyse"; id: number; channels: Float32Array[]; sampleRate: number; claimedBits: number }
  /** Mono excerpts from the start of each song, both at `sampleRate`. */
  | { kind: "offset"; id: number; a: Float32Array; b: Float32Array; sampleRate: number }
  | { kind: "difference"; id: number; a: Float32Array[]; b: Float32Array[]; sampleRate: number; lufsA: number; lufsB: number };

export type WorkerReply =
  | { kind: "step"; id: number; step: string }
  | { kind: "analysed"; id: number; analysis: SongAnalysis }
  | { kind: "offset"; id: number; offset: number }
  | { kind: "difference"; id: number; result: DifferenceResult }
  | { kind: "error"; id: number; message: string };

/** Runs one request; `post` sends progress while it runs. Never throws. */
export function handleRequest(
  request: WorkerRequest,
  post: (reply: WorkerReply) => void,
): { reply: WorkerReply; transfer: ArrayBuffer[] } {
  try {
    switch (request.kind) {
      case "analyse": {
        const analysis = analyse(request.channels, request.sampleRate, request.claimedBits, (step) =>
          post({ kind: "step", id: request.id, step }),
        );
        return { reply: { kind: "analysed", id: request.id, analysis }, transfer: analysisTransfers(analysis) };
      }
      case "offset":
        return { reply: { kind: "offset", id: request.id, offset: findOffset(request.a, request.b, request.sampleRate) }, transfer: [] };
      case "difference": {
        const result = differenceOf(request.a, request.b, request.sampleRate, request.lufsA, request.lufsB);
        const transfer = [...result.channels.map((c) => c.buffer), result.spectrogram.db.buffer].filter(
          (b): b is ArrayBuffer => b instanceof ArrayBuffer,
        );
        return { reply: { kind: "difference", id: request.id, result }, transfer: [...new Set(transfer)] };
      }
    }
  } catch (error) {
    return { reply: { kind: "error", id: request.id, message: error instanceof Error ? error.message : String(error) }, transfer: [] };
  }
}
