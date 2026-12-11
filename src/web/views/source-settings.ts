/**
 * What the Settings' source sections share: whether each fact source is on
 * (read once per page load and again after a change), the event sent when one
 * is turned on or off, and the wrapper that runs a button's work with the
 * section's buttons disabled and its messages cleared.
 */

import type { FactSourceName } from "../../sources/names.js";
import { api } from "../api.js";
import { el, showError } from "../dom.js";

/** Sent on `window` when a source is turned on or off in Settings, so views showing whether it is on can say so again. */
export const SOURCES_CHANGED = "crosstune:sources-changed";

const known = new Map<FactSourceName, Promise<{ on: boolean }>>();

/** The source's public state for this page load; cached until `forgetSource`. */
export function readSource<T extends { on: boolean }>(name: FactSourceName): Promise<T> {
  let answer = known.get(name);
  if (answer === undefined) {
    answer = api<T>("GET", `/api/${name}`, undefined, "all").catch((error: unknown) => {
      known.delete(name);
      throw error;
    });
    known.set(name, answer);
  }
  return answer as Promise<T>;
}

/** Drop the cached answer (after a save or turning off). */
export function forgetSource(name: FactSourceName): void {
  known.delete(name);
}

/** Tell the page a source was turned on or off. */
export function announceSourcesChanged(): void {
  window.dispatchEvent(new Event(SOURCES_CHANGED));
}

/** Whether the source is turned on; false when it cannot be read. */
export async function sourceOn(name: FactSourceName): Promise<boolean> {
  try {
    return (await readSource(name)).on;
  } catch {
    return false;
  }
}

/** Run `work` with the section's buttons disabled and its error and result lines cleared; a failure shows as the error. */
export async function runSection(prefix: string, buttons: readonly string[], work: () => Promise<void>): Promise<void> {
  showError(el(`${prefix}-error`), undefined);
  showError(el(`${prefix}-result`), undefined);
  for (const id of buttons) el<HTMLButtonElement>(id).disabled = true;
  try {
    await work();
  } catch (error) {
    showError(el(`${prefix}-error`), (error as Error).message);
  } finally {
    for (const id of buttons) el<HTMLButtonElement>(id).disabled = false;
  }
}
