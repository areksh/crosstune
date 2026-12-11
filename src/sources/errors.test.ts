import { describe, expect, it } from "vitest";
import { SourceError, sourceError, STOPS_EVERY_QUESTION } from "./errors.js";

describe("sourceError", () => {
  it("says a fixed sentence naming the source", () => {
    expect(sourceError("listenbrainz", "bad-credentials").message).toBe("ListenBrainz refused the token.");
    expect(sourceError("lastfm", "bad-credentials").message).toBe("Last.fm refused the API key.");
    expect(sourceError("musicbrainz", "bad-credentials").message).toBe("MusicBrainz refused the request.");
    expect(sourceError("musicbrainz", "unavailable").message).toBe("MusicBrainz is not answering just now.");
    expect(sourceError("lastfm", "rate-limited").message).toBe("Last.fm asked us to slow down.");
  });

  it("carries the source and kind", () => {
    const e = sourceError("lastfm", "no-user");
    expect(e).toBeInstanceOf(SourceError);
    expect(e).toMatchObject({ source: "lastfm", kind: "no-user", name: "SourceError" });
  });
});

describe("STOPS_EVERY_QUESTION", () => {
  it("is every kind but not-found", () => {
    expect(STOPS_EVERY_QUESTION.has("not-found")).toBe(false);
    for (const kind of ["bad-credentials", "pro-required", "no-user", "rate-limited", "unavailable"] as const) {
      expect(STOPS_EVERY_QUESTION.has(kind)).toBe(true);
    }
  });
});
