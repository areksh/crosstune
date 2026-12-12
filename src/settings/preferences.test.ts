import { describe, expect, it } from "vitest";

import {
  applyPreferencesChange,
  ceilingQuality,
  PREFERENCE_DEFAULTS,
  PREFERENCE_GROUPS,
  PREFERENCE_LABELS,
  PreferencesError,
  readPreferences,
  resetPreferences,
  toStoredPreferences,
} from "./preferences.js";

const D = PREFERENCE_DEFAULTS;

describe("preferences", () => {
  it("default to the agreed values", () => {
    expect(PREFERENCE_GROUPS).toEqual(["ui", "schedule", "kept", "advanced", "player"]);
    expect(D).toEqual({
      ui: { port: 4567, openBrowser: true },
      schedule: { jobAt: "06:00", jobWeekday: 1, digestWeekday: 1, digestHour: 8, remindDays: 7, failuresBeforeNotice: 3, signInWarnDays: 14 },
      kept: { snapshotAllDays: 7, snapshotDailyDays: 60, snapshotWeeklyDays: 365, runLogDays: 90 },
      advanced: { upgradeCeiling: "24/192", lengthSlackSeconds: 5, readsAtOnce: 5 },
      player: {
        highestQuality: "24/192",
        previewStartSeconds: 30,
        previewLengthSeconds: 10,
        previewCount: 1,
        previewEverySeconds: 30,
        memoryCacheMb: 1024,
        legacyStream: false,
      },
    });
    for (const g of PREFERENCE_GROUPS) {
      expect(Object.keys(PREFERENCE_LABELS[g])).toEqual(Object.keys(D[g]));
    }
    expect(readPreferences(undefined)).toEqual(D);
    expect(readPreferences({ player: { highestQuality: "16/44.1", memoryCacheMb: 512 } }).player.legacyStream).toBe(false);
  });

  it("read each field on its own, falling back for what is unusable", () => {
    expect(readPreferences({ ui: { port: "x" }, kept: { runLogDays: 2 } })).toEqual(D);
    expect(readPreferences({ ui: { port: 5000, openBrowser: "no" }, kept: { runLogDays: 30 } })).toEqual({
      ...D,
      ui: { port: 5000, openBrowser: true },
      kept: { ...D.kept, runLogDays: 30 },
    });
  });

  it("read stored snapshot times that are out of order as the defaults", () => {
    expect(readPreferences({ kept: { snapshotAllDays: 100, snapshotDailyDays: 50, runLogDays: 30 } }).kept).toEqual({
      ...D.kept,
      runLogDays: 30,
    });
  });

  it("round-trip a change through the stored form, which holds only differences", () => {
    const changed = applyPreferencesChange(D, { ui: { port: 0 }, schedule: { jobAt: "23:59" }, advanced: { upgradeCeiling: "24/96" } });
    const stored = toStoredPreferences(changed);
    expect(stored).toEqual({ ui: { port: 0 }, schedule: { jobAt: "23:59" }, advanced: { upgradeCeiling: "24/96" } });
    expect(readPreferences(stored)).toEqual(changed);
    expect(toStoredPreferences(D)).toBeUndefined();
  });

  it("read, apply, reset and store the player group", () => {
    expect(readPreferences({ player: { highestQuality: "bad", previewStartSeconds: 45 } }).player).toEqual({ ...D.player, previewStartSeconds: 45 });
    const changed = applyPreferencesChange(D, { player: { highestQuality: "16/44.1", memoryCacheMb: 512 } });
    expect(changed.player).toEqual({ ...D.player, highestQuality: "16/44.1", memoryCacheMb: 512 });
    expect(toStoredPreferences(changed)).toEqual({ player: { highestQuality: "16/44.1", memoryCacheMb: 512 } });
    expect(resetPreferences(changed, "player")).toEqual(D);
    expect(() => applyPreferencesChange(D, { player: { highestQuality: "flac" } })).toThrow("Highest quality: one of mp3, 16/44.1, 24/96, 24/192");
    expect(applyPreferencesChange(D, { player: { previewLengthSeconds: 2 } }).player.previewLengthSeconds).toBe(2);
    expect(() => applyPreferencesChange(D, { player: { previewLengthSeconds: 0 } })).toThrow("Preview snippet length (seconds)");
    expect(() => applyPreferencesChange(D, { player: { previewCount: 21 } })).toThrow("Preview snippets per song");
    expect(() => applyPreferencesChange(D, { player: { previewEverySeconds: 0 } })).toThrow("Preview snippets every (seconds)");
    // Spacing below the length is accepted: the snippets then play back to back.
    expect(applyPreferencesChange(D, { player: { previewEverySeconds: 5 } }).player.previewEverySeconds).toBe(5);
    expect(() => applyPreferencesChange(D, { player: { memoryCacheMb: 64 } })).toThrow("Memory for audio (MB)");
    expect(() => applyPreferencesChange(D, { player: { legacyStream: "yes" } })).toThrow("Use the older stream path");
    const forced = applyPreferencesChange(D, { player: { legacyStream: true } });
    expect(forced.player.legacyStream).toBe(true);
    expect(toStoredPreferences(forced)).toEqual({ player: { legacyStream: true } });
  });

  it("refuse a value out of range, naming the field", () => {
    const refuse = (change: unknown, message: string) =>
      expect(() => applyPreferencesChange(D, change)).toThrow(new PreferencesError(message));
    refuse({ ui: { port: 80 } }, "Port: 1024 to 65535 (not 53683), or 0 for random");
    refuse({ ui: { port: 53683 } }, "Port: 1024 to 65535 (not 53683), or 0 for random");
    refuse({ ui: { openBrowser: "yes" } }, "Open the browser at start: on or off");
    refuse({ schedule: { jobAt: "24:00" } }, "Scheduled run time: a time as HH:MM, 00:00 to 23:59");
    refuse({ schedule: { jobAt: "6:00" } }, "Scheduled run time: a time as HH:MM, 00:00 to 23:59");
    refuse({ schedule: { jobWeekday: 7 } }, "Weekly run day: a day, 0 (Sunday) to 6");
    refuse({ schedule: { digestHour: 24 } }, "Weekly summary hour: an hour, 0 to 23");
    refuse({ schedule: { remindDays: 0 } }, "Reminder after (days): whole days from 1 to 30");
    refuse({ schedule: { failuresBeforeNotice: 11 } }, "Failures before a notice: a whole number from 1 to 10");
    refuse({ schedule: { signInWarnDays: 61 } }, "Sign-in warning (days): whole days from 1 to 60");
    refuse({ kept: { runLogDays: 6 } }, "Run log (days): whole days from 7 to 365");
    refuse({ kept: { snapshotAllDays: 1.5 } }, "Snapshot versions: every version (days): whole days from 1 to 3650");
    refuse({ advanced: { upgradeCeiling: "32/384" } }, "Upgrade ceiling: one of 16/44.1, 24/48, 24/96, 24/192");
    refuse({ advanced: { lengthSlackSeconds: 31 } }, "Length tolerance (seconds): whole seconds from 0 to 30");
    refuse({ advanced: { readsAtOnce: 0 } }, "Reads at once: a whole number from 1 to 10");
  });

  it("refuse unknown settings and a change that is not an object", () => {
    expect(() => applyPreferencesChange(D, { nope: {} })).toThrow("Unknown setting: nope");
    expect(() => applyPreferencesChange(D, { ui: { nope: 1 } })).toThrow("Unknown setting: ui.nope");
    expect(() => applyPreferencesChange(D, "x")).toThrow(PreferencesError);
    expect(() => applyPreferencesChange(D, { ui: 3 })).toThrow(PreferencesError);
  });

  it("refuse names that only exist on every object", () => {
    expect(() => applyPreferencesChange(D, { ui: { constructor: 1 } })).toThrow(new PreferencesError("Unknown setting: ui.constructor"));
    expect(() => applyPreferencesChange(D, JSON.parse('{"ui":{"__proto__":{"port":1}}}'))).toThrow(
      new PreferencesError("Unknown setting: ui.__proto__"),
    );
    expect(() => applyPreferencesChange(D, { toString: {} })).toThrow(new PreferencesError("Unknown setting: toString"));
    expect(() => applyPreferencesChange(D, JSON.parse('{"__proto__":{}}'))).toThrow(new PreferencesError("Unknown setting: __proto__"));
  });

  it("keep snapshot times in order, judged on the result", () => {
    expect(() => applyPreferencesChange(D, { kept: { snapshotAllDays: 61 } })).toThrow(
      "Snapshot versions: every version <= one a day <= one a week",
    );
    expect(() => applyPreferencesChange(D, { kept: { snapshotWeeklyDays: 30 } })).toThrow(PreferencesError);
    expect(applyPreferencesChange(D, { kept: { snapshotAllDays: 100, snapshotDailyDays: 200 } }).kept).toMatchObject({
      snapshotAllDays: 100,
      snapshotDailyDays: 200,
    });
  });

  it("does not change what it was given", () => {
    applyPreferencesChange(D, { ui: { port: 0 } });
    expect(D.ui.port).toBe(4567);
  });

  it("reset one group, or all", () => {
    const changed = applyPreferencesChange(D, { ui: { port: 0 }, kept: { runLogDays: 30 } });
    expect(resetPreferences(changed, "kept")).toEqual({ ...changed, kept: D.kept });
    expect(resetPreferences(changed)).toEqual(D);
  });

  it("turn a ceiling into a quality", () => {
    expect(ceilingQuality("16/44.1")).toEqual({ bitDepth: 16, samplingRate: 44.1 });
    expect(ceilingQuality("24/192")).toEqual({ bitDepth: 24, samplingRate: 192 });
  });
});
