/**
 * Managed playlists on a service whose playlist entries have no ids of their
 * own (Spotify, ADR-0017): the fake Spotify behind the real service. An entry
 * there is named `<song>#<copy>`, counted afresh at each read, so the job must
 * not know the copies it owns by those names from one pass to the next.
 *
 * A playlist is written as its songs' letters, "abac".
 */

import { describe, expect, it } from "vitest";

import { tagId, type PlaylistId } from "../services/ids.js";
import { SpotifyClient } from "../services/spotify/client.js";
import { FakeSpotify } from "../services/spotify/fake-spotify.test-support.js";
import { SpotifyService } from "../services/spotify/service.js";
import { emptyJobState, parseJobState, validateJob, type Job, type JobState } from "./model.js";
import { RefreshWriteError, runPass, type RefreshClient } from "./refresh.js";
import { acceptSuggestions } from "./suggestions.js";

const T0 = new Date("2026-11-02T06:00:00Z");
const DAY = 86_400_000;
const at = (days: number) => new Date(T0.getTime() + days * DAY);

function spotifyWorld(playlists: Record<string, string>) {
  const fake = new FakeSpotify();
  for (const letter of "abcdefgh") {
    fake.addTrack(letter, { name: `Song ${letter}` });
  }
  const uri = (letter: string) => `spotify:track:${letter}`;
  const songs = (letters: string) => [...letters].map(uri);
  for (const [name, letters] of Object.entries({ none: "", ...playlists })) {
    fake.seedPlaylist(name, songs(letters));
  }
  const service = new SpotifyService(
    new SpotifyClient({ tokens: fake.tokens, fetchImpl: fake.fetchImpl, sleep: async () => {} }),
  );
  const client = service as unknown as RefreshClient;
  const native = (id: PlaylistId | string) => String(id).replace(/^spotify:/, "");
  const now = (id: PlaylistId | string) =>
    fake
      .uris(native(id))
      .map((u) => u!.split(":")[2])
      .join("");
  /** Set the source's songs (their dates do not matter). */
  const source = (letters: string) => fake.edit("src", () => songs(letters));
  return { fake, service, client, uri, now, native, source };
}

function job(raw: Record<string, unknown> = {}): Job {
  return validateJob({
    id: "a1b2c3d4",
    name: "Mix",
    createdAt: T0.toISOString(),
    kind: "playlist",
    schedule: { every: "day" },
    target: { type: "created", service: "spotify" },
    source: {
      type: "combined",
      inputs: ["src", "none"].map((name) => ({ type: "playlist", playlistId: tagId<PlaylistId>("spotify", name) })),
    },
    ...raw,
  });
}

async function pass(client: RefreshClient, j: Job, state: JobState, now = T0) {
  return runPass(client, j, state, { now });
}

