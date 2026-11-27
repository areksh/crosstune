/**
 * Import & export view.
 *
 * Two independent panels. Export reads a source (favourites, a playlist, or the
 * whole account) and downloads it in the chosen format. Import parses pasted or
 * uploaded content, resolves each entry to a Qobuz item (a reviewable plan),
 * then writes the matched items to favourites or a playlist; a whole-account
 * backup is restored in one step. This is DOM glue; the serialising, parsing,
 * matching and writing all live in the tested server modules.
 */

import type { AnyId, PlaylistId, TrackId } from "../../services/ids.js";
import { api, apiDownload, type Playlist } from "../api.js";
import { el, setStep, showError } from "../dom.js";
import { choiceList, type ChoiceSong } from "../song-choice.js";
import { FOREIGN_FORMATS, IMPORT_FORMAT_LABELS, decodeImportBytes, openForeign, type ForeignFormat, type OpenedImport } from "../../features/import-formats.js";
import type { ImportFormat } from "../../features/import-export.js";
import {
  SHOWN_LIMIT,
  afterEdit,
  chosenFormat,
  formatOptions,
  largeFileNote,
  listOptions,
  readingLine,
  recognition,
  requestFor,
  type Option,
  type RecognisedLine,
} from "../../ui/import-view.js";

interface ExportResponse {
  filename: string;
  content: string;
}

interface ImportPlan {
  kind: "tracks" | "albums" | "artists";
  matched: Array<{ label: string; id: AnyId; via?: "id" | "isrc" | "search" }>;
  unmatched: string[];
  /** Title-only lines: the songs of that title, for the user to choose from. */
  toCheck?: Array<{ label: string; position: number; options: ChoiceSong[] }>;
  /** The format the server read (a CSV may turn out to be a Spotify export). */
  format?: string;
}

type ImportTarget =
  | { type: "favourites" }
  | { type: "playlist-new"; name: string; isPublic?: boolean }
  | { type: "playlist-existing"; playlistId: PlaylistId };

let exportPlaylistsLoaded = false;
let importPlaylistsLoaded = false;
let currentPlan: ImportPlan | undefined;
/** The song chosen for each of the plan's lines to check; null (the default) adds nothing. */
let currentPicks: Array<TrackId | null> = [];
/** The backup text the restore preview was read from: what is restored, whatever the box holds later. */
let previewedBackup: string | undefined;

/** The chosen file's (or a large paste's) text when it is too large for the text box (the box then holds a note). */
let largeContent: string | undefined;
/** The chosen file's name and size, for choosing a format and for the messages; kept when the box is edited. */
let chosenFile: { name: string; size: number } | undefined;
/** Detection waits for typing to pause. */
let detectTimer: ReturnType<typeof setTimeout> | undefined;
const DETECT_DELAY_MS = 300;
/** A foreign file read once (for its lists), kept for the resolve that follows. */
let opened: { content: string; format: ForeignFormat; file: OpenedImport } | undefined;
/** The format the last previewed import was read as, for the summary. */
let readAs: ImportFormat | undefined;

const isForeign = (format: string | undefined): format is ForeignFormat =>
  (FOREIGN_FORMATS as readonly string[]).includes(format ?? "");

function fillSelect(id: string, options: Option[]): void {
  const select = el<HTMLSelectElement>(id);
  select.replaceChildren(
    ...options.map((option) => {
      const node = document.createElement("option");
      node.value = option.value;
      node.textContent = option.label;
      return node;
    }),
  );
}

/** What will be imported: the large file kept aside, else the box. */
function importContent(): string {
  return largeContent ?? el<HTMLTextAreaElement>("ie-import-content").value;
}

/** The format to read the content as: the select's choice, else its content, else the file's extension. */
function importFormat(content: string): ImportFormat | undefined {
  return chosenFormat(el<HTMLSelectElement>("ie-import-format").value, content, chosenFile?.name);
}

