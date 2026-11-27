/**
 * The music service the page is on -- or all of them -- which every request
 * names, and the server works there. Remembered in this browser when the
 * person chooses one; with none remembered, the saved default service (or the
 * first connected) for each load. Views load their lists once, so choosing
 * another loads the page afresh.
 */

import { isServiceName, type ServiceName } from "../services/names.js";
import { fallbackService } from "../ui/defaults.js";
import type { Tab } from "../ui/library.js";

const STORAGE_KEY = "crosstune:service";

/** A service, or every connected one at once. */
export type Choice = ServiceName | "all";

function readStored(): Choice | undefined {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return isServiceName(value) || value === "all" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The choice as this page loaded it; another tab's later choice does not reach it. */
let chosen: Choice | undefined = readStored();

/**
 * The saved default service ("Open tools on"), as the first read of the
 * settings found it, successful or not (none when it failed): a later change
 * applies when the page is next loaded, as views load once.
 */
let preferred: ServiceName | null = null;
let preferredKnown = false;

export function setPreferredService(service: ServiceName | null): void {
  if (!preferredKnown) {
    preferred = service;
    preferredKnown = true;
  }
}

export function preferredService(): ServiceName | null {
  return preferred;
}

/**
 * The service this page works on: the remembered one, read once per page load;
 * with none remembered, the saved default when it is connected, else the first
 * connected (once the accounts are read), so every call names the service it
 * means.
 */
export function chosenService(): Choice | undefined {
  return chosen ?? fallbackService(connected, preferred);
}

/** The choice remembered in this browser, as this page has it (none: the fallback stands). */
export function rememberedService(): Choice | undefined {
  return chosen;
}

/** Remember the choice (for this page and the next load); undefined for the first that is connected. */
export function rememberService(choice: Choice | undefined): void {
  try {
    if (choice === undefined) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, choice);
    }
  } catch {
    // Storage unavailable: the server's default is used.
  }
  // Read back, so that with no storage the choice does not stick (callers check for that).
  chosen = readStored();
}

/**
 * Forget the remembered choice for the next load, so that it opens on the
 * saved default service; this page stays on the service it loaded with.
 */
export function forgetService(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage unavailable: nothing is remembered.
  }
}

let connected: readonly ServiceName[] = [];

/** The services that are connected, once the page has asked. */
export function connectedServices(): readonly ServiceName[] {
  return connected;
}

export function setConnectedServices(services: readonly ServiceName[]): void {
  connected = services;
}

let settle: () => void = () => {};
const settled = new Promise<void>((resolve) => {
  settle = resolve;
});

/**
 * Settled once the page knows the service it works on: after its first read of
 * the settings and of the accounts, each successful or not. A call that names
 * no service waits for it (src/web/api.ts), or it would go to the server's own
 * first rather than the one the page settles on.
 */
export function servicesKnown(): Promise<void> {
  return settled;
}

/** Say the page knows its service (start-up's reads have finished, however they ended). */
export function settleServices(): void {
  settle();
}

/** The one service the page works on: the remembered one if connected, else the fallback. */
export function workingService(): ServiceName | undefined {
  const chosen = chosenService();
  return connected.find((service) => service === chosen) ?? fallbackService(connected, preferred);
}

const TAB_KEY = "crosstune:tab";

/**
 * The service tab the sidebar shows (or "all"). Only a filter on the list:
 * a tool works on its playlist's service, or on the one remembered above.
 */
export function chosenTab(): string | undefined {
  try {
    return localStorage.getItem(TAB_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

export function rememberTab(tab: Tab): void {
  try {
    localStorage.setItem(TAB_KEY, tab);
  } catch {
    // Storage unavailable: the tab lasts this page.
  }
}
