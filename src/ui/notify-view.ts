/** The wording and parsing behind Settings' Notifications section. */

import type { Channel, EventName, PublicChannel } from "../notify/model.js";
import type { SendResult } from "../notify/send.js";

const EVENT_LABELS: Record<EventName, string> = {
  changes: "A playlist changed, or has suggestions",
  failures: "A playlist failed three times in a row, or works again",
  signIn: "A service needs a sign-in, or one is about to end",
  conflicts: "A linked playlist's copies disagree",
  digest: "A weekly summary (Mondays)",
  outside: "A playlist changed outside crosstune",
};

export function eventLabel(name: EventName): string {
  return EVENT_LABELS[name];
}

/** What to say of a channel besides its name: that it has a token, or which headers; never a value. */
export function channelDetail(channel: PublicChannel): string {
  if (channel.hasToken === true) {
    return "token set";
  }
  if (channel.headerNames !== undefined && channel.headerNames.length > 0) {
    return `headers: ${channel.headerNames.join(", ")}`;
  }
  return "";
}

/** Which fields the form shows for a type of channel. */
export function fieldsFor(type: Channel["type"]): { url: boolean; token: "required" | "optional" | false; headers: boolean } {
  switch (type) {
    case "ntfy":
      return { url: true, token: "optional", headers: false };
    case "gotify":
      return { url: true, token: "required", headers: false };
    case "discord":
      return { url: true, token: false, headers: false };
    case "webhook":
      return { url: true, token: false, headers: true };
    case "desktop":
      return { url: false, token: false, headers: false };
  }
}

/** An example address for a type of channel, for the empty field; none for the desktop. */
export function urlPlaceholder(type: Channel["type"]): string {
  switch (type) {
    case "ntfy":
      return "https://ntfy.sh/your-topic";
    case "gotify":
      return "https://gotify.example.com";
    case "discord":
      return "https://discord.com/api/webhooks/…";
    case "webhook":
      return "https://…";
    case "desktop":
      return "";
  }
}

/** One line for the outcome of a test send. */
export function resultLine(result: SendResult): string {
  if (result.skipped === true) {
    return `${result.name}: skipped (no desktop notifications on this system)`;
  }
  return result.ok ? `${result.name}: sent` : `${result.name}: failed (${result.error ?? "no reason given"})`;
}

/**
 * Headers from the box: one `Name: value` per line, blank lines ignored.
 *
 * @throws {Error} on a line that is not a name and a value.
 */
export function parseHeaders(text: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of text.split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    const colon = line.indexOf(":");
    const name = colon < 0 ? "" : line.slice(0, colon).trim();
    const value = colon < 0 ? "" : line.slice(colon + 1).trim();
    if (name === "" || value === "") {
      throw new Error('Each header is "Name: value" on its own line.');
    }
    headers[name] = value;
  }
  return headers;
}