/** Wire up the import/export view. Call once on load. */
export function initImportExportView(): void {
  fillSelect("ie-import-format", formatOptions());
  for (const radio of document.querySelectorAll('input[name="ie-source"]')) {
    radio.addEventListener("change", onExportSourceChange);
  }
  for (const radio of document.querySelectorAll('input[name="ie-target"]')) {
    radio.addEventListener("change", onImportTargetChange);
  }
  el("ie-export").addEventListener("click", () => void onExport());
  el("ie-resolve").addEventListener("click", () => void onResolve());
  el("ie-commit").addEventListener("click", () => void onCommit());
  el<HTMLInputElement>("ie-import-file").addEventListener("change", () => void onFileChosen());
  el("ie-import-content").addEventListener("input", () => {
    // Typing or pasting replaces the text kept aside (the chosen file's name stays).
    largeContent = undefined;
    resetImportPreview();
    if (detectTimer !== undefined) clearTimeout(detectTimer);
    detectTimer = setTimeout(onEdited, DETECT_DELAY_MS);
  });
  el("ie-import-format").addEventListener("change", () => {
    resetImportPreview();
    refreshDetection();
  });
  el("ie-import-list").addEventListener("change", resetImportPreview);
}

/** After typing pauses: hold a large paste aside, then detect again. */
function onEdited(): void {
  detectTimer = undefined;
  const box = el<HTMLTextAreaElement>("ie-import-content");
  const edit = afterEdit(box.value, chosenFile?.name);
  largeContent = edit.large;
  if (edit.note !== undefined) box.value = edit.note;
  refreshDetection();
}

/** Show the line under the format select (as text), or hide it. */
function showRecognised(said: RecognisedLine | undefined): void {
  const line = el("ie-import-recognised");
  line.hidden = said === undefined;
  line.textContent = said?.text ?? "";
  line.classList.toggle("error", said?.error === true);
}

/** Say what the content is read as, and offer the lists of a file that holds several. */
function refreshDetection(): void {
  const content = importContent();
  const { format, line } = recognition(el<HTMLSelectElement>("ie-import-format").value, content, chosenFile?.name);
  showRecognised(line);
  let options: Option[] = [];
  if (isForeign(format)) {
    try {
      opened = { content, format, file: openForeign(content, format) };
      options = listOptions(opened.file.lists, opened.file.all, format, opened.file.library);
    } catch (error) {
      opened = undefined;
      showRecognised({ text: (error as Error).message, error: true });
    }
  } else {
    opened = undefined;
  }
  fillSelect("ie-import-list", options);
  el("ie-import-list-field").hidden = options.length === 0;
}

/** Wait until the page has painted what was just set. */
function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => setTimeout(resolve, 0));
    // A page in the background gets no frames: go on anyway.
    setTimeout(resolve, 100);
  });
}

/** Drop the import preview: what it showed no longer matches the input or target. */
function resetImportPreview(): void {
  currentPlan = undefined;
  currentPicks = [];
  previewedBackup = undefined;
  el("ie-import-preview").hidden = true;
  setStep("import-steps", 0);
}

// --- Export ----------------------------------------------------------------

function exportSource(): string {
  return (
    document.querySelector<HTMLInputElement>('input[name="ie-source"]:checked')
      ?.value ?? "favourite-tracks"
  );
}

function onExportSourceChange(): void {
  const source = exportSource();
  el("ie-export-playlist-fields").hidden = source !== "playlist";
  // A backup is always JSON, so lock the format for the account source.
  const format = el<HTMLSelectElement>("ie-export-format");
  if (source === "account") {
    format.value = "json";
    format.disabled = true;
  } else {
    format.disabled = false;
  }
  if (source === "playlist") {
    void loadPlaylists("ie-export-playlist-select", () => {
      exportPlaylistsLoaded = true;
    }, exportPlaylistsLoaded);
  }
}

async function onExport(): Promise<void> {
  const button = el<HTMLButtonElement>("ie-export");
  const errorNode = el("ie-export-error");
  const resultNode = el("ie-export-result");
  showError(errorNode, undefined);
  showError(resultNode, undefined);

  const source = exportSourceBody();
  if (source === undefined) {
    showError(errorNode, "Choose a playlist to export.");
    return;
  }
  const format = el<HTMLSelectElement>("ie-export-format").value;

  button.disabled = true;
  button.textContent = "Exporting...";
  try {
    const body: Record<string, unknown> = { source };
    if (source.type !== "account") {
      body["format"] = format;
    }
    let filename: string;
    if (source.type === "all-playlists") {
      // The server zips one file per playlist; save the archive as it comes.
      const result = await apiDownload("POST", "/api/export", body, "qobuz-playlists.zip");
      filename = result.filename;
      download(filename, result.blob);
    } else {
      const result = await api<ExportResponse>("POST", "/api/export", body);
      filename = result.filename;
      download(filename, result.content);
    }
    resultNode.hidden = false;
    resultNode.textContent = `Downloaded ${filename}.`;
  } catch (error) {
    showError(errorNode, (error as Error).message);
  } finally {
    button.disabled = false;
    button.textContent = "Export & download";
  }
}

