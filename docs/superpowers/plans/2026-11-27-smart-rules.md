# Richer Smart Rules Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A smart managed playlist can also choose songs by whether they are explicit, how recently they were released or added, whether they are in other playlists, and words in their title or album; and rules can be grouped as "any of these" and "not this".

**Architecture:** `SmartRule` (`src/jobs/model.ts`) gains leaf rules and two group rules; `meetsRule` (`src/jobs/recipes/smart.ts`) stays a pure predicate, given what it needs in a context (the clock, and for `in` / `not-in` the songs of the playlists named, read once per pass). `Track` gains `explicit`, read by each adapter. Flat rules get CLI flags and form fields as today; grouped rules are given as JSON (`--rules <file>`, an "Advanced rules" box in the form) and validated by the same model code.

**Tech Stack:** TypeScript (strict, `noUncheckedIndexedAccess`, NodeNext `.js` imports), Vitest, vanilla-TS web page.

**Spec:** `docs/superpowers/specs/2026-11-26-roadmap-design.md`, item A4 (the user asked for `explicit`).

## Global Constraints

- Zero runtime dependencies. Branch `smart-rules` (from `scheduled-backup`). No push, no merge.
- Commits are Conventional Commits (scopes `services`, `qobuz`, `tidal`, `spotify`, `jobs`, `cli`, `web`, `docs`) with NO trailers and NO attribution lines.
- Tests co-located `*.test.ts`, Vitest, stubs and fakes; no live service calls; each test written first and seen to fail. `npm test` and `npm run typecheck` pass before a task is done (`npm run build` too when `src/web` changed).
- A stored `jobs.json` reads and behaves exactly as before; its version does not change; every existing rule keeps its exact meaning ("all must hold; an unknown value never matches").
- A source stays deterministic: the same library and the same clock give the same desired tracks.
- Reading the playlists an `in` / `not-in` rule names counts as a dependency like a combined source's inputs: a managed playlist they name runs first, and a job cannot, through others, read its own playlist.
- Logic in tested pure modules; `src/cli.ts` and `src/web/**` stay thin glue. Every process a check starts is stopped.

## Decisions made for the user (stated, not asked)

- New rules: `explicit` (`only` or `none`), `released-within` (days), `added-within` (days since the song was added to the playlist it is read from), `in` and `not-in` (the song is, or is not, also in one of these playlists or the favourites; the same song by id, ISRC or artist-and-title, as Combine matches songs), `title` and `album` (any of the terms matches, in the exclusion filter's term syntax, `/pattern/` included).
- Groups: `any` (at least one of its rules holds) and `not` (its rule does not hold). Groups nest up to 3 deep; at most 20 rules in a group and 10 playlists in an `in` / `not-in`.
- A song whose service does not say whether it is explicit matches neither `explicit: only` nor `explicit: none`. `not` is plain negation, so "not explicit only" does include such songs; the docs say so.
- Qobuz's flag is read from the track's `parental_warning`; this was not confirmed against the live service.
- In the page, the new flat rules are fields of the form; grouped rules are typed as JSON in an "Advanced rules" box, checked by Preview. A job whose rules hold groups shows them there.
- Not in this plan: rules on play counts (waits for listening history); an "original decade" rule (waits for MusicBrainz, roadmap D1); a visual rule builder.

## Review Focus

1. **A stored job from before.** Expected: reads, runs and is described exactly as before. Pinned in Task 2.
2. **`not` around a rule with unknown values** (a song with no release date under "not released within 30 days"). Expected: it matches (plain negation), and the README says so. Pinned in Task 2.
3. **An `in` rule naming a playlist that cannot be read this pass.** Expected: the source is incomplete for this pass (nothing is removed on a guess), with a note, as a combined source that cannot read an input. Pinned in Task 2.
4. **A job reading its own playlist through `in` / `not-in`.** Expected: refused when the job is saved, as for a combined source. Pinned in Task 2.
5. **A rules file that is not valid** (not JSON, a rule of an unknown type, nesting too deep, a bad `/pattern/`). Expected: refused before anything is read, naming where in the rules the problem is. Pinned in Tasks 2 and 3.
6. **Explicit on each service.** Expected: Spotify and TIDAL say; Qobuz says where its field is present; a song with no flag is unknown, not "clean". Pinned in Task 1.

---

### Task 1: `Track.explicit`, read by each adapter

**Files:**
- Modify: `src/services/model.ts` (`Track`), `src/services/qobuz/models.ts`, `src/services/tidal/models.ts`, `src/services/spotify/models.ts`, each adapter's `fake-*.test-support.ts` and model tests; `src/services/contract.test-support.ts` only if the contract should say something about it (it should not require the flag)

**Interfaces:**
- Produces: `Track.explicit?: boolean` -- true or false when the service says, absent when it does not.

Rules: Spotify: the track object's `explicit` boolean. TIDAL: the track resource's `attributes.explicit` boolean. Qobuz: the track's `parental_warning` boolean (also taken from the embedded album's `parental_warning` when the track has none and the album has one). Any other type, or absence, leaves `explicit` out. Every parser that builds a `Track` from a track object sets it (album tracks, playlist items, favourites, search, top tracks).

