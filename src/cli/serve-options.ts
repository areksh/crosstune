/** Where the web UI listens and whether it opens the browser: flags, then the saved preferences. */

import type { Preferences } from "../settings/preferences.js";
import type { ServeArgs } from "./args.js";

export interface ServeStart {
  port: number;
  /** Only a port nobody asked for by flag may give way to a free one. */
  fallbackPort: boolean;
  open: boolean;
}

/** `--port` beats the saved port; `--no-open` beats the saved choice to open. */
export function serveStart(args: ServeArgs, saved: Preferences["ui"]): ServeStart {
  return {
    port: args.port ?? saved.port,
    fallbackPort: args.port === undefined,
    open: args.open ?? saved.openBrowser,
  };
}

/** What to tell when the wanted port was taken. */
export function fellBackLine(wanted: number, url: string): string {
  return `Port ${wanted} is in use, so the web UI is on ${url} this time.`;
}
