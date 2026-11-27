import { describe, expect, it } from "vitest";
import { channelDetail, eventLabel, fieldsFor, parseHeaders, resultLine, urlPlaceholder } from "./notify-view.js";

describe("notify-view", () => {
  it("words each event", () => {
    expect(eventLabel("changes")).toBe("A playlist changed, or has suggestions");
    expect(eventLabel("digest")).toBe("A weekly summary (Mondays)");
    expect(eventLabel("outside")).toBe("A playlist changed outside crosstune");
    expect(eventLabel("failures")).toBe("A playlist failed three times in a row, or works again");
    expect(eventLabel("signIn")).toBe("A service needs a sign-in, or one is about to end");
    expect(eventLabel("conflicts")).toBe("A linked playlist's copies disagree");
  });
  it("describes a channel without any value of it", () => {
    expect(channelDetail({ id: "a1b2c3d4", type: "ntfy", host: "ntfy.sh", hasToken: true })).toBe("token set");
    expect(channelDetail({ id: "a1b2c3d4", type: "ntfy", host: "ntfy.sh", hasToken: false })).toBe("");
    expect(channelDetail({ id: "a1b2c3d4", type: "webhook", host: "h", headerNames: ["X-Key", "X-B"] })).toBe("headers: X-Key, X-B");
    expect(channelDetail({ id: "a1b2c3d4", type: "webhook", host: "h", headerNames: [] })).toBe("");
    expect(channelDetail({ id: "a1b2c3d4", type: "desktop" })).toBe("");
  });
  it("says which fields a type takes", () => {
    expect(fieldsFor("ntfy")).toEqual({ url: true, token: "optional", headers: false });
    expect(fieldsFor("gotify")).toEqual({ url: true, token: "required", headers: false });
    expect(fieldsFor("discord")).toEqual({ url: true, token: false, headers: false });
    expect(fieldsFor("webhook")).toEqual({ url: true, token: false, headers: true });
    expect(fieldsFor("desktop")).toEqual({ url: false, token: false, headers: false });
  });
  it("shows an example address for each type", () => {
    expect(urlPlaceholder("ntfy")).toBe("https://ntfy.sh/your-topic");
    expect(urlPlaceholder("gotify")).toBe("https://gotify.example.com");
    expect(urlPlaceholder("discord")).toBe("https://discord.com/api/webhooks/…");
    expect(urlPlaceholder("webhook")).toBe("https://…");
    expect(urlPlaceholder("desktop")).toBe("");
  });
  it("words a send result", () => {
    expect(resultLine({ id: "a", name: "ntfy at ntfy.sh (a)", ok: true })).toBe("ntfy at ntfy.sh (a): sent");
    expect(resultLine({ id: "a", name: "N", ok: false, error: "could not be reached" })).toBe("N: failed (could not be reached)");
    expect(resultLine({ id: "a", name: "D", ok: true, skipped: true })).toBe("D: skipped (no desktop notifications on this system)");
  });
  it("parses headers one per line, splitting at the first colon", () => {
    expect(parseHeaders("X-Key: abc\n\n  Authorization:Bearer a:b  \n")).toEqual({ "X-Key": "abc", Authorization: "Bearer a:b" });
    expect(parseHeaders("")).toEqual({});
  });
  it("refuses a line that is not Name: value", () => {
    const message = 'Each header is "Name: value" on its own line.';
    expect(() => parseHeaders("nonsense")).toThrow(message);
    expect(() => parseHeaders(": v")).toThrow(message);
    expect(() => parseHeaders("X-A:")).toThrow(message);
  });
});
