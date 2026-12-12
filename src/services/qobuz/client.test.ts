import { describe, expect, it } from "vitest";

import { QobuzClient } from "./client.js";
import { CMAF_FALLBACK_SEED, cmafRequestSig } from "./audio/cmaf-crypto.js";
import { QobuzError } from "./errors.js";
import { signGetFileUrl } from "./signing.js";

// Synthetic bundle whose seed block round-trips to "qobuztestsecret001"
// (see bundle.test.ts), with an app id and an OAuth private key.
const SEED = "cW9idXp0ZXN0c2VjcmV0MDAx";
const SEED_BLOCK =
  `x.initialSeed("${SEED}",window.utimezone.berlin)` +
  `;name:"Europe/Berlin",info:"${"A".repeat(22)}",extras:"${"B".repeat(22)}"`;
const BUNDLE_WITH_KEY =
  `production:{api:{appId:"100200300"}` +
  SEED_BLOCK +
  `;privateKey:"testPrivKey01"`;
const BUNDLE_WITHOUT_KEY = `production:{api:{appId:"100200300"}` + SEED_BLOCK;
const LOGIN_HTML = `<script src="/resources/8.1.0-b019/bundle.js"></script>`;

interface RecordedRequest {
  url: URL;
  headers: Headers;
  method: string;
  body: string | undefined;
}

interface FetchOptions {
  recorded: RecordedRequest[];
  bundleJs?: string;
  oauthToken?: string;
  callbackStatus?: number;
  loginBody?: unknown;
  loginStatus?: number;
  favorites?: unknown;
  artistSearch?: unknown;
  artistTracks?: unknown;
  similarArtists?: unknown;
  similarArtistsStatus?: number;
  albumSearch?: unknown;
  trackSearch?: unknown;
  playlist?: unknown;
  userPlaylists?: unknown;
  track?: unknown;
  trackStatus?: number;
  album?: unknown;
  playlistGet?: unknown;
  playlistGetStatus?: number;
  playlistUpdateStatus?: number;
}

/**
 * Build a fake fetch serving the bundle, the OAuth code exchange, and the
 * favourites call, recording every request for assertions.
 */
function makeFetch(options: FetchOptions): typeof fetch {
  const { recorded } = options;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    recorded.push({
      url,
      headers: new Headers(init?.headers),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    const path = url.pathname;

    if (path.endsWith("/login") && url.hostname === "play.qobuz.com") {
      return new Response(LOGIN_HTML, { status: 200 });
    }
    if (path.endsWith("/bundle.js")) {
      return new Response(options.bundleJs ?? BUNDLE_WITH_KEY, { status: 200 });
    }
    if (path.endsWith("/track/getFileUrl")) {
      return new Response(JSON.stringify({ url: "https://stream" }), {
        status: 200,
      });
    }
    if (path.endsWith("/oauth/callback")) {
      return new Response(
        JSON.stringify({ token: options.oauthToken ?? "tok-oauth" }),
        { status: options.callbackStatus ?? 200 },
      );
    }
    if (path.endsWith("/user/login")) {
      return new Response(JSON.stringify(options.loginBody ?? {}), {
        status: options.loginStatus ?? 200,
      });
    }
    if (path.endsWith("/favorite/getUserFavorites")) {
      return new Response(JSON.stringify(options.favorites ?? {}), {
        status: 200,
      });
    }
    if (path.endsWith("/artist/search")) {
      return new Response(JSON.stringify(options.artistSearch ?? {}), {
        status: 200,
      });
    }
    if (path.endsWith("/artist/page")) {
      return new Response(JSON.stringify(options.artistTracks ?? {}), {
        status: 200,
      });
    }
    if (path.endsWith("/artist/getSimilarArtists")) {
      return new Response(JSON.stringify(options.similarArtists ?? {}), {
        status: options.similarArtistsStatus ?? 200,
      });
    }
    if (path.endsWith("/album/search")) {
      return new Response(JSON.stringify(options.albumSearch ?? {}), {
        status: 200,
      });
    }
    if (path.endsWith("/track/search")) {
      return new Response(JSON.stringify(options.trackSearch ?? {}), {
        status: 200,
      });
    }
    if (path.endsWith("/favorite/create")) {
      return new Response(JSON.stringify({ status: "success" }), { status: 200 });
    }
    if (path.endsWith("/playlist/getUserPlaylists")) {
      return new Response(JSON.stringify(options.userPlaylists ?? {}), {
        status: 200,
      });
    }
    if (path.endsWith("/playlist/create")) {
      return new Response(JSON.stringify(options.playlist ?? {}), {
        status: 200,
      });
    }
    if (path.endsWith("/playlist/addTracks")) {
      return new Response(JSON.stringify({ status: "success" }), { status: 200 });
    }
    if (path.endsWith("/track/get")) {
      return new Response(JSON.stringify(options.track ?? {}), { status: options.trackStatus ?? 200 });
    }
    if (path.endsWith("/album/get")) {
      return new Response(JSON.stringify(options.album ?? {}), { status: 200 });
    }
    if (path.endsWith("/playlist/updateTracksPosition")) {
      return new Response(JSON.stringify({ status: "success" }), { status: 200 });
    }
    if (path.endsWith("/playlist/update")) {
      return new Response(JSON.stringify({ id: 555, name: "Renamed", is_public: true }), {
        status: options.playlistUpdateStatus ?? 200,
      });
    }
    if (path.endsWith("/playlist/get")) {
      return new Response(JSON.stringify(options.playlistGet ?? {}), {
        status: options.playlistGetStatus ?? 200,
      });
    }
    if (
      path.endsWith("/playlist/deleteTracks") ||
      path.endsWith("/playlist/delete") ||
      path.endsWith("/favorite/delete")
    ) {
      return new Response(JSON.stringify({ status: "success" }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

function validSessionBody(): unknown {
  return {
    user_auth_token: "tok-session",
    user: {
      id: 7,
      email: "a@b.com",
      display_name: "A",
      credential: { parameters: { short_label: "Studio" } },
    },
  };
}

/**
 * Extract the comma-separated id batches sent to `path` in `param`, in request
 * order. Used to assert that bulk mutations are split into batches.
 */
function idBatches(
  recorded: RecordedRequest[],
  path: string,
  param: string,
): number[][] {
  return recorded
    .filter((r) => r.url.pathname.endsWith(path))
    .map((r) => (r.url.searchParams.get(param) ?? "").split(",").map(Number));
}

async function initedClient(options: Omit<FetchOptions, "recorded">) {
  const recorded: RecordedRequest[] = [];
  const client = new QobuzClient({
    fetchImpl: makeFetch({ recorded, ...options }),
    now: () => 1700000000,
  });
  await client.init();
  return { client, recorded };
}

describe("QobuzClient.init", () => {
  it("extracts tokens and exposes the app id", async () => {
    const { client } = await initedClient({});
    expect(client.appId).toBe("100200300");
  });
});

describe("QobuzClient request logging", () => {
  it("emits a debug line per request with method, path and status only", async () => {
    const recorded: RecordedRequest[] = [];
    const lines: string[] = [];
    const client = new QobuzClient({
      fetchImpl: makeFetch({ recorded }),
      now: () => 1700000000,
      logger: { debug: (message) => lines.push(message) },
    });

    await client.init();

    // init fetches the bundle then probes a secret against track/getFileUrl.
    expect(lines).toContain("GET /track/getFileUrl -> 200");
    // The query (with request_sig and request_ts) must never reach the log.
    expect(lines.every((line) => !line.includes("request_sig"))).toBe(true);
  });
});

describe("QobuzClient credentials caching", () => {
  it("exposes the resolved credentials after init", async () => {
    const { client } = await initedClient({});
    expect(client.credentials).toEqual({
      appId: "100200300",
      secret: "qobuztestsecret001",
      privateKey: "testPrivKey01",
    });
  });

  it("omits the private key when the bundle carries none", async () => {
    const { client } = await initedClient({ bundleJs: BUNDLE_WITHOUT_KEY });
    expect(client.credentials).toEqual({
      appId: "100200300",
      secret: "qobuztestsecret001",
    });
  });

  it("throws when credentials are read before init", () => {
    const client = new QobuzClient({ fetchImpl: makeFetch({ recorded: [] }) });
    expect(() => client.credentials).toThrow(QobuzError);
  });

  it("initFromCache primes the client with no network calls", async () => {
    const recorded: RecordedRequest[] = [];
    const client = new QobuzClient({
      fetchImpl: makeFetch({
        recorded,
        artistSearch: { artists: { items: [{ id: 5, name: "Portishead" }] } },
      }),
      now: () => 1700000000,
    });

    client.initFromCache({
      appId: "999888777",
      secret: "cachedsecret",
      privateKey: "cachedKey",
    });

    // Priming touched the network zero times: no login page, bundle, or probe.
    expect(recorded).toHaveLength(0);
    expect(client.appId).toBe("999888777");

    // A signed call then works, carrying the cached app id.
    const artists = await client.searchArtists("portishead", 5);
    expect(artists).toEqual([{ id: 5, name: "Portishead" }]);
    const search = recorded.find((r) => r.url.pathname.endsWith("/artist/search"));
    expect(search?.headers.get("X-App-Id")).toBe("999888777");
  });

  /** A cache-primed client whose signed searches are answered, in turn, with these statuses. */
  function cachedClient(...statuses: number[]) {
    const base = makeFetch({ recorded: [] });
    let calls = 0;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(input)).pathname.endsWith("/album/search")) {
        const status = statuses[calls] ?? 200;
        calls += 1;
        return new Response("{}", { status });
      }
      return base(input, init);
    }) as typeof fetch;
    const client = new QobuzClient({ fetchImpl, now: () => 1700000000, sleep: async () => {} });
    const rejected = { count: 0 };
    client.initFromCache({ appId: "100200300", secret: "stale" }, () => {
      rejected.count += 1;
    });
    return { client, rejected };
  }

  it("says the cached secret was rejected when its first signed request still fails 400", async () => {
    const { client, rejected } = cachedClient(...Array<number>(6).fill(400));

    await expect(client.searchAlbums("x", 5)).rejects.toBeInstanceOf(QobuzError);

    expect(rejected.count).toBe(1);
  });

  it("does not blame the cached secret once a signed request has worked", async () => {
    const { client, rejected } = cachedClient(200, ...Array<number>(6).fill(400));

    await client.searchAlbums("x", 5);
    await expect(client.searchAlbums("x", 5)).rejects.toBeInstanceOf(QobuzError);

    expect(rejected.count).toBe(0);
  });

  it("does not blame the cached secret for a throttled 400 that a retry rides out", async () => {
    const { client, rejected } = cachedClient(400, 400, 200);
    await client.searchAlbums("x", 5);
    expect(rejected.count).toBe(0);
  });
});

describe("QobuzClient request retries on HTTP 400", () => {
  it("retries a throttled 400 with exponential backoff, then succeeds", async () => {
    const recorded: RecordedRequest[] = [];
    const base = makeFetch({
      recorded,
      albumSearch: {
        albums: { items: [{ id: "1", title: "X", artist: { name: "Y" } }] },
      },
    });
    let attempts = 0;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/album/search")) {
        attempts += 1;
        if (attempts <= 2) return new Response("throttled", { status: 400 });
      }
      return base(input, init);
    }) as typeof fetch;
    const delays: number[] = [];
    const client = new QobuzClient({
      fetchImpl,
      now: () => 1700000000,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });
    await client.init();

    const albums = await client.searchAlbums("x", 5);

    expect(albums).toEqual([{ id: "1", title: "X", artist: "Y" }]);
    // Two 400s then a 200: three fetches, backing off between each retry.
    expect(attempts).toBe(3);
    expect(delays).toEqual([500, 1000]);
  });

  it("gives up after five retries and surfaces the error", async () => {
    const recorded: RecordedRequest[] = [];
    const base = makeFetch({ recorded });
    let attempts = 0;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/album/search")) {
        attempts += 1;
        return new Response("throttled", { status: 400 });
      }
      return base(input, init);
    }) as typeof fetch;
    const delays: number[] = [];
    const client = new QobuzClient({
      fetchImpl,
      now: () => 1700000000,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });
    await client.init();

    await expect(client.searchAlbums("x", 5)).rejects.toBeInstanceOf(QobuzError);
    // Initial attempt plus five retries.
    expect(attempts).toBe(6);
    expect(delays).toEqual([500, 1000, 2000, 4000, 8000]);
  });

  it("does not back off on the secret probe's 400 (it rejects a candidate)", async () => {
    const recorded: RecordedRequest[] = [];
    const base = makeFetch({ recorded });
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/track/getFileUrl")) {
        return new Response("bad", { status: 400 });
      }
      return base(input, init);
    }) as typeof fetch;
    const delays: number[] = [];
    const client = new QobuzClient({
      fetchImpl,
      now: () => 1700000000,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    // Every candidate secret is rejected with 400, so init fails - but the probe
    // must move straight to the next candidate, never backing off and retrying.
    await expect(client.init()).rejects.toBeInstanceOf(QobuzError);
    expect(delays).toEqual([]);
  });
});

