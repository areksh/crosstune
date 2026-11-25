/**
 * Sign-ins in progress: from opening a service's page until its redirect comes
 * back, to the listener or pasted by hand.
 *
 * A redirect is taken only if it carries the `state` of a sign-in started here,
 * for that service, not used before and not too old -- so a page that sends the
 * browser to the listener cannot connect an account of its own. Qobuz's flow
 * carries no state, so the sign-in's state goes in the address Qobuz is sent
 * back to (`/q/<state>`, {@link qobuzRedirectPath}); its redirect is taken
 * only on that address, while that sign-in waits.
 */

import { randomBytes, timingSafeEqual } from "node:crypto";

import { labelOf } from "../services/errors.js";
import { isServiceName, type ServiceName } from "../services/names.js";
import { newPkce } from "../services/oauth.js";

/** How long a sign-in may take. */
export const SIGN_IN_MINUTES = 10;

/** A sign-in that did not work; the message is for the user. */
export class SignInError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SignInError";
  }
}

interface Waiting {
  state: string;
  verifier: string;
  startedAt: number;
}

export interface CompletedSignIn {
  service: ServiceName;
  code: string;
  verifier: string;
}

export class SignIns {
  readonly #waiting = new Map<ServiceName, Waiting>();
  readonly #now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.#now = options.now ?? Date.now;
  }

  /** Begin a sign-in; an earlier one to the same service no longer counts. */
  start(service: ServiceName): { state: string; challenge: string } {
    const { verifier, challenge } = newPkce();
    const state = randomBytes(32).toString("base64url");
    this.#waiting.set(service, { state, verifier, startedAt: this.#now() });
    return { state, challenge };
  }

  waiting(service: ServiceName): boolean {
    const waiting = this.#waiting.get(service);
    return waiting !== undefined && !this.#expired(waiting);
  }

  /**
   * End a sign-in with the address the service sent the browser to (a request
   * target, or a whole address pasted by the user).
   *
   * @throws {SignInError} if it belongs to no sign-in that is waiting.
   */
  complete(target: string): CompletedSignIn {
    const url = parse(target);
    const service = url === undefined ? undefined : serviceAt(url);
    if (url === undefined || !isServiceName(service)) {
      throw new SignInError("That is not the address a sign-in ends on.");
    }
    const params = url.searchParams;
    const waiting = this.#waiting.get(service);
    if (waiting === undefined || !this.#belongs(service, waiting, url)) {
      throw new SignInError(`This ${labelOf(service)} sign-in was not expected. Start it again.`);
    }
    if (this.#expired(waiting)) {
      this.#waiting.delete(service);
      throw new SignInError(`The ${labelOf(service)} sign-in took too long. Start it again.`);
    }
    this.#waiting.delete(service);
    const code = codeOf(service, params);
    if (code === undefined) {
      throw new SignInError(`${labelOf(service)} says the sign-in was declined.`);
    }
    return { service, code, verifier: waiting.verifier };
  }

  #belongs(service: ServiceName, waiting: Waiting, url: URL): boolean {
    // Qobuz's redirect has no state of its own: the sign-in's is in the path.
    const state = service === "qobuz" ? QOBUZ_PATH.exec(url.pathname)?.[1] : url.searchParams.get("state");
    const given = Buffer.from(state ?? "");
    const wanted = Buffer.from(waiting.state);
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  }

  #expired(waiting: Waiting): boolean {
    return this.#now() - waiting.startedAt > SIGN_IN_MINUTES * 60_000;
  }
}

/** The address Qobuz's sign-in returns to: its state, which a page cannot know. */
const QOBUZ_PATH = /^\/q\/([A-Za-z0-9_-]+)$/;

/** The path to send Qobuz back to for the sign-in started with `state`. */
export function qobuzRedirectPath(state: string): string {
  return `/q/${state}`;
}

/**
 * The service an address is for. A Qobuz code on any other address (the bare
 * one Qobuz was once sent to, or a guessed one) is taken to be for Qobuz, so it
 * is refused as not expected rather than as no sign-in address at all.
 */
function serviceAt(url: URL): string | undefined {
  const callback = /^\/callback\/([a-z]+)$/.exec(url.pathname)?.[1];
  if (callback !== undefined) {
    return callback;
  }
  return QOBUZ_PATH.test(url.pathname) || url.searchParams.has("code_autorisation") ? "qobuz" : undefined;
}

function codeOf(service: ServiceName, params: URLSearchParams): string | undefined {
  const code = service === "qobuz" ? (params.get("code_autorisation") ?? params.get("code")) : params.get("code");
  return code === null || code === "" ? undefined : code;
}

function parse(target: string): URL | undefined {
  try {
    return new URL(target.trim(), "http://127.0.0.1");
  } catch {
    return undefined;
  }
}
