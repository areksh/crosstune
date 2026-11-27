import { checkSettings, cloneDefaults, cloneNever, DEFAULT_SETTINGS, type Settings, type SettingsRead, type SettingsStore } from "../settings/model.js";

/** A {@link SettingsStore} held in memory; `failWith` makes every use throw it. */
export class MemorySettings implements SettingsStore {
  failWith: Error | undefined;
  problems: string[] = [];

  constructor(public settings: Settings = { ...DEFAULT_SETTINGS, never: cloneNever(DEFAULT_SETTINGS.never), defaults: cloneDefaults(DEFAULT_SETTINGS.defaults) }) {}

  read(): SettingsRead {
    if (this.failWith !== undefined) {
      throw this.failWith;
    }
    return { settings: this.settings, problems: this.problems };
  }

  /** Sections, by name: raw values kept beside the settings. */
  sections = new Map<string, unknown>();

  section(name: string): { read(): unknown; update(change: (raw: unknown) => unknown): void } {
    if (["version", "never", "neverBase", "offerNeverAfterRemove", "neverInManaged", "defaults"].includes(name)) {
      throw new Error(`${name} is one of the settings' own settings, not a section`);
    }
    return {
      read: () => {
        if (this.failWith !== undefined) {
          throw this.failWith;
        }
        return this.sections.get(name);
      },
      update: (change) => {
        if (this.failWith !== undefined) {
          throw this.failWith;
        }
        const next = change(this.sections.get(name));
        if (next === undefined) {
          this.sections.delete(name);
        } else {
          this.sections.set(name, next);
        }
      },
    };
  }

  /** As the file store: checked, and the read's problems are what the write drops. */
  update(change: (settings: Settings) => Settings): SettingsRead {
    const { settings, problems } = this.read();
    const next = change(settings);
    checkSettings(next);
    this.settings = next;
    this.problems = [];
    return { settings: next, problems };
  }
}

/** Settings whose never-list holds these artist terms. */
export function neverArtists(...artists: string[]): MemorySettings {
  return new MemorySettings({ ...DEFAULT_SETTINGS, never: { artists, tracks: [], albums: [] } });
}