describe("a managed playlist on Spotify, respecting the user's edits", () => {
  it("does not take out the user's copy of a song that has taken the place of the job's", async () => {
    const { fake, client, uri, now, native, source } = spotifyWorld({ src: "ab" });
    const j = job();
    const first = await pass(client, j, emptyJobState());
    const p = first.state.playlistId!;
    expect(now(p)).toBe("ab");

    // The user adds a copy of a of their own, then takes out the job's: theirs
    // is now the only copy, named "a#1" as the job's was.
    fake.editItems(native(p), (items) => [...items, uri("a")]);
    fake.editItems(native(p), (items) => items.slice(1));
    expect(now(p)).toBe("ba");
    source("b");

    const second = await pass(client, j, first.state, at(1));

    expect(now(p)).toBe("ba");
    expect(second.result).toMatchObject({ removed: 0, dismissed: 1 });
    expect(second.state.dismissed).toEqual([tagId("spotify", "a")]);
  });

  it("takes out its own copy when the song leaves the recipe, wherever the user moved it", async () => {
    const { fake, client, now, native, source } = spotifyWorld({ src: "abc" });
    const j = job();
    const first = await pass(client, j, emptyJobState());
    const p = first.state.playlistId!;
    fake.editItems(native(p), ([a, ...rest]) => [...rest, a!]);
    expect(now(p)).toBe("bca");
    source("bc");

    const second = await pass(client, j, first.state, at(1));

    expect(now(p)).toBe("bc");
    expect(second.result).toMatchObject({ removed: 1, dismissed: 0 });
  });

  it("takes out only its own copy where the user put in another, and leaves theirs from then on", async () => {
    const { fake, client, uri, now, native, source } = spotifyWorld({ src: "ab" });
    const j = job();
    const first = await pass(client, j, emptyJobState());
    const p = first.state.playlistId!;
    fake.editItems(native(p), (items) => [uri("a"), ...items]);
    expect(now(p)).toBe("aab");
    source("b");

    const second = await pass(client, j, first.state, at(1));
    expect(now(p)).toBe("ab");
    expect(second.result).toMatchObject({ removed: 1, dismissed: 0 });
    // Spotify put the user's copy back under a new date; it is still theirs.
    expect(second.state.owned.map((entry) => entry.trackId)).toEqual([tagId("spotify", "b")]);

    const third = await pass(client, j, second.state, at(2));
    expect(now(p)).toBe("ab");
    expect(third.result).toMatchObject({ removed: 0, dismissed: 0 });
  });

  it("keeps each copy it owns by its song and added date", async () => {
    const { fake, client, native } = spotifyWorld({ src: "ab" });
    const { state } = await pass(client, job(), emptyJobState());
    const [a, b] = fake.dates(native(state.playlistId!));
    expect(state.owned).toEqual([
      { playlistTrackId: tagId("spotify", "a#1"), trackId: tagId("spotify", "a"), addedAt: a![1] },
      { playlistTrackId: tagId("spotify", "b#1"), trackId: tagId("spotify", "b"), addedAt: b![1] },
    ]);
  });

  it("carries on from a pass that failed after adding, owning what it added", async () => {
    const { service, client, now, source } = spotifyWorld({ src: "ab" });
    const j = job();
    const first = await pass(client, j, emptyJobState());
    const p = first.state.playlistId!;
    source("abc");
    const read = service.getPlaylistTracks.bind(service);
    let reads = 0;
    service.getPlaylistTracks = async (id: PlaylistId) => {
      // The read after adding fails: what was added is not known yet.
      if (id === p && (reads += 1) === 2) {
        throw new Error("Spotify is down");
      }
      return read(id);
    };
    const failed = await pass(client, j, first.state, at(1)).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(RefreshWriteError);
    const partial = (failed as RefreshWriteError).state;
    expect(partial.pending).toEqual({ removed: [], added: [tagId("spotify", "c")] });
    expect(now(p)).toBe("abc");

    const second = await pass(client, j, partial, at(2));
    expect(second.state.pending).toBeUndefined();
    expect(second.state.owned.map((entry) => entry.trackId)).toEqual(
      ["a", "b", "c"].map((letter) => tagId("spotify", letter)),
    );
    source("ab");
    await pass(client, j, second.state, at(3));
    expect(now(p)).toBe("ab");
  });

  it("reads the state an earlier version kept, finding copies by name once and by date after", async () => {
    const { fake, client, now, source } = spotifyWorld({ src: "ab", p: "xab" });
    const j = job({ target: { type: "adopted", playlistId: "spotify:p" } });
    // As written before copies were kept by date: Spotify's names only.
    const old = parseJobState(
      JSON.parse(`{
        "version": 3,
        "consecutiveFailures": 0,
        "owned": [
          { "playlistTrackId": "spotify:a#1", "trackId": "spotify:a" },
          { "playlistTrackId": "spotify:b#1", "trackId": "spotify:b" }
        ],
        "dismissed": [],
        "substitutions": [],
        "tidy": {},
        "applied": [],
        "suggestions": [],
        "ignored": []
      }`),
    );
    expect(old.owned.every((entry) => entry.addedAt === undefined)).toBe(true);

    const second = await pass(client, j, old, at(1));
    expect(now("p")).toBe("xab");
    const [, a, b] = fake.dates("p");
    expect(second.state.owned).toEqual([
      { playlistTrackId: tagId("spotify", "a#1"), trackId: tagId("spotify", "a"), addedAt: a![1] },
      { playlistTrackId: tagId("spotify", "b#1"), trackId: tagId("spotify", "b"), addedAt: b![1] },
    ]);

    source("b");
    const third = await pass(client, j, second.state, at(2));
    expect(now("p")).toBe("xb");
    expect(third.result).toMatchObject({ removed: 1 });
  });
});

describe("a managed playlist on Spotify, whatever the user does between passes", () => {
  it("never leaves fewer copies of a song than the user put in and kept", async () => {
    let seed = 7;
    const random = (n: number): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return Math.floor((seed / 4294967296) * n);
    };
    const letters = "abcdef";
    const some = () => [...letters].filter(() => random(2) === 0).join("");
    let removedByJob = 0;
    for (let round = 0; round < 40; round += 1) {
      const { fake, client, uri, source } = spotifyWorld({ src: some() });
      const j = job();
      let state = (await pass(client, j, emptyJobState())).state;
      const p = String(state.playlistId).replace("spotify:", "");
      /** The items the user put in, by the fake's own key for each. */
      const mine = new Set<number>();
      for (let step = 1; step <= 6; step += 1) {
        for (let edit = random(4); edit > 0; edit -= 1) {
          const items = fake.current(p);
          const choice = items.length === 0 ? 0 : random(3);
          if (choice === 0) {
            const place = random(items.length + 1);
            const had = new Set(items.map((item) => item.key));
            fake.editItems(p, (all) => [...all.slice(0, place), uri(letters[random(letters.length)]!), ...all.slice(place)]);
            fake.current(p).forEach((item) => had.has(item.key) || mine.add(item.key));
          } else if (choice === 1) {
            const place = random(items.length);
            mine.delete(items[place]!.key);
            fake.editItems(p, (all) => all.filter((_, i) => i !== place));
          } else {
            const from = random(items.length);
            const to = random(items.length);
            fake.editItems(p, (all) => {
              const rest = all.filter((_, i) => i !== from);
              rest.splice(to, 0, all[from]!);
              return rest;
            });
          }
        }
        source(some());
        const before = fake.current(p);
        const outcome = await pass(client, j, state, at(step));
        state = outcome.state;
        removedByJob += outcome.result.removed;
        const after = fake.current(p);
        const stayed = new Set(after.map((item) => item.key));
        const was = new Set(before.map((item) => item.key));
        for (const song of new Set(before.map((item) => item.uri))) {
          const theirs = before.filter((item) => item.uri === song && mine.has(item.key));
          const copies = after.filter((item) => item.uri === song);
          expect(copies.length, `round ${round}, pass ${step}: ${song}`).toBeGreaterThanOrEqual(theirs.length);
          // Spotify adds the copies that stay of a song one of whose copies
          // is taken out again, as new items: the user's are among them.
          const lost = theirs.filter((item) => !stayed.has(item.key));
          lost.forEach((item) => mine.delete(item.key));
          copies.filter((item) => !was.has(item.key)).slice(0, lost.length).forEach((item) => mine.add(item.key));
        }
      }
    }
    expect(removedByJob).toBeGreaterThan(20);
  });
});

