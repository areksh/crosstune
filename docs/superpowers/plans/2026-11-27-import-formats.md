# More Import Formats Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Import reads five more kinds of file people already have: Apple Music / iTunes library XML, Apple's exported playlist text, Shazam's CSV, and the CSVs TuneMyMusic and Soundiiz write; each recognised from its content, whatever the file is called.

**Architecture:** One new pure module holds what is new: decoding a file's bytes to text (UTF-8, UTF-16, the old Mac encoding), recognising a format from the text, and a parser per format producing the `ParsedTrack` list the existing import already resolves. Tables with a header are read by column NAME through alias lists, never by position, as the Exportify reader is. A file that holds several lists (a library XML, a TuneMyMusic file) says which lists it holds and can be read whole or one list at a time. The command line and the page both use the same decode-detect-parse path; the page's format list is built from data.

**Tech Stack:** TypeScript (strict, `noUncheckedIndexedAccess`, NodeNext `.js` imports), Vitest, vanilla-TS web page.

**Spec:** `docs/superpowers/specs/2026-11-26-roadmap-design.md`, item A5.

## Global Constraints

- Zero runtime dependencies (no XML or CSV library). Branch `import-formats` (from `doctor`). No push, no merge.
- Commits are Conventional Commits (scopes `import`, `cli`, `server`, `web`, `docs`) with NO trailers and NO attribution lines.
- Tests co-located `*.test.ts`, Vitest; no live service or network calls; each test written first and seen to fail. `npm test` and `npm run typecheck` pass before a task is done (`npm run build` too when `src/web` changed).
- Every existing import behaves exactly as before: the five formats there are (`json`, `csv`, `text`, `m3u`, `spotify`), the Exportify detection, the page's "Detect from file" for a known extension. Existing tests pass unchanged.
- The new formats are import-only and hold tracks only (importing one into favourite albums or artists is refused with the message the Spotify export already gets, naming the format).
- A file is untrusted input: no parser may execute, fetch or expand anything from it (an XML `DOCTYPE` and entity declarations are ignored, never expanded; only the five predefined entities and numeric character references are decoded); parsing is linear in the file's size with bounded nesting; a malformed file is an error that names what is wrong, never a hang or a crash; values go on to the existing resolve step as plain strings.
- Unreadable rows are skipped, not fatal, as today; a file in which NO row could be read is an error.
- Logic in tested pure modules; `src/cli.ts` and `src/web/**` stay thin glue. The page bundle must not pull Node-only modules in: what the page imports is import-free of `node:`.

## Decisions made for the user (stated, not asked)

- Format names (for `--format` and the page): `apple-xml` ("Apple Music / iTunes library (XML)"), `apple-text` ("Apple Music playlist (text)"), `shazam` ("Shazam library (CSV)"), `tunemymusic` ("TuneMyMusic (CSV)"), `soundiiz` ("Soundiiz (CSV)").
- Recognition is by content first (so a `.csv` or `.txt` or `.xml` file is read as what it is), then by the file's extension as today. On the command line the format is recognised when `--format` is not given; `--format` always wins.
- A file holding several lists: without a choice everything in it is read, in the file's order, each song once; `--list <name>` on the command line, and a "Which list" select on the page, read one. For a library XML "everything" means every song in the library; a file exported from one playlist holds one list and is read in that playlist's order.
- Left out of a library XML: podcasts, films, TV programmes, voice memos and books (they are not songs).
- Shazam's file lists every time a song was recognised: a song recognised twice is read once, at its first place in the file.
- These formats carry no service ids; songs are matched by ISRC where the file has one (TuneMyMusic, Soundiiz), else by artist and title, by the existing resolve step.
- The shapes were taken from the tools' own descriptions and sample files (Soundiiz's published sample was read; the others from their documented column names); none was checked against a fresh export from each tool. The README says the readers go by column names, so a tool adding or reordering columns does not break them.

## Review Focus

