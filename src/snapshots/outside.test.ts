import { describe, expect, it } from "vitest";

import type { HistoryEntry, Operation } from "../features/history.js";
import type { AnyId, PlaylistId } from "../services/ids.js";
import { addVersion, markDeleted, type ListHistory, type ListKey } from "./model.js";
import { changedOutside } from "./outside.js";

const PLAYLIST: ListKey = { service: "spotify", kind: "playlist", id: "spotify:p1" };
const FAVOURITES: ListKey = { service: "tidal", kind: "favourite-tracks", id: "" };

function historyOf(key: ListKey, reads: [string, string[]][]): ListHistory {
  let history: ListHistory | undefined;
  for (const [at, ids] of reads) {
    history = addVersion(history, key, { at, name: "Mix", ids, songs: {} }).history;
  }
  return history!;
}

const entry = (at: string, ops: Operation[], extra: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id: "abcd1234",
  at,
  tool: "x",
  source: "cli",
  label: "x",
  ops,
  ...extra,
});

const added = (playlistId: string): Operation => ({ kind: "add-tracks", playlistId: playlistId as PlaylistId, entries: [] });

describe("changedOutside", () => {
  const history = historyOf(PLAYLIST, [
    ["2026-11-01T04:30:00.000Z", ["spotify:a"]],
    ["2026-11-02T04:30:00.000Z", ["spotify:a", "spotify:b"]],
    ["2026-11-03T04:30:00.000Z", ["spotify:b"]],
  ]);

  it("names every version after the first when History holds nothing", () => {
    expect(changedOutside(history, [])).toEqual([
      { at: "2026-11-02T04:30:00.000Z", previous: "2026-11-01T04:30:00.000Z" },
      { at: "2026-11-03T04:30:00.000Z", previous: "2026-11-02T04:30:00.000Z" },
    ]);
  });

  it("does not name a version crosstune wrote between the two reads", () => {
    const entries = [entry("2026-11-01T20:00:00.000Z", [added("spotify:p1")])];
    expect(changedOutside(history, entries).map((c) => c.at)).toEqual(["2026-11-03T04:30:00.000Z"]);
  });

  it("counts an entry at the later read's own time, and not one at the earlier read's", () => {
    expect(changedOutside(history, [entry("2026-11-02T04:30:00.000Z", [added("spotify:p1")])]).map((c) => c.at)).toEqual([
      "2026-11-03T04:30:00.000Z",
    ]);
    expect(changedOutside(history, [entry("2026-11-01T04:30:00.000Z", [added("spotify:p1")])]).map((c) => c.at)).toEqual([
      "2026-11-02T04:30:00.000Z",
      "2026-11-03T04:30:00.000Z",
    ]);
  });

  it("ignores an entry that wrote to another playlist", () => {
    expect(changedOutside(history, [entry("2026-11-01T20:00:00.000Z", [added("spotify:other")])])).toHaveLength(2);
  });

  it("counts any operation that names the playlist, and an entry that failed part-way", () => {
    const ops: Operation[] = [
      { kind: "update-playlist", playlistId: "spotify:p1" as PlaylistId, before: {}, after: { name: "x" } },
      { kind: "move-tracks", playlistId: "spotify:p1" as PlaylistId, playlistTrackIds: [], insertBefore: 0 },
      { kind: "remove-tracks", playlistId: "spotify:p1" as PlaylistId, entries: [] },
      { kind: "create-playlist", playlistId: "spotify:p1" as PlaylistId, name: "x" },
      { kind: "delete-playlist", playlistId: "spotify:p1" as PlaylistId, name: "x", trackIds: [] },
    ];
    for (const op of ops) {
      expect(changedOutside(history, [entry("2026-11-01T20:00:00.000Z", [op])]).map((c) => c.at)).toEqual(["2026-11-03T04:30:00.000Z"]);
    }
    expect(changedOutside(history, [entry("2026-11-01T20:00:00.000Z", [added("spotify:p1")], { error: "failed part-way" })])).toHaveLength(1);
  });

  it("counts a managed playlist's own writes (a job's entry)", () => {
    const job = entry("2026-11-02T12:00:00.000Z", [added("spotify:p1")], { tool: "jobs", source: "cli" });
    expect(changedOutside(history, [job]).map((c) => c.at)).toEqual(["2026-11-02T04:30:00.000Z"]);
  });

  it("names a deleted version when no entry deleted the playlist", () => {
    const gone = markDeleted(history, "2026-11-04T04:30:00.000Z");
    expect(changedOutside(gone, [entry("2026-11-03T20:00:00.000Z", [{ kind: "delete-playlist", playlistId: "spotify:p1" as PlaylistId, name: "Mix", trackIds: [] }])]).map((c) => c.at)).toEqual([
      "2026-11-02T04:30:00.000Z",
      "2026-11-03T04:30:00.000Z",
    ]);
    expect(changedOutside(gone, []).map((c) => c.at)).toContain("2026-11-04T04:30:00.000Z");
  });

  it("matches a favourites list by kind and service", () => {
    const favs = historyOf(FAVOURITES, [
      ["2026-11-01T04:30:00.000Z", ["tidal:1"]],
      ["2026-11-02T04:30:00.000Z", ["tidal:1", "tidal:2"]],
    ]);
    const op = (kind: "add-favourites" | "remove-favourites", type: "tracks" | "albums", id: string): Operation => ({ kind, type, ids: [id as AnyId] });
    expect(changedOutside(favs, [entry("2026-11-01T20:00:00.000Z", [op("add-favourites", "tracks", "tidal:2")])])).toEqual([]);
    expect(changedOutside(favs, [entry("2026-11-01T20:00:00.000Z", [op("remove-favourites", "tracks", "tidal:2")])])).toEqual([]);
    expect(changedOutside(favs, [entry("2026-11-01T20:00:00.000Z", [op("add-favourites", "albums", "tidal:2")])])).toHaveLength(1);
    expect(changedOutside(favs, [entry("2026-11-01T20:00:00.000Z", [op("add-favourites", "tracks", "qobuz:2")])])).toHaveLength(1);
    expect(changedOutside(favs, [entry("2026-11-01T20:00:00.000Z", [{ kind: "add-tracks", playlistId: "tidal:p" as PlaylistId, entries: [] }])])).toHaveLength(1);
  });

  it("is empty for a history of one version", () => {
    expect(changedOutside(historyOf(PLAYLIST, [["2026-11-01T04:30:00.000Z", []]]), [])).toEqual([]);
  });

  it("ends the window of the newest version when its list was read, not when the capture began", () => {
    const h = historyOf(PLAYLIST, [
      ["2026-11-01T04:30:00.000Z", ["a"]],
      ["2026-11-02T04:30:00.000Z", ["a", "b"]],
    ]);
    const during = entry("2026-11-02T04:30:00.500Z", [added("spotify:p1")]);
    expect(changedOutside(h, [during])).toHaveLength(1);
    expect(changedOutside(h, [during], new Date("2026-11-02T04:30:01.000Z"))).toEqual([]);
    expect(changedOutside(h, [entry("2026-11-02T04:30:02.000Z", [added("spotify:p1")])], new Date("2026-11-02T04:30:01.000Z"))).toHaveLength(1);
  });
});
