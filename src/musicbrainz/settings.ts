/**
 * The `musicbrainz` section of `settings.json`: no credentials, only its
 * presence (an empty object) turns the source on. Nothing is sent to
 * MusicBrainz without it.
 */

import { SettingsError } from "../settings/model.js";

export interface MusicbrainzConfig {}

export interface PublicMusicbrainz {
  on: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The stored section: an object is on; none is off; anything else is off with a problem. */
export function readMusicbrainz(raw: unknown): { config: MusicbrainzConfig | undefined; problems: string[] } {
  if (raw === undefined) {
    return { config: undefined, problems: [] };
  }
  if (!isRecord(raw)) {
    const reason = new SettingsError("it is not an object").message;
    return { config: undefined, problems: [`The musicbrainz settings are ignored: ${reason}`] };
  }
  return { config: {}, problems: [] };
}

export function publicMusicbrainz(config: MusicbrainzConfig | undefined): PublicMusicbrainz {
  return { on: config !== undefined };
}