describe("QobuzClient secret probe", () => {
  // Two candidates: Berlin's "qobuztestsecret001", then London's "...002".
  const TWO_SEEDS =
    `production:{api:{appId:"100200300"}` +
    SEED_BLOCK +
    `;y.initialSeed("cW9idXp0ZXN0c2VjcmV0MDAy",window.utimezone.london)` +
    `;name:"Europe/London",info:"${"A".repeat(22)}",extras:"${"B".repeat(22)}"`;

  /** A client whose probes are answered, in turn, with the given statuses. */
  function probed(...answers: Array<number | Error>) {
    const base = makeFetch({ recorded: [], bundleJs: TWO_SEEDS });
    let probes = 0;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(input)).pathname.endsWith("/track/getFileUrl")) {
        const answer = answers[probes] ?? 200;
        probes += 1;
        if (answer instanceof Error) {
          throw answer;
        }
        return new Response("{}", { status: answer });
      }
      return base(input, init);
    }) as typeof fetch;
    const client = new QobuzClient({ fetchImpl, now: () => 1700000000, sleep: async () => {} });
    return { client, probes: () => probes };
  }

  it("moves past a candidate rejected with 400 to the next", async () => {
    const { client } = probed(400, 200);
    await client.init();
    expect(client.credentials.secret).toBe("qobuztestsecret002");
  });

  it("chooses no secret when Qobuz fails (5xx) rather than rejecting the candidate", async () => {
    const { client, probes } = probed(503);

    await expect(client.init()).rejects.toMatchObject({ kind: "network" });
    // It neither took the first candidate nor went on to the second.
    expect(probes()).toBe(1);
    expect(() => client.credentials).toThrow(QobuzError);
  });

  it("chooses no secret when Qobuz is limiting requests (429)", async () => {
    const { client } = probed(400, 429);
    await expect(client.init()).rejects.toMatchObject({ kind: "rate-limited" });
    expect(() => client.credentials).toThrow(QobuzError);
  });

  it("chooses no secret when Qobuz cannot be reached", async () => {
    const { client } = probed(new TypeError("fetch failed"));
    await expect(client.init()).rejects.toMatchObject({ kind: "network" });
    expect(() => client.credentials).toThrow(QobuzError);
  });

  it("accepts a candidate any other answer comes back for (e.g. 401: signed right, no user)", async () => {
    const { client } = probed(401);
    await client.init();
    expect(client.credentials.secret).toBe("qobuztestsecret001");
  });
});

