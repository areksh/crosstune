import { describe, expect, it } from "vitest";

import { publicMusicbrainz, readMusicbrainz } from "./settings.js";

describe("musicbrainz settings", () => {
  it("reads a missing section as off", () => expect(readMusicbrainz(undefined)).toEqual({ config: undefined, problems: [] }));
  it("reads an empty object as on", () => expect(readMusicbrainz({}).config).toEqual({}));
  it("ignores a section that is not an object", () => {
    const read = readMusicbrainz("x");
    expect(read.config).toBeUndefined();
    expect(read.problems).toHaveLength(1);
    expect(read.problems[0]).toMatch(/^The musicbrainz settings are ignored: /);
  });
  it("shows on or off", () => {
    expect(publicMusicbrainz({})).toEqual({ on: true });
    expect(publicMusicbrainz(undefined)).toEqual({ on: false });
  });
});
