import { describe, expect, it } from "vitest";

import { SettingsError } from "../settings/model.js";
import { checkListenbrainz, publicListenbrainz, readListenbrainz } from "./settings.js";

const TOKEN = "01234567-89ab-cdef-0123-456789abcdef";

describe("listenbrainz settings", () => {
  it("accepts an empty section (no token)", () => expect(checkListenbrainz({})).toEqual({}));
  it("accepts and trims a token and keeps the user", () =>
    expect(checkListenbrainz({ token: ` ${TOKEN} `, user: "rj" })).toEqual({ token: TOKEN, user: "rj" }));
  it("refuses a bad token without quoting it", () => {
    const bad = "not-a-token-secret";
    let message = "";
    try {
      checkListenbrainz({ token: bad });
    } catch (e) {
      expect(e).toBeInstanceOf(SettingsError);
      message = (e as Error).message;
    }
    expect(message).toBe("The ListenBrainz token is the 36-character User Token from listenbrainz.org/settings");
    expect(message).not.toContain(bad);
  });
  it("refuses a section that is not an object", () => expect(() => checkListenbrainz("x")).toThrow(SettingsError));
  it("reads a missing section as off", () => expect(readListenbrainz(undefined)).toEqual({ config: undefined, problems: [] }));
  it("reports a bad section as off, without its value", () => {
    const read = readListenbrainz({ token: "short" });
    expect(read.config).toBeUndefined();
    expect(read.problems[0]).toMatch(/^The listenbrainz settings are ignored: /);
    expect(read.problems[0]).not.toContain("short");
  });
  it("shows only the last four of the token", () => {
    const shown = publicListenbrainz({ token: `${"a".repeat(32)}abcd`, user: "u" });
    expect(shown).toEqual({ on: true, user: "u", tokenEnds: "abcd" });
    expect(JSON.stringify(shown)).not.toContain("aaaa");
  });
  it("is on without a token, and off with no config", () => {
    expect(publicListenbrainz({})).toEqual({ on: true });
    expect(publicListenbrainz(undefined)).toEqual({ on: false });
  });
});