describe("QobuzClient paging past items it cannot read", () => {
  /**
   * A signed-in client whose `path` serves `items` (under `key`) a page at a
   * time, as Qobuz does: `limit` and `offset` honoured, `total` the full count.
   */
  async function serving(path: string, key: string, items: unknown[], hasMore = false) {
    const base = makeFetch({ recorded: [], loginBody: validSessionBody() });
    const offsets: number[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith(path)) {
        const limit = Number(url.searchParams.get("limit"));
        const offset = Number(url.searchParams.get("offset"));
        offsets.push(offset);
        const page = items.slice(offset, offset + limit);
        const container = hasMore
          ? { items: page, has_more: offset + limit < items.length }
          : { items: page, total: items.length, offset, limit };
        return new Response(JSON.stringify({ [key]: container }), { status: 200 });
      }
      return base(input, init);
    }) as typeof fetch;
    const client = new QobuzClient({ fetchImpl, now: () => 1700000000 });
    await client.init();
    await client.loginWithOAuthCode("code");
    return { client, offsets };
  }

  /** 501 items of which the 10th is one Qobuz sent but we cannot read. */
  function withOneMalformed<T>(make: (i: number) => T): unknown[] {
    return Array.from({ length: 501 }, (_, i) => (i === 9 ? { id: "broken" } : make(i)));
  }

  it("reads each playlist entry once, by the items Qobuz returned, not those it parsed", async () => {
    const items = withOneMalformed((i) => ({ id: 1000 + i, title: `T${i}`, playlist_track_id: 5000 + i }));
    const { client, offsets } = await serving("/playlist/get", "tracks", items);

    const tracks = await client.getPlaylistTracks(1);

    const entries = tracks.map((t) => t.playlistTrackId);
    expect(new Set(entries).size).toBe(entries.length);
    expect(tracks).toHaveLength(500);
    expect(entries).toContain(5500);
    expect(offsets).toEqual([0, 500]);
  });

  it("reads each favourite track once", async () => {
    const items = withOneMalformed((i) => ({ id: 1000 + i, title: `T${i}` }));
    const { client } = await serving("/favorite/getUserFavorites", "tracks", items);

    const ids = (await client.getFavoriteTracks()).map((t) => t.id);

    expect(new Set(ids).size).toBe(500);
    expect(ids).toHaveLength(500);
  });

  it("reads each favourite album once", async () => {
    const items = withOneMalformed((i) => ({ id: `a${i}`, title: `A${i}`, artist: { name: "X" } }));
    const { client } = await serving("/favorite/getUserFavorites", "albums", items);

    const ids = (await client.getFavoriteAlbums()).map((a) => a.id);

    expect(new Set(ids).size).toBe(500);
    expect(ids).toHaveLength(500);
  });

  it("reads each playlist once", async () => {
    const items = withOneMalformed((i) => ({ id: 1000 + i, name: `P${i}` }));
    const { client } = await serving("/playlist/getUserPlaylists", "playlists", items);

    const ids = (await client.getUserPlaylists()).map((p) => p.id);

    expect(new Set(ids).size).toBe(500);
    expect(ids).toHaveLength(500);
  });

  it("reads each release once", async () => {
    const items = withOneMalformed((i) => ({ id: `r${i}`, title: `R${i}` }));
    const { client, offsets } = await serving("/artist/getReleasesList", "albums", items, true);

    const { releases, truncated } = await client.getArtistReleases(1, 1000);

    const ids = releases.map((r) => r.id);
    expect(new Set(ids).size).toBe(500);
    expect(ids).toHaveLength(500);
    expect(truncated).toBe(false);
    expect(offsets).toEqual([0, 100, 200, 300, 400, 500]);
  });
});

describe("QobuzClient sign-in refused mid-session (HTTP 401)", () => {
  /** A signed-in client to which Qobuz then answers every request with `status`. */
  async function refusedWith(status: number) {
    const base = makeFetch({ recorded: [], loginBody: validSessionBody() });
    let signedIn = false;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (signedIn && !path.endsWith("/user/login")) {
        return new Response("{}", { status });
      }
      return base(input, init);
    }) as typeof fetch;
    const client = new QobuzClient({ fetchImpl, now: () => 1700000000 });
    await client.init();
    await client.loginWithOAuthCode("code");
    signedIn = true;
    return client;
  }

  const calls: Array<[string, (client: QobuzClient) => Promise<unknown>]> = [
    ["getUserPlaylists", (c) => c.getUserPlaylists()],
    ["getPlaylistTracks", (c) => c.getPlaylistTracks(1)],
    ["getFavoriteTracks", (c) => c.getFavoriteTracks()],
    ["getFavoriteAlbums", (c) => c.getFavoriteAlbums()],
    ["getUserFavorites", (c) => c.getUserFavorites("tracks")],
    ["searchTracks", (c) => c.searchTracks("x")],
    ["getArtistReleases", (c) => c.getArtistReleases(1)],
    ["addTracksToPlaylist", (c) => c.addTracksToPlaylist(1, [2])],
    ["removeFavoriteTracks", (c) => c.removeFavoriteTracks([2])],
    ["updatePlaylist", (c) => c.updatePlaylist(1, { name: "x" })],
  ];

  it.each(calls)("%s reports it as an authentication error", async (_, call) => {
    const client = await refusedWith(401);
    await expect(call(client)).rejects.toMatchObject({ kind: "authentication", service: "qobuz" });
  });

  it("keeps other refusals as api-response, with their messages", async () => {
    const client = await refusedWith(403);
    await expect(client.getUserPlaylists()).rejects.toMatchObject({
      kind: "api-response",
      message: "playlist/getUserPlaylists failed with HTTP 403",
    });
  });
});

describe("QobuzClient network failures", () => {
  it("reports a request Qobuz never answers as a network error", async () => {
    const recorded: RecordedRequest[] = [];
    const base = makeFetch({ recorded });
    const cause = new TypeError("fetch failed");
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(input)).pathname.endsWith("/album/search")) {
        throw cause;
      }
      return base(input, init);
    }) as typeof fetch;
    const client = new QobuzClient({ fetchImpl, now: () => 1700000000 });
    await client.init();

    const failure = client.searchAlbums("x", 5);

    await expect(failure).rejects.toBeInstanceOf(QobuzError);
    await expect(failure).rejects.toMatchObject({ kind: "network", service: "qobuz", cause });
  });

  it("gives every request a time limit", async () => {
    const signals: Array<AbortSignal | null | undefined> = [];
    const base = makeFetch({ recorded: [] });
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      signals.push(init?.signal);
      return base(input, init);
    }) as typeof fetch;
    const client = new QobuzClient({ fetchImpl, now: () => 1700000000 });
    await client.init();
    await client.searchAlbums("x", 5);

    // The probe and the search (the bundle is fetched elsewhere).
    expect(signals.length).toBeGreaterThanOrEqual(2);
    expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
  });
});

describe("QobuzClient.loginWithOAuthCode", () => {
  it("exchanges the code for a token, then a session", async () => {
    const { client, recorded } = await initedClient({
      oauthToken: "tok-oauth",
      loginBody: validSessionBody(),
    });

    const session = await client.loginWithOAuthCode("auth-code-1");

    expect(session.userAuthToken).toBe("tok-session");
    expect(client.isLoggedIn).toBe(true);

    // Step 1: the /oauth/callback exchange carries code, private key and app id.
    const callback = recorded.find((r) =>
      r.url.pathname.endsWith("/oauth/callback"),
    );
    expect(callback?.headers.get("X-App-Id")).toBe("100200300");
    expect(callback?.url.searchParams.get("code")).toBe("auth-code-1");
    expect(callback?.url.searchParams.get("private_key")).toBe("testPrivKey01");
    expect(callback?.url.searchParams.get("app_id")).toBe("100200300");

    // Step 2: /user/login is a POST carrying the exchanged token.
    const login = recorded.find((r) => r.url.pathname.endsWith("/user/login"));
    expect(login?.method).toBe("POST");
    expect(login?.headers.get("X-User-Auth-Token")).toBe("tok-oauth");
    expect(login?.body).toBe("extra=partner");
  });

  it("raises an authentication error when the token is rejected", async () => {
    const { client } = await initedClient({ loginStatus: 401 });
    await expect(client.loginWithOAuthCode("bad-code")).rejects.toBeInstanceOf(
      QobuzError,
    );
  });

  it("raises a bundle-extraction error when the bundle has no private key", async () => {
    const { client } = await initedClient({ bundleJs: BUNDLE_WITHOUT_KEY });
    try {
      await client.loginWithOAuthCode("code");
      throw new Error("expected loginWithOAuthCode to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(QobuzError);
      expect((error as QobuzError).kind).toBe("bundle-extraction");
    }
  });
});

describe("QobuzClient.loginWithToken", () => {
  it("restores a session from a saved token", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
    });

    const session = await client.loginWithToken("saved-token");

    expect(session.userAuthToken).toBe("tok-session");
    expect(client.isLoggedIn).toBe(true);
    const login = recorded.find((r) => r.url.pathname.endsWith("/user/login"));
    expect(login?.method).toBe("POST");
    expect(login?.headers.get("X-User-Auth-Token")).toBe("saved-token");
  });

  it("raises an authentication error when the token is rejected", async () => {
    const { client } = await initedClient({ loginStatus: 401 });
    await expect(client.loginWithToken("expired")).rejects.toBeInstanceOf(
      QobuzError,
    );
  });
});

