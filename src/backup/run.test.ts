import { describe, expect, it, vi } from "vitest";
import { buildBackup, serializeBackup, type ExportClient } from "../features/import-export.js";
import { tagId, type UserId } from "../services/ids.js";
import type { ServiceName } from "../services/names.js";
import type { BackupConfig } from "./model.js";
import { runBackup, type BackupDeps, type BackupFiles } from "./run.js";

const NOW = new Date("2026-11-27T10:00:00Z");
const config: BackupConfig = { directory: "/b", keep: 14, schedule: { every: "day", at: "04:00" } };

function memoryFiles(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  const files = {
    list: vi.fn(() => [...store.keys()]),
    read: vi.fn((_d: string, name: string) => {
      const text = store.get(name);
      if (text === undefined) throw new Error("ENOENT");
      return text;
    }),
    write: vi.fn((_d: string, name: string, content: string) => void store.set(name, content)),
    remove: vi.fn((_d: string, name: string) => void store.delete(name)),
  } satisfies BackupFiles;
  return { files, store };
}

function client(prefix: string, over: Partial<ExportClient> = {}): ExportClient {
  return {
    getFavoriteTracks: async () => [{ id: `${prefix}:1`, title: "Roads" }] as never,
    getFavoriteAlbums: async () => [],
    getFavoriteArtists: async () => [],
    getUserPlaylists: async () => [{ id: `${prefix}:p1`, name: "One" }] as never,
    getPlaylistTracks: async () => [{ id: `${prefix}:2`, title: "Glory Box" }] as never,
    ...over,
  };
}

function deps(
  files: BackupFiles,
  services: { service: ServiceName; client: ExportClient; account?: UserId }[],
): BackupDeps {
  return { services: async () => services, files, now: () => NOW };
}

const expected = async (c: ExportClient): Promise<string> => serializeBackup(await buildBackup(c, () => NOW));
const OLD = "crosstune-qobuz-2026-11-26.json";
const TODAY = "crosstune-qobuz-2026-11-27.json";

