import { describe, expect, it, vi } from "vitest";

import { qid } from "../services/ids.test-support.js";
import { FakeAccount, MemoryStore } from "../features/fake-account.test-support.js";
import { Journal, recordingClient } from "../features/journal.js";
import { ServiceError } from "../services/errors.js";
import type { Playlist } from "../services/model.js";
import { WRITE_ROUTES, handleApi, type ApiDeps, type QobuzApiService } from "./router.js";

const PORT = 4321;
const NONCE = "nonce";

function setup() {
  const account = new FakeAccount();
  const owners = new Map<unknown, number>();
  const read = account.getPlaylist.bind(account);
  account.getPlaylist = async (id: number): Promise<Playlist> => ({ ...(await read(id)), ownerId: owners.get(id) ?? qid(1) });
  Object.assign(account, { getFavoriteTracks: async () => [{ id: qid(9), title: "Fav" }] });
  const journal = new Journal({ store: new MemoryStore(), source: "web" });
  const acquireWriteLock = vi.fn(async (): Promise<{ release(): void } | undefined> => ({ release: vi.fn() }));
  const deps: ApiDeps = {
    service: recordingClient(account, journal) as unknown as QobuzApiService,
    session: { displayName: "A", subscriptionLabel: "Studio" },
    nonce: NONCE,
    port: PORT,
    history: { journal },
    ownerId: qid(1),
    acquireWriteLock,
  };
  const call = (path: string, body: unknown, service?: string) =>
    handleApi(
      {
        method: "POST",
        path: `/api/compare/${path}`,
        headers: {
          host: `127.0.0.1:${PORT}`,
          origin: `http://127.0.0.1:${PORT}`,
          nonce: NONCE,
          ...(service !== undefined && { service }),
        },
        body,
      },
      deps,
    );
  return { account, owners, journal, acquireWriteLock, call, deps };
}

const side = (playlistId: unknown) => ({ type: "playlist", playlistId });

describe("POST /api/compare/resolve", () => {
  it("answers the comparison", async () => {
    const { account, call } = setup();
    const a = account.seedPlaylist("A", [qid(1), qid(2)]);
    const b = account.seedPlaylist("B", [qid(2), qid(3)]);
    const res = await call("resolve", { a: side(a), b: side(b) });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ labels: ["A", "B"], summary: { onlyA: 1, onlyB: 1, both: 1 } });
  });

  it("compares a playlist with the favourites", async () => {
    const { account, call } = setup();
    const a = account.seedPlaylist("A", [qid(9)]);
    const res = await call("resolve", { a: side(a), b: { type: "favourites" } });
    expect(res.body).toMatchObject({ labels: ["A", "Favourites"], summary: { both: 1 } });
  });

  it("refuses the same playlist twice and a bad body", async () => {
    const { account, call } = setup();
    const a = account.seedPlaylist("A", []);
    expect((await call("resolve", { a: side(a), b: side(a) })).status).toBe(400);
    expect((await call("resolve", { a: side(a) })).status).toBe(400);
    expect((await call("resolve", { a: side(a), b: side(a + 1), includeCredits: "yes" })).status).toBe(400);
  });

  it("names the side it could not read", async () => {
    const { account, call } = setup();
    const a = account.seedPlaylist("A", []);
    const b = account.seedPlaylist("B", []);
    const tracks = account.getPlaylistTracks.bind(account);
    account.getPlaylistTracks = async (id) => {
      if (id === b) {
        throw new ServiceError("qobuz", "not-found", "No such playlist");
      }
      return tracks(id);
    };
    const res = await call("resolve", { a: side(a), b: side(b) });
    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({ error: "Could not read B: No such playlist" });
  });

  it("does not compare the favourites on all services at once", async () => {
    const { account, call } = setup();
    const a = account.seedPlaylist("A", []);
    const res = await call("resolve", { a: side(a), b: { type: "favourites" } }, "all");
    // Without accounts the service header is ignored; the refusal is the route's own.
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: expect.stringMatching(/favourites/i) });
  });
});

describe("POST /api/compare/remove", () => {
  it("is a write route recorded as Compare", () => {
    expect(WRITE_ROUTES["/api/compare/remove"]).toBe("compare");
  });

  it("removes the entries still there, as one labelled history entry, under the lock", async () => {
    const { account, journal, acquireWriteLock, call } = setup();
    const a = account.seedPlaylist("Mix", [qid(1), qid(2), qid(3), qid(4)]);
    const [first, second, , gone] = account.entryIds(a);
    await account.removeTracksFromPlaylist(a, [gone!]);
    const res = await call("remove", { removal: { playlistId: a, entries: [first, second, gone] } });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ report: { playlistId: a, removed: 2 } });
    expect(account.trackIds(a)).toEqual([qid(3)]);
    expect(acquireWriteLock).toHaveBeenCalled();
    const [entry] = journal.items();
    expect(entry).toMatchObject({ tool: "compare", label: "Removed 2 songs from Mix" });
  });

  it("refuses a playlist that is not yours and writes nothing", async () => {
    const { account, owners, journal, call } = setup();
    const a = account.seedPlaylist("Theirs", [qid(1)]);
    owners.set(a, qid(2));
    const res = await call("remove", { removal: { playlistId: a, entries: account.entryIds(a) } });
    expect(res.status).toBe(403);
    expect(account.trackIds(a)).toEqual([qid(1)]);
    expect(journal.items()).toEqual([]);
  });

  it("refuses an empty removal", async () => {
    const { account, call } = setup();
    const a = account.seedPlaylist("Mix", [qid(1)]);
    expect((await call("remove", { removal: { playlistId: a, entries: [] } })).status).toBe(400);
  });
});

describe("POST /api/commit as Compare", () => {
  it("accepts tool compare", async () => {
    const { account, journal, deps } = setup();
    const a = account.seedPlaylist("Mix", []);
    const res = await handleApi(
      {
        method: "POST",
        path: "/api/commit",
        headers: { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}`, nonce: NONCE },
        body: { tool: "compare", target: { type: "existing", playlistId: a }, trackIds: [qid(5)] },
      },
      deps,
    );
    expect(res.status).toBe(200);
    expect(journal.items()[0]).toMatchObject({ tool: "compare" });
  });
});