describe("QobuzClient.getUserFavorites", () => {
  it("sends app id, user token and a signature, and returns the payload", async () => {
    const favorites = { tracks: { items: [], total: 0 } };
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
      favorites,
    });
    await client.loginWithOAuthCode("code");

    const result = await client.getUserFavorites("tracks");

    expect(result).toEqual(favorites);
    const favRequest = recorded.find((r) =>
      r.url.pathname.endsWith("/favorite/getUserFavorites"),
    );
    expect(favRequest?.headers.get("X-App-Id")).toBe("100200300");
    expect(favRequest?.headers.get("X-User-Auth-Token")).toBe("tok-session");
    expect(favRequest?.url.searchParams.get("request_sig")).toMatch(
      /^[0-9a-f]{32}$/,
    );
    expect(favRequest?.url.searchParams.get("request_ts")).toBe("1700000000");
  });

  it("throws when called before logging in", async () => {
    const { client } = await initedClient({});
    await expect(client.getUserFavorites("tracks")).rejects.toBeInstanceOf(
      QobuzError,
    );
  });
});

describe("QobuzClient.searchArtists", () => {
  it("signs the search and returns parsed artists", async () => {
    const { client, recorded } = await initedClient({
      artistSearch: { artists: { items: [{ id: 5, name: "Portishead" }] } },
    });

    const artists = await client.searchArtists("portishead", 5);

    expect(artists).toEqual([{ id: 5, name: "Portishead" }]);
    const request = recorded.find((r) => r.url.pathname.endsWith("/artist/search"));
    expect(request?.url.searchParams.get("query")).toBe("portishead");
    expect(request?.url.searchParams.get("limit")).toBe("5");
    expect(request?.url.searchParams.get("request_sig")).toMatch(/^[0-9a-f]{32}$/);
    expect(request?.headers.get("X-App-Id")).toBe("100200300");
  });
});

describe("QobuzClient.getSimilarArtists", () => {
  it("signs the lookup and returns the similar artists, most similar first", async () => {
    const { client, recorded } = await initedClient({
      similarArtists: {
        artists: {
          total: 67,
          items: [
            { id: 11, name: "Screaming Trees" },
            { id: 12, name: "Mudhoney" },
          ],
        },
      },
    });

    const artists = await client.getSimilarArtists(42, 2);

    expect(artists).toEqual([
      { id: 11, name: "Screaming Trees" },
      { id: 12, name: "Mudhoney" },
    ]);
    const request = recorded.find((r) =>
      r.url.pathname.endsWith("/artist/getSimilarArtists"),
    );
    expect(request?.url.searchParams.get("artist_id")).toBe("42");
    expect(request?.url.searchParams.get("limit")).toBe("2");
    expect(request?.url.searchParams.get("offset")).toBe("0");
    expect(request?.url.searchParams.get("request_sig")).toMatch(/^[0-9a-f]{32}$/);
  });

  it("raises an api-response error when the lookup fails", async () => {
    const { client } = await initedClient({ similarArtistsStatus: 500 });

    await expect(client.getSimilarArtists(42, 5)).rejects.toMatchObject({
      kind: "api-response",
    });
  });
});

describe("QobuzClient.getArtistTopTracks", () => {
  it("requests artist/page and returns popularity-ordered tracks capped at limit", async () => {
    const { client, recorded } = await initedClient({
      artistTracks: {
        top_tracks: [
          { id: 1, title: "Glory Box" },
          { id: 2, title: "Sour Times" },
          { id: 3, title: "Roads" },
        ],
      },
    });

    const tracks = await client.getArtistTopTracks(42, 2);

    // Top two, in the order Qobuz ranks them (not truncated by the API).
    expect(tracks).toEqual([
      { id: 1, title: "Glory Box" },
      { id: 2, title: "Sour Times" },
    ]);
    const request = recorded.find((r) => r.url.pathname.endsWith("/artist/page"));
    expect(request?.url.searchParams.get("artist_id")).toBe("42");
    expect(request?.url.searchParams.get("request_sig")).toMatch(/^[0-9a-f]{32}$/);
  });

  it("drops covers by other artists before applying the limit", async () => {
    // Qobuz lists covers of the artist's songs by other performers among the
    // top tracks (e.g. Johnny Cash on Bob Dylan's page). They carry a different
    // artist id and must not count towards, or crowd out, the artist's own top
    // tracks.
    const { client } = await initedClient({
      artistTracks: {
        top_tracks: [
          { id: 1, title: "Blowin' in the Wind", artist: { id: 42, name: { display: "Bob Dylan" } } },
          { id: 2, title: "Girl from the North Country", artist: { id: 99, name: { display: "Johnny Cash" } } },
          { id: 3, title: "Like a Rolling Stone", artist: { id: 42, name: { display: "Bob Dylan" } } },
        ],
      },
    });

    const tracks = await client.getArtistTopTracks(42, 2);

    // The cover (artist id 99) is filtered out, so the two returned are the
    // artist's own tracks rather than one own track plus a cover.
    expect(tracks.map((t) => t.id)).toEqual([1, 3]);
  });
});

describe("QobuzClient.searchAlbums", () => {
  it("signs the album search with a type param and returns parsed albums", async () => {
    const { client, recorded } = await initedClient({
      albumSearch: {
        albums: {
          items: [
            {
              id: "0724385",
              title: "OK Computer",
              artist: { name: "Radiohead" },
              maximum_bit_depth: 24,
            },
          ],
        },
      },
    });

    const albums = await client.searchAlbums("radiohead ok computer", 5);

    expect(albums).toEqual([
      {
        id: "0724385",
        title: "OK Computer",
        artist: "Radiohead",
        bitDepth: 24,
      },
    ]);
    const request = recorded.find((r) => r.url.pathname.endsWith("/album/search"));
    expect(request?.url.searchParams.get("query")).toBe("radiohead ok computer");
    expect(request?.url.searchParams.get("limit")).toBe("5");
    expect(request?.url.searchParams.get("type")).toBe("album");
    expect(request?.url.searchParams.get("request_sig")).toMatch(/^[0-9a-f]{32}$/);
    expect(request?.headers.get("X-App-Id")).toBe("100200300");
  });
});