describe("runBackup", () => {
  it("writes one file per service, private and whole", async () => {
    const { files } = memoryFiles();
    const q = client("qobuz");
    const t = client("tidal");
    const outcome = await runBackup(config, deps(files, [{ service: "qobuz", client: q }, { service: "tidal", client: t }]));
    expect(files.write).toHaveBeenCalledTimes(2);
    expect(files.write).toHaveBeenCalledWith("/b", TODAY, await expected(q));
    expect(files.write).toHaveBeenCalledWith("/b", "crosstune-tidal-2026-11-27.json", await expected(t));
    expect(outcome).toEqual({
      at: NOW.toISOString(),
      status: "ok",
      services: [
        { service: "qobuz", result: "written", file: TODAY, removed: 0 },
        { service: "tidal", result: "written", file: "crosstune-tidal-2026-11-27.json", removed: 0 },
      ],
    });
  });

  it("writes nothing when nothing changed", async () => {
    const q = client("qobuz");
    const earlier = (await expected(q)).replace(NOW.toISOString(), "2026-11-26T04:00:00.000Z");
    const { files } = memoryFiles({ [OLD]: earlier });
    const outcome = await runBackup(config, deps(files, [{ service: "qobuz", client: q }]));
    expect(outcome.services).toEqual([{ service: "qobuz", result: "unchanged", removed: 0 }]);
    expect(outcome.status).toBe("ok");
    expect(files.write).not.toHaveBeenCalled();
    expect(files.remove).not.toHaveBeenCalled();
  });

  it("replaces today's file when the library changed", async () => {
    const { files, store } = memoryFiles({ [TODAY]: '{"favourites":{"tracks":[]}}' });
    const q = client("qobuz");
    const outcome = await runBackup(config, deps(files, [{ service: "qobuz", client: q }]));
    expect(outcome.services[0]).toMatchObject({ result: "written", file: TODAY, removed: 0 });
    expect(store.get(TODAY)).toBe(await expected(q));
    expect(files.remove).not.toHaveBeenCalled();
  });

  it("keeps the newest N of a service and touches nothing else", async () => {
    const { files, store } = memoryFiles({
      "crosstune-qobuz-2026-11-24.json": "{}",
      "crosstune-qobuz-2026-11-25.json": "{}",
      [OLD]: "{}",
      "crosstune-tidal-2026-11-01.json": "{}",
      "notes.txt": "x",
    });
    const outcome = await runBackup({ ...config, keep: 2 }, deps(files, [{ service: "qobuz", client: client("qobuz") }]));
    expect(files.remove.mock.calls.map((c) => c[1]).sort()).toEqual([
      "crosstune-qobuz-2026-11-24.json",
      "crosstune-qobuz-2026-11-25.json",
    ]);
    expect(outcome.services[0]).toMatchObject({ result: "written", removed: 2 });
    expect([...store.keys()].sort()).toEqual([OLD, TODAY, "crosstune-tidal-2026-11-01.json", "notes.txt"].sort());
  });

  it("writes no file for a service whose reading fails, and still does the others", async () => {
    const { files } = memoryFiles();
    let calls = 0;
    const broken = client("qobuz", {
      getUserPlaylists: async () => [{ id: "qobuz:a", name: "A" }, { id: "qobuz:b", name: "B" }] as never,
      getPlaylistTracks: async () => {
        calls += 1;
        if (calls === 2) throw new Error("Qobuz said no (503)");
        return [];
      },
    });
    const outcome = await runBackup(config, deps(files, [{ service: "qobuz", client: broken }, { service: "tidal", client: client("tidal") }]));
    expect(outcome.status).toBe("partial");
    expect(outcome.services[0]).toEqual({ service: "qobuz", result: "failed", removed: 0, error: "Qobuz said no (503)" });
    expect(outcome.services[1]).toMatchObject({ service: "tidal", result: "written" });
    expect(files.write).toHaveBeenCalledTimes(1);
  });

  it("fails plainly when the folder cannot be written", async () => {
    const { files } = memoryFiles();
    const message = "EACCES: permission denied, open '/b/crosstune-qobuz-2026-11-27.json'";
    files.write.mockImplementation(() => {
      throw new Error(message);
    });
    const outcome = await runBackup(config, deps(files, [{ service: "qobuz", client: client("qobuz") }]));
    expect(outcome.status).toBe("failed");
    expect(outcome.services).toEqual([{ service: "qobuz", result: "failed", removed: 0, error: message }]);
  });

  it("does not fail a service because an old file could not be removed", async () => {
    const { files } = memoryFiles({
      "crosstune-qobuz-2026-11-24.json": "{}",
      "crosstune-qobuz-2026-11-25.json": "{}",
      [OLD]: "{}",
    });
    files.remove.mockImplementationOnce(() => {
      throw new Error("EPERM");
    });
    const outcome = await runBackup({ ...config, keep: 2 }, deps(files, [{ service: "qobuz", client: client("qobuz") }]));
    expect(outcome.status).toBe("ok");
    expect(outcome.services[0]).toMatchObject({ result: "written", removed: 1 });
  });

  it("fails when no service is connected, or the services cannot be had", async () => {
    const { files } = memoryFiles();
    expect(await runBackup(config, deps(files, []))).toEqual({
      at: NOW.toISOString(),
      status: "failed",
      services: [],
      error: "No music service is connected.",
    });
    const outcome = await runBackup(config, {
      ...deps(files, []),
      services: async () => {
        throw new Error("sign-in expired");
      },
    });
    expect(outcome).toEqual({ at: NOW.toISOString(), status: "failed", services: [], error: "sign-in expired" });
  });

  it("keeps the file it wrote when the folder holds files dated after today, and does not count it as removed", async () => {
    const { files, store } = memoryFiles({
      "crosstune-qobuz-2031-01-01.json": "{}",
      "crosstune-qobuz-2031-01-02.json": "{}",
      "crosstune-qobuz-2031-01-03.json": "{}",
    });
    const outcome = await runBackup({ ...config, keep: 3 }, deps(files, [{ service: "qobuz", client: client("qobuz") }]));
    expect(outcome.services[0]).toEqual({ service: "qobuz", result: "written", file: TODAY, removed: 1 });
    expect(files.remove.mock.calls.map((call) => call[1])).toEqual(["crosstune-qobuz-2031-01-01.json"]);
    expect([...store.keys()].sort()).toEqual([TODAY, "crosstune-qobuz-2031-01-02.json", "crosstune-qobuz-2031-01-03.json"]);
  });

  it("never throws", async () => {
    const { files } = memoryFiles();
    files.list.mockImplementation(() => {
      throw "boom";
    });
    const outcome = await runBackup(config, deps(files, [{ service: "qobuz", client: client("qobuz") }]));
    expect(outcome.status).toBe("failed");
    expect(outcome.services[0]).toMatchObject({ result: "failed", error: "boom" });
  });
});

