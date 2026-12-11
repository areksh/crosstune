/**
 * The `listenbrainz` section of `settings.json`: an optional User Token (a
 * UUID) and the user name ListenBrainz gave for it. Only
 * {@link publicListenbrainz} may leave the server, and it keeps the token's
 * last four characters alone. No problem text carries a value.
 */

import { SettingsError } from "../settings/model.js";

export interface ListenbrainzConfig {
  token?: string;
  /** The name validate-token returned. */
  user?: string;
}

export interface PublicListenbrainz {
  on: boolean;
  user?: string;
  tokenEnds?: string;
}

const TOKEN = /^[0-9a-fA-F-]{36}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @throws {SettingsError} for a bad token (never quoting it). */
export function checkListenbrainz(input: unknown): ListenbrainzConfig {
  if (!isRecord(input)) {
    throw new SettingsError("ListenBrainz settings are an object, with an optional token");
  }
  const config: ListenbrainzConfig = {};
  const raw = input["token"];
  if (raw !== undefined) {
    const token = typeof raw === "string" ? raw.trim() : undefined;
    if (token === undefined || !TOKEN.test(token)) {
      throw new SettingsError("The ListenBrainz token is the 36-character User Token from listenbrainz.org/settings");
    }
    config.token = token;
  }
  const user = typeof input["user"] === "string" ? input["user"].trim() : "";
  if (user !== "") config.user = user;
  return config;
}

/** The stored section: a good one is the config; none is off; a bad one is off with a problem. */
export function readListenbrainz(raw: unknown): { config: ListenbrainzConfig | undefined; problems: string[] } {
  if (raw === undefined) {
    return { config: undefined, problems: [] };
  }
  try {
    return { config: checkListenbrainz(raw), problems: [] };
  } catch (error) {
    const reason = error instanceof SettingsError ? error.message : "it cannot be read";
    return { config: undefined, problems: [`The listenbrainz settings are ignored: ${reason}`] };
  }
}

export function publicListenbrainz(config: ListenbrainzConfig | undefined): PublicListenbrainz {
  if (config === undefined) return { on: false };
  return {
    on: true,
    ...(config.user !== undefined ? { user: config.user } : {}),
    ...(config.token !== undefined ? { tokenEnds: config.token.slice(-4) } : {}),
  };
}
