import { describe, expect, it, vi } from "vitest";

import { FakeAccount, MemoryStore } from "../features/fake-account.test-support.js";
import { Journal, recordingClient } from "../features/journal.js";
import { usesSavedPlaylists, wantsFreshSongs } from "../services/read-context.js";
import { qid } from "../services/ids.test-support.js";
import { handleApi, type ApiDeps, type QobuzApiService } from "./router.js";

const PORT = 4321;
const NONCE = "nonce";

/** Which read contexts each playlist read ran under. */
function setup() {
  const account = new FakeAccount();
  const seen: Array<{ saved: boolean; fresh: boolean }> = [];
  const read = account.getPlaylistTracks.bind(account);
  account.getPlaylistTracks = async (...args: Parameters<typeof read>) => {
    seen.push({ saved: usesSavedPlaylists(), fresh: wantsFreshSongs() });
    return read(...args);
  };
  const journal = new Journal({ store: new MemoryStore(), source: "web" });
  const deps: ApiDeps = {
    service: recordingClient(account, journal) as unknown as QobuzApiService,
    session: { displayName: "A", subscriptionLabel: "Studio" },
    nonce: NONCE,
    port: PORT,
    history: { journal },
    ownerId: qid(1),
    acquireWriteLock: vi.fn(async () => ({ release: vi.fn() })),
  };
  const call = (path: string, body: unknown) =>
    handleApi(
      { method: "POST", path, headers: { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}`, nonce: NONCE }, body },
      deps,
    );
  return { account, seen, call };
}

describe("read contexts of the routes", () => {
  it("opening a playlist and comparing may use saved playlists", async () => {
    const { account, seen, call } = setup();
    const a = account.seedPlaylist("A", [qid(1)]);
    const b = account.seedPlaylist("B", [qid(2)]);
    expect((await call("/api/manager/open", { playlistId: a })).status).toBe(200);
    expect((await call("/api/compare/resolve", { a: { type: "playlist", playlistId: a }, b: { type: "playlist", playlistId: b } })).status).toBe(200);
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(seen.every((s) => s.saved)).toBe(true);
  });

  it("a tool that writes afterwards reads the playlist whole", async () => {
    const { account, seen, call } = setup();
    const a = account.seedPlaylist("A", [qid(1), qid(1)]);
    expect((await call("/api/deduplicate/scan", { source: { type: "playlist", playlistId: a } })).status).toBe(200);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.some((s) => s.saved)).toBe(false);
  });

  it("Upgrade & repair and Library health read songs fresh", async () => {
    const { account, seen, call } = setup();
    const a = account.seedPlaylist("A", [qid(1)]);
    expect((await call("/api/upgrade/resolve", { source: { type: "playlist", playlistId: a } })).status).toBe(200);
    await call("/api/health", {});
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s.fresh && !s.saved)).toBe(true);
  });
});
