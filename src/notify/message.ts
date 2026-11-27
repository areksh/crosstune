/**
 * One message from a pass's notices, and how each kind of channel is told it.
 * Pure: `send.ts` does the posting. A channel's address and token are secrets,
 * so they appear only in the request built for that channel.
 */

import type { Channel } from "./model.js";
import type { Notice } from "./notices.js";

export interface Message {
  title: string;
  body: string;
  urgent: boolean;
}

/** Lines of a body before "and k more". */
export const MAX_LINES = 30;

const DISCORD_LIMIT = 2000;
/** ntfy's limit on a message, in UTF-8 bytes; a longer one becomes an attachment. */
const NTFY_LIMIT_BYTES = 4000;

export const TEST_MESSAGE: Message = {
  title: "crosstune",
  body: "This is a test message from crosstune. Notifications are working.",
  urgent: false,
};

/** One batched message for `notices`; undefined when there are none. */
export function messageOf(notices: readonly Notice[]): Message | undefined {
  if (notices.length === 0) {
    return undefined;
  }
  const urgent = notices.filter((notice) => notice.urgent).length;
  const changed = notices.filter((notice) => notice.kind === "changes").length;
  let title = "crosstune";
  if (urgent > 0) {
    title = urgent === 1 ? "crosstune: 1 thing needs you" : `crosstune: ${urgent} things need you`;
  } else if (changed > 0) {
    title = changed === 1 ? "crosstune: 1 playlist updated" : `crosstune: ${changed} playlists updated`;
  }
  const lines = notices.slice(0, MAX_LINES).map((notice) => notice.text);
  if (notices.length > MAX_LINES) {
    lines.push(`and ${notices.length - MAX_LINES} more`);
  }
  return { title, body: lines.join("\n"), urgent: urgent > 0 };
}

export interface HttpRequest {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: string;
}

function cut(text: string, limit: number): string {
  const points = [...text];
  return points.length <= limit ? text : `${points.slice(0, limit - 1).join("")}…`;
}

/** `text` in at most `limit` UTF-8 bytes, never splitting a character, ending in "…" when cut. */
function cutBytes(text: string, limit: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= limit) {
    return text;
  }
  let room = limit - encoder.encode("…").length;
  let kept = "";
  for (const point of text) {
    room -= encoder.encode(point).length;
    if (room < 0) {
      break;
    }
    kept += point;
  }
  return `${kept}…`;
}

/** The request that tells `channel` about `message`. */
export function requestFor(channel: Exclude<Channel, { type: "desktop" }>, message: Message): HttpRequest {
  const json = { "Content-Type": "application/json" };
  const post = (url: string, headers: Record<string, string>, body: unknown): HttpRequest => ({
    url,
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  switch (channel.type) {
    case "ntfy": {
      const address = new URL(channel.url);
      const topic = decodeURIComponent(address.pathname.slice(1));
      const headers = channel.token === undefined ? json : { ...json, Authorization: `Bearer ${channel.token}` };
      return post(`${address.origin}/`, headers, {
        topic,
        title: message.title,
        message: cutBytes(message.body, NTFY_LIMIT_BYTES),
        priority: message.urgent ? 4 : 3,
      });
    }
    case "gotify":
      return post(
        `${channel.url.replace(/\/+$/, "")}/message`,
        { ...json, "X-Gotify-Key": channel.token },
        { title: message.title, message: message.body, priority: message.urgent ? 8 : 4 },
      );
    case "discord":
      return post(channel.url, json, { content: cut(`**${message.title}**\n${message.body}`, DISCORD_LIMIT) });
    case "webhook": {
      const headers: Record<string, string> = { ...json };
      for (const [name, value] of Object.entries(channel.headers ?? {})) {
        if (name.toLowerCase() !== "content-type") {
          headers[name] = value;
        }
      }
      return post(channel.url, headers, { title: message.title, body: message.body, urgent: message.urgent });
    }
  }
}

/** A run of line terminators, which AppleScript strings cannot hold. */
const LINE_BREAKS = /[\r\n\u2028\u2029]+/g;

function escapeScript(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** The command that shows `message` on this platform, run without a shell; undefined where there is none. */
export function desktopCommand(platform: NodeJS.Platform, message: Message): { command: string; args: string[] } | undefined {
  if (platform === "linux") {
    return {
      command: "notify-send",
      args: ["--app-name=crosstune", message.urgent ? "--urgency=critical" : "--urgency=normal", "--", message.title, message.body],
    };
  }
  if (platform === "darwin") {
    const body = escapeScript(message.body.replace(LINE_BREAKS, "; "));
    return {
      command: "osascript",
      args: ["-e", `display notification "${body}" with title "${escapeScript(message.title.replace(LINE_BREAKS, " "))}"`],
    };
  }
  return undefined;
}
