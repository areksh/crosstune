import { describe, expect, it } from "vitest";
import { SPLIT_WAYS } from "../features/split.js";
import { byFrom, partLine, saveLabel, unknownLine, wayLabel } from "./split-view.js";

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
  });
});
