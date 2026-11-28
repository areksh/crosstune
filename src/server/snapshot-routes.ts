/**
 * The snapshots, under `/api/snapshots`: whether they are on and what is kept
 * (reads of files only), switching them on or off, a capture at once, a list's
 * versions and what changed between them, and restoring a version.
 *
 * A route that names a list uses that list's own service, whatever service the
 * page is on. Restore is two steps, as every tool is: `restore/resolve` reads
 * and answers the plan; `restore/commit` (a write route, under the write lock,
 * one History entry) does not trust the plan it is sent -- it makes the plan
 * again from the playlist as it is now and writes only when the two are the
 * same. Nothing here takes or answers an entry id (ADR-0016, ADR-0017).
 */

import type { SnapshotStore } from "../cli/snapshot-store.js";
import { commitRestore, resolveRestore, restoreLabel, RestoreError, samePlan, verifyCreatePlan, type RestoreClient, type RestorePlan, type RestoreResult } from "../features/restore-version.js";
import { parseId } from "../services/ids.js";
import { isServiceName, type ServiceName } from "../services/names.js";
import { diffVersions, type VersionDiff } from "../snapshots/diff.js";
import { pickVersion, rowsOf } from "../snapshots/list.js";
import type { ListHistory, ListKey, ListKind, SongInfo } from "../snapshots/model.js";
import type { PassResult } from "../snapshots/pass.js";
import { DEFAULT_SNAPSHOT_SCHEDULE, snapshotsConfig, SnapshotsError, type SnapshotsConfig } from "../snapshots/settings.js";
import type { SnapshotsState } from "../snapshots/state.js";
import type { ApiRequest, ApiResponse } from "./router.js";

export const SNAPSHOTS_PREFIX = "/api/snapshots";
/** The one write route; the router records it as tool `snapshots`. */
export const SNAPSHOTS_COMMIT = `${SNAPSHOTS_PREFIX}/restore/commit`;

export interface SnapshotsDeps {
  store: SnapshotStore;
  /** The settings; may throw SettingsFileError, which the router answers with 409. */
  read(): { config?: SnapshotsConfig; problems: string[] };
  set(config: SnapshotsConfig): void;
  off(): void;
  state(): SnapshotsState;
  /** Capture every connected service now (reads only); undefined while another capture runs. */
  capture(): Promise<PassResult | undefined>;
  /** The connected service, as writes to it are recorded in History. @throws {ServiceError} not-connected. */
  client(service: ServiceName): RestoreClient;
}

const KINDS: readonly ListKind[] = ["playlist", "favourite-tracks", "favourite-albums", "favourite-artists"];
/** As long as a name or a song's text the store holds. */
const MAX_TEXT = 2000;
const MAX_NAME = 200;
const MAX_ID = 400;

const fail = (status: number, error: string): ApiResponse => ({ status, body: { error } });
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };
const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });

/** Whether `value` is an object with no property beyond `allowed`. */
function onlyKeys(value: Record<string, unknown>, allowed: readonly string[]): string | undefined {
  return Object.keys(value).find((key) => !allowed.includes(key));
}

function keyOf(service: unknown, kind: unknown, id: unknown): Parsed<ListKey> {
  if (!isServiceName(service)) {
    return bad("service must be qobuz, tidal or spotify");
  }
  if (typeof kind !== "string" || !KINDS.includes(kind as ListKind)) {
    return bad(`kind must be one of: ${KINDS.join(", ")}`);
  }
  if (kind === "playlist") {
    if (typeof id !== "string" || id.length === 0 || id.length > MAX_ID || parseId(id)?.service !== service) {
      return bad("a playlist needs its id, tagged with its service");
    }
    return { ok: true, value: { service, kind: "playlist", id } };
  }
  if (id !== undefined && id !== "") {
    return bad("a favourites list has no id");
  }
  return { ok: true, value: { service, kind: kind as ListKind, id: "" } };
}

