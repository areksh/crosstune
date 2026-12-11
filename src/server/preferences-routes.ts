/**
 * The preferences: `GET /api/preferences` shows the values, the defaults and
 * the labels; `PUT` takes `{ change, confirm? }`; `POST /api/preferences/reset`
 * takes `{ group?, confirm? }`. A change that keeps snapshots or the run log
 * for fewer days is answered 409 with what it would remove, and written only
 * when the body says `confirm: true`.
 */

import type { KeptCounts } from "../cli/kept-counts.js";
import type { PreferencesStore } from "../cli/preferences-store.js";
import {
  applyPreferencesChange,
  PREFERENCE_DEFAULTS,
  PREFERENCE_GROUPS,
  PREFERENCE_LABELS,
  PreferencesError,
  resetPreferences,
  type PreferenceGroup,
  type Preferences,
} from "../settings/preferences.js";
import { shortened, shorteningMessage } from "../settings/shortening.js";
import type { ApiRequest, ApiResponse } from "./router.js";

export const PREFERENCES_PREFIX = "/api/preferences";

export interface PreferencesDeps {
  store: PreferencesStore;
  /** What the proposed `kept` values would delete; may throw when the snapshots cannot be listed. */
  counts(current: Preferences["kept"], next: Preferences["kept"]): Pick<KeptCounts, "versions" | "logEntries">;
  /** Called with the saved values after every write, so the process takes them at once. */
  onChanged(preferences: Preferences): void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function view(values: Preferences, port: number): ApiResponse {
  return {
    status: 200,
    body: {
      values,
      defaults: PREFERENCE_DEFAULTS,
      labels: PREFERENCE_LABELS,
      // A port takes effect at the next start.
      restartNeeded: values.ui.port !== 0 && values.ui.port !== port ? ["ui.port"] : [],
    },
  };
}

/** Writes through `save` unless `next(current)` shortens what is kept and `confirm` is not given. */
function write(
  deps: PreferencesDeps,
  port: number,
  confirm: boolean,
  next: (current: Preferences) => Preferences,
  save: () => Preferences,
): ApiResponse {
  const current = deps.store.read();
  const after = next(current);
  if (!confirm && shortened(current.kept, after.kept)) {
    let counts: Pick<KeptCounts, "versions" | "logEntries">;
    try {
      counts = deps.counts(current.kept, after.kept);
    } catch (error) {
      return { status: 500, body: { error: `Could not count what would be removed: ${(error as Error).message}` } };
    }
    return {
      status: 409,
      body: { error: shorteningMessage(counts), shortening: { versions: counts.versions, logEntries: counts.logEntries } },
    };
  }
  const saved = save();
  deps.onChanged(saved);
  return view(saved, port);
}

export async function preferencesRoutes(req: ApiRequest, deps: PreferencesDeps, port: number): Promise<ApiResponse | undefined> {
  const body = isRecord(req.body) ? req.body : {};
  if (req.path === PREFERENCES_PREFIX && req.method === "GET") {
    return view(deps.store.read(), port);
  }
  if (req.path === PREFERENCES_PREFIX && req.method === "PUT") {
    const change = body["change"];
    try {
      return write(deps, port, body["confirm"] === true, (current) => applyPreferencesChange(current, change), () => deps.store.update(change));
    } catch (error) {
      if (error instanceof PreferencesError) {
        return { status: 400, body: { error: error.message } };
      }
      throw error;
    }
  }
  if (req.path === `${PREFERENCES_PREFIX}/reset` && req.method === "POST") {
    const group = body["group"];
    if (group !== undefined && !(PREFERENCE_GROUPS as readonly unknown[]).includes(group)) {
      return { status: 400, body: { error: `Unknown setting: ${String(group)}` } };
    }
    const one = group as PreferenceGroup | undefined;
    return write(deps, port, body["confirm"] === true, (current) => resetPreferences(current, one), () => deps.store.reset(one));
  }
  return undefined;
}
