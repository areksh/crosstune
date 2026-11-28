import { describe, expect, it, vi } from "vitest";

import { BUSY_MESSAGE, underLock } from "./under-lock.js";

describe("underLock", () => {
  it("runs the work holding the lock and releases it, however the work ends", async () => {
    const release = vi.fn();
    const work = vi.fn(async () => 7);
    expect(await underLock(async () => ({ release }), work)).toBe(7);
    expect(release).toHaveBeenCalledTimes(1);

    const failing = vi.fn(async () => {
      throw new Error("boom");
    });
    await expect(underLock(async () => ({ release }), failing)).rejects.toThrow("boom");
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("writes nothing and says so when the lock cannot be taken", async () => {
    const work = vi.fn(async () => 1);
    await expect(underLock(async () => undefined, work)).rejects.toThrow(BUSY_MESSAGE);
    expect(work).not.toHaveBeenCalled();
    expect(BUSY_MESSAGE).toBe("A managed playlist is being refreshed, or another change is being saved. Try again in a moment.");
  });
});
