/**
 * Settings' "Check everything": runs the doctor's checks on the server and
 * lists what it found, problems first. Everything is shown as text. The last
 * report stays on screen until the page is reloaded or a rerun fails (then the
 * error stands alone); it is a snapshot with its time.
 */

import type { DoctorReport } from "../../cli/doctor.js";
import { errorText, statusWord, summary, visible } from "../../ui/doctor-view.js";
import { api } from "../api.js";
import { el, showError } from "../dom.js";

function line(result: DoctorReport["results"][number]): HTMLLIElement {
  const item = document.createElement("li");
  item.className = `doctor-${result.status}`;
  const word = document.createElement("span");
  word.className = "doctor-word";
  word.textContent = statusWord(result.status);
  const text = document.createElement("span");
  text.textContent = `${result.label}: ${result.detail}`;
  item.append(word, text);
  if (result.fix !== undefined) {
    const fix = document.createElement("span");
    fix.className = "doctor-fix";
    fix.textContent = result.fix;
    item.appendChild(fix);
  }
  return item;
}

function show(report: DoctorReport): void {
  const { shown, skipped } = visible(report.results);
  const status = el("doctor-status");
  status.textContent = `${summary(report)} Checked at ${new Date(report.at).toLocaleTimeString()}.`;
  status.hidden = false;
  const list = el("doctor-list");
  list.replaceChildren(...shown.map(line));
  list.hidden = shown.length === 0;
  el("doctor-skipped-list").replaceChildren(...skipped.map(line));
  el("doctor-skipped-title").textContent = `Not applicable (${skipped.length})`;
  el("doctor-skipped").hidden = skipped.length === 0;
}

/** Take the last report off the screen: a failed rerun must not leave an old list looking current. */
function clear(): void {
  el("doctor-list").replaceChildren();
  el("doctor-list").hidden = true;
  el("doctor-skipped-list").replaceChildren();
  el("doctor-skipped").hidden = true;
}

async function onRun(): Promise<void> {
  const button = el<HTMLButtonElement>("doctor-run");
  const status = el("doctor-status");
  showError(el("doctor-error"), undefined);
  button.disabled = true;
  status.textContent = "Checking...";
  status.hidden = false;
  try {
    show(await api<DoctorReport>("POST", "/api/doctor", {}));
  } catch (error) {
    status.hidden = true;
    status.textContent = "";
    clear();
    showError(el("doctor-error"), errorText((error as Error).message));
  } finally {
    button.disabled = false;
  }
}

/** Wire up the Check everything section. Call once on load. */
export function initDoctorView(): void {
  el("doctor-run").addEventListener("click", () => void onRun());
}