function keyFromQuery(query: Readonly<Record<string, string>> | undefined): Parsed<ListKey> {
  return keyOf(query?.["service"], query?.["kind"], query?.["id"]);
}

function parseKey(value: unknown): Parsed<ListKey> {
  if (!isRecord(value)) {
    return bad("key must be an object: { service, kind, id }");
  }
  const extra = onlyKeys(value, ["service", "kind", "id"]);
  if (extra !== undefined) {
    return bad(`key has no property ${JSON.stringify(extra)}`);
  }
  return keyOf(value["service"], value["kind"], value["id"]);
}

function parseInfo(value: unknown): Parsed<SongInfo | undefined> {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }
  if (!isRecord(value) || onlyKeys(value, ["title", "artist", "album", "isrc"]) !== undefined || Object.values(value).some((part) => typeof part !== "string" || part.length > MAX_TEXT)) {
    return bad("a song's info must be { title?, artist?, album?, isrc? }, all text");
  }
  return { ok: true, value: value as SongInfo };
}

const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= MAX_ID;
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 10_000;

/** One of `add`, `remove` or `missing`: `{ id, info?, count?, foundAs? }`, nothing more. */
function parseSongs<T>(value: unknown, what: string, shape: { count: boolean; foundAs: boolean }): Parsed<T[]> {
  if (!Array.isArray(value) || value.length > 20_000) {
    return bad(`${what} must be a list`);
  }
  const out: Record<string, unknown>[] = [];
  for (const item of value) {
    if (!isRecord(item) || onlyKeys(item, ["id", "info", ...(shape.count ? ["count"] : []), ...(shape.foundAs ? ["foundAs"] : [])]) !== undefined || !isId(item["id"])) {
      return bad(`${what} must hold only { id${shape.count ? ", count" : ""}${shape.foundAs ? ", foundAs?" : ""}, info? }`);
    }
    if (shape.count && !isCount(item["count"])) {
      return bad(`${what}: count must be a whole number of 1 or more`);
    }
    if (item["foundAs"] !== undefined && !isId(item["foundAs"])) {
      return bad(`${what}: foundAs must be an id`);
    }
    const info = parseInfo(item["info"]);
    if (!info.ok) {
      return info;
    }
    out.push({ id: item["id"], ...(info.value !== undefined && { info: info.value }), ...(shape.count && { count: item["count"] }), ...(item["foundAs"] !== undefined && { foundAs: item["foundAs"] }) });
  }
  return { ok: true, value: out as T[] };
}

const PLAN_PROPERTIES = ["key", "version", "name", "basis", "rename", "add", "remove", "moved", "missing", "result", "same", "already"];

