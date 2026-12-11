import { describe, expect, it } from "vitest";

import { suggestClient } from "./suggest-choice.js";

const client = { similarTracks: async () => undefined, hasTracks: () => false };

describe("suggestClient", () => {
  it("answers with the chosen source", () => {
    expect(suggestClient("listenbrainz", (name) => (name === "listenbrainz" ? client : undefined))).toBe(client);
  });
  it("names how to turn the chosen source on, never falling back", () => {
    expect(() => suggestClient("lastfm", (name) => (name === "listenbrainz" ? client : undefined))).toThrow(
      "Last.fm is off. Turn it on with: crosstune settings lastfm <username> <api-key>",
    );
    expect(() => suggestClient("listenbrainz", () => undefined)).toThrow(
      "ListenBrainz is off. Turn it on with: crosstune settings listenbrainz on",
    );
  });
});