- [ ] **Step 1: Write the failing tests** in each adapter's model tests: a track with the flag true, with it false, without it (absent), and with a non-boolean value (absent); for Qobuz also the album fallback. In each fake, give some tracks the flag so later tasks can use it.
- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Run; pass. Step 5: `npm test && npm run typecheck`. Step 6: Commit** -- `git commit -m "feat(services): whether a track is explicit, where the service says"`

---

### Task 2: The rules

**Files:**
- Modify: `src/jobs/model.ts` (`SmartRule`, its validator, `sourceReads`), `src/jobs/recipes/smart.ts` (`meetsRule`, `resolveSmart`), `src/jobs/format.ts` (how a smart source is described), `src/jobs/dependencies.ts` only if `sourceReads` is not the single place dependencies come from; the test beside each

**Interfaces:**
- Consumes: `Track.explicit` (Task 1); `compileTerm` (`src/features/track-filter.ts`); the same-song matching Combine uses (find it in `src/features/combine.ts` / `deduplicate.ts`: by id, normalised ISRC, or `trackSignature`); `readInputs` (`src/jobs/recipes/combined.ts`); `PlaylistInput`.
- Produces:
  ```ts
  export type SmartRule =
    | /* the six existing rules, unchanged */
    | { type: "explicit"; explicit: "only" | "none" }
    | { type: "released-within"; days: number }      // 1..36500
    | { type: "added-within"; days: number }         // 1..36500
    | { type: "in"; inputs: PlaylistInput[] }        // 1..10
    | { type: "not-in"; inputs: PlaylistInput[] }    // 1..10
    | { type: "title"; terms: string[] }             // 1..50, each a valid term
    | { type: "album"; terms: string[] }
    | { type: "any"; rules: SmartRule[] }            // 1..20
    | { type: "not"; rule: SmartRule };
  export const MAX_RULE_DEPTH = 3; export const MAX_GROUP_RULES = 20; export const MAX_RULE_INPUTS = 10;
  /** Validate a list of rules (a job's, or a rules file's). Errors name the place: `rules[2].rules[0]: ...`. */
  export function smartRules(raw: unknown): SmartRule[];
  /** Every playlist or favourites the rules read through `in` / `not-in`, at any depth. */
  export function ruleInputs(rules: readonly SmartRule[]): PlaylistInput[];
  // smart.ts
  export interface RuleContext { now: Date; inSongs(input: PlaylistInput): SongSet | undefined }   // undefined: could not be read
  export function meetsRule(track: Track, rule: SmartRule, ctx: RuleContext): boolean;
  ```
  (`SongSet` is whatever small structure answers "is this song in it" by id, ISRC or signature; define it in `smart.ts`.)