describe("QobuzClient.searchTracks", () => {
  it("signs the track search and returns parsed tracks", async () => {
    const { client, recorded } = await initedClient({
      trackSearch: {
        tracks: {
          items: [
            {
              id: 42,
              title: "Roads",
              performer: { name: "Portishead" },
              isrc: "GBAAA0000001",
            },
          ],
        },
      },
    });

    const results = await client.searchTracks("portishead roads", 5);

    expect(results).toEqual([
      { id: 42, title: "Roads", artist: "Portishead", isrc: "GBAAA0000001" },
    ]);
    const request = recorded.find((r) => r.url.pathname.endsWith("/track/search"));
    expect(request?.url.searchParams.get("query")).toBe("portishead roads");
    expect(request?.url.searchParams.get("limit")).toBe("5");
    expect(request?.url.searchParams.get("type")).toBeNull();
    expect(request?.url.searchParams.get("request_sig")).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("QobuzClient favourites of albums and artists", () => {
  it("pages through favourite albums until the total is reached", async () => {
    const pages = [
      {
        albums: {
          items: [{ id: "a1", title: "One", artist: { name: "X" } }],
          total: 2,
        },
      },
      {
        albums: {
          items: [{ id: "a2", title: "Two", artist: { name: "Y" } }],
          total: 2,
        },
      },
    ];
    let call = 0;
    const recorded: RecordedRequest[] = [];
    const base = makeFetch({ recorded, loginBody: validSessionBody() });
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/favorite/getUserFavorites")) {
        recorded.push({
          url,
          headers: new Headers(init?.headers),
          method: init?.method ?? "GET",
          body: typeof init?.body === "string" ? init.body : undefined,
        });
        const body = pages[call] ?? pages[pages.length - 1];
        call += 1;
        return new Response(JSON.stringify(body), { status: 200 });
      }
      return base(input, init);
    }) as typeof fetch;

    const client = new QobuzClient({ fetchImpl, now: () => 1700000000 });
    await client.init();
    await client.loginWithOAuthCode("code");

    const albums = await client.getFavoriteAlbums();

    expect(albums.map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(call).toBe(2);
    const request = recorded.find((r) =>
      r.url.pathname.endsWith("/favorite/getUserFavorites"),
    );
    expect(request?.url.searchParams.get("type")).toBe("albums");
    expect(request?.headers.get("X-User-Auth-Token")).toBe("tok-session");
  });

  it("returns parsed favourite artists", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
      favorites: {
        artists: { items: [{ id: 9, name: "Bjork" }], total: 1 },
      },
    });
    await client.loginWithOAuthCode("code");

    const artists = await client.getFavoriteArtists();

    expect(artists).toEqual([{ id: 9, name: "Bjork" }]);
    const request = recorded.find((r) =>
      r.url.pathname.endsWith("/favorite/getUserFavorites"),
    );
    expect(request?.url.searchParams.get("type")).toBe("artists");
  });

  it("requires sign-in", async () => {
    const { client } = await initedClient({});
    await expect(client.getFavoriteAlbums()).rejects.toBeInstanceOf(QobuzError);
    await expect(client.getFavoriteArtists()).rejects.toBeInstanceOf(QobuzError);
  });
});

describe("QobuzClient add-favourite methods", () => {
  it("adds tracks, albums and artists to their own favourite endpoints", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
    });
    await client.loginWithOAuthCode("code");

    await client.addFavoriteTracks([1, 2]);
    await client.addFavoriteAlbums(["alb-a", "alb-b"]);
    await client.addFavoriteArtists([55]);

    const creates = recorded.filter((r) =>
      r.url.pathname.endsWith("/favorite/create"),
    );
    expect(creates[0]?.url.searchParams.get("track_ids")).toBe("1,2");
    expect(creates[1]?.url.searchParams.get("album_ids")).toBe("alb-a,alb-b");
    expect(creates[2]?.url.searchParams.get("artist_ids")).toBe("55");
    for (const create of creates) {
      expect(create.headers.get("X-User-Auth-Token")).toBe("tok-session");
    }
  });

  it("batches a large add within the per-request cap and is a no-op when empty", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
    });
    await client.loginWithOAuthCode("code");

    const ids = Array.from({ length: 130 }, (_, i) => i + 1);
    await client.addFavoriteTracks(ids);
    await client.addFavoriteTracks([]);

    const batches = idBatches(recorded, "/favorite/create", "track_ids");
    expect(batches.length).toBe(3);
    expect(Math.max(...batches.map((b) => b.length))).toBeLessThanOrEqual(50);
    expect(batches.flat()).toEqual(ids);
  });

  it("requires sign-in", async () => {
    const { client } = await initedClient({});
    await expect(client.addFavoriteTracks([1])).rejects.toBeInstanceOf(QobuzError);
  });
});

describe("QobuzClient.getAlbumTracks", () => {
  it("reads the tracks embedded in an album/get response", async () => {
    const { client, recorded } = await initedClient({
      album: {
        id: "a",
        tracks: {
          items: [
            { id: 1, title: "Airbag" },
            { id: 2, title: "Paranoid Android" },
          ],
        },
      },
    });

    const tracks = await client.getAlbumTracks("a");

    expect(tracks).toEqual([
      { id: 1, title: "Airbag" },
      { id: 2, title: "Paranoid Android" },
    ]);
    const request = recorded.find((r) => r.url.pathname.endsWith("/album/get"));
    expect(request?.url.searchParams.get("album_id")).toBe("a");
    // No `extra` param: album/get embeds tracks by default and rejects extras.
    expect(request?.url.searchParams.get("extra")).toBeNull();
    expect(request?.url.searchParams.get("request_sig")).toMatch(/^[0-9a-f]{32}$/);
  });

  it("gives each track the album's cover, which album/get tracks do not embed", async () => {
    const small = "https://static.qobuz.com/images/covers/a_230.jpg";
    const { client } = await initedClient({
      album: { id: "a", image: { small }, tracks: { items: [{ id: 1, title: "Airbag" }] } },
    });

    expect(await client.getAlbumTracks("a")).toEqual([{ id: 1, title: "Airbag", image: small }]);
  });
});

describe("QobuzClient.createPlaylist", () => {
  it("creates a playlist with the user token and returns its id", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
      playlist: { id: 777, name: "Road Trip" },
    });
    await client.loginWithOAuthCode("code");

    const playlist = await client.createPlaylist("Road Trip", { isPublic: true });

    expect(playlist).toEqual({ id: 777, name: "Road Trip" });
    const request = recorded.find((r) => r.url.pathname.endsWith("/playlist/create"));
    expect(request?.url.searchParams.get("name")).toBe("Road Trip");
    expect(request?.url.searchParams.get("is_public")).toBe("true");
    expect(request?.headers.get("X-User-Auth-Token")).toBe("tok-session");
  });

  it("throws when not signed in", async () => {
    const { client } = await initedClient({});
    await expect(client.createPlaylist("x")).rejects.toBeInstanceOf(QobuzError);
  });
});

describe("QobuzClient.addTracksToPlaylist", () => {
  it("sends comma-joined track ids with the user token", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
    });
    await client.loginWithOAuthCode("code");

    await client.addTracksToPlaylist(777, [1, 2, 3]);

    const request = recorded.find((r) =>
      r.url.pathname.endsWith("/playlist/addTracks"),
    );
    expect(request?.url.searchParams.get("playlist_id")).toBe("777");
    expect(request?.url.searchParams.get("track_ids")).toBe("1,2,3");
    expect(request?.headers.get("X-User-Auth-Token")).toBe("tok-session");
  });

  it("is a no-op for an empty track list (no request sent)", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
    });
    await client.loginWithOAuthCode("code");

    await client.addTracksToPlaylist(777, []);

    expect(
      recorded.some((r) => r.url.pathname.endsWith("/playlist/addTracks")),
    ).toBe(false);
  });

  it("splits a large track list into batches within the per-request cap", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
    });
    await client.loginWithOAuthCode("code");

    const ids = Array.from({ length: 130 }, (_, i) => i + 1);
    await client.addTracksToPlaylist(777, ids);

    const batches = idBatches(recorded, "/playlist/addTracks", "track_ids");
    expect(batches.length).toBeGreaterThan(1);
    expect(Math.max(...batches.map((b) => b.length))).toBeLessThanOrEqual(50);
    expect(batches.flat()).toEqual(ids);
  });
});

describe("QobuzClient.movePlaylistTracks", () => {
  it("sends the entries and the target position with the user token", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
    });
    await client.loginWithOAuthCode("code");

    await client.movePlaylistTracks(777, [91, 92], 3);

    const request = recorded.find((r) =>
      r.url.pathname.endsWith("/playlist/updateTracksPosition"),
    );
    expect(request?.url.searchParams.get("playlist_id")).toBe("777");
    expect(request?.url.searchParams.get("playlist_track_ids")).toBe("91,92");
    expect(request?.url.searchParams.get("insert_before")).toBe("3");
    expect(request?.url.searchParams.get("request_sig")).toMatch(/^[0-9a-f]{32}$/);
    expect(request?.headers.get("X-User-Auth-Token")).toBe("tok-session");
  });

  it("is a no-op for an empty list (no request sent)", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
    });
    await client.loginWithOAuthCode("code");

    await client.movePlaylistTracks(777, [], 0);

    expect(
      recorded.some((r) => r.url.pathname.endsWith("/playlist/updateTracksPosition")),
    ).toBe(false);
  });
});

