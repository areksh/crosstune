import { describe, expect, it, vi } from "vitest";
import { QobuzAudioHolder } from "./audio-holder.js";
import type { AudioClient } from "./qobuz-audio.js";

const client = {} as AudioClient;

describe("QobuzAudioHolder", () => {
  it("holds nothing until a sign-in", () => {
    expect(new QobuzAudioHolder(() => 100).current).toBeUndefined();
  });

  it("closes the previous audio when a new sign-in replaces it", () => {
    const holder = new QobuzAudioHolder(() => 100);
    const first = holder.replace(client);
    const close = vi.spyOn(first, "close");
    const second = holder.replace(client);
    expect(close).toHaveBeenCalledOnce();
    expect(second).not.toBe(first);
    expect(holder.current).toBe(second);
  });

  it("closes the audio and holds none on sign-out", async () => {
    const holder = new QobuzAudioHolder(() => 100);
    const audio = holder.replace(client);
    const close = vi.spyOn(audio, "close");
    holder.drop();
    expect(close).toHaveBeenCalledOnce();
    expect(holder.current).toBeUndefined();
    await expect(audio.open(1, "mp3")).rejects.toMatchObject({ kind: "failed" });
    holder.drop();
  });
});
