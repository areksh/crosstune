/**
 * Notifications: `GET /api/notify` reads the channels and event switches,
 * `POST /api/notify/channels` adds a channel, `POST /api/notify/channels/remove`
 * removes one, `PUT /api/notify/events` switches event groups, and
 * `POST /api/notify/test` sends a test message. A channel's address, token and
 * header values are never in a response: every body with channels in it is the
 * masked {@link publicNotify}, every error text comes from `NotifyError` (which
 * never repeats a value), and test results are `SendResult`s. An unusable
 * `settings.json` is a `SettingsFileError`, which the router answers with 409.
 */

import {
  addChannel,
  NotifyError,
  publicNotify,
  removeChannel,
  setEvents,
  type Channel,
  type NotifyStore,
} from "../notify/model.js";
import type { SendResult } from "../notify/send.js";
import type { ApiRequest, ApiResponse } from "./router.js";

export const NOTIFY_PREFIX = "/api/notify";

export interface NotifyDeps {
  store: NotifyStore;
  /** A new channel id (8 hex characters). */
  newId(): string;
  /** Send the test message to these channels. */
  test(channels: readonly Channel[]): Promise<SendResult[]>;
}

const fail = (status: number, error: string): ApiResponse => ({ status, body: { error } });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Apply a change to the stored configuration: the masked result, or the refusal. */
function change(store: NotifyStore, apply: Parameters<NotifyStore["update"]>[0], refusal: number): ApiResponse {
  try {
    return { status: 200, body: { notify: publicNotify(store.update(apply)) } };
  } catch (error) {
    if (error instanceof NotifyError) {
      return fail(refusal, error.message);
    }
    throw error;
  }
}

/** @throws {SettingsFileError} when the file cannot be used. */
export async function notifyRoutes(req: ApiRequest, deps: NotifyDeps): Promise<ApiResponse> {
  const { store } = deps;
  if (req.path === NOTIFY_PREFIX && req.method === "GET") {
    const { config, problems } = store.read();
    return { status: 200, body: { notify: publicNotify(config), problems } };
  }
  if (req.path === `${NOTIFY_PREFIX}/channels` && req.method === "POST") {
    return change(store, (config) => addChannel(config, req.body, deps.newId), 400);
  }
  if (req.path === `${NOTIFY_PREFIX}/channels/remove` && req.method === "POST") {
    const id = isRecord(req.body) ? req.body["id"] : undefined;
    if (typeof id !== "string") {
      return fail(400, "id must be text");
    }
    return change(store, (config) => removeChannel(config, id), 404);
  }
  if (req.path === `${NOTIFY_PREFIX}/events` && req.method === "PUT") {
    return change(store, (config) => setEvents(config, req.body), 400);
  }
  if (req.path === `${NOTIFY_PREFIX}/test` && req.method === "POST") {
    return testSend(req.body, deps);
  }
  return fail(404, "not found");
}

async function testSend(body: unknown, deps: NotifyDeps): Promise<ApiResponse> {
  const id = isRecord(body) ? body["id"] : undefined;
  if (body !== undefined && body !== null && !isRecord(body)) {
    return fail(400, "the body must be an object");
  }
  if (id !== undefined && typeof id !== "string") {
    return fail(400, "id must be text");
  }
  const { channels } = deps.store.read().config;
  if (channels.length === 0) {
    return fail(400, "There are no channels to test.");
  }
  const chosen = id === undefined ? channels : channels.filter((channel) => channel.id === id);
  if (chosen.length === 0) {
    return fail(404, `no channel ${id}`);
  }
  return { status: 200, body: { results: await deps.test(chosen) } };
}
