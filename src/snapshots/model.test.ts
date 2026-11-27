import { describe, expect, it } from "vitest";

import { addVersion, markDeleted, sameContent, type ListKey } from "./model.js";

const KEY: ListKey = { service: "qobuz", kind: "playlist", id: "qobuz:1" };
const read = (at: string, name: string, ids: string[], songs = {}) => ({ at, name, ids, songs });

describe("versions", () => {
  it("adds a version only when the name or the ordered songs changed", () => {
    const first = addVersion(undefined, KEY, read("2026-11-01T10:00:00.000Z", "Mix", ["qobuz:1", "qobuz:2"]));
    expect(first.added).toBe(true);
    expect(first.history.key).toEqual(KEY);

    const same = addVersion(first.history, KEY, read("2026-11-02T10:00:00.000Z", "Mix", ["qobuz:1", "qobuz:2"]));
    expect(same.added).toBe(false);
    expect(same.history.versions).toHaveLength(1);

    const reordered = addVersion(same.history, KEY, read("2026-11-03T10:00:00.000Z", "Mix", ["qobuz:2", "qobuz:1"]));
    expect(reordered.added).toBe(true);
    const renamed = addVersion(reordered.history, KEY, read("2026-11-04T10:00:00.000Z", "Mix 2", ["qobuz:2", "qobuz:1"]));
    expect(renamed.added).toBe(true);
    const copy = addVersion(renamed.history, KEY, read("2026-11-05T10:00:00.000Z", "Mix 2", ["qobuz:2", "qobuz:1", "qobuz:1"]));
    expect(copy.added).toBe(true);
    expect(copy.history.versions.map((v) => v.at)).toEqual([
      "2026-11-01T10:00:00.000Z",
      "2026-11-03T10:00:00.000Z",
      "2026-11-04T10:00:00.000Z",
      "2026-11-05T10:00:00.000Z",
    ]);
  });

  it("refuses a read earlier than the newest version", () => {
    const first = addVersion(undefined, KEY, read("2026-11-05T10:00:00.000Z", "Mix", ["qobuz:1"]));
    expect(() => addVersion(first.history, KEY, read("2026-11-04T10:00:00.000Z", "Mix", ["qobuz:2"]))).toThrow();
  });

  it("keeps the songs' names for every id a version holds", () => {
    const a = addVersion(
      undefined,
      KEY,
      read("2026-11-01T10:00:00.000Z", "Mix", ["qobuz:1", "qobuz:2"], {
        "qobuz:1": { title: "One", artist: "A" },
        "qobuz:2": { title: "Two", artist: "B" },
      }),
    );
    const b = addVersion(
      a.history,
      KEY,
      read("2026-11-02T10:00:00.000Z", "Mix", ["qobuz:1", "qobuz:3"], {
        "qobuz:1": { title: "One (Remaster)", artist: "A" },
        "qobuz:3": { title: "Three", artist: "C" },
      }),
    );
    expect(b.history.songs).toEqual({
      "qobuz:1": { title: "One (Remaster)", artist: "A" },
      "qobuz:2": { title: "Two", artist: "B" },
      "qobuz:3": { title: "Three", artist: "C" },
    });
  });

  it("sameContent compares name and ordered ids, never a deleted version", () => {
    const v = { at: "2026-11-01T10:00:00.000Z", name: "Mix", ids: ["a", "b"] };
    expect(sameContent(v, { name: "Mix", ids: ["a", "b"] })).toBe(true);
    expect(sameContent(v, { name: "mix", ids: ["a", "b"] })).toBe(false);
    expect(sameContent(v, { name: "Mix", ids: ["b", "a"] })).toBe(false);
    expect(sameContent({ ...v, ids: [], deleted: true }, { name: "Mix", ids: [] })).toBe(false);
  });

  it("markDeleted appends a deleted version with the newest name, once; a later read may follow", () => {
    const first = addVersion(undefined, KEY, read("2026-11-01T10:00:00.000Z", "Mix", ["qobuz:1"])).history;
    const gone = markDeleted(first, "2026-11-02T10:00:00.000Z");
    expect(gone.versions[1]).toEqual({ at: "2026-11-02T10:00:00.000Z", name: "Mix", ids: [], deleted: true });
    expect(markDeleted(gone, "2026-11-03T10:00:00.000Z")).toBe(gone);
    const back = addVersion(gone, KEY, read("2026-11-04T10:00:00.000Z", "Mix", ["qobuz:1"]));
    expect(back.added).toBe(true);
    expect(back.history.versions).toHaveLength(3);
  });

  it("an equal read still repairs the song info", () => {
    const first = addVersion(undefined, KEY, read("2026-11-01T10:00:00.000Z", "Mix", ["qobuz:1"])).history;
    const filled = addVersion(first, KEY, read("2026-11-02T10:00:00.000Z", "Mix", ["qobuz:1"], { "qobuz:1": { title: "Fixed" } }));
    expect(filled.added).toBe(false);
    expect(filled.history.songs).toEqual({ "qobuz:1": { title: "Fixed" } });
    expect(filled.history.versions).toHaveLength(1);
    const changed = addVersion(filled.history, KEY, read("2026-11-03T10:00:00.000Z", "Mix", ["qobuz:1"], { "qobuz:1": { title: "Fixed", artist: "A" } }));
    expect(changed.history.songs["qobuz:1"]).toEqual({ title: "Fixed", artist: "A" });
    const same = addVersion(changed.history, KEY, read("2026-11-04T10:00:00.000Z", "Mix", ["qobuz:1"], { "qobuz:1": { title: "Fixed", artist: "A" } }));
    expect(same.history).toBe(changed.history);
    expect(addVersion(changed.history, KEY, read("2026-11-04T10:00:00.000Z", "Mix", ["qobuz:1"])).history).toBe(changed.history);
  });

  it("refuses a time that is not a date", () => {
    expect(() => addVersion(undefined, KEY, read("yesterday", "Mix", ["qobuz:1"]))).toThrow('A version needs a time: got "yesterday"');
    const h = addVersion(undefined, KEY, read("2026-11-01T10:00:00.000Z", "Mix", ["qobuz:1"])).history;
    expect(() => markDeleted(h, "soon")).toThrow('A version needs a time: got "soon"');
  });

  it("records the account when a history is made and never changes it", () => {
    const first = addVersion(undefined, KEY, { ...read("2026-11-01T10:00:00.000Z", "Mix", ["qobuz:1"]), account: "qobuz:alice" });
    expect(first.history.account).toBe("qobuz:alice");
    const second = addVersion(first.history, KEY, { ...read("2026-11-02T10:00:00.000Z", "Mix", ["qobuz:2"]), account: "qobuz:bob" });
    expect(second.history.account).toBe("qobuz:alice");
    expect(markDeleted(second.history, "2026-11-03T10:00:00.000Z").account).toBe("qobuz:alice");
    expect(addVersion(undefined, KEY, read("2026-11-01T10:00:00.000Z", "Mix", [])).history).not.toHaveProperty("account");
  });
});
