import { describe, expect, it } from "vitest";

import { fellBackLine, serveStart } from "./serve-options.js";

const saved = { port: 4567, openBrowser: true };

describe("serveStart", () => {
  it("uses the saved port and may fall back from it", () => {
    expect(serveStart({}, saved)).toEqual({ port: 4567, fallbackPort: true, open: true });
    expect(serveStart({}, { port: 0, openBrowser: false })).toEqual({ port: 0, fallbackPort: true, open: false });
  });

  it("lets the flags win, and an explicit port never falls back", () => {
    expect(serveStart({ port: 5000, open: false }, saved)).toEqual({ port: 5000, fallbackPort: false, open: false });
    expect(serveStart({ open: true }, { port: 1, openBrowser: false }).open).toBe(true);
  });
});

describe("fellBackLine", () => {
  it("names the wanted port and the address", () => {
    expect(fellBackLine(4567, "http://127.0.0.1:5")).toBe(
      "Port 4567 is in use, so the web UI is on http://127.0.0.1:5 this time.",
    );
  });
});
