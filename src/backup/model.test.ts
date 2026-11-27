import { describe, expect, it } from "vitest";
import { BackupError, backupConfig, readBackupConfig } from "./model.js";

const abs = (path: string): boolean => path.startsWith("/");

describe("backupConfig", () => {
  it("fills the defaults", () => {
    expect(backupConfig({ directory: "/b" }, abs)).toEqual({
      directory: "/b",
      keep: 14,
      schedule: { every: "day", at: "04:00" },
    });
  });

  it("keeps what is given", () => {
    expect(
      backupConfig({ directory: "/b", keep: 3, schedule: { every: "week", weekday: 1, at: "02:30" } }, abs),
    ).toEqual({ directory: "/b", keep: 3, schedule: { every: "week", weekday: 1, at: "02:30" } });
  });

  it.each([
    [{}, /a folder is needed/],
    [{ directory: "backups" }, /must be an absolute path/],
    [{ directory: "/b", keep: 0 }, /keep must be a whole number from 1 to 365/],
    [{ directory: "/b", keep: 366 }, /keep must be a whole number from 1 to 365/],
    [{ directory: "/b", keep: 1.5 }, /keep must be a whole number from 1 to 365/],
    [{ directory: "/b", schedule: { every: "hour" } }, /every day or every week/],
    [{ directory: "/b", schedule: { every: "day", at: "25:00" } }, /at must be a time such as 04:00/],
    [{ directory: "/b", extra: 1 }, /unknown setting: extra/],
    [{ directory: "/" + "x".repeat(1000) }, /too long/],
    ["text", /must be an object/],
  ])("refuses %j", (raw, message) => {
    expect(() => backupConfig(raw, abs)).toThrow(BackupError);
    expect(() => backupConfig(raw, abs)).toThrow(message);
  });
});

describe("readBackupConfig", () => {
  it("reads a stored config leniently", () => {
    expect(readBackupConfig(undefined, abs)).toEqual({ problems: [] });
    const good = readBackupConfig({ directory: "/b" }, abs);
    expect(good.config?.directory).toBe("/b");
    expect(good.problems).toEqual([]);
    const bad = readBackupConfig({ directory: "/home/someone/b", keep: 0 }, abs);
    expect(bad.config).toBeUndefined();
    expect(bad.problems).toHaveLength(1);
    expect(bad.problems[0]).not.toContain("someone");
    const relative = readBackupConfig({ directory: "secret-name" }, abs);
    expect(relative.problems[0]).not.toContain("secret-name");
  });
});
