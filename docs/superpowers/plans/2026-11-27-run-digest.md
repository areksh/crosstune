# Run Digest Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A summary of what the scheduled passes did over a period: per managed and linked playlist, how often it ran, what it added, removed and replaced, what failed and what is waiting; printed by `jobs digest`, shown as "This week" on the Jobs page, and sent once a week when its notification is switched on.

**Architecture:** A pure `digestOf(records, options)` over the run log (`jobs-runs.jsonl`, which already holds every managed and linked playlist's passes for 90 days), and `formatDigest` for text. The weekly message is one more thing `notifyAfterPass` can send: a pure `digestDue(now, lastSentAt)` decides when, the stamp lives in `notify-state.json`, and the message goes through the existing channels. The page asks one route.

**Tech Stack:** TypeScript (strict, `noUncheckedIndexedAccess`, NodeNext `.js` imports), Vitest, vanilla-TS web page.

**Spec:** `docs/superpowers/specs/2026-11-26-roadmap-design.md`, item B4; ADR-0019 (`docs/adr/0019-*.md`) for notifications.

## Global Constraints

- Zero runtime dependencies. Branch `run-digest` (from `saved-defaults`). No push, no merge.
- Commits are Conventional Commits (scopes `jobs`, `notify`, `cli`, `server`, `web`, `docs`) with NO trailers and NO attribution lines.
- Tests co-located `*.test.ts`, Vitest, stubs and fakes; no live service or network calls; each test written first and seen to fail. `npm test` and `npm run typecheck` pass before a task is done (`npm run build` too when `src/web` changed).
- The digest only reads. It never changes the run log, a job, or a link.
- A `notify-state.json` and a `settings.json` written before this change read without a problem; the new notification event is OFF until switched on.
- A pass never fails, and no other notification is lost or delayed, because the digest could not be built or sent (ADR-0019: `notifyAfterPass` never throws).
- A message carries playlist names and counts, never an address, a token or an error text from a service (ADR-0019's rule for what leaves the machine).
- Logic in tested pure modules; `src/cli.ts` and `src/web/**` stay thin glue. Every process a check starts is stopped.

## Decisions made for the user (stated, not asked)

- The period is a number of days back from now: 7 by default, 1 to 90 (the run log keeps 90 days and 500 lines; when the log does not reach back the whole period the digest says from when it does).
- A playlist's line counts passes by outcome, and sums songs added, removed, replaced (tidy-ups), removed by tidy-ups, and left out at the user's wish (dismissed); "waiting" is the suggestions count of its latest pass. A playlist deleted or renamed since is shown under the name of its latest record.
- Order: playlists whose latest pass failed first, then those in conflict, then by the number of songs changed, then by name. Playlists with passes but no changes and no failures are counted in one closing line, not listed.
- The weekly message goes out on the first pass at or after Monday 08:00 local time, covers the 7 days before, and is not sent when there was no pass at all in them. Switching the event on never sends at once: the first one arrives the following Monday.
- The page's "This week" shows the numbers only; the Jobs page already shows what needs attention. The command line and the weekly message also list what needs attention (the notices a pass would raise as standing problems).
- New event name `digest` ("A weekly summary"), off by default.

## Review Focus

1. **A truncated or dirty log.** 500 lines can be less than 7 days for someone with many playlists every 15 minutes; lines of an older shape or half-written. Expected: the digest says since when it counts, skips what it cannot read, never throws. Pinned in Task 1.
2. **One id, several names; a link and a job.** A renamed playlist, a deleted one, a linked playlist (its record's `jobId` is the link's id, status may be `conflict`). Expected: one line per id under its latest name, conflicts counted as such, not as failures. Pinned in Task 1.
3. **Monday, time zones and missed weeks.** The machine off on Monday; a pass every 15 minutes on Monday; daylight-saving changes; the clock set back. Expected: one message a week, on the first pass after Monday 08:00 local, never two for one week, none for a week already missed more than once (one catch-up at most). Pinned in Task 2.
4. **A failed send.** The channel is down on Monday. Expected: tried again on later passes with the existing back-off, sent once when it works, the stamp set only then. Pinned in Task 2.
5. **Nothing to say.** No pass in the week, or the event off, or no channel. Expected: nothing sent, nothing stored that would send a stale digest later. Pinned in Task 2.

---

### Task 1: The digest, the command and the route

**Files:**
- Create: `src/jobs/digest.ts`, `src/jobs/digest.test.ts`
- Modify: `src/cli/args.ts` (`jobs digest [--days N]`) (+ test), `src/cli.ts` (the subcommand; `printUsage`; header comment), `src/server/router.ts` (`GET /api/jobs/digest?days=N`) (+ test)

**Interfaces:**
- Consumes: `RunRecord`, `RunLog`, `RUN_LOG_LIMITS` (`src/jobs/stores.ts`), `RunResultSummary` (`src/jobs/model.ts`).
- Produces:
  ```ts
  export const DIGEST_DAYS = 7; export const MAX_DIGEST_DAYS = 90;
  export interface DigestRow {
    id: string; name: string; kind: "managed" | "linked";
    passes: number; ok: number; failed: number; paused: number; conflicts: number;
    added: number; removed: number; replaced: number; tidyRemoved: number; dismissed: number;
    waiting: number;                         // suggestions left by the latest pass
    last: { at: string; status: RunResultSummary["status"] };
  }
  export interface Digest {
    from: string; to: string; days: number;
    /** When the log does not reach back to `from`: the oldest record's time. */
    since?: string;
    rows: DigestRow[];                       // only playlists with a change, a failure, a conflict, a pause or something waiting; ordered as decided
    quiet: number;                           // playlists that ran with nothing to report
    totals: { playlists: number; passes: number; added: number; removed: number; replaced: number; failed: number; conflicts: number };
  }
  export function digestOf(records: readonly RunRecord[], options: { now: Date; days?: number; linked?: ReadonlySet<string>; truncated?: boolean }): Digest;
  export function formatDigest(digest: Digest, attention?: readonly string[]): string;
  ```
  `partial` passes count as `ok` (they wrote what they could). `linked` names the ids that are linked playlists (the caller gets them from the links store); an id not in it is `managed`. `since` is set when `truncated` is true and the oldest record is later than `from`.
- `formatDigest`: a heading (`The last 7 days` / `The last 30 days`, with `(the log goes back to <date>)` when `since`), one line per row (`<name>: 28 passes, +12 -3 songs, 2 replaced; 1 failed; 4 suggestions waiting`, leaving out zero parts; a linked playlist with conflicts says `in conflict`), `<n> more ran with nothing to report.`, a totals line, then `Needs attention:` with the `attention` lines when there are any. No passes at all: `No scheduled pass ran in the last 7 days.`
- CLI: `crosstune jobs digest [--days N]` prints `formatDigest` (with the standing notices as `attention`: build them the way a pass does, from the stores, with no pass reports; if `noticesOf` needs more than the stores give, say so in your report and list only what it can); `--json` holds the `Digest`. It needs no sign-in.
- Route: `GET /api/jobs/digest?days=N` -> 200 the `Digest`; a `days` that is not a whole number from 1 to 90 is a 400.

- [ ] **Step 1: Write the failing tests**

```ts
it("sums a playlist's passes by outcome and its songs added, removed and replaced", ...);
it("counts a partial pass as ok and a conflict as a conflict, not a failure", ...);
it("takes the waiting suggestions from the latest pass only", ...);
it("shows one row per id under its latest name", ...);
it("leaves records outside the period out, by their time", ...);
it("orders failed first, then in conflict, then by songs changed, then by name", ...);
it("counts playlists with nothing to report as quiet and does not list them", ...);
it("says since when it counts when the log was truncated", ...);
it("skips records it cannot read", ...);                       // missing result, a bad date
it("marks linked playlists by the ids given", ...);
it("clamps days to 1..90", ...);
it("formats rows, the quiet line, the totals and what needs attention; and the empty case", ...);
it("parses jobs digest and --days, and refuses a bad number", ...);
it("GET /api/jobs/digest answers the digest and refuses bad days", ...);
```

- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Wire `src/cli.ts`. Step 5: `npm test && npm run typecheck`; pass. Step 6: Commit** -- `git commit -m "feat(jobs): a digest of what the scheduled passes did"`

---

### Task 2: The weekly message

**Files:**
- Modify: `src/notify/model.ts` (event `digest`, off by default) (+ test), `src/notify/outbox.ts` or a new `src/notify/digest.ts` (+ test) for `digestDue` and the state field, `src/notify/message.ts` (+ test), `src/notify/pass.ts` (+ test), `src/cli/notify-store.ts` if the state's shape is read there (+ test), the wiring in `src/cli.ts` (`realSendDeps` / `runScheduledPass`: give the pass the run log), the event's label wherever events are listed (CLI `notify` command, the Settings notifications section in `src/web`)

**Interfaces:**
- Consumes: `digestOf`, `Digest` (Task 1).
- Produces:
  ```ts
  export const DIGEST_WEEKDAY = 1; export const DIGEST_HOUR = 8;      // Monday 08:00, local time
  /** The latest Monday 08:00 local at or before `now`. */
  export function digestSlot(now: Date): Date;
  /** "send" when the slot is later than what was last sent or noted; "note" when nothing is recorded yet (record now, send nothing); else "wait". */
  export function digestDue(now: Date, state: { digestAt?: string }): "send" | "note" | "wait";
  export function digestMessage(digest: Digest, attention: readonly string[]): { title: string; body: string } | undefined;   // undefined when no pass ran
  ```
  `notify-state.json` gains `digestAt?: string` (the slot covered by the last digest sent, or the time the event was first seen on).

Rules:
- In `notifyAfterPass`, after the pass's own notices are handled and independent of them: when the `digest` event is on and at least one channel is deliverable, ask `digestDue`. `note`: store `digestAt = now`. `send`: build `digestOf` over the 7 days before now (what `jobs digest` would print), with the standing notices as attention; when `digestMessage` is undefined (no pass) store `digestAt = slot` and send nothing; otherwise send one message through the existing `send`, and store `digestAt = slot` only when at least one channel accepted it. A failed send is retried on later passes no more often than the existing retry interval (reuse it).
- The event switched off: nothing is sent and `digestAt` is cleared, so switching it on again starts from the next Monday.
- The message: title `crosstune: the last 7 days`; body the rows as `formatDigest` gives them, at most 15, then `and <n> more`, the quiet line, the totals, and at most 5 attention lines; no error texts; it passes through the same shaping per channel (`requestFor`) as other messages, within their length limits.
- Any failure in building or sending the digest is caught, warned through `deps.warn`, and leaves the rest of `notifyAfterPass` as it was.
- The event's label is `A weekly summary (Mondays)`; `crosstune notify events digest on|off` (or the existing form the `notify` command uses for events) switches it; the Settings section shows it with the other events.

- [ ] **Step 1: Write the failing tests** (`digestSlot` for a Wednesday, a Monday 07:59, a Monday 08:00, a Sunday, across a daylight-saving change with `TZ` set in the test as the notify tests already do if they do; `digestDue`: nothing recorded -> note; recorded this week -> wait; recorded last week -> send; recorded three weeks ago -> send once, then wait; a clock set back -> wait; `digestMessage`: no pass -> undefined, caps at 15 rows and 5 attention lines, carries no error text; `notifyAfterPass` over several passes with a fake clock and a fake `send`: event off -> nothing and no stamp; first pass with the event on -> a stamp and nothing sent; Monday 08:05 -> one message; 08:20 -> none; a failed send -> retried after the retry interval and stamped when accepted; a week with no pass -> nothing sent, stamp advanced; the pass's own notices are sent as before in every case; an old state file reads).
- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Wire. Step 5: `npm test && npm run typecheck`; pass. Step 6: Commit** -- `git commit -m "feat(notify): a weekly digest, on Mondays"`

---

### Task 3: "This week" on the Jobs page, and the docs

**Files:**
- Create: `src/ui/digest-view.ts`, `src/ui/digest-view.test.ts`
- Modify: the Jobs view (`src/web/views/managed.ts` or where the Jobs page's top is drawn) and `src/web/index.html` (a "This week" panel), `src/web/api.ts` if it lists routes, `README.md`, `CHANGELOG.md`, the roadmap's Progress table, CLAUDE.md's `src/jobs/` and `src/notify/` lines

**Interfaces:**
- Produces, in `src/ui/digest-view.ts` (tested, DOM-free): `headline(digest): string` (`This week: 12 playlists ran 340 times; +48 -17 songs, 3 replaced.` / `No scheduled pass ran this week.`; with `since`: `Since <date>: ...`), `rowText(row): string` (as the command line's line without the name), `rowState(row): "failed" | "conflict" | "waiting" | "changed"`, `quietLine(n): string`.

The panel sits at the top of the Jobs page: the headline, then a list of rows (name as a link to the playlist's managed or linked entry on the page, the text, a state shown as a word, not only a colour), the quiet line; collapsed to the headline by a `<details>` when there are more than 5 rows; loaded with the page and after a "Run now"; a failed load shows nothing but the page's usual error line. Everything as text.

- [ ] **Step 1: Write the failing `src/ui` tests. Step 2: Run; fail. Step 3: Implement the module, the panel and its load. Step 4: Run; pass.**
- [ ] **Step 5: README (Managed playlists: the digest command, the panel, the weekly message and when it is sent and not sent), CHANGELOG, roadmap row, CLAUDE.md**, each sentence checked against the code.
- [ ] **Step 6: `npm test && npm run typecheck && npm run build`; pass.**
- [ ] **Step 7: Check in the running page** (a throwaway stub server outside the repository over an in-memory fake service and a temp `XDG_CONFIG_HOME` holding a `jobs-runs.jsonl` written for the check: several playlists, a failure, a conflict, suggestions, quiet ones; the headless driver of `.claude/skills/run-crosstune/SKILL.md`; no live calls; stop every process you start): the headline and rows match `jobs digest` run against the same directory; the empty case; more than 5 rows collapses. One screenshot.
- [ ] **Step 8: Commit** -- `git commit -m "feat(web): this week on the Jobs page"`