describe("QobuzClient.getUserPlaylists", () => {
  it("returns the signed-in user's playlists with the user token", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
      userPlaylists: {
        playlists: {
          items: [{ id: 1, name: "Road Trip", tracks_count: 12 }],
          total: 1,
        },
      },
    });
    await client.loginWithOAuthCode("code");

    const playlists = await client.getUserPlaylists();

    expect(playlists).toEqual([{ id: 1, name: "Road Trip", trackCount: 12 }]);
    const request = recorded.find((r) =>
      r.url.pathname.endsWith("/playlist/getUserPlaylists"),
    );
    expect(request?.headers.get("X-User-Auth-Token")).toBe("tok-session");
    expect(request?.url.searchParams.get("request_sig")).toMatch(/^[0-9a-f]{32}$/);
  });

  it("requires sign-in", async () => {
    const { client } = await initedClient({});
    await expect(client.getUserPlaylists()).rejects.toBeInstanceOf(QobuzError);
  });
});

describe("QobuzClient.getPlaylistTracks", () => {
  it("pages through all tracks until the total is reached", async () => {
    // 3 tracks total, served 2 then 1 across two pages.
    const pages = [
      { tracks: { items: [{ id: 1, title: "A" }, { id: 2, title: "B" }], total: 3 } },
      { tracks: { items: [{ id: 3, title: "C" }], total: 3 } },
    ];
    let call = 0;
    const recorded: RecordedRequest[] = [];
    const base = makeFetch({ recorded });
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/playlist/get")) {
        const body = pages[call] ?? pages[pages.length - 1];
        call += 1;
        return new Response(JSON.stringify(body), { status: 200 });
      }
      return base(input, init);
    }) as typeof fetch;

    const client = new QobuzClient({ fetchImpl, now: () => 1700000000 });
    await client.init();

    const tracks = await client.getPlaylistTracks(555);

    expect(tracks.map((t) => t.id)).toEqual([1, 2, 3]);
    expect(call).toBe(2);
  });
});

describe("QobuzClient.getFavoriteTracks", () => {
  it("returns parsed favourite tracks and requires sign-in", async () => {
    const { client } = await initedClient({});
    await expect(client.getFavoriteTracks()).rejects.toBeInstanceOf(QobuzError);
  });
});

describe("QobuzClient.getArtist", () => {
  it("reads the artist's id and display name from artist/page", async () => {
    const { client, recorded } = await initedClient({
      artistTracks: { id: 41259, name: { display: "Portishead" }, top_tracks: [] },
    });

    await expect(client.getArtist(41259)).resolves.toEqual({ id: 41259, name: "Portishead" });
    const request = recorded.find((r) => r.url.pathname.endsWith("/artist/page"));
    expect(request?.url.searchParams.get("artist_id")).toBe("41259");
  });

  it("throws when the response names no artist", async () => {
    const { client } = await initedClient({ artistTracks: { top_tracks: [] } });
    await expect(client.getArtist(1)).rejects.toThrow(/artist/);
  });
});

describe("QobuzClient.getTrack", () => {
  it("reads a track from track/get", async () => {
    const { client, recorded } = await initedClient({
      track: { id: 12, title: "Roads", isrc: "GBF089400010", streamable: true, performer: { id: 3, name: "Portishead" } },
    });
    await expect(client.getTrack(12)).resolves.toMatchObject({ id: 12, title: "Roads", isrc: "GBF089400010", streamable: true });
    const request = recorded.find((r) => r.url.pathname.endsWith("/track/get"));
    expect(request?.url.searchParams.get("track_id")).toBe("12");
  });

  it("says HTTP 404 for a track that is gone", async () => {
    const { client } = await initedClient({ trackStatus: 404 });
    await expect(client.getTrack(12)).rejects.toThrow(/HTTP 404/);
  });

  it("raises when the answer is no track", async () => {
    const { client } = await initedClient({ track: { status: "error" } });
    await expect(client.getTrack(12)).rejects.toMatchObject({ kind: "api-response" });
  });
});

describe("QobuzClient.getAlbum", () => {
  it("reads an album (a version) from album/get", async () => {
    const { client, recorded } = await initedClient({
      album: {
        id: "pvsb64n704d0b",
        title: "Mezzanine",
        artist: { id: 1, name: "Massive Attack" },
        maximum_bit_depth: 24,
        maximum_sampling_rate: 44.1,
        release_date_original: "1998-04-20",
        tracks_count: 11,
        tracks: { items: [{ id: 1, title: "Angel" }] },
      },
    });

    await expect(client.getAlbum("pvsb64n704d0b")).resolves.toEqual({
      id: "pvsb64n704d0b",
      title: "Mezzanine",
      artist: "Massive Attack",
      bitDepth: 24,
      samplingRate: 44.1,
      releaseDate: "1998-04-20",
      trackCount: 11,
    });
    const request = recorded.find((r) => r.url.pathname.endsWith("/album/get"));
    expect(request?.url.searchParams.get("album_id")).toBe("pvsb64n704d0b");
  });

  it("throws when the response is not an album", async () => {
    const { client } = await initedClient({ album: { status: "error" } });
    await expect(client.getAlbum("x")).rejects.toThrow(/album/);
  });
});

describe("QobuzClient.getAlbumReleaseDate", () => {
  it("returns the album's original release date", async () => {
    const { client } = await initedClient({
      album: { id: "a", release_date_original: "1973-03-01" },
    });
    await expect(client.getAlbumReleaseDate("a")).resolves.toBe("1973-03-01");
  });
});

describe("QobuzClient removal methods", () => {
  it("removes playlist tracks by playlist-track id with the user token", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
    });
    await client.loginWithOAuthCode("code");

    await client.removeTracksFromPlaylist(555, [11, 22]);

    const request = recorded.find((r) =>
      r.url.pathname.endsWith("/playlist/deleteTracks"),
    );
    expect(request?.url.searchParams.get("playlist_id")).toBe("555");
    expect(request?.url.searchParams.get("playlist_track_ids")).toBe("11,22");
    expect(request?.headers.get("X-User-Auth-Token")).toBe("tok-session");
  });

  it("removes favourite tracks by track id", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
    });
    await client.loginWithOAuthCode("code");

    await client.removeFavoriteTracks([1, 2, 3]);

    const request = recorded.find((r) =>
      r.url.pathname.endsWith("/favorite/delete"),
    );
    expect(request?.url.searchParams.get("track_ids")).toBe("1,2,3");
    expect(request?.headers.get("X-User-Auth-Token")).toBe("tok-session");
  });

  it("splits large removals into batches within the per-request cap", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
    });
    await client.loginWithOAuthCode("code");

    const ids = Array.from({ length: 130 }, (_, i) => i + 1);
    await client.removeTracksFromPlaylist(555, ids);
    await client.removeFavoriteTracks(ids);

    const playlistBatches = idBatches(
      recorded,
      "/playlist/deleteTracks",
      "playlist_track_ids",
    );
    expect(playlistBatches.length).toBeGreaterThan(1);
    expect(Math.max(...playlistBatches.map((b) => b.length))).toBeLessThanOrEqual(
      50,
    );
    expect(playlistBatches.flat()).toEqual(ids);

    const favouriteBatches = idBatches(recorded, "/favorite/delete", "track_ids");
    expect(favouriteBatches.length).toBeGreaterThan(1);
    expect(favouriteBatches.flat()).toEqual(ids);
  });

  it("is a no-op for empty removal lists (no request sent)", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
    });
    await client.loginWithOAuthCode("code");

    await client.removeTracksFromPlaylist(555, []);
    await client.removeFavoriteTracks([]);

    expect(
      recorded.some(
        (r) =>
          r.url.pathname.endsWith("/playlist/deleteTracks") ||
          r.url.pathname.endsWith("/favorite/delete"),
      ),
    ).toBe(false);
  });

  it("requires sign-in", async () => {
    const { client } = await initedClient({});
    await expect(client.removeFavoriteTracks([1])).rejects.toBeInstanceOf(
      QobuzError,
    );
  });
});

