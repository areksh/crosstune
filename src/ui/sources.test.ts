import { describe, expect, it } from "vitest";
import { listenbrainzStateLine, similarMark, suggestOptionText } from "./sources.js";

describe("sources on the page", () => {
  it("words ListenBrainz's state", () => {
    expect(listenbrainzStateLine({})).toBe("On, no token");
    expect(listenbrainzStateLine({ user: "rj", tokenEnds: "abcd" })).toBe("On, signed in as rj (token ...abcd)");
    expect(listenbrainzStateLine({ tokenEnds: "abcd" })).toBe("On, token saved (token ...abcd)");
  });

  it("marks the sources a select cannot use", () => {
    const on = { lastfm: true, listenbrainz: false };
    expect(similarMark("lastfm", on, [])).toBe("");
    expect(similarMark("listenbrainz", on, [])).toBe(" (off)");
    expect(similarMark("listenbrainz", { lastfm: false, listenbrainz: true }, [])).toBe("");
    expect(similarMark("tidal", on, ["tidal"])).toBe("");
    expect(similarMark("qobuz", on, ["tidal"])).toBe(" (not connected)");
  });

  it("marks an off source in the Suggest songs select", () => {
    expect(suggestOptionText("listenbrainz", false)).toBe("ListenBrainz (off)");
    expect(suggestOptionText("lastfm", true)).toBe("Last.fm");
  });
});
