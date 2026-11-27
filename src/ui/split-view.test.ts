import { describe, expect, it } from "vitest";
import { SPLIT_WAYS } from "../features/split.js";
import type { PlaylistId } from "../services/ids.js";
import {
  afterSave,
  byFrom,
  leftOutLine,
  notCopiedLine,
  partLine,
  saveLabel,
  toSend,
  unknownLine,
  wayLabel,
  type RowSaved,
} from "./split-view.js";

const fields = { way: "decade", top: "10", rest: true, minutes: "60", tracks: "50" };

describe("wayLabel", () => {
  it("names every way of splitting", () => {
    expect(SPLIT_WAYS.map(wayLabel)).toEqual([
      "By decade",
      "By genre",
      "By artist",
      "By year added",
      "By quality",
      "Into parts of a length",
      "Into parts of a number of songs",
    ]);
  });
});

describe("byFrom", () => {
  it("reads the fields the way needs", () => {
    expect(byFrom({ ...fields, way: "genre" })).toEqual({ way: "genre" });
    expect(byFrom({ ...fields, way: "artist", top: "5", rest: false })).toEqual({ way: "artist", top: 5, rest: false });
    expect(byFrom({ ...fields, way: "length", minutes: " 90 " })).toEqual({ way: "length", minutes: 90 });
    expect(byFrom({ ...fields, way: "count", tracks: "25" })).toEqual({ way: "count", tracks: 25 });
  });

  it("refuses a bad number with the message to show", () => {
    expect(() => byFrom({ ...fields, way: "artist", top: "0" })).toThrow("Top must be a whole number from 1 to 50.");
    expect(() => byFrom({ ...fields, way: "artist", top: "51" })).toThrow("Top must be a whole number from 1 to 50.");
    expect(() => byFrom({ ...fields, way: "length", minutes: "1.5" })).toThrow(
      "Minutes must be a whole number from 1 to 1440.",
    );
    expect(() => byFrom({ ...fields, way: "length", minutes: "" })).toThrow(
      "Minutes must be a whole number from 1 to 1440.",
    );
    expect(() => byFrom({ ...fields, way: "count", tracks: "10001" })).toThrow(
      "Songs must be a whole number from 1 to 10000.",
    );
  });

  it("ignores the fields of other ways", () => {
    expect(byFrom({ ...fields, way: "decade", top: "nonsense" })).toEqual({ way: "decade" });
  });
});

describe("partLine", () => {
  it("gives the songs and the length as hours and minutes", () => {
    expect(partLine({ count: 12, seconds: 48 * 60 })).toBe("12 songs, 0:48");
    expect(partLine({ count: 40, seconds: 3600 * 3 + 5 * 60 })).toBe("40 songs, 3:05");
    expect(partLine({ count: 1, seconds: 0 })).toBe("1 song, 0:00");
  });
});

describe("saveLabel", () => {
  it("counts the playlists", () => {
    expect(saveLabel(0)).toBe("Nothing to create");
    expect(saveLabel(1)).toBe("Create 1 playlist");
    expect(saveLabel(3)).toBe("Create 3 playlists");
  });
});

describe("unknownLine", () => {
  it("says what the unknown songs lack", () => {
    expect(unknownLine({ way: "decade" }, 2)).toBe("2 songs have no decade and are in the last playlist.");
    expect(unknownLine({ way: "genre" }, 3)).toBe("3 songs have no genre and are in the last playlist.");
    expect(unknownLine({ way: "year-added" }, 4)).toBe("4 songs have no year and are in the last playlist.");
    expect(unknownLine({ way: "quality" }, 5)).toBe("5 songs have no known quality and are in the last playlist.");
  });

  it("speaks of one song as one", () => {
    expect(unknownLine({ way: "decade" }, 1)).toBe("1 song has no decade and is in the last playlist.");
  });
});

describe("leftOutLine and notCopiedLine", () => {
  it("count the songs in no part", () => {
    expect(leftOutLine(1)).toBe("1 song by another artist, or none, is left out.");
    expect(leftOutLine(3)).toBe("3 songs by other artists, or none, are left out.");
    expect(notCopiedLine(1)).toBe("1 local file is left out: it cannot be added to a playlist.");
    expect(notCopiedLine(2)).toBe("2 local files are left out: they cannot be added to a playlist.");
  });
});

