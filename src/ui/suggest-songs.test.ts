import { describe, expect, it } from "vitest";
import {
  afterAdd,
  afterFind,
  batches,
  canGoOn,
  isSourceOff,
  joinErrors,
  nextPhase,
  pressStop,
  startControl,
  countsLine,
  FIND_BATCH,
  firstRunEstimate,
  initialTicks,
  nextFind,
  progressLine,
  startFind,
} from "./suggest-songs.js";

const found = (...ids: string[]) => ids.map((id) => ({ track: { id } }));

describe("suggest songs on the page", () => {
  it("cuts into batches", () => {
    expect(batches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(batches([], 2)).toEqual([]);
  });

  it("estimates a first run", () => {
    expect(firstRunEstimate(1000, 25, 4)).toBe("about 4 minutes");
    expect(firstRunEstimate(0, 25, 4)).toBe("a few seconds");
    expect(firstRunEstimate(200, 25, 4)).toBe("about a minute");
    expect(firstRunEstimate(120, 0, 1 / 3)).toBe("about 6 minutes");
    expect(firstRunEstimate(120, 0, 4)).toBe("a few seconds");
  });

  it("words the progress", () => {
    expect(progressLine("ask", 140, 500, "TIDAL", "Last.fm")).toBe("Asking Last.fm about your songs: 140 / 500");
    expect(progressLine("ask", 1, 5, "TIDAL", "ListenBrainz")).toBe("Asking ListenBrainz about your songs: 1 / 5");
    expect(progressLine("find", 3, 25, "TIDAL", "Last.fm")).toBe("Looking for the songs on TIDAL: 3 / 25");
  });

  it("ticks exact suggestions and not likely ones", () => {
    expect(initialTicks([{ grade: "exact" }, { grade: "likely" }])).toEqual([true, false]);
  });

  it("words the counts, also when Last.fm knew none", () => {
    expect(countsLine(25, 20, 3, "TIDAL", "Last.fm")).toBe("Asked about 25 songs; Last.fm knew 20; 3 not found on TIDAL.");
    expect(countsLine(1, 0, 0, "Qobuz", "ListenBrainz")).toBe("Asked about 1 song; ListenBrainz knew 0; 0 not found on Qobuz.");
  });

  it("asks for what is still wanted, a batch at a time, passing next and the ids shown", () => {
    let state = startFind(25);
    expect(nextFind(state)).toEqual({ skip: 0, want: FIND_BATCH, exclude: [] });
    state = afterFind(state, { suggestions: found("a", "b"), missing: 1, next: 40 });
    expect(nextFind(state)).toEqual({ skip: 40, want: FIND_BATCH, exclude: ["a", "b"] });
    state = afterFind(state, { suggestions: found(..."cdefghijklmnopqrst".split("")), missing: 0, next: 90 });
    // 20 found of 25: five are still wanted.
    expect(nextFind(state)?.want).toBe(5);
    expect(state.missing).toBe(1);
  });

  it("stops when enough are found or the ranking is used up", () => {
    const enough = afterFind(startFind(2), { suggestions: found("a", "b"), missing: 0, next: 9 });
    expect(nextFind(enough)).toBeUndefined();
    const used = afterFind(startFind(25), { suggestions: found("a"), missing: 0, next: null });
    expect(nextFind(used)).toBeUndefined();
  });

  it("keeps added songs out of a later find and makes room for more", () => {
    let state = afterFind(startFind(2), { suggestions: found("a", "b"), missing: 0, next: 5 });
    state = afterAdd(state, ["a", "c"], 2);
    expect(nextFind(state)).toEqual({ skip: 5, want: 2, exclude: ["a", "b", "c"] });
  });

  describe("a run's control", () => {
    it("goes on to find after Stop while asking, with the stop spent", () => {
      const next = nextPhase(pressStop(startControl()), 20);
      expect(next).toEqual({ phase: "finding", stopped: false });
      expect(nextFind(startFind(25))).toBeDefined();
    });

    it("ends the run after Stop while finding", () => {
      expect(nextPhase(pressStop(startControl("finding")), 20)).toEqual({ phase: "done", stopped: false });
    });

    it("skips finding when Last.fm knew nothing, and offers no Go on", () => {
      expect(nextPhase(startControl(), 0).phase).toBe("done");
      expect(canGoOn({ answered: 25, known: 0, find: startFind(25), interrupted: true, sourceOff: false })).toBe(false);
    });

    it("offers Go on after a failed or stopped find while the ranking goes on", () => {
      const find = afterFind(startFind(25), { suggestions: found("a"), missing: 0, next: 30 });
      const input = { answered: 25, known: 20, find, interrupted: true, sourceOff: false };
      expect(canGoOn(input)).toBe(true);
      expect(canGoOn({ ...input, find: afterFind(find, { suggestions: [], missing: 0, next: null }) })).toBe(false);
      expect(canGoOn({ ...input, interrupted: false })).toBe(false);
      expect(canGoOn({ ...input, sourceOff: true })).toBe(false);
      expect(canGoOn({ ...input, answered: 0 })).toBe(false);
    });

    it("recognises Last.fm being off and keeps both errors", () => {
      expect(isSourceOff(Object.assign(new Error("off"), { code: "source-off" }))).toBe(true);
      expect(isSourceOff(new Error("x"))).toBe(false);
      expect(isSourceOff(undefined)).toBe(false);
      expect(joinErrors(undefined, "b")).toBe("b");
      expect(joinErrors("a", "b")).toBe("a b");
    });
  });
});
