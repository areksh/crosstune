import { describe, expect, it } from "vitest";
import { MAX_XML_DEPTH, readPlist, looksLikePlist, type Shape } from "./plist.js";

/** Keep everything: every key of a dictionary and every item of an array. */
const ALL: Shape = { key: () => ALL };
ALL.item = ALL;

const plist = (inner: string, head = ""): string =>
  `<?xml version="1.0"?>${head}<plist version="1.0"><dict>${inner}</dict></plist>`;

describe("readPlist", () => {
  it("skips quotes inside a DOCTYPE's internal subset: ] and > in an entity value end nothing", () => {
    const doctype = `<!DOCTYPE plist [ <!ENTITY x "a ]> b"> <!ENTITY y 'c ] > d'> ]>`;
    const map = readPlist(plist("<key>A</key><string>ok</string>", doctype), ALL);
    expect(map.get("A")).toBe("ok");
    expect(looksLikePlist(plist("", doctype))).toBe(true);
  });

  it("skips quotes inside an attribute value: a > in it does not end the tag", () => {
    const text = '<plist version="1.0" note="a>b"><dict><key>A</key><string>ok</string></dict></plist>';
    expect(readPlist(text, ALL).get("A")).toBe("ok");
  });

  it("reads a CDATA section as its literal text", () => {
    const map = readPlist(plist("<key>A</key><string>x <![CDATA[Tom & Jerry <live>]]> y</string>"), ALL);
    expect(map.get("A")).toBe("x Tom & Jerry <live> y");
  });

  it("keeps the last value of a key repeated in a dictionary", () => {
    const map = readPlist(plist("<key>A</key><string>first</string><key>A</key><string>last</string>"), ALL);
    expect(map.get("A")).toBe("last");
  });

  it("trims the text of a key", () => {
    const map = readPlist(plist("<key> Name \n</key><string>x</string>"), ALL);
    expect([...map.keys()]).toEqual(["Name"]);
  });

  it("reads nesting of exactly 64 and refuses 65", () => {
    // The top dictionary is the first level.
    const nest = (arrays: number): string =>
      plist(`<key>A</key>${"<array>".repeat(arrays)}${"</array>".repeat(arrays)}`);
    expect(MAX_XML_DEPTH).toBe(64);
    expect(() => readPlist(nest(63), ALL)).not.toThrow();
    expect(() => readPlist(nest(64), ALL)).toThrow("This file is nested too deeply to be a music library.");
  });
});
