import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fileBackupFiles } from "./backup-files.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "crosstune-backup-files-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("fileBackupFiles", () => {
  it("lists nothing for a folder that does not exist", () => {
    expect(fileBackupFiles().list(join(root, "nope"))).toEqual([]);
  });

  it("writes a private file whole, making a private folder", () => {
    const dir = join(root, "b");
    const files = fileBackupFiles();
    files.write(dir, "one.json", "{}\n");
    expect(readFileSync(join(dir, "one.json"), "utf8")).toBe("{}\n");
    expect(statSync(join(dir, "one.json")).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(files.list(dir)).toEqual(["one.json"]);
    expect(files.read(dir, "one.json")).toBe("{}\n");
  });

  it("leaves no temp file and no final file when the write fails", () => {
    const parent = join(root, "file");
    writeFileSync(parent, "x");
    expect(() => fileBackupFiles().write(join(parent, "sub"), "one.json", "{}")).toThrow();
    expect(readdirSync(root)).toEqual(["file"]);
  });

  it("removes the temp file when the rename fails", () => {
    const dir = join(root, "b");
    const files = fileBackupFiles();
    files.write(dir, "x.json", "{}");
    // A directory of the final name makes the rename fail after the temp file is written.
    files.write(join(dir, "d"), "inner.json", "{}");
    expect(() => files.write(dir, "d", "{}")).toThrow();
    expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("makes only the last folder: a missing parent (a disk not connected) is an error, and nothing is made", () => {
    const dir = join(root, "unmounted", "b");
    expect(() => fileBackupFiles().write(dir, "one.json", "{}")).toThrow(
      "The folder's parent does not exist (is the disk connected?).",
    );
    expect(readdirSync(root)).toEqual([]);
  });

  it("writes into a folder that is already there", () => {
    const dir = join(root, "b");
    mkdirSync(dir, { mode: 0o755 });
    fileBackupFiles().write(dir, "one.json", "{}");
    expect(readFileSync(join(dir, "one.json"), "utf8")).toBe("{}");
    expect(statSync(dir).mode & 0o777).toBe(0o755);
  });

  it("replaces a file of the same name", () => {
    const dir = join(root, "b");
    const files = fileBackupFiles();
    files.write(dir, "one.json", "old");
    files.write(dir, "one.json", "new");
    expect(readFileSync(join(dir, "one.json"), "utf8")).toBe("new");
  });

  it("removes a file", () => {
    const dir = join(root, "b");
    const files = fileBackupFiles();
    files.write(dir, "one.json", "x");
    files.remove(dir, "one.json");
    expect(files.list(dir)).toEqual([]);
  });
});
