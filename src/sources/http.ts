import { SourceError, sourceError } from "./errors.js";
import { MAX_SERVER_WAIT_MS, type Limiter } from "./limiter.js";
import type { FactSourceName } from "./names.js";
import { USER_AGENT } from "./version.js";

export interface SourceRequest {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
}

/** `body` is the parsed JSON, or undefined when there was none. */
export interface SourceReply {
  status: number;
  headers: Headers;
  body: unknown;
}

export interface SourceHttp {
  fetch: typeof fetch;
  limiter: Limiter;
  source: FactSourceName;
  sleep?: (ms: number) => Promise<void>;
  /** How long one request may take; {@link REQUEST_TIMEOUT_MS} unless a test says otherwise. */
  timeoutMs?: number;
}

export const RETRY_WAITS_MS: readonly number[] = [1000, 2000, 4000];
/** A request that has not answered by then is given up as unavailable (and retried). */
export const REQUEST_TIMEOUT_MS = 10_000;

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function once<T>(http: SourceHttp, request: SourceRequest, judge: (reply: SourceReply) => T): Promise<{ reply: SourceReply; value: T }> {
  await http.limiter.take();
  let reply: SourceReply;
  try {
    const res = await http.fetch(request.url, {
      method: request.method ?? "GET",
      headers: { ...request.headers, "User-Agent": USER_AGENT },
      ...(request.body !== undefined ? { body: request.body } : {}),
      signal: AbortSignal.timeout(http.timeoutMs ?? REQUEST_TIMEOUT_MS),
    });
    reply = { status: res.status, headers: res.headers ?? new Headers(), body: await res.json().catch(() => undefined) };
  } catch {
    // Node's own message can carry the URL, and the URL can carry a key.
    throw sourceError(http.source, "unavailable");
  }
  http.limiter.observe?.(reply.headers);
  return { reply, value: judge(reply) };
}

/** Seconds in a Retry-After header, as milliseconds; 0 when absent or not a number of seconds. */
function retryAfterMs(headers: Headers | undefined): number {
  const seconds = Number(headers?.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, MAX_SERVER_WAIT_MS) : 0;
}

/** One request with pacing, timeout, User-Agent and retries; `judge` turns a reply into a value or throws a SourceError. */
export async function sourceRequest<T>(http: SourceHttp, request: SourceRequest, judge: (reply: SourceReply) => T): Promise<T> {
  const sleep = http.sleep ?? realSleep;
  for (let attempt = 0; ; attempt++) {
    // The reply is only known to the retry rule through the headers of a failed judgement.
    let lastHeaders: Headers | undefined;
    try {
      return (await once(http, request, (reply) => {
        lastHeaders = reply.headers;
        return judge(reply);
      })).value;
    } catch (e) {
      const retryable = e instanceof SourceError && (e.kind === "rate-limited" || e.kind === "unavailable");
      const base = RETRY_WAITS_MS[attempt];
      if (!retryable || base === undefined) throw e;
      await sleep(Math.max(base, retryAfterMs(lastHeaders)));
    }
  }
}
