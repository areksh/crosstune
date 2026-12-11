/** Whether a change of how long things are kept would make any of them shorter, which deletes what is older. */

import type { Preferences } from "./preferences.js";

export function shortened(current: Preferences["kept"], next: Preferences["kept"]): boolean {
  return (Object.keys(current) as (keyof Preferences["kept"])[]).some((field) => next[field] < current[field]);
}
