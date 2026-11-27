import { DEFAULT_NOTIFY, type NotifyConfig, type NotifyStore } from "../notify/model.js";

/** A {@link NotifyStore} held in memory; `failWith` makes every use throw it. */
export class MemoryNotify implements NotifyStore {
  failWith: Error | undefined;
  problems: string[] = [];

  constructor(public config: NotifyConfig = { ...DEFAULT_NOTIFY, channels: [], events: { ...DEFAULT_NOTIFY.events } }) {}

  read(): { config: NotifyConfig; problems: string[] } {
    if (this.failWith !== undefined) {
      throw this.failWith;
    }
    return { config: this.config, problems: this.problems };
  }

  update(change: (config: NotifyConfig) => NotifyConfig): NotifyConfig {
    this.config = change(this.read().config);
    return this.config;
  }
}
