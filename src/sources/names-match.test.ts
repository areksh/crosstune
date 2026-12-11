import { describe, expect, it } from "vitest";

import { sameName } from "./names-match.js";

describe("sameName", () => {
  it("ignores case and accents", () => expect(sameName("sigur ros", "Sigur Rós")).toBe(true));
  it("collapses and trims spaces", () => expect(sameName("  Massive   Attack ", "massive attack")).toBe(true));
  it("keeps words", () => expect(sameName("The Beatles", "Beatles")).toBe(false));
  it("folds compatibility forms", () => expect(sameName("ＡＢＣ", "abc")).toBe(true));
  it("tells different names apart", () => expect(sameName("AC/DC", "ACDC")).toBe(false));
});
