import { describe, expect, it } from "vitest";
import { NO_HOLDS, releaseHold, savedPlaying, takeBack, takeHold } from "./interruptions.js";

describe("player holds", () => {
  it("gives the player back once, when the last hold lets go, as it was before the first", () => {
    const preview = takeHold(NO_HOLDS, true);
    const compare = takeHold(preview, false);
    expect(compare).toEqual({ count: 2, wasPlaying: true, generation: 0 });
    const previewEnds = releaseHold(compare, 0);
    expect(previewEnds.resume).toBe(false);
    const compareCloses = releaseHold(previewEnds.holds, 0);
    expect(compareCloses).toEqual({ holds: { count: 0, wasPlaying: false, generation: 0 }, resume: true });
  });

  it("does not resume a player that was not playing before the first hold", () => {
    const held = takeHold(takeHold(NO_HOLDS, false), true);
    expect(releaseHold(releaseHold(held, 0).holds, 0).resume).toBe(false);
  });

  it("ignores a release after the user took the player back, and one too many", () => {
    const held = takeHold(NO_HOLDS, true);
    const back = takeBack(held);
    expect(back).toEqual({ count: 0, wasPlaying: false, generation: 1 });
    expect(releaseHold(back, 0)).toEqual({ holds: back, resume: false });
    const again = takeHold(back, false);
    expect(releaseHold(again, 0)).toEqual({ holds: again, resume: false });
    expect(releaseHold(NO_HOLDS, 0)).toEqual({ holds: NO_HOLDS, resume: false });
  });

  it("saves what the player will be given back as while held", () => {
    const held = takeHold(NO_HOLDS, true);
    expect(savedPlaying(held, true, false)).toBe(true);
    expect(savedPlaying(held, false, false)).toBe(false);
    expect(savedPlaying(takeHold(NO_HOLDS, false), true, true)).toBe(false);
    expect(savedPlaying(NO_HOLDS, true, true)).toBe(true);
    expect(savedPlaying(NO_HOLDS, true, false)).toBe(false);
  });
});
