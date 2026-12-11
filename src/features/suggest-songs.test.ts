import { afterEach, describe, expect, it, vi } from "vitest";

import { setReadsAtOnce } from "./concurrency.js";

import { ServiceError } from "../services/errors.js";
import type { SimilarTrack } from "../sources/capabilities.js";
import { SourceError, sourceError } from "../sources/errors.js";
import type { Track, TrackId } from "../services/model.js";
import {
  askSeeds,
  chooseSeeds,
  findSuggestions,
  gradeResults,
  rankCandidates,
  SIMILAR_PER_SEED,
  songKey,
  suggestSongs,
  type Candidate,
  type SeedAnswer,
  type SuggestSearchClient,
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
    expect(similarTracks).toHaveBeenCalledWith("B", "b", SIMILAR_PER_SEED, { isrc: undefined });
    expect(each).toHaveBeenCalledTimes(2);
  });
  it("passes the isrc a seed carries", async () => {
    const similarTracks = vi.fn(async () => []);
    await askSeeds({ similarTracks }, [{ ...seed("A", "a"), isrc: "GBAYE9700120" }]);
    expect(similarTracks).toHaveBeenCalledWith("A", "a", SIMILAR_PER_SEED, { isrc: "GBAYE9700120" });
  });
  it("chooseSeeds copies a track's isrc", () => {
    const tracks = [{ id: "qobuz:1", title: "a", artist: "A", isrc: "GBAYE9700120" }, { id: "qobuz:2", title: "b", artist: "B" }] as never;
    expect(chooseSeeds(tracks, "all")).toEqual([{ artist: "A", title: "a", isrc: "GBAYE9700120" }, seed("B", "b")]);
  });
  it("stops the run on a Last.fm error", async () => {
    const similarTracks = vi.fn(async () => {
      throw sourceError("lastfm", "unavailable");
    });
    await expect(askSeeds({ similarTracks }, [seed("A", "a")])).rejects.toBeInstanceOf(SourceError);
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

const t = (artist: string, title: string, extra: Partial<Track> = {}) => track(artist, title, extra);

describe("gradeResults", () => {
  it("takes a remaster of the named song as exact", () => {
    expect(gradeResults({ artist: "Massive Attack", title: "Teardrop" }, [t("Massive Attack", "Teardrop - 2006 Remaster")])?.grade).toBe("exact");
  });
  it("passes over a live take for the studio one", () => {
    const r = gradeResults({ artist: "A", title: "Song" }, [t("A", "Song (Live at Wembley)"), t("A", "Song")]);
    expect(r?.track.title).toBe("Song");
    expect(r?.grade).toBe("exact");
    expect(r?.options.map((o) => o.title)).toEqual(["Song", "Song (Live at Wembley)"]);
  });
  it("is likely when only a different take is there", () => {
    expect(gradeResults({ artist: "A", title: "Song" }, [t("A", "Song - Acoustic")])?.grade).toBe("likely");
  });
  it("is exact for a remix Last.fm named as a remix", () => {
    expect(gradeResults({ artist: "A", title: "Song (Remix)" }, [t("A", "Song - Remix")])?.grade).toBe("exact");
  });
  it("is likely when the artist only overlaps", () => {
    expect(gradeResults({ artist: "A & B", title: "Song" }, [t("A", "Song")])?.grade).toBe("likely");
  });
  it("is likely when the title is only near", () => {
    expect(gradeResults({ artist: "A", title: "Song" }, [t("A", "Song Of Songs")])?.grade).toBe("likely");
  });
  it("is missing when nothing fits", () => {
    expect(gradeResults({ artist: "A", title: "Song" }, [t("Z", "Other")])).toBeUndefined();
  });
  it("ignores local files and unplayable tracks", () => {
    const results = [t("A", "Song", { other: "local" }), t("A", "Song", { streamable: false })];
    expect(gradeResults({ artist: "A", title: "Song" }, results)).toBeUndefined();
  });
  describe("with the take in its own version field (Qobuz, TIDAL)", () => {
    const portishead = { artist: "Portishead", title: "Roads" };
    it("is never exact for a live, remix or karaoke take of a plain song", () => {
      for (const version of ["Live", "Remix", "Karaoke Version"]) {
        expect(gradeResults(portishead, [t("Portishead", "Roads", { version })])?.grade).toBe("likely");
      }
    });
    it("passes over a live take listed first for the studio one", () => {
      const live = t("Portishead", "Roads", { version: "Live" });
      const studio = t("Portishead", "Roads");
      const r = gradeResults(portishead, [live, studio]);
      expect(r?.track).toBe(studio);
      expect(r?.grade).toBe("exact");
    });
    it("is exact for a remaster, and for a remix Last.fm named as one", () => {
      expect(gradeResults(portishead, [t("Portishead", "Roads", { version: "2014 Remaster" })])?.grade).toBe("exact");
      expect(
        gradeResults({ artist: "Portishead", title: "Roads (Remix)" }, [t("Portishead", "Roads", { version: "Remix" })])?.grade,
      ).toBe("exact");
    });
  });
  it("offers at most eight options, the chosen one first", () => {
    const results = Array.from({ length: 12 }, () => t("A", "Song"));
    const r = gradeResults({ artist: "A", title: "Song" }, results)!;
    expect(r.options).toHaveLength(8);
    expect(r.options[0]).toBe(r.track);
  });
});

const cand = (artist: string, title: string): Candidate => ({ artist, title, score: 1, votes: 1, best: 1, because: [] });
function service(table: Record<string, Track[]>): SuggestSearchClient & { searchTracks: ReturnType<typeof vi.fn> } {
  return { name: "qobuz", searchTracks: vi.fn(async (q: string) => table[q] ?? []) };
}

describe("findSuggestions", () => {
  const options = { playlist: [], filter: NO_FILTER, exclude: [], want: 2 };
  it("finds until it has enough, and says how many it looked at", async () => {
    const client = service({
      "A one": [t("A", "one")],
      "A three": [t("A", "three")],
      "A four": [t("A", "four")],
      "A five": [t("A", "five")],
    });
    const candidates = [cand("A", "one"), cand("A", "two"), cand("A", "three"), cand("A", "four"), cand("A", "five")];
    const batch = await findSuggestions(client, candidates, options);
    expect(batch.suggestions.map((s) => s.candidate.title)).toEqual(["one", "three"]);
    expect(batch.missing).toBe(1);
    expect(batch.searched).toBe(3);
    const next = await findSuggestions(client, candidates.slice(batch.searched), { ...options, want: 5 });
    expect(next.suggestions.map((s) => s.candidate.title)).toEqual(["four", "five"]);
  });
  it("drops what is already in the playlist after finding, by id and by signature", async () => {
    const held = t("A", "one");
    const client = service({
      "A one": [held],
      "A two": [t("a", "Two (2011 Remaster)")],
      "A three": [t("A", "three")],
    });
    const playlist = [held, t("A", "Two (2011 Remaster)")];
    const batch = await findSuggestions(client, [cand("A", "one"), cand("A", "two"), cand("A", "three")], { ...options, playlist, want: 5 });
    expect(batch.suggestions.map((s) => s.candidate.title)).toEqual(["three"]);
  });
  it("drops two names that are the same song on the service", async () => {
    const same = t("A", "song");
    const client = service({ "A song": [same], "A song (feat. X)": [same] });
    const batch = await findSuggestions(client, [cand("A", "song"), cand("A", "song (feat. X)")], { ...options, want: 5 });
    expect(batch.suggestions).toHaveLength(1);
  });
  it("drops what an earlier batch already suggested", async () => {
    const earlier = t("A", "song");
    const client = service({ "A song": [earlier] });
    const batch = await findSuggestions(client, [cand("A", "song")], { ...options, exclude: [earlier.id] });
    expect(batch.suggestions).toEqual([]);
  });
  it("applies album terms of the never-list to the found song", async () => {
    const filter = compileTrackFilter({ excludeAlbums: ["greatest hits"] });
    const client = service({ "A song": [t("A", "song", { album: "Greatest Hits" })] });
    const batch = await findSuggestions(client, [cand("A", "song")], { ...options, filter });
    expect(batch.suggestions).toEqual([]);
  });
  it("stops and propagates a service error", async () => {
    const client: SuggestSearchClient = {
      name: "qobuz",
      searchTracks: async () => {
        throw new ServiceError("qobuz", "network", "down");
      },
    };
    await expect(findSuggestions(client, [cand("A", "x")], options)).rejects.toBeInstanceOf(ServiceError);
  });
});

describe("suggestSongs", () => {
  const playlist = [track("S", "seed")];
  it("reports progress and stops at count", async () => {
    const similarTracks = vi.fn(async () => [sim("A", "one", 0.9), sim("A", "two", 0.8), sim("A", "three", 0.7)]);
    const client = service({ "A one": [t("A", "one")], "A two": [t("A", "two")], "A three": [t("A", "three")] });
    const asked = vi.fn();
    const found = vi.fn();
    const plan = await suggestSongs({ similarTracks }, client, playlist, { cap: "all", count: 2, filter: NO_FILTER }, { asked, found });
    expect(plan.suggestions.map((s) => s.candidate.title)).toEqual(["one", "two"]);
    expect(plan).toMatchObject({ seeds: 1, unknown: 0, candidates: 3, missing: 0 });
    expect(asked).toHaveBeenCalledWith(1, 1);
    expect(found).toHaveBeenLastCalledWith(2, 2);
  });
  it("gives an empty plan when no seed is answered", async () => {
    const similarTracks = vi.fn(async () => undefined);
    const client = service({});
    const plan = await suggestSongs({ similarTracks }, client, [track("S", "a"), track("T", "b")], { cap: "all", count: 5, filter: NO_FILTER });
    expect(plan).toEqual({ suggestions: [], seeds: 2, unknown: 2, candidates: 0, missing: 0 });
    expect(client.searchTracks).not.toHaveBeenCalled();
  });
});

describe("askSeeds and the reads-at-once setting", () => {
  afterEach(() => setReadsAtOnce(5));
  it("keeps its own width", async () => {
    setReadsAtOnce(1);
    let active = 0;
    let most = 0;
    const client = {
      similarTracks: vi.fn(async () => {
        active += 1;
        most = Math.max(most, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        return [] as SimilarTrack[];
      }),
    };
    const seeds = Array.from({ length: 8 }, (_, i) => ({ artist: `A${i}`, title: `T${i}` }));
    await askSeeds(client, seeds as never);
    expect(most).toBe(4);
  });
});