describe("runBackup and the account", () => {
  const ME = tagId<UserId>("qobuz", 10);
  const OTHER = tagId<UserId>("qobuz", 11);
  const withAccount = (account: string | undefined): string =>
    JSON.stringify({ formatVersion: 1, exportedAt: "x", ...(account !== undefined && { account: { id: account } }), favourites: { tracks: [], albums: [], artists: [] }, playlists: [] });

  it("names the account in the file, and reads only the user's own playlists", async () => {
    const { files, store } = memoryFiles();
    const getPlaylistTracks = vi.fn(async (id: unknown) => {
      if (id === "qobuz:p2") throw new Error("not yours");
      return [{ id: "qobuz:2", title: "Glory Box" }] as never;
    });
    const q = client("qobuz", {
      getUserPlaylists: async () => [{ id: "qobuz:p1", name: "One", ownerId: ME }, { id: "qobuz:p2", name: "Two", ownerId: OTHER }] as never,
      getPlaylistTracks,
    });
    const outcome = await runBackup(config, deps(files, [{ service: "qobuz", client: q, account: ME }]));
    expect(outcome.services[0]).toMatchObject({ result: "written" });
    expect(JSON.parse(store.get(TODAY) ?? "")).toMatchObject({ account: { id: "qobuz:10" }, followed: [{ id: "qobuz:p2", name: "Two" }] });
    expect(getPlaylistTracks).not.toHaveBeenCalledWith("qobuz:p2");
  });

  it("fails a service whose newest file is another account's, and writes or removes nothing for it", async () => {
    const { files, store } = memoryFiles({ [OLD]: withAccount("qobuz:11"), "crosstune-qobuz-2026-11-01.json": "{}" });
    const outcome = await runBackup(
      { ...config, keep: 1 },
      deps(files, [{ service: "qobuz", client: client("qobuz"), account: ME }, { service: "tidal", client: client("tidal") }]),
    );
    expect(outcome.services[0]).toEqual({
      service: "qobuz",
      result: "failed",
      removed: 0,
      error: "This folder holds another Qobuz account's backups; choose another folder for this account.",
    });
    expect(outcome.services[1]).toMatchObject({ service: "tidal", result: "written" });
    expect(outcome.status).toBe("partial");
    expect(files.write).toHaveBeenCalledTimes(1);
    expect(files.remove).not.toHaveBeenCalled();
    expect(store.get(OLD)).toBe(withAccount("qobuz:11"));
  });

  it("goes on when the newest file is the same account's, names none, or the account is not known", async () => {
    for (const [newest, account] of [
      [withAccount("qobuz:10"), ME],
      [withAccount(undefined), ME],
      [withAccount("qobuz:11"), undefined],
      ["{", ME],
    ] as const) {
      const { files } = memoryFiles({ [OLD]: newest });
      const outcome = await runBackup(config, deps(files, [{ service: "qobuz", client: client("qobuz"), ...(account !== undefined && { account }) }]));
      expect(outcome.services[0]).toMatchObject({ result: "written", file: TODAY });
    }
  });
});
