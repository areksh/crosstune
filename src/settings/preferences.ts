/**
 * The preferences: ports, times, how long things are kept and a few advanced
 * limits. Only what differs from the defaults is stored, in the `preferences`
 * section of settings.json; anything unusable there reads as the default.
 */

export interface Preferences {
  ui: { port: number; openBrowser: boolean };
  schedule: {
    jobAt: string;
    /** 0 is Sunday. */
    jobWeekday: number;
    digestWeekday: number;
    digestHour: number;
    remindDays: number;
    failuresBeforeNotice: number;
    signInWarnDays: number;
  };
  kept: { snapshotAllDays: number; snapshotDailyDays: number; snapshotWeeklyDays: number; runLogDays: number };
  advanced: { upgradeCeiling: "16/44.1" | "24/48" | "24/96" | "24/192"; lengthSlackSeconds: number; readsAtOnce: number };
  player: { highestQuality: "mp3" | "16/44.1" | "24/96" | "24/192"; previewStartSeconds: number; previewLengthSeconds: number; previewCount: number; previewEverySeconds: number; memoryCacheMb: number; legacyStream: boolean };
}

export const PREFERENCE_DEFAULTS: Preferences = {
  ui: { port: 4567, openBrowser: true },
  schedule: { jobAt: "06:00", jobWeekday: 1, digestWeekday: 1, digestHour: 8, remindDays: 7, failuresBeforeNotice: 3, signInWarnDays: 14 },
  kept: { snapshotAllDays: 7, snapshotDailyDays: 60, snapshotWeeklyDays: 365, runLogDays: 90 },
  advanced: { upgradeCeiling: "24/192", lengthSlackSeconds: 5, readsAtOnce: 5 },
  player: { highestQuality: "24/192", previewStartSeconds: 30, previewLengthSeconds: 10, previewCount: 1, previewEverySeconds: 30, memoryCacheMb: 1024, legacyStream: false },
};

export const PREFERENCE_GROUPS = ["ui", "schedule", "kept", "advanced", "player"] as const;
export type PreferenceGroup = (typeof PREFERENCE_GROUPS)[number];

export const PREFERENCE_LABELS: { [G in PreferenceGroup]: Record<keyof Preferences[G], string> } = {
  ui: { port: "Port", openBrowser: "Open the browser at start" },
  schedule: {
    jobAt: "Scheduled run time",
    jobWeekday: "Weekly run day",
    digestWeekday: "Weekly summary day",
    digestHour: "Weekly summary hour",
    remindDays: "Reminder after (days)",
    failuresBeforeNotice: "Failures before a notice",
    signInWarnDays: "Sign-in warning (days)",
  },
  kept: {
    snapshotAllDays: "Snapshot versions: every version (days)",
    snapshotDailyDays: "Snapshot versions: one a day (days)",
    snapshotWeeklyDays: "Snapshot versions: one a week (days)",
    runLogDays: "Run log (days)",
  },
  advanced: { upgradeCeiling: "Upgrade ceiling", lengthSlackSeconds: "Length tolerance (seconds)", readsAtOnce: "Reads at once" },
  player: {
    highestQuality: "Highest quality",
    previewStartSeconds: "Preview starts at (seconds)",
    previewLengthSeconds: "Preview snippet length (seconds)",
    previewCount: "Preview snippets per song",
    previewEverySeconds: "Preview snippets every (seconds)",
    memoryCacheMb: "Memory for audio (MB)",
    legacyStream: "Use the older stream path",
  },
};

export class PreferencesError extends Error {
  override name = "PreferencesError";
}

const CEILINGS = ["16/44.1", "24/48", "24/96", "24/192"] as const;
const PLAYER_QUALITY_CHOICES = ["mp3", "16/44.1", "24/96", "24/192"] as const;
const SIGN_IN_PORT = 53683;
const SNAPSHOT_ORDER = "Snapshot versions: every version <= one a day <= one a week";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const wholeIn = (min: number, max: number) => (value: unknown): boolean =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

interface Rule {
  valid: (value: unknown) => boolean;
  /** What the error says after the label. */
  expects: string;
}

const RULES: { [G in PreferenceGroup]: Record<keyof Preferences[G], Rule> } = {
  ui: {
    port: {
      valid: (v) => v === 0 || (wholeIn(1024, 65535)(v) && v !== SIGN_IN_PORT),
      expects: `1024 to 65535 (not ${SIGN_IN_PORT}), or 0 for random`,
    },
    openBrowser: { valid: (v) => typeof v === "boolean", expects: "on or off" },
  },
  schedule: {
    jobAt: {
      valid: (v) => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v),
      expects: "a time as HH:MM, 00:00 to 23:59",
    },
    jobWeekday: { valid: wholeIn(0, 6), expects: "a day, 0 (Sunday) to 6" },
    digestWeekday: { valid: wholeIn(0, 6), expects: "a day, 0 (Sunday) to 6" },
    digestHour: { valid: wholeIn(0, 23), expects: "an hour, 0 to 23" },
    remindDays: { valid: wholeIn(1, 30), expects: "whole days from 1 to 30" },
    failuresBeforeNotice: { valid: wholeIn(1, 10), expects: "a whole number from 1 to 10" },
    signInWarnDays: { valid: wholeIn(1, 60), expects: "whole days from 1 to 60" },
  },
  kept: {
    snapshotAllDays: { valid: wholeIn(1, 3650), expects: "whole days from 1 to 3650" },
    snapshotDailyDays: { valid: wholeIn(1, 3650), expects: "whole days from 1 to 3650" },
    snapshotWeeklyDays: { valid: wholeIn(1, 3650), expects: "whole days from 1 to 3650" },
    runLogDays: { valid: wholeIn(7, 365), expects: "whole days from 7 to 365" },
  },
  advanced: {
    upgradeCeiling: { valid: (v) => (CEILINGS as readonly unknown[]).includes(v), expects: `one of ${CEILINGS.join(", ")}` },
    lengthSlackSeconds: { valid: wholeIn(0, 30), expects: "whole seconds from 0 to 30" },
    readsAtOnce: { valid: wholeIn(1, 10), expects: "a whole number from 1 to 10" },
  },
  player: {
    highestQuality: {
      valid: (v) => (PLAYER_QUALITY_CHOICES as readonly unknown[]).includes(v),
      expects: `one of ${PLAYER_QUALITY_CHOICES.join(", ")}`,
    },
    previewStartSeconds: { valid: wholeIn(0, 600), expects: "whole seconds from 0 to 600" },
    previewLengthSeconds: { valid: wholeIn(1, 60), expects: "whole seconds from 1 to 60" },
    previewCount: { valid: wholeIn(1, 20), expects: "a whole number from 1 to 20" },
    previewEverySeconds: { valid: wholeIn(1, 600), expects: "whole seconds from 1 to 600" },
    memoryCacheMb: { valid: wholeIn(128, 8192), expects: "whole megabytes from 128 to 8192" },
    legacyStream: { valid: (v) => typeof v === "boolean", expects: "on or off" },
  },
};

