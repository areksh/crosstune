import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { IMPORT_FORMATS, parseCollection, type ParsedTrack } from "../features/import-export.js";
import { IMPORT_FORMAT_LABELS } from "../features/import-formats.js";
import { MAX_BODY_BYTES } from "../server/http.js";
import {
  UPLOAD_LIMIT,
  asCollectionJson,
  chosenFormat,
  formatOptions,
  largeFileNote,
  listOptions,
  recognisedLine,
  tooLarge,
} from "./import-view.js";

describe("formatOptions", () => {
  it("starts with Detect from file, then every import format with its label", () => {
    const options = formatOptions();
    expect(options[0]).toEqual({ value: "auto", label: "Detect from file" });
    expect(options.slice(1).map((o) => o.value)).toEqual([...IMPORT_FORMATS]);
    for (const option of options.slice(1)) {
      expect(option.label).toBe(IMPORT_FORMAT_LABELS[option.value as keyof typeof IMPORT_FORMAT_LABELS]);
    }
  });
});

describe("chosenFormat", () => {
  const SHAZAM = "Shazam Library,,\nTitle,Artist\nA,B\n";
  it("takes the select's value when it is a format", () => {
    expect(chosenFormat("json", SHAZAM, "x.csv")).toBe("json");
  });
  it("on auto goes by content, then extension", () => {
    expect(chosenFormat("auto", SHAZAM, "x.txt")).toBe("shazam");
    expect(chosenFormat("auto", "a - b", "x.txt")).toBe("text");
    expect(chosenFormat("auto", "a - b", "x.dat")).toBeUndefined();
    expect(chosenFormat("auto", "a - b", undefined)).toBeUndefined();
  });
});

describe("listOptions", () => {
  it("is empty for a file of one list", () => {
    expect(listOptions([{ name: "", count: 4 }])).toEqual([]);
    expect(listOptions([])).toEqual([]);
  });
  it("offers all of them first, then each list with its count", () => {
    expect(
      listOptions([
        { name: "Road", count: 3 },
        { name: "Run", count: 4 },
      ]),
    ).toEqual([
      { value: "", label: "All of them (7 songs)" },
      { value: "Road", label: "Road (3)" },
      { value: "Run", label: "Run (4)" },
    ]);
  });
  it("shows an unnamed list as (unnamed)", () => {
    expect(listOptions([{ name: "", count: 1 }, { name: "B", count: 1 }])[1]).toEqual({
      value: "",
      label: "(unnamed) (1)",
    });
  });
});

describe("tooLarge", () => {
  it("is undefined within the limit, and a message beyond it", () => {
    expect(tooLarge(1000, 1000)).toBeUndefined();
    expect(tooLarge(3 * 1024 * 1024, 2 * 1024 * 1024)).toBe(
      "This file is 3.0 MB; the most that can be sent is 2.0 MB.",
    );
    expect(tooLarge(1500, 1000)).toBe("This file is 1.5 kB; the most that can be sent is 1000 B.");
  });
  it("uses the server's request limit", () => {
    expect(UPLOAD_LIMIT).toBeLessThanOrEqual(MAX_BODY_BYTES);
    expect(UPLOAD_LIMIT).toBeGreaterThan(MAX_BODY_BYTES * 0.9);
  });
});

describe("largeFileNote", () => {
  it("names the file and its size", () => {
    expect(largeFileNote("Library.xml", 3 * 1024 * 1024)).toBe(
      "Library.xml, 3.0 MB: too large to show here; it will be read as chosen below.",
    );
  });
});

describe("recognisedLine", () => {
  it("says what the file was recognised as", () => {
    expect(recognisedLine("shazam")).toBe("Recognised as Shazam library (CSV).");
    expect(recognisedLine("text")).toBe("Read as Plain text.");
  });
});

describe("asCollectionJson", () => {
  it("round-trips through parseCollection to the same songs, accented names intact", () => {
    const songs: ParsedTrack[] = [
      { title: "Café del Mar", artist: "Énergie", album: "Été", isrc: "FR1234567890" },
      { title: "Only title" },
      { title: "Quote \" and, comma", artist: "A\nB" },
    ];
    const back = parseCollection(asCollectionJson(songs), "json", "tracks");
    expect(back).toEqual({ kind: "tracks", items: songs });
  });
});

describe("index.html", () => {
  const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  const select = (id: string): string => {
    const match = new RegExp(`<select[^>]*id="${id}"[^>]*>([\\s\\S]*?)</select>`).exec(html);
    expect(match, id).not.toBeNull();
    return match![1]!;
  };
  it("leaves the format select empty; the page fills it from formatOptions", () => {
    expect(select("ie-import-format")).not.toContain("<option");
  });
  it("has a hidden Which list field with an empty select", () => {
    expect(/id="ie-import-list-field"[^>]*hidden/.test(html)).toBe(true);
    expect(select("ie-import-list")).not.toContain("<option");
  });
});
