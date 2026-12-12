import { describe, expect, it } from "vitest";
import { handleRequest, type WorkerReply } from "./worker-protocol.js";

function tone(rate: number, seconds: number, delay = 0): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds));
  for (let i = delay; i < out.length; i++) out[i] = 0.3 * Math.sin((2 * Math.PI * 440 * (i - delay)) / rate) * Math.sin((i - delay) / 900);
  return out;
}

describe("handleRequest", () => {
  it("analyses, posting each step, and lists the result's buffers to transfer", () => {
    const steps: WorkerReply[] = [];
    const out = handleRequest({ kind: "analyse", id: 3, channels: [tone(8000, 2)], sampleRate: 8000, claimedBits: 16 }, (r) => steps.push(r));
    expect(out.reply.kind).toBe("analysed");
    expect(out.reply.id).toBe(3);
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.every((s) => s.kind === "step" && s.id === 3)).toBe(true);
    if (out.reply.kind === "analysed") expect(out.transfer).toContain(out.reply.analysis.spectrogram.db.buffer);
  });

  it("finds an offset", () => {
    const out = handleRequest({ kind: "offset", id: 1, a: tone(8000, 3), b: tone(8000, 3, 200), sampleRate: 8000 }, () => undefined);
    expect(out.reply).toEqual({ kind: "offset", id: 1, offset: 200 });
  });

  it("subtracts, transferring the remainder", () => {
    const a = [tone(8000, 2)];
    const out = handleRequest({ kind: "difference", id: 2, a, b: a, sampleRate: 8000, lufsA: -20, lufsB: -20 }, () => undefined);
    expect(out.reply.kind).toBe("difference");
    if (out.reply.kind === "difference") {
      expect(out.reply.result.residualDb).toBe(-140);
      expect(out.transfer).toContain(out.reply.result.channels[0]!.buffer);
    }
  });

  it("answers an error instead of throwing", () => {
    const bad = { kind: "analyse", id: 9, channels: null, sampleRate: 8000, claimedBits: 16 } as never;
    const out = handleRequest(bad, () => undefined);
    expect(out.reply.kind).toBe("error");
    expect(out.reply.id).toBe(9);
  });
});
