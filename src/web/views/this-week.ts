/**
 * The "This week" panel at the top of the Jobs page: what the scheduled
 * passes did in the last 7 days (GET /api/jobs/digest). Hidden until it has
 * its first answer, and left hidden when the load fails: the page works
 * without it. The words are src/ui/digest-view.ts; everything is text.
 */

import type { Digest, DigestRow } from "../../jobs/digest.js";
import { foldLabel, FOLD_AFTER, headline, quietLine, rowState, rowText, STATE_WORDS } from "../../ui/digest-view.js";
import { api } from "../api.js";
import { el } from "../dom.js";

/** The ids of a managed playlist's card and a link's card, which a row's name leads to. */
export const jobCardId = (id: string): string => `job-${id}`;
export const linkCardId = (id: string): string => `link-${id}`;

let digest: Digest | undefined;
let request = 0;

/** Ask for the digest and draw it; a failure (or a 404) leaves the panel as it was. */
export async function showThisWeek(): Promise<void> {
  const mine = ++request;
  try {
    const answer = await api<Digest>("GET", "/api/jobs/digest?days=7");
    if (mine !== request) {
      return;
    }
    digest = answer;
  } catch {
    return;
  }
  drawThisWeek();
}

/** Draw the last answer again (a card the rows lead to may have appeared since). */
export function drawThisWeek(): void {
  if (digest === undefined) {
    return;
  }
  el("this-week").hidden = false;
  el("this-week-headline").textContent = headline(digest, navigator.language);
  const body = el("this-week-body");
  body.textContent = "";
  if (digest.totals.passes === 0) {
    return;
  }
  const list = document.createElement("ul");
  list.className = "this-week-rows";
  for (const row of digest.rows) {
    list.appendChild(renderRow(row));
  }
  if (digest.rows.length > FOLD_AFTER) {
    const fold = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = foldLabel(digest.rows.length);
    fold.append(summary, list);
    body.appendChild(fold);
  } else if (digest.rows.length > 0) {
    body.appendChild(list);
  }
  if (digest.quiet > 0) {
    const quiet = document.createElement("p");
    quiet.className = "hint";
    quiet.textContent = quietLine(digest.quiet, digest.rows.length > 0);
    body.appendChild(quiet);
  }
}

function renderRow(row: DigestRow): HTMLElement {
  const item = document.createElement("li");
  const cardId = row.kind === "linked" ? linkCardId(row.id) : jobCardId(row.id);
  const card = document.getElementById(cardId);
  let name: HTMLElement;
  if (card === null) {
    // Deleted since, or not loaded: nothing to lead to.
    name = document.createElement("strong");
  } else {
    const link = document.createElement("a");
    link.href = "#/jobs";
    link.addEventListener("click", (event) => {
      event.preventDefault();
      document.getElementById(cardId)?.scrollIntoView({ block: "center" });
    });
    name = link;
  }
  name.textContent = row.name;
  item.append(name, `: ${rowText(row)}`);
  const word = STATE_WORDS[rowState(row)];
  if (word !== "") {
    const state = document.createElement("span");
    state.className = `managed-badge this-week-state ${rowState(row)}`;
    state.textContent = word;
    item.append(" ", state);
  }
  return item;
}
