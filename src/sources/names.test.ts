import { describe, expect, it } from "vitest";
import { sourcesOffering } from "./names.js";

describe("sourcesOffering", () => {
  it("lists the sources with a capability", () => {
    expect(sourcesOffering("similarSongs")).toEqual(["lastfm", "listenbrainz"]);
    expect(sourcesOffering("similarArtists")).toEqual(["lastfm", "listenbrainz"]);
    expect(sourcesOffering("recordingIds")).toEqual(["musicbrainz"]);
  });
});
