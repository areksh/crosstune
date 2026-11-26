import { checkSettings, cloneNever, DEFAULT_SETTINGS, type Settings, type SettingsRead, type SettingsStore } from "../settings/model.js";

/** A {@link SettingsStore} held in memory; `failWith` makes every use throw it. */
export class MemorySettings implements SettingsStore {
  failWith: Error | undefined;
  problems: string[] = [];

  constructor(public settings: Settings = { ...DEFAULT_SETTINGS, never: cloneNever(DEFAULT_SETTINGS.never) }) {}

  read(): SettingsRead {
    if (this.failWith !== undefined) {
      throw this.failWith;
    }
    return { settings: this.settings, problems: this.problems };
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