/** The plan a commit is sent: exactly what `resolve` answers, nothing more. */
function parsePlan(value: unknown): Parsed<RestorePlan> {
  if (!isRecord(value)) {
    return bad("plan must be the plan that resolve answered");
  }
  const extra = onlyKeys(value, PLAN_PROPERTIES);
  if (extra !== undefined) {
    return bad(`plan has no property ${JSON.stringify(extra)}`);
  }
  const key = parseKey(value["key"]);
  if (!key.ok) {
    return key;
  }
  const { version, name, moved, same } = value;
  if (typeof version !== "string" || Number.isNaN(Date.parse(version))) {
    return bad("plan.version must be the time of a version");
  }
  if (typeof name !== "string" || name.length === 0 || name.length > MAX_TEXT) {
    return bad("plan.name must be a name of 1 to 2000 characters");
  }
  if (typeof moved !== "number" || !Number.isInteger(moved) || moved < 0) {
    return bad("plan.moved must be a whole number");
  }
  if (typeof same !== "boolean") {
    return bad("plan.same must be true or false");
  }
  let basis: RestorePlan["basis"];
  const raw = value["basis"];
  if (raw === "deleted" || raw === "new") {
    basis = raw;
  } else if (isRecord(raw) && onlyKeys(raw, ["name", "ids"]) === undefined && typeof raw["name"] === "string" && raw["name"].length <= MAX_TEXT && Array.isArray(raw["ids"]) && raw["ids"].length <= 20_000 && raw["ids"].every(isId)) {
    basis = { name: raw["name"], ids: raw["ids"] as string[] };
  } else {
    return bad('plan.basis must be { name, ids }, "deleted" or "new"');
  }
  const result = value["result"];
  if (!Array.isArray(result) || result.length > 20_000 || !result.every(isId)) {
    return bad("plan.result must be a list of ids");
  }
  const add = parseSongs<RestorePlan["add"][number]>(value["add"], "plan.add", { count: true, foundAs: true });
  const remove = parseSongs<RestorePlan["remove"][number]>(value["remove"], "plan.remove", { count: true, foundAs: false });
  const missing = parseSongs<RestorePlan["missing"][number]>(value["missing"], "plan.missing", { count: false, foundAs: false });
  for (const part of [add, remove, missing]) {
    if (!part.ok) {
      return part;
    }
  }
  let rename: RestorePlan["rename"];
  if (value["rename"] !== undefined) {
    const given = value["rename"];
    if (!isRecord(given) || onlyKeys(given, ["from", "to"]) !== undefined || typeof given["from"] !== "string" || typeof given["to"] !== "string" || given["from"].length > MAX_TEXT || given["to"].length > MAX_TEXT) {
      return bad("plan.rename must be { from, to }");
    }
    rename = { from: given["from"], to: given["to"] };
  }
  let already: RestorePlan["already"];
  if (value["already"] !== undefined) {
    const given = value["already"];
    if (!isRecord(given) || onlyKeys(given, ["playlistId"]) !== undefined || !isId(given["playlistId"])) {
      return bad("plan.already must be { playlistId }");
    }
    already = { playlistId: given["playlistId"] };
  }
  return {
    ok: true,
    value: {
      key: key.value,
      version,
      name,
      basis,
      ...(rename !== undefined && { rename }),
      add: (add as { value: RestorePlan["add"] }).value,
      remove: (remove as { value: RestorePlan["remove"] }).value,
      moved,
      missing: (missing as { value: RestorePlan["missing"] }).value,
      result: result as string[],
      same,
      ...(already !== undefined && { already }),
    },
  };
}

function parseResolve(body: unknown): Parsed<{ key: ListKey; version: string; asNew?: { name: string } }> {
  if (!isRecord(body)) {
    return bad("expected { key, version, asNew? }");
  }
  const extra = onlyKeys(body, ["key", "version", "asNew"]);
  if (extra !== undefined) {
    return bad(`no property ${JSON.stringify(extra)}`);
  }
  const key = parseKey(body["key"]);
  if (!key.ok) {
    return key;
  }
  if (typeof body["version"] !== "string" || body["version"].length === 0 || body["version"].length > 40) {
    return bad("version must be the time of a version, as the list gave it");
  }
  const asNew = body["asNew"];
  if (asNew === undefined) {
    return { ok: true, value: { key: key.value, version: body["version"] } };
  }
  if (!isRecord(asNew) || onlyKeys(asNew, ["name"]) !== undefined || typeof asNew["name"] !== "string" || asNew["name"].trim() === "" || asNew["name"].length > MAX_NAME) {
    return bad("asNew must be { name }, a name of 1 to 200 characters");
  }
  return { ok: true, value: { key: key.value, version: body["version"], asNew: { name: asNew["name"] } } };
}

/** A restore refused is the request's (400), or a plan that is no longer right (409); anything else is for the router to answer. */
function refusal(error: unknown): ApiResponse {
  if (error instanceof RestoreError) {
    return fail(error.status, error.message);
  }
  throw error;
}

