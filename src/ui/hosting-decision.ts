/**
 * What to do on opening a tool hosted on a source (src/web/hosting.ts): show
 * it, load the page afresh on the tool's service, load it afresh for a new
 * source, or refuse a service that is not connected (switching to one could
 * never stick, and would reload for ever).
 */

import type { ServiceName } from "../services/names.js";
import { fallbackService } from "./defaults.js";

export type HostingDecision =
  /** `fill`: put the route's source in the tool (not again on coming back to it). */
  | { kind: "show"; fill: boolean }
  | { kind: "switch"; to: ServiceName | "all" }
  | { kind: "fresh" }
  | { kind: "not-connected"; service: ServiceName };

export function hostingDecision(input: {
  /** The service the tool must work on ("all": every one); undefined when the page's own stands. */
  target?: ServiceName | "all";
  /** The page's remembered service (or "all"), as stored. */
  remembered?: string;
  connected: readonly ServiceName[];
  /** The saved default service: stands in for the first connected when nothing is remembered. */
  preferred?: ServiceName | null;
  /** Where this tool was last hosted on this page load. */
  lastHere?: string;
  hash: string;
}): HostingDecision {
  const { target, remembered, connected, preferred, lastHere, hash } = input;
  if (target === "all") {
    // Only worth it with two services or more; with one, that one is all of them.
    if (connected.length > 1 && remembered !== "all") {
      return { kind: "switch", to: "all" };
    }
  } else if (target !== undefined) {
    if (!connected.includes(target)) {
      return { kind: "not-connected", service: target };
    }
    if (target !== (remembered ?? fallbackService(connected, preferred))) {
      return { kind: "switch", to: target };
    }
  }
  if (lastHere !== undefined && lastHere !== hash) {
    return { kind: "fresh" };
  }
  return { kind: "show", fill: lastHere === undefined };
}

/**
 * The service a tool that starts a new playlist must work on: the tab's when it
 * is one; every service for Combine and Compare under All; for another tool with the page
 * on all of them, the saved default service when it is connected (the tool
 * works on one at a time); else undefined, the page's own standing.
 */
export function newToolService(input: {
  tab: string;
  tool: string;
  connected: readonly ServiceName[];
  remembered?: string;
  preferred?: ServiceName | null;
}): ServiceName | "all" | undefined {
  const { tab, tool, connected, remembered, preferred } = input;
  if (tab !== "all") {
    return tab as ServiceName;
  }
  if (tool === "combine" || tool === "compare") {
    return "all";
  }
  return remembered === "all" && connected.length > 1 && preferred != null && connected.includes(preferred) ? preferred : undefined;
}
