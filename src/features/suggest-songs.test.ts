import { describe, expect, it, vi } from "vitest";

import { LastfmError, type SimilarTrack } from "../lastfm/parse.js";
import type { Track, TrackId } from "../services/model.js";
import {
  askSeeds,
  chooseSeeds,
  rankCandidates,
  SIMILAR_PER_SEED,
  songKey,
  type SeedAnswer,
} from "./suggest-songs.js";
import { compileTrackFilter, NO_FILTER } from "./track-filter.js";

let n = 0;
function track(artist: string | undefined, title: string, extra: Partial<Track> = {}): Track {
  n += 1;
  return { id: `qobuz:${n}` as TrackId, title, ...(artist === undefined ? {} : { artist }), ...extra };
}
const sim = (artist: string, title: string, match: number): SimilarTrack => ({ artist, title, match });
const seed = (artist: string, title: string) => ({ artist, title });

describe("chooseSeeds", () => {
  it("skips local files, episodes and songs without an artist as seeds", () => {
    const tracks = [
      track("A", "local", { other: "local" }),
      track("B", "episode", { other: "episode" }),
      track("C", "video", { other: "video" }),
      track(undefined, "nameless"),
      track("D", "song"),
    ];
    expect(chooseSeeds(tracks, "all")).toEqual([seed("D", "song")]);
  });
  it("takes one seed per song", () => {
    const tracks = [track("A", "Song"), track("a", "Song (2011 Remaster)"), track("A", "Song")];
    expect(chooseSeeds(tracks, "all")).toEqual([seed("A", "Song")]);
  });
  const thousand = Array.from({ length: 1000 }, (_, i) => track(`a${i}`, `t${i}`));
  it("spreads a capped choice over the whole playlist", () => {
    const seeds = chooseSeeds(thousand, 100);
    expect(seeds).toHaveLength(100);
    expect(seeds[0]!.title).toBe("t0");
    expect(seeds[99]!.title).toBe("t990");
  });
  it("takes every song with all", () => expect(chooseSeeds(thousand, "all")).toHaveLength(1000));
  it("takes every song when there are fewer than the cap", () => {
    expect(chooseSeeds(thousand.slice(0, 10), 50)).toHaveLength(10);
  });
});

describe("askSeeds", () => {
  it("keeps a seed Last.fm does not know as unknown", async () => {
    const similarTracks = vi.fn(async (artist: string) =>
      artist === "A" ? undefined : [sim("X", "x", 0.5)],
    );
    const seeds = [seed("A", "a"), seed("B", "b")];
    const each = vi.fn();
    const answers = await askSeeds({ similarTracks }, seeds, each);
    expect(answers).toEqual([
      { seed: seeds[0], similar: undefined },
      { seed: seeds[1], similar: [sim("X", "x", 0.5)] },
    ]);
    expect(similarTracks).toHaveBeenCalledWith("B", "b", SIMILAR_PER_SEED);
    expect(each).toHaveBeenCalledTimes(2);
  });
  it("stops the run on a Last.fm error", async () => {
    const similarTracks = vi.fn(async () => {
      throw new LastfmError("down");
    });
    await expect(askSeeds({ similarTracks }, [seed("A", "a")])).rejects.toBeInstanceOf(LastfmError);
  });
});