function histories(store: SnapshotStore): { histories: ListHistory[]; problems: string[] } {
  const out: ListHistory[] = [];
  const problems: string[] = [];
  for (const key of store.keys()) {
    try {
      const history = store.load(key);
      if (history !== undefined) {
        out.push(history);
      }
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  return { histories: out, problems };
}

function overview(deps: SnapshotsDeps): ApiResponse {
  const { config, problems } = deps.read();
  const state = deps.state();
  const kept = histories(deps.store);
  return {
    status: 200,
    body: {
      on: config !== undefined,
      ...(config !== undefined && { schedule: config.schedule }),
      ...(state.lastRunAt !== undefined && { lastRunAt: state.lastRunAt }),
      services: Object.entries(state.services).map(([service, run]) => ({
        service,
        at: run.at,
        ok: run.ok,
        read: run.read,
        changed: run.changed,
        deleted: run.deleted,
        failed: run.failed,
        ...(run.error !== undefined && { error: run.error }),
      })),
      lists: rowsOf(kept.histories).map((row) => ({
        key: row.key,
        name: row.name,
        versions: row.versions,
        newestAt: row.newest,
        outside: row.outside,
        deleted: row.deleted,
      })),
      problems: [...problems, ...kept.problems],
    },
  };
}

function setSchedule(body: unknown, deps: SnapshotsDeps): ApiResponse {
  if (!isRecord(body) || typeof body["on"] !== "boolean" || onlyKeys(body, ["on", "at"]) !== undefined) {
    return fail(400, "expected { on: true | false, at?: 'HH:MM' }");
  }
  if (body["on"] === false) {
    if (body["at"] !== undefined) {
      return fail(400, "a time goes with switching them on");
    }
    deps.off();
    return { status: 200, body: { on: false } };
  }
  const at = body["at"];
  if (at !== undefined && (typeof at !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(at))) {
    return fail(400, "at must be a time such as 04:30");
  }
  try {
    const config = snapshotsConfig({ schedule: { every: "day", at: at ?? deps.read().config?.schedule.at ?? DEFAULT_SNAPSHOT_SCHEDULE.at } });
    deps.set(config);
    return { status: 200, body: { on: true, schedule: config.schedule } };
  } catch (error) {
    if (error instanceof SnapshotsError) {
      return fail(400, error.message);
    }
    throw error;
  }
}

async function captureNow(body: unknown, deps: SnapshotsDeps): Promise<ApiResponse> {
  if (body !== undefined && !(isRecord(body) && Object.keys(body).length === 0)) {
    return fail(400, "this takes no body");
  }
  if (deps.read().config === undefined) {
    return fail(400, "Snapshots are off. Switch them on first.");
  }
  const result = await deps.capture();
  if (result === undefined) {
    return fail(409, "A capture is already running.");
  }
  if (!result.ran) {
    return fail(409, "No music service is connected.");
  }
  return { status: 200, body: result };
}

/** A version's facts, and what changed since the one before it, as data. */
function versionsOf(history: ListHistory): unknown[] {
  return history.versions
    .map((version, i) => {
      const before = history.versions[i - 1];
      const diff: VersionDiff | undefined = before === undefined || version.deleted === true ? undefined : diffVersions(before, version, history.songs);
      return {
        at: version.at,
        name: version.name,
        songs: version.ids.length,
        ...(version.deleted === true && { deleted: true }),
        ...(version.outside === true && { outside: true }),
        ...(diff !== undefined && { diff }),
      };
    })
    .reverse();
}

function loadList(deps: SnapshotsDeps, key: ListKey): ListHistory | ApiResponse {
  const history = deps.store.load(key);
  return history ?? fail(404, "No versions of that list are kept.");
}

const isResponse = (value: ListHistory | ApiResponse): value is ApiResponse => "status" in value && "body" in value;

function listVersions(req: ApiRequest, deps: SnapshotsDeps): ApiResponse {
  const key = keyFromQuery(req.query);
  if (!key.ok) {
    return fail(400, key.error);
  }
  const history = loadList(deps, key.value);
  if (isResponse(history)) {
    return history;
  }
  return { status: 200, body: { key: history.key, name: history.versions.at(-1)?.name ?? "", versions: versionsOf(history) } };
}

function diffOf(req: ApiRequest, deps: SnapshotsDeps): ApiResponse {
  const key = keyFromQuery(req.query);
  if (!key.ok) {
    return fail(400, key.error);
  }
  const history = loadList(deps, key.value);
  if (isResponse(history)) {
    return history;
  }
  if (history.versions.length < 2) {
    return fail(404, "Fewer than two versions of that list are kept: there is nothing to compare.");
  }
  const last = history.versions.length - 1;
  try {
    const from = req.query?.["from"] === undefined ? last - 1 : pickVersion(history, req.query["from"]);
    const to = req.query?.["to"] === undefined ? last : pickVersion(history, req.query["to"]);
    const [before, after] = [history.versions[from], history.versions[to]];
    if (before === undefined || after === undefined) {
      return fail(400, "No such version.");
    }
    return { status: 200, body: { from: before.at, to: after.at, name: after.name, ...diffVersions(before, after, history.songs) } };
  } catch (error) {
    return fail(400, error instanceof Error ? error.message : "No such version.");
  }
}

async function resolve(body: unknown, deps: SnapshotsDeps): Promise<ApiResponse> {
  const parsed = parseResolve(body);
  if (!parsed.ok) {
    return fail(400, parsed.error);
  }
  const { key, version, asNew } = parsed.value;
  try {
    return { status: 200, body: await resolveRestore(deps.client(key.service), deps.store, key, version, asNew === undefined ? {} : { asNew }) };
  } catch (error) {
    return refusal(error);
  }
}

/** What the router lets a commit say about the History entry it runs in. */
export interface EntryNotes {
  label(text: string): void;
  failed(reason: string): void;
}

async function commit(body: unknown, deps: SnapshotsDeps, entry: EntryNotes): Promise<ApiResponse> {
  if (!isRecord(body) || onlyKeys(body, ["plan"]) !== undefined) {
    return fail(400, "expected { plan }");
  }
  const parsed = parsePlan(body["plan"]);
  if (!parsed.ok) {
    return fail(400, parsed.error);
  }
  const plan = parsed.value;
  try {
    const client = deps.client(plan.key.service);
    if (plan.basis === "new" || plan.basis === "deleted") {
      // A playlist that is made: the plan is checked against the stored version, not by asking about every song again.
      await verifyCreatePlan(client, deps.store, plan);
    } else {
      // What is written is what the playlist as it is now would give, not what the page says.
      const fresh = await resolveRestore(client, deps.store, plan.key, plan.version);
      if (!samePlan(plan, fresh)) {
        return fail(409, "The playlist changed since this was previewed; preview it again.");
      }
    }
    entry.label(restoreLabel(plan));
    const result: RestoreResult = await commitRestore(client, plan);
    if (result.failed !== undefined) {
      // The restore went only in part: History says so, as for any action that did not finish.
      entry.failed(`${result.failed.step}: ${result.failed.reason}`);
    }
    return { status: 200, body: result };
  } catch (error) {
    return refusal(error);
  }
}

/**
 * Answer a `/api/snapshots` request.
 *
 * @param entry names the History entry the router opened for the commit, and marks it when the restore did not finish.
 */
export async function snapshotRoutes(req: ApiRequest, deps: SnapshotsDeps, entry: EntryNotes): Promise<ApiResponse> {
  const route = `${req.method} ${req.path}`;
  switch (route) {
    case `GET ${SNAPSHOTS_PREFIX}`:
      return overview(deps);
    case `PUT ${SNAPSHOTS_PREFIX}`:
      return setSchedule(req.body, deps);
    case `POST ${SNAPSHOTS_PREFIX}/now`:
      return captureNow(req.body, deps);
    case `GET ${SNAPSHOTS_PREFIX}/list`:
      return listVersions(req, deps);
    case `GET ${SNAPSHOTS_PREFIX}/diff`:
      return diffOf(req, deps);
    case `POST ${SNAPSHOTS_PREFIX}/restore/resolve`:
      return resolve(req.body, deps);
    case `POST ${SNAPSHOTS_COMMIT}`:
      return commit(req.body, deps, entry);
    default:
      return fail(404, "not found");
  }
}
