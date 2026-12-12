/**
 * `GET /api/player/config` says whether Qobuz can play and how a preview is
 * cut; `POST /api/player/ticket` opens a song (so what Qobuz delivers, or why
 * it cannot play, comes back as JSON) and hands the page a ticket for
 * `/audio/<ticket>`, pinned to the file just opened. The "older stream path"
 * preference is read here, so a change applies from the next ticket. The page
 * never gets a Qobuz address.
 */

import { parseId } from "../services/ids.js";
import { PlaybackError } from "../services/qobuz/audio/qobuz-audio.js";
import type { PlayerQuality } from "../services/qobuz/audio/formats.js";
import type { Preferences } from "../settings/preferences.js";
import { AUDIO_PREFIX, isSignInRefused, type PlayerDeps } from "./audio-route.js";
import type { ApiRequest, ApiResponse } from "./router.js";

export const PLAYER_PREFIX = "/api/player";

const fail = (status: number, error: string): ApiResponse => ({ status, body: { error } });

export async function playerRoutes(req: ApiRequest, deps: PlayerDeps, preferences: Preferences): Promise<ApiResponse | undefined> {
  if (req.path === `${PLAYER_PREFIX}/config` && req.method === "GET") {
    return {
      status: 200,
      body: {
        available: deps.audio() !== undefined,
        previewStartSeconds: preferences.player.previewStartSeconds,
        previewLengthSeconds: preferences.player.previewLengthSeconds,
        previewCount: preferences.player.previewCount,
        previewEverySeconds: preferences.player.previewEverySeconds,
      },
    };
  }
  if (req.path === `${PLAYER_PREFIX}/ticket` && req.method === "POST") {
    const body = req.body as { trackId?: unknown; best?: unknown } | null | undefined;
    const parsed = typeof body?.trackId === "string" ? parseId(body.trackId) : undefined;
    if (parsed === undefined || parsed.service !== "qobuz" || !/^[1-9]\d{0,15}$/.test(parsed.native)) {
      return fail(400, "Give a Qobuz song");
    }
    const audio = deps.audio();
    if (audio === undefined) return fail(503, "Qobuz is not connected");
    const trackId = Number(parsed.native);
    const highest: PlayerQuality = body?.best === true ? "24/192" : preferences.player.highestQuality;
    const legacyOnly = preferences.player.legacyStream;
    try {
      const opened = await audio.open(trackId, highest, { legacyOnly });
      const ticket = deps.tickets.issue({ opened });
      return {
        status: 200,
        body: {
          url: `${AUDIO_PREFIX}${ticket}`,
          format: {
            label: opened.label,
            contentType: opened.contentType,
            ...(opened.bitDepth !== undefined && { bitDepth: opened.bitDepth }),
            ...(opened.samplingRate !== undefined && { samplingRate: opened.samplingRate }),
            path: opened.path,
          },
        },
      };
    } catch (error) {
      // The router tells the accounts the sign-in expired, and the page.
      if (isSignInRefused(error)) throw error;
      if (error instanceof PlaybackError && error.kind === "sample-only") return fail(422, "Qobuz only offers a sample of this song");
      if (error instanceof PlaybackError && error.kind === "unavailable") return fail(422, "Qobuz cannot play this song");
      return fail(502, "Qobuz could not be reached to play this song");
    }
  }
  return undefined;
}