function exportSourceBody():
  | {
      type:
        | "favourite-tracks"
        | "favourite-albums"
        | "favourite-artists"
        | "account"
        | "all-playlists";
    }
  | { type: "playlist"; playlistId: PlaylistId }
  | undefined {
  const source = exportSource();
  if (source === "playlist") {
    const value = el<HTMLSelectElement>("ie-export-playlist-select").value;
    if (value === "") {
      return undefined;
    }
    return { type: "playlist", playlistId: value as PlaylistId };
  }
  return { type: source as "favourite-tracks" };
}

/** Trigger a browser download of text content or a received file. */
function download(filename: string, content: string | Blob): void {
  const blob =
    typeof content === "string"
      ? new Blob([content], { type: "application/octet-stream" })
      : content;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

// --- Import ----------------------------------------------------------------

function importTarget(): string {
  return (
    document.querySelector<HTMLInputElement>('input[name="ie-target"]:checked')
      ?.value ?? "favourites"
  );
}

function onImportTargetChange(): void {
  const target = importTarget();
  el("ie-import-new-fields").hidden = target !== "playlist-new";
  el("ie-import-existing-fields").hidden = target !== "playlist-existing";
  if (target === "playlist-existing") {
    void loadPlaylists("ie-import-playlist-select", () => {
      importPlaylistsLoaded = true;
    }, importPlaylistsLoaded);
  }
  // Reset any preview: the plan no longer matches the new target's kind.
  resetImportPreview();
}

async function onFileChosen(): Promise<void> {
  const input = el<HTMLInputElement>("ie-import-file");
  const file = input.files?.[0];
  if (file === undefined) {
    return;
  }
  if (detectTimer !== undefined) clearTimeout(detectTimer);
  detectTimer = undefined;
  showRecognised({ text: readingLine(file.name), error: false });
  await nextPaint();
  const bytes = new Uint8Array(await file.arrayBuffer());
  // Another file chosen while this one was read: that one's read takes over.
  if (input.files?.[0] !== file) return;
  const text = decodeImportBytes(bytes);
  chosenFile = { name: file.name, size: file.size };
  if (file.size > SHOWN_LIMIT) {
    largeContent = text;
    el<HTMLTextAreaElement>("ie-import-content").value = largeFileNote(file.name, file.size);
  } else {
    largeContent = undefined;
    el<HTMLTextAreaElement>("ie-import-content").value = text;
  }
  resetImportPreview();
  refreshDetection();
}

async function onResolve(): Promise<void> {
  const button = el<HTMLButtonElement>("ie-resolve");
  const errorNode = el("ie-import-error");
  showError(errorNode, undefined);
  showError(el("ie-commit-result"), undefined);
  showError(el("ie-commit-error"), undefined);
  currentPlan = undefined;
  currentPicks = [];
  previewedBackup = undefined;
  if (detectTimer !== undefined) {
    // Typing has not paused yet: settle what is held and what is offered first.
    clearTimeout(detectTimer);
    onEdited();
  }

  const content = largeContent ?? importContent().trim();
  if (content.trim().length === 0) {
    showError(errorNode, "Paste some content or choose a file first.");
    return;
  }
  const target = importTarget();

  // Restoring a backup skips the resolve/plan flow: its ids are already known.
  if (target === "account") {
    renderRestorePreview(content, errorNode);
    return;
  }

  const format = importFormat(content);
  if (format === undefined) {
    showError(errorNode, "Choose a format, or a file with a known extension.");
    return;
  }
  const decided = requestFor({
    format,
    kind: kindForTarget(target),
    content,
    list: el<HTMLSelectElement>("ie-import-list").value,
    open: () =>
      opened?.content === content && opened.format === format
        ? opened.file
        : openForeign(content, format as ForeignFormat),
  });
  if ("error" in decided) {
    showError(errorNode, decided.error);
    return;
  }

  button.disabled = true;
  button.textContent = "Resolving...";
  try {
    readAs = format;
    const plan = await api<ImportPlan>("POST", "/api/import/resolve", decided.request);
    const toCheck = plan.toCheck ?? [];
    currentPlan = { kind: plan.kind, matched: plan.matched, unmatched: plan.unmatched, toCheck };
    currentPicks = toCheck.map(() => null);
    renderPlan(plan);
  } catch (error) {
    showError(errorNode, (error as Error).message);
  } finally {
    button.disabled = false;
    button.textContent = "Preview import";
  }
}

/** Show a plan: how many matched, the lines to choose a song for, and which entries did not match. */
function renderPlan(plan: ImportPlan): void {
  el("ie-import-preview").hidden = false;
  setStep("import-steps", 1);
  const toCheck = plan.toCheck ?? [];
  const total = plan.matched.length + toCheck.length + plan.unmatched.length;
  // How the matches were found: an id or ISRC is exact; a search can misfire.
  const byMethod = { id: 0, isrc: 0, search: 0 };
  for (const item of plan.matched) {
    byMethod[item.via ?? "search"] += 1;
  }
  const how = [
    byMethod.id > 0 ? `${byMethod.id} by Qobuz id` : undefined,
    byMethod.isrc > 0 ? `${byMethod.isrc} by ISRC` : undefined,
    byMethod.search > 0 ? `${byMethod.search} by artist and title` : undefined,
  ].filter((part) => part !== undefined);
  const source =
    plan.format === "spotify"
      ? "Read as a Spotify (Exportify) export. "
      : readAs !== undefined && isForeign(readAs)
        ? `Read as ${IMPORT_FORMAT_LABELS[readAs]}. `
        : "";
  el("ie-import-summary").textContent =
    `${source}Matched ${plan.matched.length} of ${total} ${plan.kind}` +
    (how.length > 0 ? ` (${how.join(", ")})` : "") +
    (toCheck.length > 0 ? `; ${toCheck.length} to check` : "") +
    ".";

  // A title alone is anybody's song: nothing is chosen for these lines until the user does.
  const check = el("ie-import-check");
  check.textContent = "";
  check.hidden = toCheck.length === 0;
  if (toCheck.length > 0) {
    check.append(
      choiceList(
        toCheck.map((line, index) => ({
          song: line.label,
          why: "Only a title was given.",
          options: line.options,
          onChange: (choice) => {
            currentPicks[index] = choice ?? null;
            updateCommitButton();
          },
        })),
        {
          heading: `${toCheck.length} to check`,
          hint: "Nothing is added for these lines until you choose a song.",
          leaveOut: "Don't add",
        },
      ),
    );
  }

  const unmatched = el("ie-import-unmatched");
  if (plan.unmatched.length === 0) {
    unmatched.hidden = true;
    unmatched.textContent = "";
  } else {
    unmatched.hidden = false;
    unmatched.textContent = `Not found: ${plan.unmatched.join(", ")}`;
  }

  updateCommitButton();
}

/** Name what the import would write: the matched items and the songs picked so far. */
function updateCommitButton(): void {
  const plan = currentPlan;
  if (plan === undefined) {
    return;
  }
  const picked = currentPicks.filter((pick) => pick !== null).length;
  const writes = plan.matched.length + picked;
  const commit = el<HTMLButtonElement>("ie-commit");
  commit.disabled = writes === 0;
  commit.textContent =
    writes === 0
      ? "Nothing to import"
      : picked === 0
        ? `Import ${plan.matched.length} matched ${plan.kind}`
        : `Import ${writes} ${plan.kind} (${picked} you chose)`;
}

/** Preview a backup restore by reading its counts from the JSON client-side. */
function renderRestorePreview(content: string, errorNode: HTMLElement): void {
  let counts: string;
  try {
    const data = JSON.parse(content) as {
      favourites?: { tracks?: unknown[]; albums?: unknown[]; artists?: unknown[] };
      playlists?: unknown[];
    };
    if (data.favourites === undefined) {
      throw new Error("not a backup");
    }
    counts =
      `${data.favourites.tracks?.length ?? 0} favourite tracks, ` +
      `${data.favourites.albums?.length ?? 0} albums, ` +
      `${data.favourites.artists?.length ?? 0} artists, ` +
      `${data.playlists?.length ?? 0} playlists`;
  } catch {
    showError(errorNode, "This does not look like a crosstune backup.");
    return;
  }
  currentPlan = undefined;
  previewedBackup = content;
  el("ie-import-preview").hidden = false;
  setStep("import-steps", 1);
  el("ie-import-summary").textContent = `Backup contains ${counts}.`;
  const check = el("ie-import-check");
  check.hidden = true;
  check.textContent = "";
  const unmatched = el("ie-import-unmatched");
  unmatched.hidden = true;
  unmatched.textContent = "";
  const commit = el<HTMLButtonElement>("ie-commit");
  commit.disabled = false;
  commit.textContent = "Restore backup";
}

async function onCommit(): Promise<void> {
  const button = el<HTMLButtonElement>("ie-commit");
  const errorNode = el("ie-commit-error");
  const resultNode = el("ie-commit-result");
  showError(errorNode, undefined);
  showError(resultNode, undefined);

  const target = importTarget();
  button.disabled = true;
  const original = button.textContent;
  button.textContent = "Working...";
  try {
    if (target === "account") {
      const content = previewedBackup;
      if (content === undefined) {
        return;
      }
      const result = await api<{
        favouriteTracks: number;
        favouriteAlbums: number;
        favouriteArtists: number;
        playlists: Array<{ name: string; missing: unknown[] }>;
        followed?: number;
      }>("POST", "/api/restore", { content });
      resultNode.hidden = false;
      resultNode.textContent =
        `Restored ${result.favouriteTracks} favourite tracks, ` +
        `${result.favouriteAlbums} albums, ${result.favouriteArtists} artists, ` +
        `and ${result.playlists.length} playlists.` +
        result.playlists
          .filter((p) => p.missing.length > 0)
          .map((p) => ` "${p.name}": ${p.missing.length} songs did not arrive.`)
          .join("") +
        (result.followed !== undefined && result.followed > 0
          ? ` ${result.followed} followed playlists not restored: a backup lists them by name only.`
          : "");
    } else {
      if (currentPlan === undefined) {
        return;
      }
      const commitTarget = commitTargetBody(target);
      if (commitTarget === undefined) {
        showError(errorNode, "Choose a destination playlist.");
        return;
      }
      const result = await api<{ written: number; skipped?: number; playlist?: { name: string } }>(
        "POST",
        "/api/import/commit",
        { plan: currentPlan, picks: currentPicks, target: commitTarget },
      );
      const skipped = result.skipped ?? 0;
      resultNode.hidden = false;
      resultNode.textContent =
        (result.playlist !== undefined
          ? `Created "${result.playlist.name}" with ${result.written} tracks.`
          : `Imported ${result.written} items.`) +
        (skipped > 0 ? ` ${skipped} ${skipped === 1 ? "line" : "lines"} to check left out.` : "");
    }
    el("ie-import-preview").hidden = true;
    setStep("import-steps", 3);
    currentPlan = undefined;
    currentPicks = [];
    previewedBackup = undefined;
    // Imported: nothing is left unsaved (the page asks about a typed import before reloading).
    el<HTMLTextAreaElement>("ie-import-content").value = "";
    el<HTMLInputElement>("ie-import-file").value = "";
    largeContent = undefined;
    chosenFile = undefined;
    refreshDetection();
  } catch (error) {
    showError(errorNode, (error as Error).message);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

function commitTargetBody(target: string): ImportTarget | undefined {
  if (target === "playlist-new") {
    const name = el<HTMLInputElement>("ie-import-playlist-name").value.trim();
    const isPublic = el<HTMLInputElement>("ie-import-playlist-public").checked;
    return { type: "playlist-new", name: name.length > 0 ? name : "Imported", isPublic };
  }
  if (target === "playlist-existing") {
    const value = el<HTMLSelectElement>("ie-import-playlist-select").value;
    if (value === "") {
      return undefined;
    }
    return { type: "playlist-existing", playlistId: value as PlaylistId };
  }
  // favourites, favourite-albums and favourite-artists all route by plan kind.
  return { type: "favourites" };
}

function kindForTarget(target: string): "tracks" | "albums" | "artists" {
  if (target === "favourite-albums") return "albums";
  if (target === "favourite-artists") return "artists";
  return "tracks";
}

// --- Shared ----------------------------------------------------------------

/** Populate a playlist <select> once, mirroring the other views. */
async function loadPlaylists(
  selectId: string,
  markLoaded: () => void,
  alreadyLoaded: boolean,
): Promise<void> {
  if (alreadyLoaded) {
    return;
  }
  const select = el<HTMLSelectElement>(selectId);
  try {
    const { playlists } = await api<{ playlists: Playlist[] }>("GET", "/api/playlists");
    select.textContent = "";
    if (playlists.length === 0) {
      select.appendChild(new Option("You have no playlists", ""));
      return;
    }
    for (const playlist of playlists) {
      const label =
        playlist.trackCount === undefined
          ? playlist.name
          : `${playlist.name} (${playlist.trackCount} tracks)`;
      select.appendChild(new Option(label, String(playlist.id)));
    }
    markLoaded();
  } catch {
    select.textContent = "";
    select.appendChild(new Option("Could not load playlists", ""));
  }
}