describe("rankCandidates", () => {
  it("ranks a song more of the playlist points to above a stronger single match", () => {
    const answers: SeedAnswer[] = [
      { seed: seed("S1", "a"), similar: [sim("A", "X", 0.4)] },
      { seed: seed("S2", "b"), similar: [sim("A", "X", 0.4)] },
      { seed: seed("S3", "c"), similar: [sim("B", "Y", 0.7)] },
    ];
    const ranked = rankCandidates(answers, [], NO_FILTER);
    expect(ranked.map((c) => c.title)).toEqual(["X", "Y"]);
    expect(ranked[0]).toMatchObject({ votes: 2, best: 0.4 });
    expect(ranked[0]!.score).toBeCloseTo(0.8);
  });
  it("breaks a tie on score by votes, then by first appearance", () => {
    const answers: SeedAnswer[] = [
      { seed: seed("S1", "a"), similar: [sim("A", "One", 0.5), sim("A", "Two", 0.25), sim("A", "Three", 0.5)] },
      { seed: seed("S2", "b"), similar: [sim("A", "Two", 0.25)] },
      { seed: seed("S3", "c"), similar: [sim("A", "Four", 0.5)] },
    ];
    // One, Two(0.5, 2 votes), Three and Four(0.5, 1 vote): votes first, then first appearance.
    expect(rankCandidates(answers, [], NO_FILTER).map((c) => c.title)).toEqual([
      "Two",
      "One",
      "Three",
      "Four",
    ]);
  });
  it("breaks equal score and votes on the strongest match", () => {
    const answers: SeedAnswer[] = [
      { seed: seed("S1", "a"), similar: [sim("A", "Even", 0.5), sim("A", "Spiky", 0.75)] },
      { seed: seed("S2", "b"), similar: [sim("A", "Even", 0.5), sim("A", "Spiky", 0.25)] },
    ];
    expect(rankCandidates(answers, [], NO_FILTER).map((c) => c.title)).toEqual(["Spiky", "Even"]);
  });
  it("counts a seed once however often it names a song", () => {
    const answers: SeedAnswer[] = [
      { seed: seed("S1", "a"), similar: [sim("A", "X", 0.4), sim("A", "X (Live)", 0.9)] },
    ];
    expect(rankCandidates(answers, [], NO_FILTER)[0]).toMatchObject({ votes: 1, score: 0.4 });
  });
  it("lists because-of strongest first", () => {
    const answers: SeedAnswer[] = [
      { seed: seed("S1", "a"), similar: [sim("A", "X", 0.2)] },
      { seed: seed("S2", "b"), similar: [sim("A", "X", 0.9)] },
      { seed: seed("S3", "c"), similar: [sim("A", "X", 0.5)] },
    ];
    expect(rankCandidates(answers, [], NO_FILTER)[0]!.because.map((s) => s.artist)).toEqual([
      "S2",
      "S3",
      "S1",
    ]);
  });
  it("never suggests a song the playlist holds, despite case, accents, feat. and remaster tags", () => {
    const playlist = [track("Beyoncé", "Halo"), track("Other", "Not a seed", { other: "local" })];
    const answers: SeedAnswer[] = [
      {
        seed: seed("S", "s"),
        similar: [
          sim("beyonce", "Halo (feat. X) - Remastered 2011", 0.9),
          sim("Other", "Not a seed", 0.8),
          sim("New", "Song", 0.1),
        ],
      },
    ];
    expect(rankCandidates(answers, playlist, NO_FILTER).map((c) => c.title)).toEqual(["Song"]);
  });
  it("leaves out what the never-list names, by artist or title", () => {
    const filter = compileTrackFilter({ excludeArtists: ["Drake"], excludeTracks: ["karaoke"] });
    const answers: SeedAnswer[] = [
      {
        seed: seed("S", "s"),
        similar: [sim("Drake", "Hit", 0.9), sim("Z", "Halo (Karaoke)", 0.8), sim("Y", "Fine", 0.1)],
      },
    ];
    expect(rankCandidates(answers, [], filter).map((c) => c.title)).toEqual(["Fine"]);
  });
  it("ignores unknown seeds", () => {
    expect(rankCandidates([{ seed: seed("S", "s"), similar: undefined }], [], NO_FILTER)).toEqual([]);
  });
});

describe("songKey", () => {
  it("is shared by names that differ in case, accents, feat. and remaster tags", () => {
    expect(songKey("Beyoncé", "Halo")).toBe(songKey("beyonce", "Halo (feat. X) - Remastered 2011"));
  });
});