describe("a managed playlist on Spotify with duplicates tidied", () => {
  const tidied = (mode: "apply" | "suggest") => job({ tidy: { dedupe: { mode, keep: ["first-added"] } } });

  // Whichever copy dedupe keeps, one of them was the user's: the one that
  // stays stands for their song from then on, and the job owns nothing of it.
  it.each([
    ["before", "aab"],
    ["after", "aba"],
  ] as const)("owns nothing of a song the user put in again %s the job's copy", async (_, edited) => {
    const { fake, client, uri, now, native, source } = spotifyWorld({ src: "ab" });
    const j = tidied("apply");
    const first = await pass(client, j, emptyJobState());
    const p = first.state.playlistId!;
    fake.editItems(native(p), (items) => (edited === "aab" ? [uri("a"), ...items] : [...items, uri("a")]));
    expect(now(p)).toBe(edited);

    const second = await pass(client, j, first.state, at(1));
    expect(now(p)).toBe("ab");
    expect(second.state.owned.map((entry) => entry.trackId)).toEqual([tagId("spotify", "b")]);

    source("b");
    const third = await pass(client, j, second.state, at(2));
    expect(now(p)).toBe("ab");
    expect(third.result).toMatchObject({ removed: 0, dismissed: 0 });
  });

  it("owns nothing of a song whose duplicate it took out when a suggestion is accepted", async () => {
    const { fake, client, uri, now, native, source } = spotifyWorld({ src: "ab" });
    const j = tidied("suggest");
    const first = await pass(client, j, emptyJobState());
    const p = first.state.playlistId!;
    fake.editItems(native(p), (items) => [...items, uri("a")]);
    const second = await pass(client, j, first.state, at(1));

    const accepted = await acceptSuggestions(client, j, second.state, "all", at(2));
    expect(now(p)).toBe("ab");
    expect(accepted.state.owned.map((entry) => entry.trackId)).toEqual([tagId("spotify", "b")]);

    source("b");
    await pass(client, j, accepted.state, at(3));
    expect(now(p)).toBe("ab");
  });

  it("finds its copies by date when a suggestion is accepted later", async () => {
    const { fake, client, uri, now, native, source } = spotifyWorld({ src: "ab" });
    const j = tidied("suggest");
    const first = await pass(client, j, emptyJobState());
    const p = first.state.playlistId!;
    fake.editItems(native(p), (items) => [...items, uri("a")]);
    const second = await pass(client, j, first.state, at(1));
    expect(second.state.suggestions).toHaveLength(1);
    // Meanwhile the user moves the job's copy to the end: the job's is "a#2"
    // now, and the user's goes by the name the job's had.
    fake.editItems(native(p), ([a, ...rest]) => [...rest, a!]);
    expect(now(p)).toBe("baa");

    // The suggestion takes out "a#2", a copy of a as it said: now the job's.
    const accepted = await acceptSuggestions(client, j, second.state, "all", at(2));
    expect(accepted.applied).toBe(1);
    expect(now(p)).toBe("ba");
    expect(accepted.state.owned.map((entry) => entry.trackId)).toEqual([tagId("spotify", "b")]);

    source("b");
    await pass(client, j, accepted.state, at(3));
    expect(now(p)).toBe("ba");
  });
});

describe("a managed playlist on Spotify, mirroring the recipe", () => {
  it("is still made to equal the recipe, in its order", async () => {
    const { fake, client, uri, now, native, source } = spotifyWorld({ src: "abc" });
    const j = job({ edits: "mirror" });
    const first = await pass(client, j, emptyJobState());
    const p = first.state.playlistId!;
    fake.editItems(native(p), (items) => [uri("d"), items[2]!, items[0]!, uri("a")]);
    expect(now(p)).toBe("dcaa");
    source("cab");

    const second = await pass(client, j, first.state, at(1));

    expect(now(p)).toBe("cab");
    expect(second.state.owned.map((entry) => entry.trackId)).toEqual(
      ["c", "a", "b"].map((letter) => tagId("spotify", letter)),
    );
  });
});