Rules: `explicit only` -> `track.explicit === true`; `explicit none` -> `track.explicit === false`. `released-within` -> `releaseDate` is a date within `days` before `now` (a date in the future counts; no date never matches). `added-within` -> the same for `addedAt`. `in` -> the song is in at least one of the inputs that could be read; `not-in` -> it is in none of them. `title` / `album` -> any term matches the title with its version label / the album title, as the exclusion filter matches them. `any` -> some rule holds. `not` -> the rule does not hold. The top-level list still requires every rule. Depth counts groups: a leaf at the top is depth 0; a group inside a group inside a group is depth 3 and allowed; one more is refused. When an input of an `in` / `not-in` rule cannot be read this pass, the source's result is not complete (so the pass removes nothing) and a note names it, exactly as a combined source does for an unreadable input in merge mode; the rule is evaluated over what could be read. `sourceReads` includes `ruleInputs`, so ordering and the self-reading refusal apply. `describeSource` words each new rule (`explicit only`, `not explicit`, `released in the last 30 days`, `added in the last 7 days`, `also in <names>`, `not in <names>`, `title has "live" or "demo"`, `album has ...`, `any of (… ; …)`, `not (…)`), keeping today's words for the old ones.

- [ ] **Step 1: Write the failing tests**

```ts
// model.test.ts
it("reads a job stored before these rules exactly as before", ...);                 // a fixture with the six old rule types -> equal after validateJob; no new keys
it.each([/* one valid example of each new rule, round-tripped */])("accepts %j", ...);
it.each([
  [[{ type: "explicit", explicit: "yes" }], /rules\[0\]: explicit must be one of: only, none/],
  [[{ type: "released-within", days: 0 }], /rules\[0\]: days must be a whole number from 1 to 36500/],
  [[{ type: "in", inputs: [] }], /rules\[0\]: inputs must name 1 to 10 playlists/],
  [[{ type: "title", terms: ["/(/"] }], /rules\[0\]: Invalid exclude pattern/],
  [[{ type: "any", rules: [] }], /rules\[0\]: a group needs 1 to 20 rules/],
  [[{ type: "not" }], /rules\[0\]: not needs a rule/],
  [[{ type: "any", rules: [{ type: "mood" }] }], /rules\[0\]\.rules\[0\]: unknown rule type: mood/],
  [[deep(4)], /nested more than 3 deep/],                                           // any > any > any > any > leaf
  ["text", /rules must be a list/],
])("refuses %j", ...);
it("accepts groups three deep", ...);
it("lists every playlist the rules read, at any depth, once", ...);                 // ruleInputs
it("counts a rule's playlists among what the source reads", ...);                   // sourceReads includes them
it("refuses a job that reads its own playlist through a rule", ...);                // the same refusal a combined source gets; find its test and mirror it

// smart.test.ts (or sources.test.ts, where meetsRule is tested)
it.each([
  [{ explicit: true }, "only", true], [{ explicit: false }, "only", false], [{}, "only", false],
  [{ explicit: false }, "none", true], [{ explicit: true }, "none", false], [{}, "none", false],
])("explicit %j %s -> %s", ...);
it("matches a release within the days, not an older one, not one without a date", ...);
it("matches a song added within the days", ...);
it("matches a song that is also in a named playlist, by id, by ISRC and by artist and title", ...);
it("matches not-in only when the song is in none of them", ...);
it("matches a title or album term as the exclusion filter does", ...);              // "live" matches "Song (Live at ...)", not "Alive"; a /pattern/ works
it("any holds when one of its rules does; not holds when its rule does not", ...);
it("lets not include a song whose value is unknown", ...);                          // not(released-within 30) on a track with no date -> true
it("still needs every top-level rule", ...);
// resolveSmart
it("reads the playlists a rule names once, however many rules name them", ...);
it("is incomplete, with a note, when a rule's playlist cannot be read", ...);       // complete false; the note names it; desired tracks from what could be read
it("gives the same tracks for the same library and clock", ...);
// format.test.ts
it("describes each new rule and group in words", ...);
```

- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Run; pass. Step 5: `npm test && npm run typecheck`. Step 6: Commit** -- `git commit -m "feat(jobs): smart rules for explicit, dates, other playlists and words, with any and not"`

---

### Task 3: Flags, the form, and the docs

**Files:**
- Modify: `src/cli/args.ts` (the `jobs create smart` flags, ~2490-2840) + test, `src/cli.ts` (reading `--rules <file>`; `printUsage`; the header comment), `src/web/index.html` (the smart block of the managed form), `src/web/views/managed.ts`, a tested helper in `src/ui/` for what the form must decide, `README.md`, `CHANGELOG.md`, the roadmap's Progress table

**Interfaces:**
- Consumes: Task 2's `smartRules`, `SmartRule`.
- Produces:
  - Flags for `jobs create smart`: `--explicit only|none`, `--released-within DAYS`, `--added-within DAYS`, `--in <playlist|favourites>` (repeatable; one rule holding them all), `--not-in <playlist|favourites>` (repeatable), `--title <term>` (repeatable), `--album <term>` (repeatable), and `--rules <file.json>` (the whole list of rules as JSON; cannot be combined with any rule flag: `--rules replaces the rule flags; give one or the other`).
  - `src/ui/smart-form.ts` (tested): `splitRules(rules: readonly SmartRule[]): { flat: FlatRules; advanced: SmartRule[] }` (what the form's fields can show, and the rest) and `joinRules(flat: FlatRules, advancedJson: string): SmartRule[]` (throws with the message to show when the JSON is not a list); the server validates the result.
  - Form fields: `managed-smart-explicit` (select: any / only explicit / no explicit), `managed-smart-released` and `managed-smart-added` (days), `managed-smart-title` and `managed-smart-album` (terms, one per line), `managed-smart-advanced` (a textarea, "Advanced rules (JSON)", with the hint: `A list of rules. Groups: {"type":"any","rules":[...]} and {"type":"not","rule":{...}}. Also {"type":"in","inputs":[...]} and "not-in" for other playlists.`).

- [ ] **Step 1: Write the failing tests** (args: each flag alone and together; `--in` twice gives one rule with two inputs; `--rules` with a rule flag is refused; a bad value for each; `src/ui/smart-form.ts`: a list of flat rules splits to fields and joins back equal; a list with a group or an `in` keeps those in `advanced`; two rules of one flat kind keep the second in `advanced`; bad JSON gives `Advanced rules must be a list of rules, as JSON.`).
- [ ] **Step 2: Run; fail. Step 3: Implement the parser, the helper, the form. Step 4: Wire `src/cli.ts`** (`--rules` reads the file and validates with `smartRules`; a missing or unreadable file, or invalid JSON, ends the command before sign-in with a message naming the file).
- [ ] **Step 5: README, CHANGELOG, roadmap row.** In the managed-playlists section, in the manual's voice: each new rule and flag with an example, the two groups with a `--rules` file example, what "explicit" means per service (and that a song a service says nothing about matches neither), that `not` is plain negation, the limits. One Added item in the CHANGELOG.
- [ ] **Step 6: `npm test && npm run typecheck && npm run build`; pass.**
- [ ] **Step 7: Check in the running page** (a throwaway stub server outside the repository over an in-memory fake service whose tracks include explicit ones, a temp `XDG_CONFIG_HOME`, the headless driver of `.claude/skills/run-crosstune/SKILL.md`; no live calls; stop every process you start): a smart playlist from the favourites with "no explicit" previews without the explicit songs; with an advanced rule `[{"type":"not","rule":{"type":"title","terms":["live"]}}]` the preview leaves out live titles; invalid JSON and an unknown rule type show their messages; saving and re-opening the job shows the same fields and the same advanced JSON. One screenshot.
- [ ] **Step 8: Commit** -- `git commit -m "feat(cli): smart rule flags, a rules file, and the form's fields"`