const todo: RowSaved = { kind: "todo" };
const p1 = "qobuz:1" as PlaylistId;
const p2 = "qobuz:2" as PlaylistId;
const p3 = "qobuz:3" as PlaylistId;

describe("afterSave", () => {
  it("marks every row that was sent and made", () => {
    const rows = [
      { saved: todo, sent: "Mix: 1990s" },
      { saved: todo, sent: "Mix: 2000s" },
    ];
    const result = {
      made: [
        { name: "Mix: 1990s", playlistId: p1, count: 2 },
        { name: "Mix: 2000s", playlistId: p2, count: 1 },
      ],
      failed: [],
    };
    expect(afterSave(rows, result)).toEqual([
      { kind: "made", playlistId: p1, name: "Mix: 1990s" },
      { kind: "made", playlistId: p2, name: "Mix: 2000s" },
    ]);
  });

  it("leaves a row that failed and was never created to be sent again", () => {
    const rows = [
      { saved: todo, sent: "A" },
      { saved: todo, sent: "B" },
      { saved: todo, sent: "C" },
    ];
    const result = {
      made: [
        { name: "A", playlistId: p1, count: 1 },
        { name: "C", playlistId: p3, count: 1 },
      ],
      failed: [{ name: "B", error: "name too long" }],
    };
    expect(afterSave(rows, result)).toEqual([
      { kind: "made", playlistId: p1, name: "A" },
      todo,
      { kind: "made", playlistId: p3, name: "C" },
    ]);
  });

  it("marks a row made but not filled, with its playlist and the error", () => {
    const rows = [
      { saved: todo, sent: "A" },
      { saved: todo, sent: "B" },
    ];
    const result = {
      made: [{ name: "A", playlistId: p1, count: 1 }],
      failed: [{ name: "B", error: "add failed", playlistId: p2 }],
    };
    expect(afterSave(rows, result)).toEqual([
      { kind: "made", playlistId: p1, name: "A" },
      { kind: "unfilled", playlistId: p2, name: "B", error: "add failed" },
    ]);
  });

  it("matches a row by the name it was sent with, not one it was not sent with", () => {
    const rows = [
      { saved: todo, sent: "  Renamed  " },
      // Not sent, though renamed after the press to the made one's name.
      { saved: todo },
    ];
    const result = { made: [{ name: "Renamed", playlistId: p1, count: 3 }], failed: [] };
    expect(afterSave(rows, result)).toEqual([{ kind: "made", playlistId: p1, name: "Renamed" }, todo]);
  });

  it("keeps a row made by an earlier save as it was", () => {
    const made: RowSaved = { kind: "made", playlistId: p1, name: "A" };
    const unfilled: RowSaved = { kind: "unfilled", playlistId: p2, name: "B", error: "add failed" };
    const rows = [{ saved: made }, { saved: unfilled }, { saved: todo, sent: "C" }];
    const result = { made: [{ name: "C", playlistId: p3, count: 1 }], failed: [] };
    expect(afterSave(rows, result)).toEqual([made, unfilled, { kind: "made", playlistId: p3, name: "C" }]);
  });
});

describe("toSend", () => {
  const made: RowSaved = { kind: "made", playlistId: p1, name: "A" };
  const unfilled: RowSaved = { kind: "unfilled", playlistId: p2, name: "B", error: "add failed" };

  it("sends only the ticked rows never made, whatever is ticked or typed in the others", () => {
    const rows = [
      { saved: made, ticked: true, name: "A again" },
      { saved: todo, ticked: true, name: "C" },
      { saved: unfilled, ticked: true, name: "" },
      { saved: todo, ticked: false, name: "D" },
    ];
    expect(toSend(rows)).toEqual({ send: [1], label: "Create 1 playlist", disabled: false, unnamed: false });
  });

  it("offers nothing once every row is made", () => {
    const rows = [
      { saved: made, ticked: true, name: "A" },
      { saved: unfilled, ticked: true, name: "B" },
    ];
    expect(toSend(rows)).toEqual({ send: [], label: "Nothing to create", disabled: true, unnamed: false });
  });

  it("is off while a row to send has no name", () => {
    const rows = [
      { saved: todo, ticked: true, name: "  " },
      { saved: todo, ticked: true, name: "B" },
    ];
    expect(toSend(rows)).toEqual({ send: [0, 1], label: "Create 2 playlists", disabled: true, unnamed: true });
  });
});