1. **A file read as the wrong format.** A TuneMyMusic file is, by its header, also what today's Exportify test accepts; a plain `csv` export of crosstune's own; an Apple text export opened and re-saved as UTF-8 by a spreadsheet; an XML that is not a library. Expected: each is recognised as what it is, crosstune's own formats and Exportify's keep winning for their own files, and an unrecognised file falls back to today's behaviour. Pinned in Task 1.
2. **Encodings.** UTF-16 with and without a byte-order mark, both byte orders; UTF-8 with a mark; the old Mac encoding of "Plain Text" exports; a file cut in the middle of a character. Expected: decoded right or refused clearly; never silently garbled names sent to matching. Pinned in Task 1.
3. **A hostile or broken XML.** Entity declarations (the "billion laughs"), a `DOCTYPE` with an external reference, 10,000 levels of nesting, an unclosed tag, a 60 MB library. Expected: nothing expanded or fetched, bounded depth, linear time, a clear error. Pinned in Task 1.
4. **Names with the separator in them.** A title with a tab or a comma, quotes, a newline inside a quoted CSV field, an artist credit "Earth, Wind & Fire". Expected: the field is read whole; a comma-joined credit is kept as one credit, not split into artists that do not exist. Pinned in Task 1.
5. **A large file from the page.** A whole library's XML is tens of megabytes; the server's request limit is far smaller. Expected: the page reduces it to its songs before sending, or says clearly that it is too large; never a silent failure. Pinned in Task 2.

---

### Task 1: Decoding, recognising and parsing

**Files:**
- Create: `src/features/import-formats.ts`, `src/features/import-formats.test.ts`
- Modify: `src/features/import-export.ts` (`IMPORT_FORMATS`, `parseCollection`, `effectiveImportFormat`) (+ its test for the additions only)

