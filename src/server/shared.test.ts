import { describe, expect, it, vi } from "vitest";

import { shared } from "./shared.js";

describe("shared", () => {
  it("runs once for overlapping calls, which all get the same answer", async () => {
    let release!: (value: number) => void;
    const run = vi.fn(() => new Promise<number>((resolve) => (release = resolve)));
    const once = shared(run);
    const first = once();
    const second = once();
    expect(second).toBe(first);
    await Promise.resolve();
    release(7);
    expect(await Promise.all([first, second])).toEqual([7, 7]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("runs afresh once it has settled, whether it kept or broke its promise", async () => {
    let n = 0;
    const once = shared(async () => {
      n += 1;
      if (n === 2) {
        throw new Error("second fails");
      }
      return n;
    });
    expect(await once()).toBe(1);
    await expect(once()).rejects.toThrow("second fails");
    expect(await once()).toBe(3);
  });
});
