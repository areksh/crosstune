import { describe, expect, it } from "vitest";

import { takeWords } from "./song-text.js";

describe("takeWords", () => {
  it("finds take words", () => expect(takeWords("Song (Live) - Radio Edit")).toEqual(["live", "edit"]));
  it("does not see a take in an ordinary word", () => expect(takeWords("Live Forever")).toEqual([]));
  it("does not see a take in a word that merely contains one", () => {
    expect(takeWords("Song (Remixed Hits)")).toEqual([]);
    expect(takeWords("Song - Remix")).toEqual(["remix"]);
  });
});
