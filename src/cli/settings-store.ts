/**
 * The settings on disk: `settings.json` in the config directory, owner-only.
 * Read at each use, as the web server, a scheduled run and a command may each
 * use or change them. A file that cannot be read is never overwritten.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  checkSettings,
  readSettings,
  SETTINGS_VERSION,
  SettingsFileError,
  type Settings,
  type SettingsRead,
  type SettingsStore,
} from "../settings/model.js";
import { configDir } from "./config-dir.js";
import { withLockSync, type SyncLockOptions } from "./file-lock.js";

const KNOWN_KEYS = new Set(["version", "never", "offerNeverAfterRemove", "neverInManaged"]);

export function fileSettings(dir: string = configDir(), lockOptions: SyncLockOptions = {}): SettingsStore {
  const path = join(dir, "settings.json");

  /** The file's content (an empty object if there is none), parsed and read. */
  const load = (): SettingsRead & { extra: Record<string, unknown> } => {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { ...readSettings({}), extra: {} };
      }
      throw new SettingsFileError(`${path} cannot be read; fix or remove it`, { cause: error });
    }
    try {
      const read = readSettings(raw);
      const extra = Object.fromEntries(Object.entries(raw as object).filter(([key]) => !KNOWN_KEYS.has(key)));
      return { ...read, extra };
    } catch (error) {
      if (error instanceof SettingsFileError) {
        throw new SettingsFileError(`${path}: ${error.message}; fix or remove it`, { cause: error });
      }
      throw error;
    }
  };

  return {
    read: () => {
      const { settings, problems } = load();
      return { settings, problems };
    },
    update: (change) => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      return withLockSync(`${path}.lock`, () => {
        const { settings: current, problems, extra } = load();
        const next: Settings = change(current);
        checkSettings(next);
        const temporary = `${path}.${process.pid}.tmp`;
        const content = {
          ...extra,
          version: SETTINGS_VERSION,
          never: next.never,
          offerNeverAfterRemove: next.offerNeverAfterRemove,
          neverInManaged: next.neverInManaged,
        };
        writeFileSync(temporary, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 });
        renameSync(temporary, path);
        return { settings: next, problems };
      }, lockOptions);
    },
  };
}