const copy = (p: Preferences): Preferences => ({
  ui: { ...p.ui },
  schedule: { ...p.schedule },
  kept: { ...p.kept },
  advanced: { ...p.advanced },
  player: { ...p.player },
});

const ordered = (kept: Preferences["kept"]): boolean =>
  kept.snapshotAllDays <= kept.snapshotDailyDays && kept.snapshotDailyDays <= kept.snapshotWeeklyDays;

/** Every field of `raw` that is usable; the default for the rest. */
export function readPreferences(raw: unknown): Preferences {
  const result = copy(PREFERENCE_DEFAULTS);
  if (!isRecord(raw)) {
    return result;
  }
  for (const group of PREFERENCE_GROUPS) {
    const stored = Object.hasOwn(raw, group) ? raw[group] : undefined;
    if (!isRecord(stored)) {
      continue;
    }
    const target: Record<string, unknown> = result[group];
    for (const [field, rule] of Object.entries<Rule>(RULES[group])) {
      if (Object.hasOwn(stored, field) && rule.valid(stored[field])) {
        target[field] = stored[field];
      }
    }
  }
  if (!ordered(result.kept)) {
    result.kept = { ...result.kept, ...Object.fromEntries(
      (["snapshotAllDays", "snapshotDailyDays", "snapshotWeeklyDays"] as const).map((f) => [f, PREFERENCE_DEFAULTS.kept[f]]),
    ) };
  }
  return result;
}

/**
 * `current` with `change` (`{ group: { field: value } }`) applied.
 * @throws {PreferencesError} naming the field that cannot be taken.
 */
export function applyPreferencesChange(current: Preferences, change: unknown): Preferences {
  if (!isRecord(change)) {
    throw new PreferencesError("Give the preferences to change");
  }
  const next = copy(current);
  for (const [group, fields] of Object.entries(change)) {
    if (!(PREFERENCE_GROUPS as readonly string[]).includes(group)) {
      throw new PreferencesError(`Unknown setting: ${group}`);
    }
    const name = group as PreferenceGroup;
    if (!isRecord(fields)) {
      throw new PreferencesError(`${group}: give each setting's value`);
    }
    const rules: Record<string, Rule> = RULES[name];
    const labels: Record<string, string> = PREFERENCE_LABELS[name];
    const target: Record<string, unknown> = next[name];
    for (const [field, value] of Object.entries(fields)) {
      const rule = Object.hasOwn(rules, field) ? rules[field] : undefined;
      if (rule === undefined) {
        throw new PreferencesError(`Unknown setting: ${group}.${field}`);
      }
      if (!rule.valid(value)) {
        throw new PreferencesError(`${labels[field]}: ${rule.expects}`);
      }
      target[field] = value;
    }
  }
  if (!ordered(next.kept)) {
    throw new PreferencesError(SNAPSHOT_ORDER);
  }
  return next;
}

/** `current` with one group, or all of them, back at the defaults. */
export function resetPreferences(current: Preferences, group?: PreferenceGroup): Preferences {
  const next = copy(current);
  for (const g of group === undefined ? PREFERENCE_GROUPS : [group]) {
    Object.assign(next, { [g]: { ...PREFERENCE_DEFAULTS[g] } });
  }
  return next;
}

/** What goes in settings.json: only what differs from the defaults; undefined when nothing does. */
export function toStoredPreferences(p: Preferences): Record<string, unknown> | undefined {
  const stored: Record<string, unknown> = {};
  for (const group of PREFERENCE_GROUPS) {
    const defaults: Record<string, unknown> = PREFERENCE_DEFAULTS[group];
    const differing = Object.entries<unknown>(p[group]).filter(([field, value]) => value !== defaults[field]);
    if (differing.length > 0) {
      stored[group] = Object.fromEntries(differing);
    }
  }
  return Object.keys(stored).length > 0 ? stored : undefined;
}

/** The quality an upgrade may go up to. */
export function ceilingQuality(c: Preferences["advanced"]["upgradeCeiling"]): { bitDepth: number; samplingRate: number } {
  const [depth, rate] = c.split("/");
  return { bitDepth: Number(depth), samplingRate: Number(rate) };
}
