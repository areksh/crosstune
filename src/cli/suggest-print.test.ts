import { describe, expect, it } from "vitest";
import type { SongSuggestion } from "../features/suggest-songs.js";
import { suggestionLine, throttledProgress } from "./suggest-print.js";

const suggestion = (because: string[], artist: string | null = "Band"): SongSuggestion =>
  ({
    candidate: { artist: "Cand", title: "Cand title", because },
    grade: "exact",
    track: { id: "tidal:1", title: "Song", ...(artist !== null && { artist }) },
    options: [],
  }) as unknown as SongSuggestion;

describe("suggestionLine", () => {
  it("numbers the song with its grade and reasons", () =>
    expect(suggestionLine(2, suggestion(["A", "B"]))).toBe("2. Song -- Band  [exact]  because of: A, B"));
  it("leaves out the reasons when there are none", () =>
    expect(suggestionLine(1, suggestion([]))).toBe("1. Song -- Band  [exact]"));
  it("falls back to the candidate's artist", () =>
    expect(suggestionLine(1, suggestion([], null))).toBe("1. Song -- Cand  [exact]"));
});

describe("throttledProgress", () => {
  it("writes at most one line per 5% and always the last", () => {
    const lines: string[] = [];
    const report = throttledProgress("Asking Last.fm", (line) => lines.push(line));
    for (let done = 1; done <= 500; done += 1) report(done, 500);
    expect(lines).toHaveLength(20);
    expect(lines[0]).toBe("Asking Last.fm 25/500");
    expect(lines.at(-1)).toBe("Asking Last.fm 500/500");
  });
  it("reports a small total step by step", () => {
    const lines: string[] = [];
    const report = throttledProgress("Finding", (line) => lines.push(line));
    report(1, 3);
    report(2, 3);
    report(3, 3);
    expect(lines).toEqual(["Finding 1/3", "Finding 2/3", "Finding 3/3"]);
  });
  it("ignores an empty total", () => {
    const lines: string[] = [];
    throttledProgress("x", (line) => lines.push(line))(0, 0);
    expect(lines).toEqual([]);
  });
});
