/**
 * The music service the page is on -- or all of them -- which every request
 * names, and the server works there. Remembered in this browser. Views load
 * their lists once, so choosing another loads the page afresh.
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
 * The saved default service ("Open tools on"), as the settings first read it:
 * a later change applies when the page is next loaded, as views load once.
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
 * with none remembered, the saved default when it is connected, so every call
 * names the service it means (the server's own first is not relied on).
 */
export function chosenService(): Choice | undefined {
  return chosen ?? (preferred !== null && connected.includes(preferred) ? preferred : undefined);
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

let connected: readonly ServiceName[] = [];

/** The services that are connected, once the page has asked. */
export function connectedServices(): readonly ServiceName[] {
  return connected;
}

export function setConnectedServices(services: readonly ServiceName[]): void {
  connected = services;
  known = true;
  for (const listener of knownListeners.splice(0)) {
    listener();
  }
}

let known = false;
const knownListeners: Array<() => void> = [];

/**
 * Run `listener` once the connected services and the saved default service are
 * known (at once if they already are). A call made sooner would name no
 * service, and the server would answer for its own first, not the one the page
 * settles on.
 */
export function onServicesKnown(listener: () => void): void {
  if (known) {
    listener();
  } else {
    knownListeners.push(listener);
  }
}

/** The one service the page works on: the remembered one if connected, else the first. */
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
