import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { addChannel, DEFAULT_NOTIFY, removeChannel, setEvents } from "../notify/model.js";
import { SettingsFileError } from "../settings/model.js";
import { fileNotify, fileNotifyState } from "./notify-store.js";

const id = () => "a1b2c3d4";

describe("fileNotify", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "crosstune-notify-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads the default from an empty directory and writes nothing", () => {
    expect(fileNotify(dir).read()).toEqual({ config: DEFAULT_NOTIFY, problems: [] });
    expect(existsSync(join(dir, "settings.json"))).toBe(false);
  });
  it("adds a channel and reads it back", () => {
    const written = fileNotify(dir).update((c) => addChannel(c, { type: "ntfy", url: "https://ntfy.sh/t", token: "tk" }, id));
    expect(written.channels).toEqual([{ id: "a1b2c3d4", type: "ntfy", url: "https://ntfy.sh/t", token: "tk" }]);
    expect(fileNotify(dir).read().config).toEqual(written);
    const next = fileNotify(dir).update((c) => setEvents(removeChannel(c, "a1b2c3d4"), { changes: false }));
    expect(next.channels).toEqual([]);
    expect(fileNotify(dir).read().config.events.changes).toBe(false);
  });
  it("keeps the file private", () => {
    fileNotify(dir).update((c) => addChannel(c, { type: "desktop" }, id));
    expect(statSync(join(dir, "settings.json")).mode & 0o777).toBe(0o600);
  });
  it("shares the file with the settings, each keeping the other", () => {
    fileNotify(dir).update((c) => addChannel(c, { type: "desktop" }, id));
    expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).notify.channels).toHaveLength(1);
  });
  it("reports a bad stored channel as a problem and keeps the rest", () => {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ notify: { channels: [{ id: "x", type: "desktop" }] } }));
    const { config, problems } = fileNotify(dir).read();
    expect(config.channels).toEqual([]);
    expect(problems).toHaveLength(1);
  });
  it("never overwrites an unreadable file", () => {
    const path = join(dir, "settings.json");
    writeFileSync(path, "{ not json");
    expect(() => fileNotify(dir).update((c) => c)).toThrow(SettingsFileError);
    expect(readFileSync(path, "utf8")).toBe("{ not json");
  });
});

describe("fileNotifyState", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "crosstune-notify-state-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the digest's stamps through a save and a load, and reads an old file without them", () => {
    const store = fileNotifyState(dir);
    store.save({ sent: {}, digestAt: "2026-11-30T08:00:00.000Z", digestTriedAt: "2026-12-07T08:05:00.000Z" });
    expect(store.load()).toEqual({ sent: {}, digestAt: "2026-11-30T08:00:00.000Z", digestTriedAt: "2026-12-07T08:05:00.000Z" });
    writeFileSync(join(dir, "notify-state.json"), JSON.stringify({ sent: {}, digestAt: 5 }));
    expect(store.load()).toEqual({ sent: {} });
    writeFileSync(join(dir, "notify-state.json"), JSON.stringify({ sent: {} }));
    expect(store.load()).toEqual({ sent: {} });
  });

  it("loads an empty state when notify-state.json is missing or broken, and saves atomically", () => {
    const store = fileNotifyState(dir);
    expect(store.load()).toEqual({ sent: {} });
    expect(existsSync(join(dir, "notify-state.json"))).toBe(false);
    writeFileSync(join(dir, "notify-state.json"), "{ not json");
    expect(store.load()).toEqual({ sent: {} });
    writeFileSync(join(dir, "notify-state.json"), JSON.stringify({ sent: "no" }));
    expect(store.load()).toEqual({ sent: {} });

    const state = { sent: { "failed:job1": { at: "2026-11-27T00:00:00.000Z", name: "Mix" } } };
    store.save(state);
    expect(store.load()).toEqual(state);
    expect(statSync(join(dir, "notify-state.json")).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(join(dir, "notify-state.json"), "utf8"))).toEqual(state);
    expect(existsSync(join(dir, `notify-state.json.${process.pid}.tmp`))).toBe(false);
  });

  it("keeps only the entries it can use, so a bad one cannot stop a pass", () => {
    const good = { at: "2026-11-27T00:00:00.000Z", name: "Mix" };
    writeFileSync(
      join(dir, "notify-state.json"),
      JSON.stringify({
        sent: {
          "conflict:l1": good,
          "sign-in:tidal": { at: "2026-11-27T00:00:00.000Z" },
          "failing:a": null,
          "failing:b": "2026-11-27",
          "failing:c": { at: 5 },
          "failing:d": { name: "x" },
          "failing:e": { at: "2026-11-27T00:00:00.000Z", name: 3 },
          "failing:f": ["2026-11-27"],
          "failing:g": { at: "2026-11-27T00:00:00.000Z", extra: "dropped" },
        },
      }),
    );
    expect(fileNotifyState(dir).load()).toEqual({
      sent: {
        "conflict:l1": good,
        "sign-in:tidal": { at: "2026-11-27T00:00:00.000Z" },
        "failing:g": { at: "2026-11-27T00:00:00.000Z" },
      },
    });
  });
});