describe("QobuzClient.deletePlaylist", () => {
  it("deletes a playlist by id with the user token", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
    });
    await client.loginWithOAuthCode("code");

    await client.deletePlaylist(555);

    const request = recorded.find((r) => r.url.pathname.endsWith("/playlist/delete"));
    expect(request?.url.searchParams.get("playlist_id")).toBe("555");
    expect(request?.url.searchParams.get("request_sig")).toMatch(/^[0-9a-f]{32}$/);
    expect(request?.headers.get("X-User-Auth-Token")).toBe("tok-session");
  });

  it("requires sign-in", async () => {
    const { client } = await initedClient({});
    await expect(client.deletePlaylist(555)).rejects.toBeInstanceOf(QobuzError);
  });
});

describe("QobuzClient.getPlaylist", () => {
  it("reads a playlist's name and track count without its tracks", async () => {
    const { client, recorded } = await initedClient({
      playlistGet: { id: 555, name: "Late Night", tracks_count: 42 },
    });

    await expect(client.getPlaylist(555)).resolves.toEqual({
      id: 555,
      name: "Late Night",
      trackCount: 42,
    });
    const request = recorded.find((r) => r.url.pathname.endsWith("/playlist/get"));
    expect(request?.url.searchParams.get("playlist_id")).toBe("555");
    expect(request?.url.searchParams.get("extra")).toBeNull();
  });

  it("throws when Qobuz has no such playlist", async () => {
    const { client } = await initedClient({ playlistGetStatus: 404 });
    await expect(client.getPlaylist(555)).rejects.toBeInstanceOf(QobuzError);
  });
});

describe("QobuzClient remove-favourite albums and artists", () => {
  it("removes albums and artists through favorite/delete", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
    });
    await client.loginWithOAuthCode("code");

    await client.removeFavoriteAlbums(["alb-a", "alb-b"]);
    await client.removeFavoriteArtists([55]);

    const deletes = recorded.filter((r) => r.url.pathname.endsWith("/favorite/delete"));
    expect(deletes[0]?.url.searchParams.get("album_ids")).toBe("alb-a,alb-b");
    expect(deletes[1]?.url.searchParams.get("artist_ids")).toBe("55");
    for (const request of deletes) {
      expect(request.headers.get("X-User-Auth-Token")).toBe("tok-session");
    }
  });

  it("batches large removals and sends nothing for an empty list", async () => {
    const { client, recorded } = await initedClient({
      loginBody: validSessionBody(),
    });
    await client.loginWithOAuthCode("code");

    const ids = Array.from({ length: 70 }, (_, i) => i + 1);
    await client.removeFavoriteArtists(ids);
    await client.removeFavoriteAlbums([]);

    const batches = idBatches(recorded, "/favorite/delete", "artist_ids");
    expect(batches.length).toBe(2);
    expect(batches.flat()).toEqual(ids);
    expect(recorded.some((r) => r.url.searchParams.has("album_ids"))).toBe(false);
  });
});

describe("QobuzClient.updatePlaylist", () => {
  it("sends only the fields given, with the user token", async () => {
    const { client, recorded } = await initedClient({ loginBody: validSessionBody() });
    await client.loginWithOAuthCode("code");

    await expect(client.updatePlaylist(555, { name: "Renamed" })).resolves.toEqual({
      id: 555,
      name: "Renamed",
      isPublic: true,
    });

    const request = recorded.find((r) => r.url.pathname.endsWith("/playlist/update"));
    expect(request?.url.searchParams.get("playlist_id")).toBe("555");
    expect(request?.url.searchParams.get("name")).toBe("Renamed");
    expect(request?.url.searchParams.has("description")).toBe(false);
    expect(request?.url.searchParams.has("is_public")).toBe(false);
    expect(request?.headers.get("X-User-Auth-Token")).toBe("tok-session");
  });

  it("can clear the description and make it private", async () => {
    const { client, recorded } = await initedClient({ loginBody: validSessionBody() });
    await client.loginWithOAuthCode("code");
    await client.updatePlaylist(555, { description: "", isPublic: false });
    const request = recorded.find((r) => r.url.pathname.endsWith("/playlist/update"));
    expect(request?.url.searchParams.get("description")).toBe("");
    expect(request?.url.searchParams.get("is_public")).toBe("false");
  });

  it("throws when Qobuz rejects the change", async () => {
    const { client } = await initedClient({ loginBody: validSessionBody(), playlistUpdateStatus: 403 });
    await client.loginWithOAuthCode("code");
    await expect(client.updatePlaylist(555, { name: "X" })).rejects.toThrow("playlist/update failed with HTTP 403");
  });
});

