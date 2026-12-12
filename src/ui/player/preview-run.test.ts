import { describe, expect, it } from "vitest";
import { lookAhead, nextSnippet, nextSong, previousSong, runLabel, setPaused, startRun, withSnippets, type RunState } from "./preview-run.js";

const items = ["a", "b", "c", "d"];
const at = (s: RunState<string> | undefined) => (s === undefined ? undefined : [s.song, s.snippet]);

describe("preview runs", () => {
  it("starts on the first song that is not skipped", () => {
    expect(startRun([])).toBeUndefined();
    expect(at(startRun(items))).toEqual([0, 0]);
    expect(at(startRun(items, (x) => x === "a" || x === "b"))).toEqual([2, 0]);
  });

  it("walks the snippets, then the songs, then ends", () => {
    let s = withSnippets(startRun(["a", "b"])!, 2);
    s = nextSnippet(s)!;
    expect(at(s)).toEqual([0, 1]);
    s = nextSnippet(s)!;
    expect(at(s)).toEqual([1, 0]);
    expect(s.snippets).toBe(1);
    expect(nextSnippet(s)).toBeUndefined();
  });

  it("moves to the next song from any snippet and ends after the last", () => {
    const s = withSnippets(startRun(items)!, 3);
    expect(at(nextSong(nextSnippet(s)!))).toEqual([1, 0]);
    expect(at(nextSong(s, (x) => x === "b"))).toEqual([2, 0]);
    const last = nextSong(nextSong(nextSong(s)!)!)!;
    expect(nextSong(last)).toBeUndefined();
  });

  it("goes back a song, or restarts the first", () => {
    const first = nextSnippet(nextSnippet(withSnippets(startRun(items)!, 3))!)!;
    expect(at(first)).toEqual([0, 2]);
    expect(at(previousSong(first))).toEqual([0, 0]);
    const third = nextSong(nextSong(first)!)!;
    expect(at(previousSong(third, (x) => x === "b"))).toEqual([0, 0]);
    expect(at(previousSong(third))).toEqual([1, 0]);
  });

  it("a new song is not paused", () => {
    const s = setPaused(startRun(items)!, true);
    expect(s.paused).toBe(true);
    expect(nextSong(s)!.paused).toBe(false);
  });

  it("looks ahead to the next snippet, else the next song", () => {
    const s = withSnippets(startRun(items)!, 2);
    expect(lookAhead(s)).toEqual({ song: 0, snippet: 1 });
    expect(lookAhead(nextSnippet(s)!)).toEqual({ song: 1, snippet: 0 });
    expect(lookAhead(nextSnippet(s)!, (x) => x === "b")).toEqual({ song: 2, snippet: 0 });
    const last = nextSong(nextSong(nextSong(s)!)!)!;
    expect(lookAhead(last)).toBeUndefined();
  });

  it("ends when every song is skipped", () => {
    expect(startRun(items, () => true)).toBeUndefined();
    const s = startRun(items)!;
    expect(nextSong(s, (x) => x !== "a")).toBeUndefined();
    expect(nextSnippet(s, (x) => x !== "a")).toBeUndefined();
  });

  it("says where the run is", () => {
    const s = startRun(items)!;
    expect(runLabel(s)).toBe("Song 1 of 4");
    expect(runLabel(nextSnippet(withSnippets(s, 3))!)).toBe("Song 1 of 4 · snippet 2 of 3");
  });
});
