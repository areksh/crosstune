import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { tryAcquireLock } from "./file-lock.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { serializeRecords } from "../features/history.js";
import { defaultHistoryPath, fileHistoryStore, readHistoryEntriesStrict } from "./history-store.js";

describe("history-store", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "crosstune-test-"));
    file = join(dir, "nested", "history.jsonl");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("lives beside the session, honouring XDG_CONFIG_HOME", () => {
    expect(defaultHistoryPath({ XDG_CONFIG_HOME: "/cfg" })).toBe("/cfg/crosstune/history.jsonl");
  });

  it("runs exclusive sections under a lock, refusing while another process holds it", () => {
    const store = fileHistoryStore(file, { lockWaitMs: 50 });
    expect(store.exclusive?.(() => "ran")).toBe("ran");
    const held = tryAcquireLock(`${file}.lock`, { isAlive: () => true });
    expect(held).toBeDefined();
    expect(store.exclusive?.(() => "ran")).toBeUndefined();
    held?.release();
    expect(store.exclusive?.(() => "ran")).toBe("ran");
  });

  it("reads nothing before anything is written", () => {
    expect(fileHistoryStore(file).read()).toBe("");
  });

  it("appends, creating the directory and an owner-only file", () => {
    const store = fileHistoryStore(file);
    store.append("one\n");
    store.append("two\n");
    expect(store.read()).toBe("one\ntwo\n");
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("replaces the whole file, owner-only, leaving no temporary file", () => {
    const store = fileHistoryStore(file);
    store.append("old\n");
    store.replace("new\n");
    expect(store.read()).toBe("new\n");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(dirname(file))).toEqual(["history.jsonl"]);
  });

  describe("readHistoryEntriesStrict", () => {
    const entry = serializeRecords([{ type: "entry", id: "aaaa1111", at: "2026-03-01T05:00:00.000Z", tool: "x", source: "cli", label: "x", ops: [] }]);

    it("reads a missing file as no entries, and a file's entries as they are", () => {
      expect(readHistoryEntriesStrict(file)).toEqual([]);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${entry}not json\n`);
      expect(readHistoryEntriesStrict(file).map((e) => e.id)).toEqual(["aaaa1111"]);
      writeFileSync(file, "");
      expect(readHistoryEntriesStrict(file)).toEqual([]);
    });

    it("throws for what cannot be read: a directory in its place, a file nothing of which parses", () => {
      mkdirSync(file, { recursive: true });
      expect(() => readHistoryEntriesStrict(file)).toThrow();
      rmSync(file, { recursive: true });
      writeFileSync(file, "garbage\nmore garbage\n");
      expect(() => readHistoryEntriesStrict(file)).toThrow(/no line/);
      // The reader every other caller uses still reads either as empty.
      expect(fileHistoryStore(file).read()).toBe("garbage\nmore garbage\n");
    });
  });
});
