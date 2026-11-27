# Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After each scheduled pass (`run-due`, and `serve`'s ticker), crosstune sends one message, to the channels the user set up, saying what changed and what needs them: a job failing repeatedly, a sign-in needed or about to end, a linked playlist in conflict.

**Architecture:** Three pure steps and one thin sender. `noticesOf` turns what a pass produced (the job and link summaries, the sign-in flags, the accounts) into a list of notices with stable keys; `toSend` decides which go out now, remembering in `notify-state.json` what was already said so a standing problem is announced once and then weekly; `messageOf` and the per-channel request builders shape one batched message. `send` posts it with an injected `fetch` and command runner, never throwing. Channels are kept in `settings.json` under a `notify` key that the settings routes never return: its own store and routes hand the page only a masked view.

**Tech Stack:** TypeScript (strict, `noUncheckedIndexedAccess`, NodeNext `.js` imports), Node >= 18 built-ins only (`fetch`, `AbortSignal.timeout`, `node:child_process` `execFile`), Vitest, vanilla-TS web page.

**Spec:** `docs/superpowers/specs/2026-11-26-roadmap-design.md`, items F2 (attention) and B2 (notifications); the 2026-11-02 jobs design, section 7, is the starting point, changed as the roadmap says (configuration in `settings.json`; conflicts, a sign-in ending soon and suggestions added; a state file so nothing is repeated every pass).

## Global Constraints

