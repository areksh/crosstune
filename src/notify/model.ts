/**
 * Notification channels and which events they carry. Pure; the file they live
 * in is `src/cli/notify-store.ts`.
 *
 * An address or a token is a secret here (an ntfy topic or a webhook address is
 * a capability), so no message in this file repeats one, and the view for the
 * page and the logs ({@link publicNotify}) holds none.
 */

export const CHANNEL_TYPES = ["ntfy", "gotify", "discord", "webhook", "desktop"] as const;
export const EVENT_NAMES = ["changes", "failures", "signIn", "conflicts", "digest", "outside"] as const;
export type EventName = (typeof EVENT_NAMES)[number];

export type Channel =
  | { id: string; type: "ntfy"; url: string; token?: string }
  | { id: string; type: "gotify"; url: string; token: string }
  | { id: string; type: "discord"; url: string }
  | { id: string; type: "webhook"; url: string; headers?: Record<string, string> }
  | { id: string; type: "desktop" };

export interface NotifyConfig {
  channels: Channel[];
  events: Record<EventName, boolean>;
}

export const DEFAULT_NOTIFY: NotifyConfig = {
  channels: [],
  events: { changes: true, failures: true, signIn: true, conflicts: true, digest: false, outside: false },
};
export const MAX_CHANNELS = 10;

const MAX_URL_LENGTH = 2000;
const MAX_TOKEN_LENGTH = 500;
const MAX_HEADERS = 10;
const MAX_HEADER_VALUE_LENGTH = 500;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
const ID = /^[0-9a-f]{8}$/;

/** A value that is not acceptable. */
export class NotifyError extends Error {}

/** The keys each type may have besides `type`. */
const KEYS: Record<Channel["type"], readonly string[]> = {
  ntfy: ["url", "token"],
  gotify: ["url", "token"],
  discord: ["url"],
  webhook: ["url", "headers"],
  desktop: [],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isType(value: unknown): value is Channel["type"] {
  return (CHANNEL_TYPES as readonly unknown[]).includes(value);
}

function freshDefault(): NotifyConfig {
  return { channels: [], events: { ...DEFAULT_NOTIFY.events } };
}

/** The address, checked: its text is never put in a message. */
function checkUrl(type: Channel["type"], value: unknown): string {
  const text = typeof value === "string" && value.length <= MAX_URL_LENGTH ? value : undefined;
  let url: URL | undefined;
  try {
    url = text === undefined ? undefined : new URL(text);
  } catch {
    url = undefined;
  }
  if (text === undefined || url === undefined || (url.protocol !== "http:" && url.protocol !== "https:")) {
    throw new NotifyError("the address must start with http:// or https://");
  }
  if (url.username !== "" || url.password !== "") {
    throw new NotifyError("an address must not contain a user name or password; use a token or a header instead");
  }
  if (type === "discord" && url.protocol !== "https:") {
    throw new NotifyError("a Discord address must start with https://");
  }
  if (type === "ntfy") {
    const segments = url.pathname.split("/").slice(1);
    if (segments.length !== 1 || segments[0] === "") {
      throw new NotifyError("an ntfy address ends with its topic, as in https://ntfy.sh/my-topic");
    }
  }
  return text;
}

function checkToken(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_TOKEN_LENGTH) {
    throw new NotifyError(`the token must be 1 to ${MAX_TOKEN_LENGTH} characters`);
  }
  return value;
}

function checkHeaders(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) {
    throw new NotifyError("headers must be an object");
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_HEADERS) {
    throw new NotifyError(`a webhook may have at most ${MAX_HEADERS} headers`);
  }
  const headers: Record<string, string> = {};
  for (const [name, header] of entries) {
    if (!HEADER_NAME.test(name)) {
      throw new NotifyError("header names may use letters, digits and hyphens, up to 64 characters");
    }
    if (typeof header !== "string" || header.length === 0 || header.length > MAX_HEADER_VALUE_LENGTH || /[\r\n]/.test(header)) {
      throw new NotifyError(`header values must be 1 to ${MAX_HEADER_VALUE_LENGTH} characters, without line breaks`);
    }
    headers[name] = header;
  }
  return entries.length === 0 ? undefined : headers;
}

