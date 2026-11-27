/**
 * The settings on disk: `settings.json` in the config directory, owner-only.
 * Read at each use, as the web server, a scheduled run and a command may each
 * use or change them. A file that cannot be read is never overwritten.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  checkSettings,
  NO_DEFAULTS,
  readSettings,
  SETTINGS_VERSION,
  SettingsFileError,
  type Defaults,
  type Settings,
  type SettingsRead,
  type SettingsStore,
} from "../settings/model.js";
import { configDir } from "./config-dir.js";
import { withLockSync, type SyncLockOptions } from "./file-lock.js";

const KNOWN_KEYS = new Set(["version", "never", "offerNeverAfterRemove", "neverInManaged", "defaults"]);
/** Keys a section may not take: the store's own, `neverBase` being one a change may carry. */
const OWN_KEYS = new Set([...KNOWN_KEYS, "neverBase"]);

const isNoDefaults = (d: Defaults): boolean => JSON.stringify(d) === JSON.stringify(NO_DEFAULTS);

export function fileSettings(dir: string = configDir(), lockOptions: SyncLockOptions = {}): SettingsStore {
  const path = join(dir, "settings.json");

  /** The file's content (an empty object if there is none), parsed and read. */
  const load = (): SettingsRead & { extra: Record<string, unknown>; content: Record<string, unknown> } => {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { ...readSettings({}), extra: {}, content: {} };
      }
      throw new SettingsFileError(`${path} cannot be read; fix or remove it`, { cause: error });
    }
    try {
      const read = readSettings(raw);
      const extra = Object.fromEntries(Object.entries(raw as object).filter(([key]) => !KNOWN_KEYS.has(key)));
      return { ...read, extra, content: raw as Record<string, unknown> };
    } catch (error) {
      if (error instanceof SettingsFileError) {
        throw new SettingsFileError(`${path}: ${error.message}; fix or remove it`, { cause: error });
      }
      throw error;
    }
  };

  /** Write `content` as the file: private, by temporary file and rename. */
  const write = (content: unknown): void => {
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, path);
  };

  return {
    section: (name) => {
      if (OWN_KEYS.has(name)) {
        throw new Error(`${name} is one of the settings' own settings, not a section`);
      }
      return {
        read: () => load().content[name],
        update: (change) => {
          mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
          withLockSync(`${path}.lock`, () => {
            const { content } = load();
            const { [name]: current, ...rest } = content;
            const next = change(current);
            write({ version: SETTINGS_VERSION, ...rest, ...(next === undefined ? {} : { [name]: next }) });
          }, lockOptions);
        },
      };
    },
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
        const content = {
          ...extra,
          version: SETTINGS_VERSION,
          never: next.never,
          offerNeverAfterRemove: next.offerNeverAfterRemove,
          neverInManaged: next.neverInManaged,
          // Nothing saved is nothing written: a file without it means the same.
          ...(isNoDefaults(next.defaults) ? {} : { defaults: next.defaults }),
        };
        write(content);
        return { settings: next, problems };
      }, lockOptions);
    },
  };
}
