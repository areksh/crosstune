/**
 * Compare's routes, under `/api/compare/`: `resolve` reads two sides and
 * answers the comparison; `remove` takes songs out of one playlist the user
 * owns (a write: under the write lock, one history entry, tool `compare`).
 * Adding goes through `/api/commit` (`tool: "compare"`) or the transfer routes.
 */

import { withSavedPlaylists } from "../services/read-context.js";
import { CompareReadError, resolveCompare, type CompareSide } from "../features/compare.js";
import { commitRemovals } from "../features/playlist-manager.js";
import { ServiceError } from "../services/errors.js";
import { readId, type EntryId, type PlaylistId } from "../services/ids.js";
import { ownPlaylist, playlistId, record, RouteError, someIds, withWriteLock } from "./playlist-routes.js";
import type { ApiDeps, ApiRequest, ApiResponse } from "./router.js";

export const COMPARE_PREFIX = "/api/compare/";
export const COMPARE_RESOLVE = `${COMPARE_PREFIX}resolve`;
export const COMPARE_REMOVE = `${COMPARE_PREFIX}remove`;

/** Answer a `/api/compare/` request, or undefined when it is not one. */
export async function compareRoutes(req: ApiRequest, deps: ApiDeps): Promise<ApiResponse | undefined> {
  if (req.method !== "POST" || (req.path !== COMPARE_RESOLVE && req.path !== COMPARE_REMOVE)) {
    return undefined;
  }
  try {
    // A comparison is only shown; its removals read the playlist again (commitRemovals).
    return req.path === COMPARE_RESOLVE
      ? await withSavedPlaylists(() => resolve(req, deps))
      : await withWriteLock(deps, () => remove(req, deps));
  } catch (error) {
    if (error instanceof RouteError) {
      return { status: error.status, body: { error: error.message } };
    }
    throw error;
  }
}

async function resolve(req: ApiRequest, deps: ApiDeps): Promise<ApiResponse> {
  const body = record(req.body);
  const a = sideOf(body["a"], "a");
  const b = sideOf(body["b"], "b");
  const includeCredits = body["includeCredits"] ?? false;
  if (typeof includeCredits !== "boolean") {
    throw new RouteError(400, "includeCredits must be true or false");
  }
  if (req.headers.service === "all" && (a.type === "favourites" || b.type === "favourites")) {
    throw new RouteError(400, "Favourites can be compared only with a playlist on the same service.");
  }
  try {
    return { status: 200, body: await resolveCompare(deps.service, a, b, { includeCredits }) };
  } catch (error) {
    if (error instanceof CompareReadError) {
      const cause = error.cause;
      if (cause instanceof ServiceError) {
        throw new ServiceError(cause.service, cause.kind, error.message, { cause });
      }
      throw new RouteError(502, error.message);
    }
    if (error instanceof Error && !(error instanceof ServiceError)) {
      // sidesProblem: the request is at fault.
      throw new RouteError(400, error.message);
    }
    throw error;
  }
}

function sideOf(value: unknown, which: string): CompareSide {
  if (typeof value === "object" && value !== null) {
    const side = value as Record<string, unknown>;
    if (side["type"] === "favourites") {
      return { type: "favourites" };
    }
    const id = readId<PlaylistId>(side["playlistId"]);
    if (side["type"] === "playlist" && id !== undefined) {
      return { type: "playlist", playlistId: id };
    }
  }
  throw new RouteError(400, `${which} must be { type: 'favourites' } or { type: 'playlist', playlistId }`);
}

async function remove(req: ApiRequest, deps: ApiDeps): Promise<ApiResponse> {
  const removal = record(record(req.body)["removal"]);
  const id = playlistId(removal);
  const entries = someIds<EntryId>(removal["entries"], "entries");
  const playlist = await ownPlaylist(deps, id);
  const [report] = await commitRemovals(deps.service, [{ playlistId: id, entries }]);
  if (report !== undefined && report.removed > 0) {
    deps.history?.journal.label(`Removed ${report.removed} song${report.removed === 1 ? "" : "s"} from ${playlist.name}`);
  }
  return { status: 200, body: { report } };
}
