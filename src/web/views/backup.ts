/**
 * Settings' scheduled backup: the folder, how many to keep and when, and what
 * the last run did. The server owns the folder and the files; the folder is
 * shown as text.
 */

import type { BackupConfig, BackupOutcome, BackupState } from "../../backup/model.js";
import { describeOutcome } from "../../backup/plan.js";
import { configFrom, stateLines } from "../../ui/backup-view.js";
import { api } from "../api.js";
import { openDialog } from "../dialog.js";
import { el, showError } from "../dom.js";
import { VIEW_SHOWN } from "../route-state.js";

interface BackupResponse {
  backup: BackupConfig | null;
  state?: BackupState | null;
  problems?: string[];
}

let running = false;

function setLines(list: HTMLElement, lines: readonly string[]): void {
  list.replaceChildren();
  for (const text of lines) {
    const item = document.createElement("li");
    item.textContent = text;
    list.appendChild(item);
  }
  list.hidden = lines.length === 0;
}

function clearMessages(): void {
  showError(el("backup-error"), undefined);
  const result = el("backup-result");
  result.textContent = "";
  result.hidden = true;
}

function showWeekday(): void {
  el("backup-weekday-field").hidden = el<HTMLSelectElement>("backup-every").value !== "week";
}

function showButtons(isSet: boolean): void {
  el<HTMLButtonElement>("backup-off").hidden = !isSet;
  const run = el<HTMLButtonElement>("backup-run");
  run.hidden = !isSet;
  run.disabled = running;
}

function showState(state: BackupState | null | undefined, isSet: boolean): void {
  setLines(el("backup-state"), isSet ? stateLines(state ?? null, new Date()) : []);
}

function fill(config: BackupConfig | null): void {
  if (config === null) {
    return;
  }
  el<HTMLInputElement>("backup-directory").value = config.directory;
  el<HTMLInputElement>("backup-keep").value = String(config.keep);
  el<HTMLSelectElement>("backup-every").value = config.schedule.every;
  el<HTMLInputElement>("backup-at").value = config.schedule.at;
  if (config.schedule.every === "week") {
    el<HTMLSelectElement>("backup-weekday").value = String(config.schedule.weekday);
  }
  showWeekday();
}

async function load(): Promise<void> {
  clearMessages();
  try {
    const read = await api<BackupResponse>("GET", "/api/backup");
    setLines(el("backup-problems"), read.problems ?? []);
    fill(read.backup);
    showButtons(read.backup !== null);
    showState(read.state, read.backup !== null);
  } catch (error) {
    // Show no state that could not be confirmed.
    setLines(el("backup-problems"), []);
    setLines(el("backup-state"), []);
    showButtons(false);
    showError(el("backup-error"), (error as Error).message);
  }
}

async function onSave(): Promise<void> {
  const button = el<HTMLButtonElement>("backup-save");
  clearMessages();
  button.disabled = true;
  try {
    const body = configFrom({
      directory: el<HTMLInputElement>("backup-directory").value,
      keep: el<HTMLInputElement>("backup-keep").value,
      every: el<HTMLSelectElement>("backup-every").value,
      weekday: el<HTMLSelectElement>("backup-weekday").value,
      at: el<HTMLInputElement>("backup-at").value,
    });
    const saved = await api<BackupResponse>("PUT", "/api/backup", body);
    fill(saved.backup);
    showButtons(saved.backup !== null);
    await load();
    const result = el("backup-result");
    result.textContent = "Saved.";
    result.hidden = false;
  } catch (error) {
    showError(el("backup-error"), (error as Error).message);
  } finally {
    button.disabled = false;
  }
}

async function onOff(): Promise<void> {
  const confirmed = await openDialog({
    title: "Turn off the scheduled backup?",
    body: ["crosstune will stop backing up. The files already in the folder stay where they are."],
    confirm: "Turn off",
    danger: true,
  });
  if (!confirmed) {
    return;
  }
  clearMessages();
  try {
    await api<BackupResponse>("POST", "/api/backup/off", {});
    el<HTMLInputElement>("backup-directory").value = "";
    showButtons(false);
    showState(null, false);
  } catch (error) {
    showError(el("backup-error"), (error as Error).message);
  }
}

async function onRun(): Promise<void> {
  clearMessages();
  running = true;
  showButtons(true);
  try {
    const { outcome, state } = await api<{ outcome: BackupOutcome; state: BackupState | null }>("POST", "/api/backup/run", {});
    const result = el("backup-result");
    result.style.whiteSpace = "pre-line";
    result.textContent = describeOutcome(outcome).join("\n") || "Nothing to back up.";
    result.hidden = false;
    showState(state, true);
  } catch (error) {
    showError(el("backup-error"), (error as Error).message);
  } finally {
    running = false;
    showButtons(true);
  }
}

/** Wire up the scheduled backup section. Call once on load. */
export function initBackupView(): void {
  el("backup-every").addEventListener("change", showWeekday);
  el("backup-save").addEventListener("click", () => void onSave());
  el("backup-off").addEventListener("click", () => void onOff());
  el("backup-run").addEventListener("click", () => void onRun());
  showWeekday();
  window.addEventListener(VIEW_SHOWN, (event) => {
    if ((event as CustomEvent<string>).detail === "accounts") {
      void load();
    }
  });
}