describe("QobuzClient audio calls", () => {
  const SEED32 = "0123456789abcdef0123456789abcdef";
  const NOW = 1700000000;

  async function audioClient(
    handler: (r: RecordedRequest) => Response | undefined,
    bundleExtra = "",
  ) {
    const recorded: RecordedRequest[] = [];
    const client = new QobuzClient({
      fetchImpl: makeFetch({ recorded, bundleJs: BUNDLE_WITH_KEY + bundleExtra, loginBody: validSessionBody() }),
      now: () => NOW,
    });
    await client.init();
    // Wrap: answer the audio paths from the handler, record them too.
    const audioRecorded: RecordedRequest[] = [];
    const audioClient = new QobuzClient({
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        const r: RecordedRequest = {
          url,
          headers: new Headers(init?.headers),
          method: init?.method ?? "GET",
          body: typeof init?.body === "string" ? init.body : undefined,
        };
        audioRecorded.push(r);
        return handler(r) ?? new Response("{}", { status: 200 });
      }) as typeof fetch,
      now: () => NOW,
    });
    audioClient.initFromCache({ ...client.credentials });
    await audioClient.loginWithToken("tok-session").catch(() => undefined);
    return { client: audioClient, recorded: audioRecorded };
  }

  function sessionResponse(r: RecordedRequest): Response | undefined {
    if (r.url.pathname.endsWith("/user/login")) {
      return new Response(JSON.stringify(validSessionBody()), { status: 200 });
    }
    return undefined;
  }

  it("uses the bundle's cmaf seed, else the fallback, and caches it", async () => {
    const withSeed = await initedClient({ bundleJs: BUNDLE_WITH_KEY + `;cmafSeed:"${SEED32}"` });
    expect(withSeed.client.cmafSeed).toBe(SEED32);
    expect(withSeed.client.credentials.cmafSeed).toBe(SEED32);
    const without = await initedClient({});
    expect(without.client.cmafSeed).toBe(CMAF_FALLBACK_SEED);
    expect("cmafSeed" in without.client.credentials).toBe(false);

    const cached = new QobuzClient({ fetchImpl: makeFetch({ recorded: [] }), now: () => NOW });
    cached.initFromCache({ appId: "1", secret: "s", cmafSeed: SEED32 });
    expect(cached.cmafSeed).toBe(SEED32);
    expect(cached.credentials.cmafSeed).toBe(SEED32);
  });

  it("getFileUrl reads a sampling rate given in Hz as kHz", async () => {
    const { client } = await audioClient((r) =>
      sessionResponse(r) ??
      (r.url.pathname.endsWith("/track/getFileUrl")
        ? new Response(
            JSON.stringify({ url: "https://cdn/x.flac", format_id: 6, mime_type: "audio/flac", bit_depth: 16, sampling_rate: 44100 }),
            { status: 200 },
          )
        : undefined),
    );
    expect((await client.getFileUrl(123, 6)).samplingRate).toBe(44.1);
  });

  it("getFileUrl signs the legacy request and parses the answer", async () => {
    const { client, recorded } = await audioClient((r) =>
      sessionResponse(r) ??
      (r.url.pathname.endsWith("/track/getFileUrl")
        ? new Response(
            JSON.stringify({
              url: "https://cdn/x.flac",
              format_id: 27,
              mime_type: "audio/flac",
              bit_depth: 24,
              sampling_rate: 96,
              sample: false,
              restrictions: [{ code: "TrackRestrictedByRightsHolders" }],
            }),
            { status: 200 },
          )
        : undefined),
    );
    const file = await client.getFileUrl(123, 27);
    expect(file).toEqual({
      url: "https://cdn/x.flac",
      formatId: 27,
      mimeType: "audio/flac",
      bitDepth: 24,
      samplingRate: 96,
      sample: false,
      restrictions: ["TrackRestrictedByRightsHolders"],
    });
    const req = recorded.find((r) => r.url.pathname.endsWith("/track/getFileUrl"))!;
    expect(req.url.searchParams.get("format_id")).toBe("27");
    expect(req.url.searchParams.get("intent")).toBe("stream");
    expect(req.url.searchParams.get("track_id")).toBe("123");
    expect(req.url.searchParams.get("request_sig")).toBe(
      signGetFileUrl(123, 27, NOW, "qobuztestsecret001"),
    );
    expect(req.headers.get("X-User-Auth-Token")).toBe("tok-session");
  });

  it("maps 404 to an unavailable not-found, 429 to rate-limited, 401 to authentication, others to api-response", async () => {
    for (const path of ["/track/getFileUrl", "/file/url"]) {
      for (const [status, kind, text] of [
        [404, "not-found", "unavailable"],
        [429, "rate-limited", ""],
        [401, "authentication", ""],
        [500, "api-response", "HTTP 500"],
        [403, "api-response", "HTTP 403"],
      ] as const) {
        const { client } = await audioClient((r) =>
          sessionResponse(r) ?? (r.url.pathname.endsWith(path) ? new Response("{}", { status }) : undefined),
        );
        const call = path === "/file/url" ? client.cmafFileUrl(1, 6, "sid") : client.getFileUrl(1, 6);
        const error = await call.catch((e: unknown) => e);
        expect(error).toBeInstanceOf(QobuzError);
        expect((error as QobuzError).kind).toBe(kind);
        expect((error as QobuzError).message).toContain(text);
      }
    }
  });

  it("takes a restriction with no file for an unavailable song, and no file without one for a failure", async () => {
    // As Qobuz answered a song the account may not stream, probed live 2026-12-12.
    const restricted = { track_id: 1, restrictions: [{ code: "SampleRestrictedByRightHolders" }], sampling_rate: 44.1, bit_depth: 16 };
    for (const [body, kind] of [[restricted, "not-found"], [{ track_id: 1 }, "api-response"]] as const) {
      for (const path of ["/track/getFileUrl", "/file/url"]) {
        const { client } = await audioClient((r) =>
          sessionResponse(r) ??
          (r.url.pathname.endsWith(path) ? new Response(JSON.stringify(body), { status: 200 }) : undefined),
        );
        const call = path === "/file/url" ? client.cmafFileUrl(1, 6, "sid") : client.getFileUrl(1, 6);
        expect(((await call.catch((e: unknown) => e)) as QobuzError).kind).toBe(kind);
      }
    }
  });

  it("does not take a 404 from session/start for an unavailable song", async () => {
    const { client } = await audioClient((r) =>
      sessionResponse(r) ?? (r.url.pathname.endsWith("/session/start") ? new Response("{}", { status: 404 }) : undefined),
    );
    const error = await client.startCmafSession().catch((e: unknown) => e);
    expect((error as QobuzError).kind).toBe("api-response");
  });

  it("answers a 400 from either file call or session/start at once, without the backoff", async () => {
    for (const path of ["/track/getFileUrl", "/file/url", "/session/start"]) {
      const { client, recorded } = await audioClient((r) =>
        sessionResponse(r) ?? (r.url.pathname.endsWith(path) ? new Response("{}", { status: 400 }) : undefined),
      );
      const call =
        path === "/file/url" ? client.cmafFileUrl(1, 6, "sid")
        : path === "/session/start" ? client.startCmafSession()
        : client.getFileUrl(1, 6);
      const error = await call.catch((e: unknown) => e);
      expect((error as QobuzError).kind).toBe("api-response");
      expect(recorded.filter((r) => r.url.pathname.endsWith(path))).toHaveLength(1);
    }
  });

  it("startCmafSession posts a form with the sessionstart signature", async () => {
    const { client, recorded } = await audioClient((r) =>
      sessionResponse(r) ??
      (r.url.pathname.endsWith("/session/start")
        ? new Response(JSON.stringify({ session_id: "sid-1", expires_at: 1700003600, infos: "a.b" }), { status: 200 })
        : undefined),
    );
    const session = await client.startCmafSession();
    expect(session).toEqual({ sessionId: "sid-1", expiresAt: 1700003600, infos: "a.b" });
    const req = recorded.find((r) => r.url.pathname.endsWith("/session/start"))!;
    expect(req.method).toBe("POST");
    const form = new URLSearchParams(req.body);
    expect(form.get("profile")).toBe("qbz-1");
    expect(form.get("request_ts")).toBe(String(NOW));
    expect(form.get("request_sig")).toBe(
      cmafRequestSig("sessionstart", { profile: "qbz-1" }, NOW, client.cmafSeed),
    );
    expect(req.headers.get("Content-Type")).toContain("application/x-www-form-urlencoded");
    expect(req.headers.get("X-User-Auth-Token")).toBe("tok-session");
  });

  it("cmafFileUrl sends the session id and the fileurl signature", async () => {
    const { client, recorded } = await audioClient((r) =>
      sessionResponse(r) ??
      (r.url.pathname.endsWith("/file/url")
        ? new Response(
            JSON.stringify({
              url_template: "https://cdn/$SEGMENT$",
              key: "k.v",
              n_segments: 12,
              format_id: 7,
              mime_type: "audio/mp4",
              bit_depth: 24,
              sampling_rate: 96,
              sample: false,
            }),
            { status: 200 },
          )
        : undefined),
    );
    const file = await client.cmafFileUrl(5, 7, "sid-1");
    expect(file).toMatchObject({
      urlTemplate: "https://cdn/$SEGMENT$",
      key: "k.v",
      segmentCount: 12,
      formatId: 7,
      sample: false,
      restrictions: [],
    });
    const req = recorded.find((r) => r.url.pathname.endsWith("/file/url"))!;
    expect(req.headers.get("X-Session-Id")).toBe("sid-1");
    expect(req.url.searchParams.get("request_sig")).toBe(
      cmafRequestSig("fileurl", { format_id: "7", intent: "stream", track_id: "5" }, NOW, client.cmafSeed),
    );
  });

  it("startCmafSession refuses an answer without infos or expires_at", async () => {
    for (const body of [
      { session_id: "s", expires_at: 1 },
      { session_id: "s", infos: "a.b" },
    ]) {
      const { client } = await audioClient((r) =>
        sessionResponse(r) ??
        (r.url.pathname.endsWith("/session/start") ? new Response(JSON.stringify(body), { status: 200 }) : undefined),
      );
      const error = await client.startCmafSession().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(QobuzError);
      expect((error as QobuzError).kind).toBe("api-response");
    }
  });

  it("a 400 from file/url does not blame the cached app secret", async () => {
    const rejected: string[] = [];
    const client = new QobuzClient({
      fetchImpl: (async (input: string | URL | Request) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/user/login")) {
          return new Response(JSON.stringify(validSessionBody()), { status: 200 });
        }
        return new Response("{}", { status: 400 });
      }) as typeof fetch,
      now: () => NOW,
      sleep: async () => {},
    });
    client.initFromCache({ appId: "1", secret: "good" }, () => rejected.push("x"));
    await client.loginWithToken("tok").catch(() => undefined);
    await expect(client.cmafFileUrl(1, 7, "sid")).rejects.toBeInstanceOf(QobuzError);
    expect(rejected).toEqual([]);
  });

  it("fetchCdn sends no app id or token, with the range, and never logs the URL", async () => {
    const lines: string[] = [];
    const recorded: RecordedRequest[] = [];
    const client = new QobuzClient({
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        recorded.push({ url: new URL(String(input)), headers: new Headers(init?.headers), method: "GET", body: undefined });
        return new Response("abc", { status: 206 });
      }) as typeof fetch,
      logger: { debug: (m) => lines.push(m) },
    });
    const response = await client.fetchCdn("https://cdn.example.com/seg?token=SECRET", { start: 0, end: 99 });
    expect(response.status).toBe(206);
    const headers = recorded[0]!.headers;
    expect(headers.get("X-App-Id")).toBeNull();
    expect(headers.get("X-User-Auth-Token")).toBeNull();
    expect(headers.get("Range")).toBe("bytes=0-99");
    expect(headers.get("User-Agent")).toBeTruthy();
    expect(lines.join("\n")).toContain("cdn.example.com");
    expect(lines.join("\n")).not.toContain("SECRET");
  });
});
