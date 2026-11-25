/**
 * Finding and carrying a job's copies by song and date, with what the fake
 * Spotify never makes: several items added in one request, sharing a date.
 */

import { describe, expect, it } from "vitest";

import { tagId, type EntryId, type TrackId } from "../services/ids.js";
import type { OwnedEntry } from "./model.js";
import { carryOwned, findOwned } from "./ownership.js";
import type { PresentEntry } from "./reconcile.js";

const track = (letter: string) => tagId<TrackId>("spotify", letter);

/** A read: "a@1" is a copy of a added at second 1, named as Spotify counts it. */
function read(...items: string[]): PresentEntry[] {
  const copies = new Map<string, number>();
  return items.map((item) => {
    const [letter, second] = item.split("@") as [string, string];
    const copy = (copies.get(letter) ?? 0) + 1;
    copies.set(letter, copy);
    return {
      playlistTrackId: tagId<EntryId>("spotify", `${letter}#${copy}`),
      trackId: track(letter),
      addedAt: `2026-11-01T00:00:0${second}Z`,
    };
  });
}

const own = (entries: readonly PresentEntry[]): OwnedEntry[] => entries.map((entry) => ({ ...entry }));
const names = (owned: readonly OwnedEntry[]) => owned.map((entry) => String(entry.playlistTrackId));

describe("findOwned", () => {
  it("takes the last copies of a date it holds fewer of than the playlist", () => {
    const before = read("a@1", "b@1");
    const now = read("a@1", "b@1", "a@1");
    expect(names(findOwned(own(before.slice(0, 1)), now))).toEqual(["spotify:a#2"]);
  });

  it("owns as many copies of a date as are left", () => {
    const owned = own(read("a@1", "a@1"));
    const found = findOwned(owned, read("a@1", "b@2"));
    expect(names(found)).toEqual(["spotify:a#1", "spotify:a#2~gone"]);
  });

  it("does not let a name kept from before take a copy known by its date", () => {
    const stored: OwnedEntry[] = [
      { playlistTrackId: tagId("spotify", "a#1"), trackId: track("a") },
      { playlistTrackId: tagId("spotify", "a#9"), trackId: track("a"), addedAt: "2026-11-01T00:00:01Z" },
    ];
    expect(names(findOwned(stored, read("a@1")))).toEqual(["spotify:a#1~gone", "spotify:a#1"]);
  });
});

describe("carryOwned", () => {
  it("keeps the copies Spotify added again when all of them were the job's", () => {
    const before = read("a@1", "a@1", "b@1");
    const after = read("a@5", "b@1");
    const carried = carryOwned(own(before), before, after, { removed: [before[1]!.playlistTrackId], added: [] });
    expect(carried.map((entry) => entry.addedAt)).toEqual(["2026-11-01T00:00:05Z", "2026-11-01T00:00:01Z"]);
  });

  it("gives up the copies Spotify added again when one of them was the user's", () => {
    const before = read("a@1", "a@2", "a@1");
    const after = read("a@5", "a@5");
    const owned = own([before[0]!, before[2]!]);
    const carried = carryOwned(owned, before, after, { removed: [before[2]!.playlistTrackId], added: [] });
    expect(carried).toEqual([]);
  });

  it("owns what it added, and not a copy of the same song somebody else added meanwhile", () => {
    const before = read("b@1");
    expect(names(carryOwned([], before, read("b@1", "a@3"), { removed: [], added: [{ trackId: track("a"), owned: true }] }))).toEqual([
      "spotify:a#1",
    ]);
    expect(
      carryOwned([], before, read("b@1", "a@3", "a@4"), { removed: [], added: [{ trackId: track("a"), owned: true }] }),
    ).toEqual([]);
  });
});