/** A channel with this id from `input`, strictly. */
function buildChannel(id: string, input: unknown): Channel {
  if (!isRecord(input)) {
    throw new NotifyError("a channel must be an object");
  }
  const type = input["type"];
  if (!isType(type)) {
    throw new NotifyError(`type must be one of: ${CHANNEL_TYPES.join(", ")}`);
  }
  for (const key of Object.keys(input)) {
    if (key !== "type" && !KEYS[type].includes(key)) {
      throw new NotifyError(`unknown setting: ${key}`);
    }
  }
  switch (type) {
    case "desktop":
      return { id, type };
    case "discord":
      return { id, type, url: checkUrl(type, input["url"]) };
    case "gotify": {
      const url = checkUrl(type, input["url"]);
      if (input["token"] === undefined) {
        throw new NotifyError("a Gotify channel needs a token");
      }
      return { id, type, url, token: checkToken(input["token"]) };
    }
    case "ntfy": {
      const url = checkUrl(type, input["url"]);
      return input["token"] === undefined ? { id, type, url } : { id, type, url, token: checkToken(input["token"]) };
    }
    case "webhook": {
      const url = checkUrl(type, input["url"]);
      const headers = input["headers"] === undefined ? undefined : checkHeaders(input["headers"]);
      return headers === undefined ? { id, type, url } : { id, type, url, headers };
    }
  }
}

/** What stops `channel` joining `channels`, as a message; undefined if nothing does. */
function whyNot(channels: readonly Channel[], channel: Channel): string | undefined {
  if (channels.length >= MAX_CHANNELS) {
    return `you can have at most ${MAX_CHANNELS} channels`;
  }
  if (channels.some((have) => have.id === channel.id)) {
    return "that id is already in use";
  }
  if (channel.type === "desktop" && channels.some((have) => have.type === "desktop")) {
    return "you already have desktop notifications";
  }
  return undefined;
}

/**
 * `config` with a channel made from `input`, strictly: anything wrong is
 * refused. Its id is whatever `newId` gives (8 hex characters).
 *
 * @throws {NotifyError}
 */
export function addChannel(config: NotifyConfig, input: unknown, newId: () => string): NotifyConfig {
  const channel = buildChannel(newId(), input);
  const why = whyNot(config.channels, channel);
  if (why !== undefined) {
    throw new NotifyError(why);
  }
  return { ...config, channels: [...config.channels, channel] };
}

/** @throws {NotifyError} if there is no channel with this id. */
export function removeChannel(config: NotifyConfig, id: string): NotifyConfig {
  if (!config.channels.some((channel) => channel.id === id)) {
    throw new NotifyError(`no channel ${id}`);
  }
  return { ...config, channels: config.channels.filter((channel) => channel.id !== id) };
}

/**
 * `config` with the events `change` names switched on or off, strictly.
 *
 * @throws {NotifyError}
 */
export function setEvents(config: NotifyConfig, change: unknown): NotifyConfig {
  if (!isRecord(change)) {
    throw new NotifyError("events must be an object");
  }
  const events = { ...config.events };
  for (const [name, value] of Object.entries(change)) {
    if (!(EVENT_NAMES as readonly string[]).includes(name)) {
      throw new NotifyError(`unknown event: ${name}`);
    }
    if (typeof value !== "boolean") {
      throw new NotifyError(`${name} must be true or false`);
    }
    events[name as EventName] = value;
  }
  return { ...config, events };
}

/**
 * The configuration a file holds, leniently: a bad channel or value is dropped
 * and reported (by its type and position, never its address or token),
 * everything else is kept. `undefined` is the default.
 */