- Zero runtime dependencies. No new packages.
- Branch `notifications` (from `spread-shuffle`). No push, no merge.
- Commits are Conventional Commits (scopes `notify`, `settings`, `jobs`, `cli`, `server`, `web`, `docs`) with NO trailers and NO attribution lines.
- Tests co-located `*.test.ts`, Vitest, injected `fetch` and command runner; no network and no real desktop notification in the suite. Write each test first and see it fail.
- `npm test` and `npm run typecheck` pass before a task is done (`npm run build` too when `src/web` changed).
- **A secret never leaves the machine's config directory except to its own channel.** Secrets are: an ntfy or Gotify token, every webhook header value, and the whole address of every channel (an ntfy topic, a Discord or other webhook address is itself a secret). None may appear in an API response, a log line, `--json` output, an error message, History or the run log. The page and the CLI show a channel as its type, its id and the host name of its address.
- **Notifying never fails, delays beyond its timeout, or changes the outcome of a pass.** A send has 10 seconds per channel; a failure is logged as a warning without the address.
- With no channel configured nothing is sent, no state file is written, and a pass's output is exactly what it is today.
- Only scheduled passes notify (`run-due`, `serve`'s ticker). `jobs run`, `sync`, previews and dry runs never do.
- `settings.json` rules are unchanged (0600, atomic write under its lock, an unreadable file never overwritten); `GET /api/settings` must not include the `notify` section.
- A stored `jobs.json` reads as before; its version does not change.
- Wording is plain and says "crosstune" in lower case.

## Decisions made for the user (stated, not asked)

- Channels: ntfy, Gotify, Discord webhook, a generic JSON webhook, and desktop (`notify-send` on Linux, `osascript` on macOS; skipped elsewhere).
- Four event groups, each a switch, all on by default: **changes** (a managed or linked playlist gained, lost or replaced tracks, or has new suggestions), **failures** (a job or link failed 3 times in a row, and when it works again), **sign-in** (a service needs a sign-in, Qobuz changed its web player, a sign-in ends within 14 days), **conflicts** (a linked playlist's copies disagree).
- A standing problem is announced when it first appears and again every 7 days while it lasts; it is not repeated in between.
- Each managed playlist can say `notify: "failures"` (not its changes) or `"off"`; absent means everything. Linked playlists have no such setting.
- A channel is added or removed, not edited (its address is never shown again, so there is nothing to edit).
- If every channel fails, standing notices are tried again next pass; that pass's "changes" lines are not queued.
- Not in this plan: moving the page's own notices onto `noticesOf`; the weekly digest (B4); `doctor` (B5); notification of anything a manual command did.

## Review Focus

1. **A channel that hangs, refuses the connection or answers 500.** Expected: the pass ends normally within the timeout, the other channels still get the message, one warning names the channel by type and id only. Pinned in Tasks 3 and 4.
2. **Secrets.** Expected: no response, log line or error contains a token, a header value or an address. Pinned in Tasks 1, 3 and 5.
3. **A problem that lasts for days** (a conflict nobody settles; a job that fails every pass). Expected: one message, then one a week; "working again" once when it recovers. Pinned in Task 2.
4. **A failing job that is not due this pass.** Expected: it is not forgotten, so it is not announced again when it next fails. Pinned in Task 2.
5. **Names and text that are not ASCII, and long messages** ("Björk", an emoji, 200 changed playlists). Expected: every channel's request is well-formed, and Discord's stays within its 2000-character limit. Pinned in Task 3.
6. **A hand-edited `notify` section with one bad channel.** Expected: the others still work, and the bad one is reported. Pinned in Task 1.

---

## File structure

| File | Responsibility |
| ---- | -------------- |
| `src/notify/model.ts` (new) | `Channel`, `NotifyConfig`: lenient read, strict changes, the masked public view |
| `src/cli/settings-store.ts` | `section(name)`: raw access to one top-level key of `settings.json`, under the same lock and write |
| `src/cli/notify-store.ts` (new) | `fileNotify()` (the config, over the `notify` section) and `fileNotifyState()` (`notify-state.json`) |
| `src/notify/notices.ts` (new) | `noticesOf`: a pass's facts -> notices |
| `src/notify/outbox.ts` (new) | `toSend`: which notices go out now, and the state to remember |
| `src/notify/message.ts` (new) | `messageOf`, `requestFor`, `desktopCommand` |
| `src/notify/send.ts` (new) | `send`: post one message to every channel with injected `fetch` and runner |
| `src/notify/pass.ts` (new) | `notifyAfterPass`: the four steps in order, never throwing |
| `src/jobs/model.ts`, `src/cli/args.ts` | `Job.notify`; `jobs create --notify`; `parseNotifyArgs` |
| `src/cli.ts` | one function for a scheduled pass; the `notify` command; the real `fetch` and runner |
| `src/server/notify-routes.ts` (new), `router.ts`, `http.ts` | `/api/notify` routes |
| `src/ui/notify-view.ts` (new), `src/web/views/notifications.ts` (new), `index.html`, `views/managed.ts` | Settings section; the managed form's choice |
| `docs/adr/0019-notifications.md` (new), `README.md`, `CHANGELOG.md`, `CLAUDE.md` | Documentation |

Layering: `src/notify/` sits above `src/jobs/`, `src/sync/` and `src/accounts/` (it imports their types) and below `src/cli/` and `src/server/`. It imports nothing from `node:` except in `send.ts`, which takes its I/O as arguments.

---

### Task 1: Channels and their configuration

**Files:**
- Create: `src/notify/model.ts`, `src/notify/model.test.ts`, `src/cli/notify-store.ts`, `src/cli/notify-store.test.ts`
- Modify: `src/settings/model.ts` (`SettingsStore` gains `section`), `src/cli/settings-store.ts` (+ test), `src/server/settings-store.test-support.ts` (`MemorySettings` gains `section`)

**Interfaces:**
- Produces, in `src/notify/model.ts`:
  - `type Channel = { id: string; type: "ntfy"; url: string; token?: string } | { id: string; type: "gotify"; url: string; token: string } | { id: string; type: "discord"; url: string } | { id: string; type: "webhook"; url: string; headers?: Record<string, string> } | { id: string; type: "desktop" }`
  - `const CHANNEL_TYPES = ["ntfy", "gotify", "discord", "webhook", "desktop"] as const`, `const EVENT_NAMES = ["changes", "failures", "signIn", "conflicts"] as const`, `type EventName`
  - `interface NotifyConfig { channels: Channel[]; events: Record<EventName, boolean> }`, `const DEFAULT_NOTIFY` (no channels, every event true), `const MAX_CHANNELS = 10`
  - `class NotifyError extends Error` (a value that is not acceptable)
  - `readNotify(raw: unknown): { config: NotifyConfig; problems: string[] }` -- lenient; `undefined` reads as the default with no problems
  - `addChannel(config: NotifyConfig, input: unknown, newId: () => string): NotifyConfig` -- strict
  - `removeChannel(config: NotifyConfig, id: string): NotifyConfig` -- throws `NotifyError("no channel <id>")`
  - `setEvents(config: NotifyConfig, change: unknown): NotifyConfig` -- any subset of the four, each `true` or `false`
  - `interface PublicChannel { id: string; type: Channel["type"]; host?: string; hasToken?: boolean; headerNames?: string[] }`, `interface PublicNotify { channels: PublicChannel[]; events: Record<EventName, boolean> }`, `publicNotify(config: NotifyConfig): PublicNotify`
  - `channelName(channel: PublicChannel): string` -- `ntfy at ntfy.sh (a1b2c3d4)`, `Desktop notifications (a1b2c3d4)`: the only way a channel is named in logs, results and the page
- Produces, in `src/settings/model.ts`: `SettingsStore.section(name: string): { read(): unknown; update(change: (raw: unknown) => unknown): void }` (the key's raw value, `undefined` when absent; `update` returning `undefined` removes the key). `name` must not be one of the store's own keys (throws).
- Produces, in `src/cli/notify-store.ts`:
  - `interface NotifyStore { read(): { config: NotifyConfig; problems: string[] }; update(change: (config: NotifyConfig) => NotifyConfig): NotifyConfig }`, `fileNotify(dir?: string): NotifyStore`
  - `interface NotifyState { sent: Record<string, { at: string; name?: string }> }`, `interface NotifyStateStore { load(): NotifyState; save(state: NotifyState): void }`, `fileNotifyState(dir?: string): NotifyStateStore` (`notify-state.json`, 0600, temp file and rename; a missing or unreadable file loads as `{ sent: {} }`)

Validation (`addChannel`; `readNotify` applies the same per channel, dropping a bad one with a problem that names its type and position but never its address): `type` one of `CHANNEL_TYPES`; `url` (all but desktop) a string of at most 2000 characters that `new URL` accepts with protocol `http:` or `https:` (`discord`: `https:` only); ntfy's address must have a path of exactly one segment (the topic); `token` a non-empty string of at most 500 characters (required for gotify, optional for ntfy, refused elsewhere); `headers` (webhook only) at most 10, names matching `/^[A-Za-z0-9-]{1,64}$/`, values strings of 1 to 500 characters without CR or LF; unknown keys refused; at most `MAX_CHANNELS` channels and at most one `desktop`. Ids are 8 hex characters from `newId`.

- [ ] **Step 1: Write the failing model tests**

```ts
const id = () => "a1b2c3d4";
describe("addChannel", () => {
  it("adds each kind", () => {
    let config = DEFAULT_NOTIFY;
    config = addChannel(config, { type: "ntfy", url: "https://ntfy.sh/my-topic", token: "tk_1" }, () => "00000001");
    config = addChannel(config, { type: "gotify", url: "http://nas.local:8080", token: "AbC" }, () => "00000002");
    config = addChannel(config, { type: "discord", url: "https://discord.com/api/webhooks/1/xyz" }, () => "00000003");
    config = addChannel(config, { type: "webhook", url: "https://example.org/hook", headers: { "X-Key": "s3cret" } }, () => "00000004");
    config = addChannel(config, { type: "desktop" }, () => "00000005");
    expect(config.channels.map((channel) => channel.id)).toEqual(["00000001", "00000002", "00000003", "00000004", "00000005"]);
  });
  it.each([
    [{ type: "smoke" }, /type must be one of: ntfy, gotify, discord, webhook, desktop/],
    [{ type: "ntfy", url: "ftp://ntfy.sh/t" }, /address must start with http:\/\/ or https:\/\//],
    [{ type: "ntfy", url: "https://ntfy.sh" }, /an ntfy address ends with its topic/],
    [{ type: "ntfy", url: "https://ntfy.sh/a/b" }, /an ntfy address ends with its topic/],
    [{ type: "gotify", url: "https://g.example" }, /a Gotify channel needs a token/],
    [{ type: "discord", url: "http://discord.com/api/webhooks/1/x" }, /a Discord address must start with https:\/\//],
    [{ type: "discord", url: "https://discord.com/api/webhooks/1/x", token: "t" }, /unknown setting: token/],
    [{ type: "webhook", url: "https://e.org", headers: { "Bad Name": "v" } }, /header names/],
    [{ type: "webhook", url: "https://e.org", headers: { A: "line\nbreak" } }, /header values/],
    [{ type: "desktop", url: "https://e.org" }, /unknown setting: url/],
    ["text", /a channel must be an object/],
  ])("refuses %j", (input, message) => {
    expect(() => addChannel(DEFAULT_NOTIFY, input, id)).toThrow(NotifyError);
    expect(() => addChannel(DEFAULT_NOTIFY, input, id)).toThrow(message);
  });
  it("never repeats an address or a token in an error", () => {
    for (const input of [{ type: "ntfy", url: "ftp://ntfy.sh/secret-topic" }, { type: "webhook", url: "https://e.org/secret-path", headers: { A: "tok\nen" } }]) {
      try { addChannel(DEFAULT_NOTIFY, input, id); } catch (error) {
        expect((error as Error).message).not.toMatch(/secret|tok/);
      }
    }
  });
  it("allows one desktop channel and ten channels in all", ...);   // a second desktop: /already have desktop notifications/; an eleventh: /at most 10 channels/
});
it("removeChannel removes by id, and says when there is none", ...);
it("setEvents changes only the events named, and refuses others", ...);   // { changes: false } ; { foo: true } -> /unknown event: foo/ ; { changes: "no" } -> /changes must be true or false/
describe("readNotify", () => {
  it("is the default when there is nothing", () => expect(readNotify(undefined)).toEqual({ config: DEFAULT_NOTIFY, problems: [] }));
  it("keeps the good channels and reports the bad one without its address", () => {
    const { config, problems } = readNotify({
      channels: [
        { id: "00000001", type: "ntfy", url: "https://ntfy.sh/good" },
        { id: "00000002", type: "ntfy", url: "ftp://ntfy.sh/secret-topic" },
        { id: "nope", type: "desktop" },
      ],
      events: { changes: false, conflicts: "yes" },
    });
    expect(config.channels).toEqual([{ id: "00000001", type: "ntfy", url: "https://ntfy.sh/good" }]);
    expect(config.events).toEqual({ changes: false, failures: true, signIn: true, conflicts: true });
    expect(problems).toHaveLength(3);
    expect(problems.join("\n")).not.toMatch(/secret-topic/);
  });
});
describe("publicNotify", () => {
  it("shows the host, whether there is a token, and header names only", () => {
    const config = /* the five channels of the first test */;
    expect(publicNotify(config).channels).toEqual([
      { id: "00000001", type: "ntfy", host: "ntfy.sh", hasToken: true },
      { id: "00000002", type: "gotify", host: "nas.local:8080", hasToken: true },
      { id: "00000003", type: "discord", host: "discord.com" },
      { id: "00000004", type: "webhook", host: "example.org", headerNames: ["X-Key"] },
      { id: "00000005", type: "desktop" },
    ]);
    expect(JSON.stringify(publicNotify(config))).not.toMatch(/tk_1|AbC|xyz|s3cret|my-topic|hook/);
  });
  it("names a channel for people", () => {
    expect(channelName({ id: "00000001", type: "ntfy", host: "ntfy.sh" })).toBe("ntfy at ntfy.sh (00000001)");
    expect(channelName({ id: "00000005", type: "desktop" })).toBe("Desktop notifications (00000005)");
  });
});
```

- [ ] **Step 2: Run; fail. Step 3: Implement `model.ts`. Step 4: Run; pass.**

- [ ] **Step 5: Write the failing store tests** (temp directories)

```ts
// settings-store.test.ts
it("reads and writes one section without touching the rest", () => {
  const store = fileSettings(dir);
  store.update((s) => ({ ...s, offerNeverAfterRemove: false }));
  store.section("notify").update(() => ({ channels: [] }));
  expect(store.section("notify").read()).toEqual({ channels: [] });
  expect(store.read().settings.offerNeverAfterRemove).toBe(false);
  store.update((s) => ({ ...s, neverInManaged: true }));          // a settings write keeps the section
  expect(store.section("notify").read()).toEqual({ channels: [] });
  store.section("notify").update(() => undefined);                 // and it can be removed
  expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))).not.toHaveProperty("notify");
});
it("refuses a section named like one of its own keys", ...);       // section("never") throws
it("never overwrites an unreadable file through a section", ...);  // "{ not json" -> read and update throw SettingsFileError; bytes unchanged
it("does not include a section in what read() answers", ...);      // JSON.stringify(store.read()) has no "channels"

// notify-store.test.ts
it("reads the default from an empty directory and writes nothing", ...);
it("adds a channel and reads it back", ...);                       // fileNotify(dir).update((c) => addChannel(c, {...}, id))
it("keeps the file private", ...);                                 // mode 0600 after the write
it("loads an empty state when notify-state.json is missing or broken, and saves atomically", ...);
```

- [ ] **Step 6: Run; fail. Step 7: Implement.** `section` reads and writes inside the same lock, temp-file-and-rename and unknown-key preservation `update` already has; `fileNotify` is `readNotify` / the three change functions over `fileSettings(dir).section("notify")`. **Step 8: Run; pass.**

- [ ] **Step 9: Commit** -- `git commit -m "feat(notify): channels, kept in settings.json and never shown whole"`

---

### Task 2: What a pass has to say, and what was said already

**Files:**
- Create: `src/notify/notices.ts`, `src/notify/notices.test.ts`, `src/notify/outbox.ts`, `src/notify/outbox.test.ts`
- Modify: `src/jobs/model.ts` (`Job.notify`, its validator), `src/jobs/model.test.ts`, `src/jobs/format.ts` (a job's line says when it is set) + test

**Interfaces:**
- Consumes: `RunSummary`, `JobRunReport` (`src/jobs/run-due.ts`); `RunResultSummary` (`src/jobs/model.ts`); `GlobalFlags` (`src/jobs/stores.ts`); `ServiceName`, `labelOf` (`src/services/names.ts`); `EventName` (Task 1); `NotifyState` (Task 1).
- Produces:
  - `src/jobs/model.ts`: `type JobNotify = "failures" | "off"`, `const JOB_NOTIFY = ["failures", "off"] as const`, `Job.notify?: JobNotify` (stored only when given; `"changes"` is accepted on input and means "leave the key out")
  - `src/notify/notices.ts`:
    ```ts
    export interface PassFacts {
      /** What the job runner returned. */
      jobs: RunSummary;
      /** Per job id that exists: its notify choice (absent: everything) and its failures in a row after this pass. */
      jobInfo: ReadonlyMap<string, { name: string; notify?: JobNotify; failures: number }>;
      /** Linked playlists: this pass's reports, every link (id, name, failures in a row, whether in conflict), and services that blocked them. */
      links: {
        reports: JobRunReport[];
        all: { id: string; name: string; failures: number; inConflict: boolean }[];
        blocked: { service: ServiceName; message: string }[];
      };
      flags: GlobalFlags;
      accounts: { service: ServiceName; endsSoon: boolean; endsAt?: number }[];
    }
    export type NoticeKind = "changes" | "failing" | "recovered" | "sign-in" | "bundle" | "ends-soon" | "conflict";
    export interface Notice { key: string; kind: NoticeKind; event: EventName; text: string; urgent: boolean; standing: boolean; subject?: { id: string; name: string } }
    export const FAILURES_BEFORE_TELLING = 3;
    export function noticesOf(facts: PassFacts): Notice[];
    ```
  - `src/notify/outbox.ts`:
    ```ts
    export const REMIND_MS = 7 * 24 * 60 * 60 * 1000;
    export interface Outbox { send: Notice[]; state: NotifyState }
    /** `ranOk`: ids of jobs and links that ran without failing this pass; `known`: ids of every job and link that exists. */
    export function toSend(notices: readonly Notice[], events: Record<EventName, boolean>, state: NotifyState, now: Date, ranOk: ReadonlySet<string>, known: ReadonlySet<string>): Outbox;
    ```

What `noticesOf` produces (texts verbatim; `<what>` is `describeResult`'s list without its status prefix, e.g. `+2 tracks, -1 track, 1 suggestion`):

| When | key | kind / event | standing, urgent | text |
| ---- | --- | ------------ | ---------------- | ---- |
| a job or link report with status `ok` or `partial` and anything added, removed, replaced, tidied away or suggested; the job's `notify` absent | `changes:<id>:<result.at>` | changes / changes | no, no | `<name>: <what>` |
| a job or link whose failures in a row are 3 or more; the job's `notify` not `"off"` | `failing:<id>` | failing / failures | yes, yes | `<name> has failed <n> times in a row: <error of this pass's report, or "see the Jobs page">` |
| `flags.needsSignIn`, each `flags.signIn[service]`, each `links.blocked` entry (one notice per service) | `sign-in:<service>` | sign-in / signIn | yes, yes | `<Label> needs you to sign in again.` |
| `flags.bundleBroken` | `bundle:qobuz` | bundle / signIn | yes, yes | `Qobuz changed its web player; crosstune needs updating before its Qobuz playlists can run.` |
| an account with `endsSoon` | `ends-soon:<service>` | ends-soon / signIn | yes, no | `Your <Label> sign-in ends on <YYYY-MM-DD of endsAt>; sign in again before then.` (without the date clause when `endsAt` is absent: `Your <Label> sign-in ends soon; sign in again.`) |
| a link `inConflict` | `conflict:<id>` | conflict / conflicts | yes, yes | `<name>: its copies disagree. Nothing is written until you settle it in crosstune.` |

Order: urgent notices first, then the rest, each group in the order above.

What `toSend` does: notices whose event is off are dropped first. A notice that is not standing is sent. A standing notice is sent when its key is not in `state.sent` or was sent at least `REMIND_MS` ago; either way it stays in the new state (with `at` updated only when sent, and the subject's name kept). A key in `state.sent` that no current notice has: `failing:<id>` stays while `<id>` is in `known` and not in `ranOk`; when `<id>` is in `ranOk` it is dropped and a notice is sent (kind `recovered`, event `failures`, not standing, not urgent, key `recovered:<id>:<now ISO>`, text `<name> is working again.`, unless the failures event is off); when `<id>` is not in `known` it is dropped silently. Every other stale key is dropped silently (its problem was settled). The returned state holds only standing keys.

- [ ] **Step 1: Write the failing tests**

```ts
// notices.test.ts -- facts built by a small helper `facts(overrides)` with everything empty by default
it("says nothing about a pass that changed nothing", () => expect(noticesOf(facts({}))).toEqual([]));
it("reports a job's changes in the words the CLI uses", ...);
//   report { jobId: "j1", name: "Fresh", result: ok, added 2, removed 1, suggested 1, at T } ->
//   [{ key: `changes:j1:${T}`, kind: "changes", event: "changes", standing: false, urgent: false, text: "Fresh: +2 tracks, -1 track, 1 suggestion", subject: { id: "j1", name: "Fresh" } }]
it("leaves out the changes of a job that asked for failures only, or nothing", ...);       // notify "failures" and "off" -> []
it("reports a linked playlist's changes", ...);
it("tells of a job on its third failure in a row, with the error", ...);                   // failures 3 -> "Fresh has failed 3 times in a row: boom"; failures 2 -> nothing
it("still tells of a failing job that asked for failures only, and not of one that asked for nothing", ...);
it("tells of a failing job that did not run this pass", ...);                              // in jobInfo with failures 4, no report -> "... failed 4 times in a row: see the Jobs page"
it("tells of each service that needs a sign-in, once", ...);                               // flags.signIn.tidal and links.blocked tidal -> one notice "TIDAL needs you to sign in again."
it("tells of Qobuz's sign-in and of its changed web player", ...);
it("tells when a sign-in ends, with the date", ...);                                       // endsAt = Date.UTC(2027, 0, 15) -> "Your Spotify sign-in ends on 2027-01-15; sign in again before then."
it("tells of a linked playlist in conflict", ...);
it("puts what needs the user first", ...);                                                 // changes + a conflict -> conflict first

// outbox.test.ts
const on = { changes: true, failures: true, signIn: true, conflicts: true };
it("sends a change every time, and remembers nothing about it", ...);                      // state.sent stays {}
it("sends a standing notice once, then not again within a week, then again", () => {
  const conflict = notice({ key: "conflict:l1", standing: true });
  const first = toSend([conflict], on, { sent: {} }, at(0), none, known);
  expect(first.send).toEqual([conflict]);
  const second = toSend([conflict], on, first.state, at(6.9), none, known);                // days
  expect(second.send).toEqual([]);
  expect(second.state).toEqual(first.state);
  const third = toSend([conflict], on, second.state, at(7), none, known);
  expect(third.send).toEqual([conflict]);
});
it("forgets a settled problem without a word", ...);                                       // conflict key in state, no notice now -> send [], state.sent {}
it("keeps a failing job in mind while it has not run", ...);                               // failing:j1 in state, not in notices, j1 known, not ranOk -> stays; send []
it("says once that a job is working again", ...);                                          // failing:j1 in state (name "Fresh"), j1 in ranOk -> send [{ kind: "recovered", text: "Fresh is working again.", ... }], state.sent {}
it("forgets a failing job that was deleted", ...);                                         // not in known -> dropped, nothing sent
it("drops what its event switch turns off, standing or not", ...);                         // conflicts false -> not sent and not remembered; failures false -> no "working again"
```

- [ ] **Step 2: Run; fail. Step 3: Implement both modules**, and `Job.notify` in `jobs/model.ts` (validator: one of `changes`, `failures`, `off`, else `notify must be one of: changes, failures, off`; `changes` is not stored), with model tests for the round trip and the error, and `describe`-level wording in `format.ts` (`, tells you of failures only` / `, tells you nothing`). **Step 4: Run; pass.**

- [ ] **Step 5: `npm test && npm run typecheck`; pass. Step 6: Commit** -- `git commit -m "feat(notify): what a pass has to say, and what was already said"`

---

### Task 3: One message, shaped for each channel, and sent

**Files:**
- Create: `src/notify/message.ts`, `src/notify/message.test.ts`, `src/notify/send.ts`, `src/notify/send.test.ts`

**Interfaces:**
- Consumes: `Notice` (Task 2); `Channel`, `publicNotify`, `channelName` (Task 1).
- Produces:
  ```ts
  // message.ts
  export interface Message { title: string; body: string; urgent: boolean }
  export const MAX_LINES = 30;
  export function messageOf(notices: readonly Notice[]): Message | undefined;
  export const TEST_MESSAGE: Message;   // { title: "crosstune", body: "This is a test message from crosstune. Notifications are working.", urgent: false }
  export interface HttpRequest { url: string; method: "POST"; headers: Record<string, string>; body: string }
  export function requestFor(channel: Exclude<Channel, { type: "desktop" }>, message: Message): HttpRequest;
  export function desktopCommand(platform: NodeJS.Platform, message: Message): { command: string; args: string[] } | undefined;
  // send.ts
  export interface SendDeps {
    fetch: (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ ok: boolean; status: number }>;
    run: (command: string, args: readonly string[]) => Promise<void>;
    platform: NodeJS.Platform;
    timeoutMs?: number;   // default 10_000
  }
  export interface SendResult { id: string; name: string; ok: boolean; skipped?: boolean; error?: string }
  export function send(channels: readonly Channel[], message: Message, deps: SendDeps): Promise<SendResult[]>;
  ```

`messageOf`: `undefined` for no notices. Title: when some are urgent, `crosstune: 1 thing needs you` / `crosstune: <n> things need you` (n = urgent notices); otherwise `crosstune: 1 playlist updated` / `crosstune: <n> playlists updated` (n = notices of kind `changes`), or `crosstune` when there are neither (only a "working again" or an "ends soon"). Body: one line per notice in the order given, at most `MAX_LINES`, then `and <k> more` as the last line. `urgent` when any notice is.

`requestFor` (every body is JSON, `Content-Type: application/json`):
- **ntfy**: POST to the address's origin (scheme, host, port) with `{ topic, title, message, priority }`, the topic being the address's one path segment, `priority` 4 when urgent else 3; `Authorization: Bearer <token>` when there is one. (JSON publishing, so a title need not be ASCII.)
- **Gotify**: POST to `<address without a trailing slash>/message` with `{ title, message, priority }`, priority 8 when urgent else 4; header `X-Gotify-Key: <token>`.
- **Discord**: POST to the address with `{ content }`, the content being `**<title>**\n<body>` cut to at most 2000 characters (by code point, ending in `…` when cut).
- **webhook**: POST to the address with `{ title, body, urgent }`; the channel's headers added (they cannot replace `Content-Type`).

`desktopCommand`: `linux` -> `notify-send` with `["--app-name=crosstune", "--urgency=critical" | "--urgency=normal", title, body]`; `darwin` -> `osascript` with `["-e", 'display notification "<body>" with title "<title>"']`, backslashes and double quotes in both escaped with a backslash and line breaks in the body replaced by `; `; any other platform -> `undefined`.

`send`: every channel is tried, in parallel, each with its own `AbortSignal.timeout(timeoutMs)`; the result's `name` is `channelName(publicChannel)`. A response that is not `ok` gives `error: "HTTP <status>"`; a thrown error gives `error` `"timed out"` for a timeout or abort, otherwise `"could not be reached"`; a desktop channel on a platform without a command is `{ ok: true, skipped: true }`; a failing command gives `error: "the desktop notification command failed"`. `send` never rejects and no `error` ever holds an address, a token or a header value.

- [ ] **Step 1: Write the failing tests**

```ts
// message.test.ts
it("is nothing for no notices", () => expect(messageOf([])).toBeUndefined());
it.each([
  [[urgent("a")], "crosstune: 1 thing needs you"],
  [[urgent("a"), urgent("b"), change("c")], "crosstune: 2 things need you"],
  [[change("a")], "crosstune: 1 playlist updated"],
  [[change("a"), change("b")], "crosstune: 2 playlists updated"],
  [[recovered("a")], "crosstune"],
])("titles %#", (notices, title) => expect(messageOf(notices)!.title).toBe(title));
it("lists one line each, and cuts a long list", () => {
  const message = messageOf(Array.from({ length: 200 }, (_, i) => change(`p${i}`)))!;
  const lines = message.body.split("\n");
  expect(lines).toHaveLength(31);
  expect(lines.at(-1)).toBe("and 170 more");
});
const message: Message = { title: "crosstune: 1 playlist updated", body: "Björk 🎧: +2 tracks", urgent: false };
it("posts to ntfy as JSON at the server's root, with the topic", () => {
  const request = requestFor({ id: "1", type: "ntfy", url: "https://ntfy.example:8443/my-topic", token: "tk" }, message);
  expect(request.url).toBe("https://ntfy.example:8443/");
  expect(request.headers).toEqual({ "Content-Type": "application/json", Authorization: "Bearer tk" });
  expect(JSON.parse(request.body)).toEqual({ topic: "my-topic", title: message.title, message: message.body, priority: 3 });
});
it("posts to Gotify with its key", ...);          // url "http://nas.local:8080/" -> "http://nas.local:8080/message"; X-Gotify-Key; priority 4, and 8 when urgent
it("posts to Discord within its limit", () => {
  const long = { ...message, body: "é".repeat(5000) };
  const content = JSON.parse(requestFor({ id: "1", type: "discord", url: "https://discord.com/api/webhooks/1/x" }, long).body).content as string;
  expect([...content]).toHaveLength(2000);
  expect(content.startsWith("**crosstune: 1 playlist updated**\n")).toBe(true);
  expect(content.endsWith("…")).toBe(true);
});
it("posts to a webhook with its headers, which cannot replace the content type", ...);   // headers { "X-Key": "v", "content-type": "text/plain" } -> Content-Type stays application/json (one header, whatever its case)
it("builds the desktop command without a shell", () => {
  expect(desktopCommand("linux", { title: "t", body: "b", urgent: true })).toEqual({ command: "notify-send", args: ["--app-name=crosstune", "--urgency=critical", "t", "b"] });
  expect(desktopCommand("darwin", { title: 'say "hi"', body: "a\\b\nc", urgent: false })).toEqual({
    command: "osascript", args: ["-e", 'display notification "a\\\\b; c" with title "say \\"hi\\""'],
  });
  expect(desktopCommand("win32", message)).toBeUndefined();
});

// send.test.ts -- fetch and run are vi.fn()s
it("sends to every channel and reports each", ...);                       // two http channels ok + desktop on linux -> three { ok: true }, fetch called twice with the built requests and a signal, run called once
it("goes on when one channel fails, and says how without its address", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce({ ok: false, status: 403 })
    .mockRejectedValueOnce(new TypeError("fetch failed: https://example.org/secret-path"))
    .mockResolvedValueOnce({ ok: true, status: 200 });
  const results = await send(threeHttpChannels, message, { fetch, run: vi.fn(), platform: "linux" });
  expect(results.map((r) => [r.ok, r.error])).toEqual([[false, "HTTP 403"], [false, "could not be reached"], [true, undefined]]);
  expect(JSON.stringify(results)).not.toMatch(/secret|tk_|example\.org\/|my-topic/);
});
it("gives up on a channel that hangs, after the timeout, and still sends to the others", async () => {
  const fetch = vi.fn((_url: string, init: { signal: AbortSignal }) =>
    new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason))));
  const results = await send([ntfyChannel], message, { fetch, run: vi.fn(), platform: "linux", timeoutMs: 20 });
  expect(results[0]).toMatchObject({ ok: false, error: "timed out" });
});
it("skips desktop where there is no command, and reports a command that fails", ...);     // win32 -> { ok: true, skipped: true }; run rejecting -> error "the desktop notification command failed"
it("never rejects", ...);                                                                  // fetch throwing synchronously -> still resolves with a failed result
```

- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Run; pass. Step 5: `npm test && npm run typecheck`. Step 6: Commit** -- `git commit -m "feat(notify): one message per pass, shaped for each channel"`

---

### Task 4: Notifying after a scheduled pass, and the `notify` command

**Files:**
- Create: `src/notify/pass.ts`, `src/notify/pass.test.ts`
- Modify: `src/cli/args.ts` (`parseNotifyArgs`; `jobs create --notify`), `src/cli/args.test.ts`, `src/cli.ts` (`runDueCommand` ~1164, the `serve` tick ~1368, `runLinksNow` ~1436, a `notify` command beside `settings`, `printUsage`, the header comment), `vitest.config.ts` only if a new glue file is added (none should be)

**Interfaces:**
- Consumes: Tasks 1-3; `runDue`, `RunSummary`; `LinksService.list()` / `.run()`; `GlobalStore`; `Accounts.view()`.
- Produces:
  ```ts
  // pass.ts
  export interface NotifyDeps {
    config(): { config: NotifyConfig; problems: string[] };   // may throw (an unreadable settings.json)
    state: NotifyStateStore;
    send(channels: readonly Channel[], message: Message): Promise<SendResult[]>;
    now(): Date;
    warn(line: string): void;
  }
  /** Tell the channels what this pass has to say. Never throws; resolves when done. */
  export function notifyAfterPass(facts: PassFacts, deps: NotifyDeps): Promise<{ sent: number; results: SendResult[] }>;
  // args.ts
  export type NotifyArgs =
    | { action: "show" }
    | { action: "add"; channel: Record<string, unknown> }          // as addChannel takes it
    | { action: "remove"; id: string }
    | { action: "events"; change: Partial<Record<EventName, boolean>> }
    | { action: "test"; id?: string };
  export function parseNotifyArgs(argv: readonly string[]): NotifyArgs;
  ```

`notifyAfterPass`: reads the config (a throw -> one warning `Notifications skipped: <message>` and done); no channels -> returns at once, touching nothing; otherwise `noticesOf` -> `toSend` (with `ranOk` = ids of reports whose status is not `failed`, `known` = every id in `facts.jobInfo` and `facts.links.all`) -> nothing to send: save the state only if it differs from the one loaded, and return -> `messageOf` -> `send`. If at least one channel took it, save the new state; if none did, save nothing (so standing notices go out next pass). Each failed result is one warning: `Could not notify <name>: <error>`. Any unexpected throw is caught and warned the same way.

CLI:
- `crosstune notify` -- the channels (`channelName`, plus `token set` / `headers: X-Key` where they apply) and the four events as on/off; `--json` gives `publicNotify`. Problems are warnings.
- `crosstune notify add ntfy <address> [--token <t>]`, `add gotify <address> --token <t>`, `add discord <address>`, `add webhook <address> [--header "Name: value"]...`, `add desktop` -- prints `Added <channelName>.`
- `crosstune notify remove <id>` -- prints `Removed <channelName>.`
- `crosstune notify events <changes|failures|sign-in|conflicts> on|off` (`sign-in` is `signIn`) -- prints `Notifications of <name>: on.` / `off.`
- `crosstune notify test [<id>]` -- sends `TEST_MESSAGE` to every channel, or one; prints `<name>: sent` / `<name>: failed (<error>)` / `<name>: skipped (no desktop notifications on this system)`; exit code 1 when any failed; `No channels yet. Add one with: crosstune notify add ...` when there are none.
- `jobs create ... --notify changes|failures|off`.
- One function runs a scheduled pass for both `run-due` and the `serve` ticker: `runDue`, then the due links, then `notifyAfterPass`; `runLinksNow` returns what it logged (its reports and blocked services) instead of only logging it, and its logging and exit code stay as they are. A dry run does not notify. `sync` and `jobs run` do not notify.
- The facts: `jobInfo` from the job store and each job's state (`consecutiveFailures`); `links.all` from `links.list()` (`state.consecutiveFailures ?? 0`, `state.conflicts.length > 0`); `flags` from the global store, read after the pass; `accounts` from `accounts.view()`.
- The real `SendDeps`: `globalThis.fetch`; `run` = `execFile` with no shell and a 10 s timeout, resolving on exit code 0; `process.platform`.

- [ ] **Step 1: Write the failing tests**

```ts
// pass.test.ts -- deps built with vi.fn()s and an in-memory state store
it("does nothing at all without a channel", ...);                 // config with no channels -> send not called, state.save not called, state.load not called
it("sends one message for a pass with changes", ...);             // send called once with the channels and a message whose body has the line; state saved only if changed (here: not)
it("remembers a standing notice once a channel took it", ...);    // conflict -> state.save called with the key
it("does not remember it when every channel failed, and warns per channel", ...);   // send -> [{ok:false, name:"ntfy at ntfy.sh (1)", error:"HTTP 500"}] -> save not called; warn "Could not notify ntfy at ntfy.sh (1): HTTP 500"
it("remembers it when one of two channels took it", ...);
it("skips, with one warning, when the configuration cannot be read", ...);          // config throws Error("…/settings.json cannot be read; fix or remove it") -> warn "Notifications skipped: …"; resolves
it("never throws, whatever breaks", ...);                         // send rejecting, state.save throwing -> resolves; a warning each
it("forgets a settled problem even when there is nothing to send", ...);            // state has conflict:l1, facts have none -> save called with {}

// args.test.ts
it.each([
  [[], { action: "show" }],
  [["add", "ntfy", "https://ntfy.sh/t", "--token", "tk"], { action: "add", channel: { type: "ntfy", url: "https://ntfy.sh/t", token: "tk" } }],
  [["add", "gotify", "http://nas:8080", "--token", "k"], { action: "add", channel: { type: "gotify", url: "http://nas:8080", token: "k" } }],
  [["add", "discord", "https://discord.com/api/webhooks/1/x"], { action: "add", channel: { type: "discord", url: "https://discord.com/api/webhooks/1/x" } }],
  [["add", "webhook", "https://e.org/h", "--header", "X-Key: v", "--header", "X-B:w"], { action: "add", channel: { type: "webhook", url: "https://e.org/h", headers: { "X-Key": "v", "X-B": "w" } } }],
  [["add", "desktop"], { action: "add", channel: { type: "desktop" } }],
  [["remove", "a1b2c3d4"], { action: "remove", id: "a1b2c3d4" }],
  [["events", "sign-in", "off"], { action: "events", change: { signIn: false } }],
  [["test"], { action: "test" }],
  [["test", "a1b2c3d4"], { action: "test", id: "a1b2c3d4" }],
])("parseNotifyArgs(%j)", (argv, expected) => expect(parseNotifyArgs(argv)).toEqual(expected));
it.each([
  [["add"], /notify add ntfy, gotify, discord, webhook or desktop/],
  [["add", "ntfy"], /an address/],
  [["add", "webhook", "https://e.org", "--header", "nocolon"], /--header takes "Name: value"/],
  [["events", "noise", "on"], /changes, failures, sign-in or conflicts/],
  [["events", "changes", "maybe"], /on or off/],
  [["frob"], /Unknown notify action: frob/],
])("parseNotifyArgs(%j) throws", (argv, message) => expect(() => parseNotifyArgs(argv)).toThrow(message));
it("jobs create takes --notify", ...);                             // failures -> notify: "failures"; changes -> key absent; other -> error
```

- [ ] **Step 2: Run; fail. Step 3: Implement `pass.ts` and the parsers. Step 4: Run; pass.**

- [ ] **Step 5: Wire `cli.ts`** as described above (glue, kept thin: the facts are gathered by one small function; nothing is decided there).

- [ ] **Step 6: Check by hand** with a temp `XDG_CONFIG_HOME` and a throwaway local HTTP listener (a ten-line `node:http` script outside the repository that prints each request's method, path, headers and body): `notify add webhook http://127.0.0.1:<port>/hook --header "X-Key: v"`, `notify add ntfy http://127.0.0.1:<port>/topic`, `notify`, `notify --json` (no address, no header value anywhere in either output), `notify test` (both requests arrive, shaped as Task 3 says; exit code 0), then stop the listener and `notify test` again (two `failed (could not be reached)` lines, exit code 1, no address printed). Paste the outputs into the report.

- [ ] **Step 7: `npm test && npm run typecheck`; pass. Step 8: Commit** -- `git commit -m "feat(cli): notify after a scheduled pass, and the notify command"`

---

### Task 5: Server routes

**Files:**
- Create: `src/server/notify-routes.ts`, `src/server/notify-routes.test.ts`
- Modify: `src/server/router.ts` (`ApiDeps.notify`, dispatch beside the settings routes, `FOR_ALL`), `src/server/router.test.ts`, `src/server/http.ts` (pass it through), `src/ui/writes.ts` if the page's "a change is being saved" guard should count these (follow what was done for `/api/settings`), `src/cli.ts` (`startUi`)

**Interfaces:**
- Produces: `ApiDeps.notify?: { store: NotifyStore; newId(): string; test(channels: readonly Channel[]): Promise<SendResult[]> }`
  - `GET /api/notify` -> 200 `{ notify: PublicNotify, problems: string[] }`
  - `POST /api/notify/channels` (a channel as `addChannel` takes it) -> 200 `{ notify }`; 400 `{ error }` for a `NotifyError`
  - `POST /api/notify/channels/remove` `{ id }` -> 200 `{ notify }`; 404 `{ error: "no channel <id>" }`
  - `PUT /api/notify/events` (any subset of the four) -> 200 `{ notify }`; 400
  - `POST /api/notify/test` `{ id? }` -> 200 `{ results: SendResult[] }`; 404 for an unknown id; 400 `{ error: "There are no channels to test." }` when there are none
  - without `deps.notify`: 404. An unusable `settings.json`: 409 `{ kind: "settings-file" }` as for the settings routes.

- [ ] **Step 1: Write the failing tests** (an in-memory `NotifyStore`; `test` a `vi.fn`)

```ts
it("GET answers the masked view", ...);                 // body.notify equals publicNotify(config); JSON has no token, header value or address path
it("POST channels adds one and answers the masked view", ...);
it("POST channels refuses a bad channel with the reason, and without its address", ...);   // 400; body.error matches /an ntfy address ends with its topic/; no "secret"
it("POST channels/remove removes, and answers 404 for an unknown id", ...);
it("PUT events changes the switches named", ...);
it("POST test sends to every channel, or to the one named, and answers the results", ...); // test called with all / with one; body.results equals what it returned
it("POST test answers 400 with no channels and 404 for an unknown id", ...);
it("answers 404 for anything else", ...);
// router.test.ts
it("serves /api/notify with no service connected and with X-Music-Service: all", ...);
it("does not include notify in GET /api/settings", ...);          // a store whose section holds channels -> the settings body has no "channels" or "notify"
it("answers 409 when settings.json cannot be read", ...);
it("refuses /api/notify without the nonce", ...);                 // as every other /api route (reuse the existing security test's helper)
```

- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: `npx vitest run src/server`; pass.**
- [ ] **Step 5: `startUi` passes `notify: { store: fileNotify(), newId, test: (channels) => send(channels, TEST_MESSAGE, realSendDeps) }`.**
- [ ] **Step 6: `npm test && npm run typecheck`; pass. Step 7: Commit** -- `git commit -m "feat(server): notification channels and a test send, never showing an address"`

---

### Task 6: The page

**Files:**
- Create: `src/ui/notify-view.ts` (+ test), `src/web/views/notifications.ts`
- Modify: `src/web/index.html` (a *Notifications* section in Settings, after *Never-list*; a "Tell me about" select in the managed-playlist form), `src/web/main.ts`, `src/web/views/managed.ts`, the stylesheet

**Interfaces:**
- Consumes: Task 5's routes; `PublicNotify`, `PublicChannel`, `channelName`, `CHANNEL_TYPES`, `EVENT_NAMES`; `SendResult`; `Job.notify`.
- Produces, in `src/ui/notify-view.ts` (tested):
  - `eventLabel(name: EventName): string` -- `changes`: "A playlist changed, or has suggestions"; `failures`: "A playlist failed three times in a row, or works again"; `signIn`: "A service needs a sign-in, or one is about to end"; `conflicts`: "A linked playlist's copies disagree"
  - `channelDetail(channel: PublicChannel): string` -- `token set`, `headers: X-Key, X-B`, or `""`
  - `fieldsFor(type: Channel["type"]): { url: boolean; token: "required" | "optional" | false; headers: boolean }`
  - `resultLine(result: SendResult): string` -- `<name>: sent` / `<name>: failed (<error>)` / `<name>: skipped (no desktop notifications on this system)`
  - `parseHeaders(text: string): Record<string, string>` -- one `Name: value` per line; throws `Each header is "Name: value" on its own line.`
- Element ids: `notify-channels` (the list), `notify-type`, `notify-url`, `notify-token`, `notify-headers`, `notify-add`, `notify-test-all`, `notify-error`, `notify-result`, `notify-problems`, `notify-event-<name>` (four checkboxes), `managed-notify` (select: `""` "Changes and failures", `failures` "Failures only", `off` "Nothing").

- [ ] **Step 1: Write the failing `src/ui` tests** (each function above, with the strings above). **Step 2: Run; fail. Step 3: Implement. Step 4: Run; pass.**

- [ ] **Step 5: Build the section.** Heading **Notifications**; hint: "After each scheduled pass, crosstune can send one message saying what changed and what needs you. It is sent from this computer straight to the service you choose; addresses and tokens stay in settings.json and are not shown again." The list of channels, each `channelName` with its detail and two buttons, *Test* and *Remove* (Remove asks first with `openDialog`). *Add a channel*: the type select; the address, token and headers fields shown as `fieldsFor` says; **Add**. **Send a test to all**. The four event checkboxes, each saved as it is ticked. Results of a test are listed in `notify-result` with `resultLine`; errors in `notify-error`; the server's `problems` in `notify-problems`. After adding, the address and token fields are emptied. Nothing typed is put into the page as HTML.
- The managed-playlist form: "Tell me about" with `managed-notify`, read and written as `notify` (the empty value leaves the key out).

- [ ] **Step 6: `npm run typecheck && npm run build`; pass.**

- [ ] **Step 7: Check in the running page** (a throwaway stub server over the in-memory fake service, a temp `XDG_CONFIG_HOME`, and the throwaway HTTP listener of Task 4; the headless driver of `.claude/skills/run-crosstune/SKILL.md`; no live calls): (a) add a webhook channel with a header: it appears as `webhook at 127.0.0.1:<port> (<id>)` with `headers: X-Key`, and the address field is empty again; the page's HTML and the `/api/notify` response contain neither the path nor the header value; (b) *Test*: the listener receives the request, the page says `sent`; stop the listener, *Test* again: `failed (could not be reached)`; (c) untick an event: `settings.json` holds it as false after a reload; (d) *Remove*: the channel is gone from the page and the file; (e) an invalid address shows the server's reason. Take a screenshot of the section.

- [ ] **Step 8: Commit** -- `git commit -m "feat(web): notification channels in Settings, and a choice per managed playlist"`

---

### Task 7: Documentation

**Files:**
- Create: `docs/adr/0019-notifications.md`
- Modify: `README.md` (a "Notifications" subsection under Commands, after "Settings and the never-list"; the managed-playlists section (`--notify`); "What crosstune keeps" (`notify-state.json`; `settings.json` also holds the channels); Web UI), `CHANGELOG.md`, `CLAUDE.md` (a `src/notify/` bullet between `src/sync/` and `src/cli/`; `notify-state.json` is covered by "settings" in the config-dir sentence only if you add the word "notifications"), `docs/superpowers/specs/2026-11-26-roadmap-design.md` (the Progress table: F2 as far as built, B2)

- [ ] **Step 1: ADR-0019** in the form of ADR-0018. Decisions, each with its reason: one batched message per scheduled pass, built from notices with stable keys; a standing problem once and then weekly, with the memory in `notify-state.json`; channels in `settings.json` under a key the settings routes never return, shown only as type, id and host, added and removed but never edited; an address is a secret like a token; sending cannot fail or hold up a pass (10 s, in parallel, warnings without addresses); only scheduled passes notify; five channel kinds and why JSON publishing for ntfy; per-playlist `notify`. Consequences: a pass that every channel misses loses its "changes" lines; desktop notifications need a session bus (cron and a lingering systemd user unit may not have one), and are skipped on Windows; the page's own notices are still computed in the page.
- [ ] **Step 2: README and CHANGELOG**, in the manual's voice, each statement checked against the code. Say plainly that a token given with `--token` ends up in the shell's history, and that the page avoids that.
- [ ] **Step 3: `npm test && npm run typecheck`; pass. Step 4: Commit** -- `git commit -m "docs: notifications, ADR-0019"`
