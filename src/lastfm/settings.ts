/**
 * The `lastfm` section of `settings.json`: a username and a read-only API key.
 * Only {@link publicLastfm} may leave the server, and it keeps the key's last
 * four characters alone. No problem text carries a value.
 */

import { SettingsError } from "../settings/model.js";

export interface LastfmConfig {
  username: string;
  apiKey: string;
}

export interface PublicLastfm {
  on: boolean;
  username?: string;
  keyEnds?: string;
}

const USERNAME = /^[A-Za-z][A-Za-z0-9_-]{1,14}$/;
const API_KEY = /^[0-9a-fA-F]{32}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @throws {SettingsError} for a bad username or key (never quoting either). */
export function checkLastfm(input: unknown): LastfmConfig {
  if (!isRecord(input)) {
    throw new SettingsError("Last.fm needs a username and an API key");
  }
  const username = typeof input["username"] === "string" ? input["username"].trim() : undefined;
  const apiKey = typeof input["apiKey"] === "string" ? input["apiKey"].trim() : undefined;
  if (username === undefined || !USERNAME.test(username)) {
    throw new SettingsError("The Last.fm username is 2 to 15 letters, digits, - or _, and starts with a letter");
  }
  if (apiKey === undefined || !API_KEY.test(apiKey)) {
    throw new SettingsError("The Last.fm API key is 32 letters and digits (0-9, a-f)");
  }
  return { username, apiKey };
}

/** The stored section: a good one is the config; none is off; a bad one is off with a problem. */
export function readLastfm(raw: unknown): { config: LastfmConfig | undefined; problems: string[] } {
  if (raw === undefined) {
    return { config: undefined, problems: [] };
  }
  try {
    return { config: checkLastfm(raw), problems: [] };
  } catch (error) {
    const reason = error instanceof SettingsError ? error.message : "it cannot be read";
    return { config: undefined, problems: [`The lastfm settings are ignored: ${reason}`] };
  }
}

export function publicLastfm(config: LastfmConfig | undefined): PublicLastfm {
  return config === undefined
    ? { on: false }
    : { on: true, username: config.username, keyEnds: config.apiKey.slice(-4) };
}
