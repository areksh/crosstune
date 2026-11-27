# "Shuffled, artists apart" Order Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One more order, `spread`, wherever a tool or a managed playlist can shuffle: shuffled, with no artist twice in a row where that can be done.

**Architecture:** The playlist editor already has the arrangement (`spreadArtists` in `src/features/playlist-draft.ts`: the next entry is the first left by another artist, unless one artist has so many left that they must go now). That algorithm is lifted, unchanged, into a generic `keepApart` and applied after the shuffle each place already does: the plain shuffle in the tools, the stable hash order in managed playlists (so a playlist's order still barely moves as tracks come and go).

**Tech Stack:** TypeScript (strict, `noUncheckedIndexedAccess`, NodeNext `.js` imports), Vitest, vanilla-TS web page.

**Spec:** `docs/superpowers/specs/2026-11-26-roadmap-design.md`, item A1. The roadmap's sketch proposed an even-spacing algorithm and listed the editor's shuffle menu; the editor turned out to have "Spread out artists" already, so this plan reuses that algorithm (no artist back to back where possible) rather than adding a second one. Even spacing beyond that is not promised.

## Global Constraints

- Zero runtime dependencies.
- Branch `spread-shuffle` (from `never-list`). No push, no merge.
- Commits are Conventional Commits with NO trailers and NO attribution lines.
- Tests co-located `*.test.ts`, Vitest, no live service calls. `npm test` and `npm run typecheck` pass before a task is done.
- Every existing order behaves exactly as before; `spreadArtists`'s results for the editor do not change (its existing tests pass untouched).
- The order's value is `spread` everywhere. Its wording: "Shuffle, artists apart" (tools), "Shuffled, artists apart" (managed playlists).
- A stored `jobs.json` reads as before; its version does not change.

## Review Focus

1. **One artist with more than half the songs.** Expected: no error, every song kept, that artist's unavoidable repeats only. Pinned in Task 1.
2. **Songs with no artist.** Expected: such a song clashes with none and is never dropped. Pinned in Task 1.
3. **The same artist from two services in one Combine** (different artist ids, same name). Expected: treated as one artist. Pinned in Task 1.
4. **A preview and its save.** Expected: the web page's preview order is the order written (the tools pass one random source to both, as for `shuffle`). Pinned in Task 2 by checking the page.
5. **A managed playlist as tracks come and go.** Expected: the same set of tracks always gives the same order, whatever order the source read them in. Pinned in Task 1.

---

### Task 1: `keepApart`, and `spread` in the tools' and the jobs' orders

**Files:**
- Create: `src/features/spread.ts`, `src/features/spread.test.ts`
- Modify: `src/features/playlist-draft.ts` (`spreadArtists` ~365 calls `keepApart`), `src/features/playlist-shape.ts` (`PlaylistOrder`, `PLAYLIST_ORDERS`, `orderGroups`), `src/features/combine.ts` (`CombineOrder`, `COMBINE_ORDERS`, `orderSongs` ~291), `src/jobs/model.ts` (`SMART_ORDERS` ~123), `src/jobs/recipes/common.ts` (`stableSpread` beside `stableShuffle` ~162), `src/jobs/recipes/combined.ts` (~72-78), `src/jobs/recipes/smart.ts` (`order` ~81), `src/jobs/format.ts` (~131, the words for an order), `src/cli/args.ts` (~2347, the smart `--order` list: use `SMART_ORDERS`), and the test beside each

**Interfaces:**
- Produces:
  - `src/features/spread.ts`: `keepApart<T>(items: readonly T[], keyOf: (item: T) => string): T[]` and `artistNameKey(artist: string | undefined, unique: string): string` (the normalised name, prefixed `n:`; `e:<unique>` when there is no artist, so it clashes with nothing)
  - `PlaylistOrder` and `CombineOrder` gain `"spread"` (last in `PLAYLIST_ORDERS` and `COMBINE_ORDERS`); `SMART_ORDERS` gains `"spread"` (last)
  - `src/jobs/recipes/common.ts`: `stableSpread<T>(seed: string, items: readonly T[], idOf: (item: T) => TrackId, keyOf: (item: T) => string): T[]` = `keepApart(stableShuffle(seed, items, idOf), keyOf)`
- `AlbumOrder` is not changed.

- [ ] **Step 1: Write the failing tests for `spread.ts`**

```ts
const keys = (items: string[]) => keepApart(items, (item) => item[0]!); // "a1" -> artist "a"
const adjacent = (items: string[]) => items.filter((item, i) => i > 0 && items[i - 1]![0] === item[0]).length;

it("keeps every item, once", () => {
  const input = ["a1", "a2", "b1", "a3", "c1", "b2"];
  expect([...keys(input)].sort()).toEqual([...input].sort());
});
it("leaves an order alone that already has no artist twice in a row", () => {
  expect(keys(["a1", "b1", "a2", "c1"])).toEqual(["a1", "b1", "a2", "c1"]);
});
it("moves as little as it can", () => {
  expect(keys(["a1", "a2", "b1", "c1"])).toEqual(["a1", "b1", "a2", "c1"]);
});
it("puts no artist twice in a row whenever no artist has more than half, rounded up", () => {
  const random = seededRandom(7);
  for (let round = 0; round < 200; round += 1) {
    const n = 2 + Math.floor(random() * 30);
    const most = Math.ceil(n / 2);
    const items: string[] = Array.from({ length: most }, (_, i) => `a${i}`);
    while (items.length < n) {
      items.push(`${"bcdef"[Math.floor(random() * 5)]}${items.length}`);
    }
    // artist b..f each stay at or under `most` because there are at most n - most of them
    expect(adjacent(keys(shuffle(items, random)))).toBe(0);
  }
});
it("keeps an artist with more than half down to the repeats that cannot be avoided", () => {
  // 5 of a, 2 others: a x a x a a a is the best there is -> 2 repeats
  expect(adjacent(keys(["a1", "a2", "a3", "a4", "a5", "b1", "c1"]))).toBe(2);
});
it("handles nothing and one", () => {
  expect(keys([])).toEqual([]);
  expect(keys(["a1"])).toEqual(["a1"]);
});
it("names an artist by the normalised name, and a song without one by itself", () => {
  expect(artistNameKey(" Björk ", "x")).toBe(artistNameKey("bjork", "y"));
  expect(artistNameKey(undefined, "x")).not.toBe(artistNameKey(undefined, "y"));
  expect(artistNameKey(undefined, "x")).not.toBe(artistNameKey("x", "z"));
});
```

- [ ] **Step 2: Run; fail** (`npx vitest run src/features/spread.test.ts`: module not found).

- [ ] **Step 3: Implement `spread.ts`** by moving the loop of `spreadArtists` into `keepApart` unchanged in behaviour (same tie-breaking: the last artist in the count map's order that is pressing wins, exactly as now), and make `spreadArtists` `keepApart(entries, artistKey).map((entry) => entry.playlistTrackId)`. `playlist-draft.ts` keeps its own `artistKey` (it prefers the artist id). `spread.ts` imports only `normaliseArtistName`.

- [ ] **Step 4: Run; pass**, with `src/features/playlist-draft.test.ts` passing unchanged.

- [ ] **Step 5: Write the failing tests for the orders**

```ts
// playlist-shape.test.ts
it("spread keeps each group apart, and keeps every item", () => {
  const groups = [["a1", "a2", "a3"], ["b1", "b2"], ["c1"]];
  const out = orderGroups(groups, "spread", seededRandom(3));
  expect([...out].sort()).toEqual(groups.flat().sort());
  expect(out.filter((item, i) => i > 0 && out[i - 1]![0] === item[0])).toEqual([]);
});
it("spread draws from the random source it is given", () => {
  const groups = [["a1", "a2", "a3", "a4"], ["b1", "b2", "b3", "b4"], ["c1", "c2", "c3"]];
  expect(orderGroups(groups, "spread", seededRandom(1))).toEqual(orderGroups(groups, "spread", seededRandom(1)));
  expect(orderGroups(groups, "spread", seededRandom(1))).not.toEqual(orderGroups(groups, "spread", seededRandom(2)));
});
it("lists spread among the playlist orders, and not among the album orders", () => {
  expect(PLAYLIST_ORDERS).toContain("spread");
  expect(isPlaylistOrder("spread")).toBe(true);
  expect(isAlbumOrder("spread")).toBe(false);
});

// combine.test.ts (with that file's track helper)
it("spread shuffles with no artist twice in a row", ...);
//   two inputs, 6 songs: three by "Air", three by others -> result has all six, no two "Air" adjacent; same seed, same order
it("spread treats the same artist on two services as one", ...);
//   "Air" with different artistIds (one qobuz:, one tidal:) and names "Air" / "AIR" plus two others -> no two adjacent
it("spread never drops a song without an artist", ...);

// recipes/common test (where stableShuffle is tested)
it("stableSpread gives the same order whatever order the items came in", ...);
//   stableSpread(seed, items, ...) toEqual stableSpread(seed, [...items].reverse(), ...)
it("stableSpread has no artist twice in a row where that can be done", ...);

// recipes tests
it("a combined source ordered spread keeps artists apart, the same way each pass", ...);  // two resolves equal; no adjacency
it("a smart source ordered spread keeps artists apart", ...);

// model.test.ts
it("accepts order spread on a combined and on a smart source", ...);

// format.test.ts
it("says a combined playlist is shuffled with artists apart", ...);   // the words: "shuffled, artists apart"

// args.test.ts
it("takes --order spread for playlist-from-artists, similar-artists, combine and jobs create (combined, smart)", ...);
it("refuses --order spread for playlist-from-albums", ...);
```

- [ ] **Step 6: Run; fail. Step 7: Implement.**
  - `orderGroups`: for `spread`, tag each item with its group's index, `shuffle` the flat list with `random`, then `keepApart` by the group index.
  - `orderSongs` in `combine.ts`: for `spread`, `keepApart(shuffle(sequential, random), (song) => artistNameKey(<the artist of the song's first copy>, <that copy's track id>))`.
  - `combined.ts`: `spread` is handled as `shuffle` is (combine `sequential`, then order), with `stableSpread` keyed by `artistNameKey(entry.track.artist, entry.track.id)`.
  - `smart.ts`: `case "spread"` -> `stableSpread(jobId, candidates, id, key)` likewise.
  - `format.ts`: the words for `spread` are `shuffled, artists apart`.
  - `args.ts` ~2347: the smart `--order` list becomes `SMART_ORDERS` instead of a literal array.

- [ ] **Step 8: `npm test && npm run typecheck`; pass. Step 9: Commit** -- `git commit -m "feat(playlist): an order that shuffles and keeps artists apart"`

---

### Task 2: The page, the usage text and the docs

**Files:**
- Modify: `src/web/index.html` (the order radios at ~220-224 and ~687-691; the selects at ~1318, ~1836 and ~1906), `src/web/views/playlist-editor.ts` (~1189), any view or `src/ui` module that reads or describes an order value (find them: `grep -rn "take-turns\|interleave\|\"shuffle\"" src/web src/ui`), `src/cli.ts` (`printUsage` and the header comment, wherever `--order` values are listed), `README.md`, `CHANGELOG.md`

**Interfaces:**
- Consumes: Task 1's `spread` value in `PLAYLIST_ORDERS`, `COMBINE_ORDERS`, `SMART_ORDERS`; `spreadArtists`, `shuffleIds`.

- [ ] **Step 1: The page.**
  - Playlist from artists and Similar artists: a third radio after *Shuffle*, value `spread`, labelled "Shuffle, artists apart".
  - Combine: an `<option value="spread">Shuffle, artists apart</option>` after *Shuffle*.
  - Managed playlists: for a combined source, `<option value="spread">Shuffled, artists apart</option>` after the shuffled one; for a smart source the same after *Shuffled*.
  - The albums tool gets nothing.
  - The editor's Sort menu: "Shuffle, artists apart" between *Shuffle* and *Spread out artists*: the entries shuffled, then `spreadArtists` over them in that order.
  - Wherever the page describes or validates an order (a "plays as" line, a hand-over to *Keep this updated...*, a list of allowed values), `spread` is handled like `shuffle`.

- [ ] **Step 2: `printUsage` and the header comment of `src/cli.ts`** list `spread` wherever they list `--order` values for playlist-from-artists, similar-artists, combine and `jobs create` (combined, smart).

- [ ] **Step 3: README and CHANGELOG.** In the README's "Order, favourites, repeats and length" section, the combine paragraph and the managed-playlists paragraph that lists orders, add `spread` in the manual's voice: shuffled, with no artist twice in a row where the songs allow it; in a managed playlist the order stays the same from pass to pass and moves little as tracks come and go. The Web UI section's Sort sentence gains "shuffle with artists apart". CHANGELOG: one **Added** item under `[Unreleased]`.

- [ ] **Step 4: `npm test && npm run typecheck && npm run build`; pass.**

- [ ] **Step 5: Check in the running page** (a throwaway stub server over the in-memory fake service and a temp `XDG_CONFIG_HOME`, driven with the headless driver of `.claude/skills/run-crosstune/SKILL.md`; no live calls): (a) Playlist from artists with three artists and "Shuffle, artists apart": the preview has no artist twice in a row, and the playlist written has the previewed order; (b) Combine two scratch playlists with the new order: same check; (c) the editor's "Shuffle, artists apart" reorders the draft with no artist twice in a row. Record what was seen in the report.

- [ ] **Step 6: Commit** -- `git commit -m "feat(web): shuffle with artists apart, in the tools, managed playlists and the editor"`
