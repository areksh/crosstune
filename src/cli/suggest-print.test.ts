import { describe, expect, it } from "vitest";
import type { Candidate, SeedSong, SongSuggestion } from "../features/suggest-songs.js";
import type { Track, TrackId } from "../services/model.js";
import { suggestionLine, throttledProgress } from "./suggest-print.js";

const seed = (title: string, artist: string): SeedSong => ({ artist, title });

function suggestion(because: SeedSong[], found: Partial<Track> = { artist: "Band" }): SongSuggestion {
  const candidate: Candidate = { artist: "Cand", title: "Cand title", score: 1, votes: because.length, best: 1, because };
  const track: Track = { id: "tidal:1" as TrackId, title: "Song", ...found };
  return { candidate, grade: "exact", track, options: [track] };
}

describe("suggestionLine", () => {
  it("numbers the song with its grade and the seeds that named it", () =>
    expect(suggestionLine(2, suggestion([seed("Teardrop", "Massive Attack"), seed("Roads", "Portishead")]))).toBe(
      "2. Song -- Band  [exact]  because of: Teardrop – Massive Attack, Roads – Portishead",
    ));
  it("shows at most three seeds and counts the rest", () =>
    expect(
      suggestionLine(1, suggestion([seed("A", "X"), seed("B", "X"), seed("C", "X"), seed("D", "X"), seed("E", "X")])),
    ).toBe("1. Song -- Band  [exact]  because of: A – X, B – X, C – X and 2 more"));
  it("shows the found track's version", () =>
    expect(suggestionLine(1, suggestion([], { artist: "Band", version: "Live" }))).toBe("1. Song (Live) -- Band  [exact]"));
  it("leaves out the reasons when there are none", () =>
    expect(suggestionLine(1, suggestion([]))).toBe("1. Song -- Band  [exact]"));
  it("falls back to the candidate's artist", () =>
    expect(suggestionLine(1, suggestion([], {}))).toBe("1. Song -- Cand  [exact]"));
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
