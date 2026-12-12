import { describe, expect, it } from "vitest";
import { playable } from "./playable.js";

describe("playable", () => {
  it("plays a Qobuz song", () => {
    expect(playable({ id: "qobuz:1" })).toBe(true);
    expect(playable({ id: "qobuz:1", streamable: true })).toBe(true);
  });
  it("does not play a song Qobuz says is not streamable", () => {
    expect(playable({ id: "qobuz:1", streamable: false })).toBe(false);
  });
  it("does not play TIDAL or Spotify songs", () => {
    expect(playable({ id: "tidal:1" })).toBe(false);
    expect(playable({ id: "spotify:abc" })).toBe(false);
  });
  it("does not play something that is not an id", () => {
    expect(playable({ id: "nonsense" })).toBe(false);
  });
});
