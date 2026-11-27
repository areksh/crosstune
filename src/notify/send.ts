/**
 * Posts a message to every channel. It does no I/O of its own (`fetch` and the
 * command runner are given) and never throws. A result never holds an address,
 * a token or a header value: a failure is sorted into one of a few fixed
 * phrases, and the error's own text (which Node may fill with the URL) is
 * never copied.
 */

import { desktopCommand, requestFor, type Message } from "./message.js";
import { channelName, publicNotify, type Channel } from "./model.js";

export interface SendDeps {
  fetch: (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
  ) => Promise<{ ok: boolean; status: number }>;
  run: (command: string, args: readonly string[]) => Promise<void>;
  platform: NodeJS.Platform;
  /** Per channel; default 10 000. */
  timeoutMs?: number;
}

export interface SendResult {
  id: string;
  name: string;
  ok: boolean;
  skipped?: boolean;
  error?: string;
}

const DEFAULT_TIMEOUT_MS = 10_000;

/** The masked name; a name from type and id alone when the address cannot be read. */
function nameOf(channel: Channel): { name: string; usable: boolean } {
  try {
    return { name: maskedName(channel), usable: true };
  } catch {
    return { name: `${channel.type} (${channel.id})`, usable: false };
  }
}

function maskedName(channel: Channel): string {
  const [shown] = publicNotify({
    channels: [channel],
    events: { changes: true, failures: true, signIn: true, conflicts: true, digest: false, outside: false },
  }).channels;
  return channelName(shown!);
}

function isTimeout(error: unknown, signal: AbortSignal): boolean {
  const name = typeof error === "object" && error !== null ? (error as { name?: unknown }).name : undefined;
  return signal.aborted || name === "TimeoutError" || name === "AbortError";
}

/** Rejects when `signal` aborts, whatever the work does. */
function untilAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    const abort = (): void => reject(signal.reason ?? new Error("aborted"));
    if (signal.aborted) {
      abort();
    } else {
      signal.addEventListener("abort", abort, { once: true });
    }
  });
}

async function sendOne(channel: Channel, message: Message, deps: SendDeps): Promise<Omit<SendResult, "id" | "name">> {
  if (channel.type === "desktop") {
    const command = desktopCommand(deps.platform, message);
    if (command === undefined) {
      return { ok: true, skipped: true };
    }
    const signal = AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    try {
      await Promise.race([Promise.resolve().then(() => deps.run(command.command, command.args)), untilAborted(signal)]);
      return { ok: true };
    } catch {
      return { ok: false, error: "the desktop notification command failed" };
    }
  }

  const signal = AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const request = requestFor(channel, message);
    const response = await Promise.race([
      Promise.resolve().then(() =>
        deps.fetch(request.url, { method: request.method, headers: request.headers, body: request.body, signal }),
      ),
      untilAborted(signal),
    ]);
    return response.ok ? { ok: true } : { ok: false, error: `HTTP ${response.status}` };
  } catch (error) {
    return { ok: false, error: isTimeout(error, signal) ? "timed out" : "could not be reached" };
  }
}

/** Tries every channel in parallel; always resolves, one result per channel in order. */
export async function send(channels: readonly Channel[], message: Message, deps: SendDeps): Promise<SendResult[]> {
  return Promise.all(
    channels.map(async (channel): Promise<SendResult> => {
      const { name, usable } = nameOf(channel);
      try {
        if (!usable) {
          return { id: channel.id, name, ok: false, error: "could not be reached" };
        }
        return { id: channel.id, name, ...(await sendOne(channel, message, deps)) };
      } catch {
        return { id: channel.id, name, ok: false, error: "could not be reached" };
      }
    }),
  );
}
