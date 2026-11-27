import { describe, expect, it } from "vitest";
import { waitsForService, workingNotice } from "./working-service.js";

describe("workingNotice", () => {
  it("names the service a one-service tool works on, offering the others", () => {
    expect(workingNotice("qobuz", ["qobuz", "tidal", "spotify"], false)).toEqual({
      text: "This works on Qobuz.",
      switchTo: ["tidal", "spotify"],
    });
  });

  it("asks for one when the page is on all of them", () => {
    expect(workingNotice("all", ["qobuz", "tidal"], false)).toEqual({
      text: "This works on one music service at a time.",
      switchTo: ["qobuz", "tidal"],
    });
  });

  it("falls back to the first connected service when the remembered one is not connected", () => {
    expect(workingNotice("spotify", ["qobuz", "tidal"], false)).toEqual({ text: "This works on Qobuz.", switchTo: ["tidal"] });
    expect(workingNotice(undefined, ["tidal", "qobuz"], false)).toEqual({ text: "This works on TIDAL.", switchTo: ["qobuz"] });
  });

  it("says nothing on views that show every service, or with one service", () => {
    expect(workingNotice("qobuz", ["qobuz", "tidal"], true)).toBeUndefined();
    expect(workingNotice("qobuz", ["qobuz"], false)).toBeUndefined();
    expect(workingNotice(undefined, [], false)).toBeUndefined();
  });

  it("falls back to the preferred service, when connected, rather than the first", () => {
    expect(workingNotice(undefined, ["qobuz", "tidal"], false, "tidal")).toEqual({ text: "This works on TIDAL.", switchTo: ["qobuz"] });
    expect(workingNotice("spotify", ["qobuz", "tidal"], false, "tidal")).toEqual({ text: "This works on TIDAL.", switchTo: ["qobuz"] });
  });

  it("lets a remembered service win over the preferred one, and ignores one that is not connected", () => {
    expect(workingNotice("qobuz", ["qobuz", "tidal"], false, "tidal")).toEqual({ text: "This works on Qobuz.", switchTo: ["tidal"] });
    expect(workingNotice(undefined, ["qobuz", "tidal"], false, "spotify")).toEqual({ text: "This works on Qobuz.", switchTo: ["tidal"] });
  });
});

describe("waitsForService", () => {
  it("makes a call that names no service wait until the page knows its own", () => {
    expect(waitsForService("GET", "/api/playlists", undefined)).toBe(true);
    expect(waitsForService("POST", "/api/stats", undefined)).toBe(true);
    expect(waitsForService("GET", "/api/jobs", undefined)).toBe(true);
  });
  it("lets a call that names its service go at once", () => {
    expect(waitsForService("GET", "/api/playlists", "tidal")).toBe(false);
    expect(waitsForService("GET", "/api/links", "all")).toBe(false);
  });
  it("lets the start-up reads go at once: the page learns its service from them", () => {
    expect(waitsForService("GET", "/api/accounts", undefined)).toBe(false);
    expect(waitsForService("GET", "/api/settings", undefined)).toBe(false);
  });
  it("makes other calls on those paths wait (a save, a change to the never-list)", () => {
    expect(waitsForService("PUT", "/api/settings", undefined)).toBe(true);
    expect(waitsForService("POST", "/api/settings/never", undefined)).toBe(true);
    expect(waitsForService("POST", "/api/accounts/sign-out", undefined)).toBe(true);
  });
});