**Interfaces:**
- Consumes: `ParsedTrack`, the existing CSV reader (`parseCsv`, `stripBom`: export them from `import-export.ts` or move them to the new module and re-import, whichever keeps `import-export.ts`'s public behaviour unchanged).
- Produces, in `src/features/import-formats.ts` (pure, no `node:` import, no import of anything that reaches one: check `import-export.ts`'s own imports before importing from it, and if it reaches a Node module, keep the page-facing functions free of that import):
  ```ts
  export const FOREIGN_FORMATS = ["apple-xml", "apple-text", "shazam", "tunemymusic", "soundiiz"] as const;
  export type ForeignFormat = (typeof FOREIGN_FORMATS)[number];
  export const IMPORT_FORMAT_LABELS: Record<ImportFormat, string>;        // every import format, the page's and the CLI's words
  export const MAX_XML_DEPTH = 64;
  /** Bytes to text: UTF-8 (with or without a mark), UTF-16 either order (by its mark, or by its zero bytes), else the old Mac encoding when the bytes are not valid UTF-8. */
  export function decodeImportBytes(bytes: Uint8Array): string;
  /** The format this text is, from its content; undefined when it is none the content can tell (the caller then goes by extension). */
  export function recogniseImport(content: string): ImportFormat | undefined;
  export interface ImportList { name: string; count: number }
  /** The lists a file holds, in its order; one entry for a file that is one list. */
  export function listsIn(content: string, format: ForeignFormat): ImportList[];
  export function parseForeign(content: string, format: ForeignFormat, options?: { list?: string }): ParsedTrack[];
  ```
- `IMPORT_FORMATS` (in `import-export.ts`) gains the five names; `parseCollection(content, format, kind, options?: { list?: string })` handles them (tracks only); `effectiveImportFormat(content, format)` keeps its rule and adds: a `csv` whose header is TuneMyMusic's, Soundiiz's or Shazam's is read as that; `text` whose header is Apple's is read as `apple-text`.

The shapes:
- **apple-xml**: an XML property list whose top dictionary has `Tracks` (a dictionary of track dictionaries keyed by track id) and `Playlists` (an array of dictionaries with `Name` and `Playlist Items`, an array of `{ Track ID }`). A song: `Name` (title), `Artist`, `Album`; skipped when `Podcast`, `Movie`, `TV Show`, `Music Video`, `Audiobook` / `Has Video` is true or `Genre` is `Voice Memo`. Lists: every playlist that is not the master library (`Master` true), not a folder (`Folder` true) and not a built-in one (`Distinguished Kind` present); a file with exactly one such playlist is that list; `list` absent on a file with several reads every song of `Tracks` in the file's order.
- **apple-text**: tab-separated, first line the header with at least `Name` and `Artist` (and usually `Album`) among many columns; lines end with CR, LF or CRLF (classic exports use a lone CR).
- **shazam**: a first line `Shazam Library`, then a header with `Title` and `Artist` (and `TrackKey`); a song recognised twice (same `TrackKey`, or the same title and artist when there is no key) is read once.
- **tunemymusic**: a header with `Track name` and `Artist name`, and `Playlist name` and/or `Type`, optionally `Album` and `ISRC`; lists are the distinct `Playlist name` values.
- **soundiiz**: a header `title,artist,album,isrc,platform,trackId,duration,addedDate,addedBy,url` (recognised by `title`, `artist` and at least one of `platform`, `trackId`, `addedDate`); `artist` holds the credit joined with ", " and is kept as one credit.
- Columns are found by name, ignoring case and surrounding spaces; the separator of a CSV is a comma, or a semicolon when the header has no comma and has semicolons.

- [ ] **Step 1: Write the failing tests**

```ts
describe("decodeImportBytes", () => {
  it("reads UTF-8 with and without a mark, UTF-16 of either order with a mark, and UTF-16 without one by its zero bytes", ...);
  it("reads the old Mac encoding when the bytes are not valid UTF-8", ...);           // "Beyoncé" as MacRoman bytes
  it("does not garble a valid UTF-8 file that has accents", ...);
});
describe("recogniseImport", () => {
  it("knows each new format from its content", ...);
  it("still knows an Exportify file as spotify, and a TuneMyMusic file as tunemymusic", ...);
  it("says nothing for crosstune's own csv, json, text and m3u, and for an XML that is not a library", ...);
});
describe("apple-xml", () => {
  it("reads a one-playlist export in the playlist's order", ...);
  it("reads every song of a library with several playlists, and one list by name", ...);
  it("lists the playlists, leaving out the master library, folders and built-in ones", ...);
  it("leaves out podcasts, films, TV programmes, voice memos and books", ...);
  it("decodes the five entities and numeric references, and ignores a DOCTYPE and entity declarations without expanding them", ...);   // a billion-laughs file parses fast or is refused; "&lol9;" is never expanded
  it("refuses nesting deeper than 64, an unclosed tag and a file that is not a property list, saying what is wrong", ...);
  it("reads a 50,000-track library in under a second", ...);
});
describe("apple-text", () => {
  it("reads Name, Artist and Album by their column names, with CR, LF or CRLF line ends", ...);
  it("keeps a title holding a comma or quotes", ...);
});
describe("shazam", () => { it("skips the first line, reads Title and Artist, and reads a song recognised twice once", ...); });
describe("tunemymusic", () => {
  it("reads Track name, Artist name, Album and ISRC", ...);
  it("lists its playlists and reads one by name", ...);
});
describe("soundiiz", () => {
  it("reads title, artist, album and isrc, keeping a comma-joined credit whole", ...);      // "Sam Smith, Kim Petras"; "Earth, Wind & Fire"
  it("reads a quoted field holding a comma, a doubled quote and a line break", ...);
});
it("a file in which no row could be read is an error naming the format", ...);
it("an unknown list name is an error listing the names the file has", ...);
it("parseCollection refuses a new format for albums or artists", ...);
it("IMPORT_FORMAT_LABELS has a label for every import format", ...);
```

- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Run; pass. Step 5: `npm test && npm run typecheck`. Step 6: Commit** -- `git commit -m "feat(import): Apple Music, Shazam, TuneMyMusic and Soundiiz files"`

---

### Task 2: The command line, the route, the page and the docs

**Files:**
- Create: `src/ui/import-view.ts`, `src/ui/import-view.test.ts`
- Modify: `src/cli/args.ts` (`parseImportArgs`: the new format names, `--list <name>`) (+ test), `src/cli.ts` (read the file as bytes, decode, recognise; `printUsage`; header comment), `src/server/router.ts` / the import routes (`list` in the resolve request; the new format names) (+ test), `src/web/views/import-export.ts`, `src/web/index.html` (the format select built from data; a "Which list" select), `README.md`, `CHANGELOG.md`, the roadmap's Progress table, CLAUDE.md if a line needs it

**Interfaces:**
- Consumes: Task 1's functions and `IMPORT_FORMAT_LABELS`.
- Produces: `crosstune import <file> [--format <name>] [--list <name>] ...` (the file read as bytes and decoded; with no `--format`, `recogniseImport` then the extension; the plan printed says which format it was read as and, for a file with several lists, which lists it holds); the resolve route accepts the new names and an optional `list`; in `src/ui/import-view.ts` (tested, DOM-free): `formatOptions(): { value: string; label: string }[]` (from `IMPORT_FORMATS` and the labels, "Detect from file" first), `chosenFormat(selected, content, fileName): ImportFormat | undefined` (the select's value, else by content, else by extension), `listOptions(lists): { value: string; label: string }[]` (`All of them (<n> songs)` first, then `<name> (<count>)`; empty for a file of one list), `tooLarge(bytes, limit): string | undefined`.

Rules:
- The page reads the chosen file as bytes and decodes it with `decodeImportBytes` (today it reads text as UTF-8, which garbles a UTF-16 file); the textarea still accepts pasted text.
- The format select's options come from `formatOptions()`; `index.html` keeps only the empty `<select>`. The hint under it names what is recognised.
- When the file holds several lists, a "Which list" select appears (from `listOptions`); its choice is sent as `list`.
- A file larger than the server accepts: an `apple-xml` file is reduced in the page to its songs (the page parses it with Task 1's parser and sends the collection in crosstune's own JSON form, with the list choice already applied); any other file that is too large shows `tooLarge`'s message and is not sent.
- README: Import's formats table gains the five rows (what each file is, how to get it from the tool in one line, what it carries: ISRC or not, lists or not); recognition by content; `--list`; the encodings; what is left out of a library XML; that the readers go by column names and were built from the tools' published shapes. CHANGELOG under `[Unreleased]` / Added. Roadmap row `A5 more import formats`.

- [ ] **Step 1: Write the failing tests** (the parser: each new name, `--list`, an unknown format's message listing every name; the route: a resolve with `format: "soundiiz"` and with `list`; `src/ui/import-view.ts`: each function; `index.html` has the empty select).
- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Run; pass.**
- [ ] **Step 5: README, CHANGELOG, roadmap.**
- [ ] **Step 6: `npm test && npm run typecheck && npm run build`; pass.**
- [ ] **Step 7: Check in the running page** (a throwaway stub server outside the repository over an in-memory fake service, a temp `XDG_CONFIG_HOME`, the headless driver of `.claude/skills/run-crosstune/SKILL.md`; sample files written for the check, one per new format, the Apple text one in UTF-16 with a mark; no live calls; stop every process you start): each file chosen with the select on "Detect from file" is recognised and its songs resolve against the fake; the library XML shows "Which list" and reads one list; a file renamed to a wrong extension is still recognised; the same files through `npm run dev -- import <file>` (it needs a sign-in for the resolve: run only the parse-and-plan part if a dry path exists without one, and say what could not be run). One screenshot.
- [ ] **Step 8: Commit** -- `git commit -m "feat(import): recognise a file by its content, on the command line and the page"`
