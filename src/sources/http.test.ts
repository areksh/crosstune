import { describe, expect, it } from "vitest";
import { SourceError, sourceError } from "./errors.js";
import { RETRY_WAITS_MS, sourceRequest, type SourceHttp, type SourceReply } from "./http.js";
import { USER_AGENT } from "./version.js";

type Reply = { status: number; headers?: Record<string, string>; body?: unknown } | Error;

function setup(replies: Reply[]) {
  const sleeps: number[] = [];
  const seen: Array<{ url: string; init: RequestInit }> = [];
  const observed: Headers[] = [];
  let i = 0;
  const fakeFetch = (async (url: unknown, init?: RequestInit) => {
    seen.push({ url: String(url), init: init ?? {} });
    const r = replies[Math.min(i++, replies.length - 1)]!;
    if (r instanceof Error) throw r;
    return new Response(r.body === undefined ? "" : JSON.stringify(r.body), { status: r.status, headers: r.headers });
  }) as unknown as typeof fetch;
  const http: SourceHttp = {
    fetch: fakeFetch,
    source: "listenbrainz",
    limiter: { take: async () => {}, observe: (h) => void observed.push(h) },
    sleep: async (ms) => void sleeps.push(ms),
  };
  return { http, sleeps, seen, observed };
}

const judge = (reply: SourceReply): number => {
  if (reply.status === 429) throw sourceError("listenbrainz", "rate-limited");
  if (reply.status >= 500) throw sourceError("listenbrainz", "unavailable");
  return reply.status;
};

describe("sourceRequest", () => {
  it("sends the User-Agent and shows the judge the parsed body", async () => {
    const { http, seen, observed } = setup([{ status: 200, body: { a: 1 }, headers: { "x-ratelimit-remaining": "9" } }]);
    let body: unknown;
    await sourceRequest(http, { url: "https://x.test/a" }, (r) => void (body = r.body));
    expect(new Headers(seen[0]!.init.headers).get("user-agent")).toBe(USER_AGENT);
    expect(body).toEqual({ a: 1 });
    expect(observed).toHaveLength(1);
    expect(observed[0]!.get("x-ratelimit-remaining")).toBe("9");
  });

  it("retries a 503 once after 1000 ms", async () => {
    const { http, sleeps } = setup([{ status: 503 }, { status: 200 }]);
    expect(await sourceRequest(http, { url: "https://x.test/a" }, judge)).toBe(200);
    expect(sleeps).toEqual([1000]);
  });

  it("waits for a longer Retry-After", async () => {
    const { http, sleeps } = setup([{ status: 429, headers: { "Retry-After": "3" } }, { status: 200 }]);
    await sourceRequest(http, { url: "https://x.test/a" }, judge);
    expect(sleeps).toEqual([3000]);
  });

  it("caps a Retry-After at a minute", async () => {
    const { http, sleeps } = setup([{ status: 429, headers: { "Retry-After": "3600" } }, { status: 200 }]);
    await sourceRequest(http, { url: "https://x.test/a" }, judge);
    expect(sleeps).toEqual([60000]);
  });

  it("keeps the usual wait when Retry-After is shorter", async () => {
    const { http, sleeps } = setup([{ status: 429, headers: { "Retry-After": "0" } }, { status: 200 }]);
    await sourceRequest(http, { url: "https://x.test/a" }, judge);
    expect(sleeps).toEqual([1000]);
  });

  it("gives up after four failures with a message that holds no URL", async () => {
    const { http, sleeps } = setup([{ status: 503 }]);
    const err = await sourceRequest(http, { url: "https://secret.test/a?token=T" }, judge).catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.message).toBe(sourceError("listenbrainz", "unavailable").message);
    expect(err.message).not.toContain("secret.test");
    expect(sleeps).toEqual([...RETRY_WAITS_MS]);
  });

  it("turns a fetch failure into the fixed sentence", async () => {
    const { http } = setup([new Error("connect failed https://secret.test/a?token=T")]);
    const err = await sourceRequest(http, { url: "https://secret.test/a?token=T" }, judge).catch((e) => e);
    expect(err.kind).toBe("unavailable");
    expect(err.message).toBe(sourceError("listenbrainz", "unavailable").message);
  });

  it("does not retry an error the judge raises that is not transient", async () => {
    const { http, sleeps, seen } = setup([{ status: 401 }]);
    const err = await sourceRequest(http, { url: "https://x.test/a" }, () => {
      throw sourceError("listenbrainz", "bad-credentials");
    }).catch((e) => e);
    expect(err.kind).toBe("bad-credentials");
    expect(sleeps).toEqual([]);
    expect(seen).toHaveLength(1);
  });

  it("sends a POST body and headers", async () => {
    const { http, seen } = setup([{ status: 200 }]);
    await sourceRequest(http, { url: "https://x.test/a", method: "POST", body: "{}", headers: { Authorization: "Token T" } }, judge);
    expect(seen[0]!.init.method).toBe("POST");
    expect(seen[0]!.init.body).toBe("{}");
    expect(new Headers(seen[0]!.init.headers).get("authorization")).toBe("Token T");
  });
});