export function readNotify(raw: unknown): { config: NotifyConfig; problems: string[] } {
  const config = freshDefault();
  const problems: string[] = [];
  if (raw === undefined) {
    return { config, problems };
  }
  if (!isRecord(raw)) {
    return { config, problems: ["notify must be an object"] };
  }

  const channels = raw["channels"];
  if (channels !== undefined && !Array.isArray(channels)) {
    problems.push("notify.channels must be a list");
  } else if (channels !== undefined) {
    channels.forEach((stored: unknown, position) => {
      const type = isRecord(stored) && isType(stored["type"]) ? stored["type"] : "unknown type";
      const where = `notify.channels[${position}] (${type})`;
      if (!isRecord(stored)) {
        problems.push(`${where}: a channel must be an object`);
        return;
      }
      const { id, ...rest } = stored;
      if (typeof id !== "string" || !ID.test(id)) {
        problems.push(`${where}: the id must be 8 lower-case hex characters`);
        return;
      }
      try {
        const channel = buildChannel(id, rest);
        const why = whyNot(config.channels, channel);
        if (why !== undefined) {
          problems.push(`${where}: ${why}`);
        } else {
          config.channels.push(channel);
        }
      } catch (error) {
        problems.push(`${where}: ${(error as Error).message}`);
      }
    });
  }

  const events = raw["events"];
  if (events !== undefined && !isRecord(events)) {
    problems.push("notify.events must be an object");
  } else if (events !== undefined) {
    for (const [name, value] of Object.entries(events)) {
      if (!(EVENT_NAMES as readonly string[]).includes(name)) {
        problems.push("notify.events has an event crosstune does not know");
      } else if (typeof value !== "boolean") {
        problems.push(`notify.events.${name} must be true or false`);
      } else {
        config.events[name as EventName] = value;
      }
    }
  }
  return { config, problems };
}

export interface PublicChannel {
  id: string;
  type: Channel["type"];
  /** The address's host name (and port), nothing else of it. */
  host?: string;
  hasToken?: boolean;
  headerNames?: string[];
}

export interface PublicNotify {
  channels: PublicChannel[];
  events: Record<EventName, boolean>;
}

/** The configuration as the page, the CLI and the logs may show it: no address, token or header value. */
export function publicNotify(config: NotifyConfig): PublicNotify {
  const channels = config.channels.map((channel): PublicChannel => {
    if (channel.type === "desktop") {
      return { id: channel.id, type: channel.type };
    }
    const shown: PublicChannel = { id: channel.id, type: channel.type, host: new URL(channel.url).host };
    if (channel.type === "ntfy" || channel.type === "gotify") {
      shown.hasToken = channel.token !== undefined;
    }
    if (channel.type === "webhook" && channel.headers !== undefined) {
      shown.headerNames = Object.keys(channel.headers);
    }
    return shown;
  });
  return { channels, events: { ...config.events } };
}

const NAMES: Record<Channel["type"], string> = {
  ntfy: "ntfy at",
  gotify: "Gotify at",
  discord: "Discord at",
  webhook: "webhook at",
  desktop: "Desktop notifications",
};

/** The only way a channel is named in logs, results and the page: `ntfy at ntfy.sh (a1b2c3d4)`. */
export function channelName(channel: PublicChannel): string {
  const words = channel.host === undefined ? NAMES[channel.type] : `${NAMES[channel.type]} ${channel.host}`;
  return `${words} (${channel.id})`;
}

/** What has been announced and when, kept so a standing problem is not repeated. */
export interface NotifyState {
  sent: Record<string, { at: string; name?: string }>;
  /** The Monday slot the last weekly summary covered, or when the event was first seen on. */
  digestAt?: string;
  /** When a weekly summary last reached no channel: it is tried again after the retry interval. */
  digestTriedAt?: string;
}

export interface NotifyStore {
  /** @throws {SettingsFileError} if the file cannot be used. */
  read(): { config: NotifyConfig; problems: string[] };
  /** Apply `change` to the configuration the file holds now and write the result; answers it. */
  update(change: (config: NotifyConfig) => NotifyConfig): NotifyConfig;
}

export interface NotifyStateStore {
  /** `{ sent: {} }` when the file is missing or unreadable. */
  load(): NotifyState;
  /**
   * Apply `change` to the state as it is now and keep the result, atomically:
   * no other process changes it in between (the file store holds a lock
   * across the read and the write). Answers the state kept.
   * @throws when that cannot be done safely (the lock is held too long).
   */
  update(change: (state: NotifyState) => NotifyState): NotifyState;
}
