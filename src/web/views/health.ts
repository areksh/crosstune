/**
 * Library health view: **Check my library** reads the service's library and
 * lists what wants tidying, a section per finding. Three findings have a fix:
 * a playlist of the favourite songs in no playlist, and the albums and the
 * artists rows ticked (added to the favourites, followed). A fix sends only
 * what the page shows as about to be sent, then takes what it sent off the
 * page; the library is not read again. Leaving the view drops the report, its
 * ticks and its buttons. Everything is drawn as text. DOM glue; the wording
 * and decisions live in src/ui/health-view.ts and the report in
 * src/features/health.ts.
 */

import { publicDefault } from "../defaults.js";
import type { HealthReport } from "../../features/health.js";
import type { PlaylistId, TrackId } from "../../services/ids.js";
import {
  afterFix,
  canSaveOrphans,
  confirmQuestion,
  createdLine,
  doubleLine,
  FINDINGS,
  fixLabel,
  fixRows,
  followedLine,
  headline,
  moreLine,
  ORPHANS_NOT_OFFERED,
  resultLine,
  sectionTitle,
  tickedIds,
  twinLine,
  unreadLine,
  type FindingKey,
  type FixKind,
} from "../../ui/health-view.js";
import { routeHash } from "../../ui/routes.js";
import { songLine } from "../../ui/song-line.js";
import { api, type Playlist } from "../api.js";
import { openDialog } from "../dialog.js";
import { el, showError } from "../dom.js";
import { combineOn } from "../library.js";
import { isViewShown, VIEW_SHOWN } from "../route-state.js";

/** Bumped by each check and on leaving the view: what lands for an older one is not drawn. */
let request = 0;
/** The report on screen; its totals follow the fixes made from it. */
let held: HealthReport | undefined;
let checking = false;
/** Fixes being sent: **Check my library** waits for them. */
let sending = 0;

/** Wire up the health view. Call once on load. */
export function initHealthView(): void {
  el("health-run").addEventListener("click", () => {
    showError(el("health-result"), undefined);
    void run();
  });
  window.addEventListener(VIEW_SHOWN, () => {
    if (!isViewShown("health")) {
      clear();
    }
  });
}

function syncRunButton(): void {
  el<HTMLButtonElement>("health-run").disabled = checking || sending > 0;
}

/** Drop the report and everything drawn from it; a check in flight will not draw. */
function clear(): void {
  request += 1;
  held = undefined;
  checking = false;
  syncRunButton();
  el("health-headline").textContent = "";
  el("health-body").textContent = "";
  el("health-body").removeAttribute("aria-busy");
  for (const id of ["health-error", "health-result", "health-unread", "health-followed"]) {
    showError(el(id), undefined);
  }
}

async function run(): Promise<void> {
  const mine = (request += 1);
  showError(el("health-error"), undefined);
  checking = true;
  syncRunButton();
  el("health-headline").textContent = "Counting...";
  el("health-body").setAttribute("aria-busy", "true");
  try {
    const report = await api<HealthReport>("POST", "/api/health", {});
    if (mine === request) {
      render(report);
    }
  } catch (error) {
    if (mine === request) {
      held = undefined;
      el("health-headline").textContent = "";
      el("health-body").textContent = "";
      showError(el("health-unread"), undefined);
      showError(el("health-followed"), undefined);
      showError(el("health-error"), (error as Error).message);
    }
  } finally {
    if (mine === request) {
      checking = false;
      syncRunButton();
      el("health-body").removeAttribute("aria-busy");
    }
  }
}

function render(report: HealthReport): void {
  held = report;
  el("health-headline").textContent = headline(report);
  const unread = el("health-unread");
  unread.textContent = "";
  unread.hidden = report.unread.length === 0;
  if (report.unread.length > 0) {
    const line = document.createElement("p");
    line.textContent = unreadLine(report.unread);
    unread.append(line, namesList(report.unread.map((one) => one.name)));
  }
  const followed = el("health-followed");
  followed.textContent = "";
  const line = followedLine(report);
  followed.hidden = line === "";
  if (line !== "") {
    const text = document.createElement("p");
    text.textContent = line;
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "The playlists you follow";
    details.append(summary, namesList(report.followed.items.map((one) => one.name)));
    const more = moreLine(report.followed.total, report.followed.items.length);
    if (more !== "") {
      details.append(note(more));
    }
    followed.append(text, details);
  }
  const body = el("health-body");
  body.textContent = "";
  for (const key of FINDINGS) {
    if (report[key].total > 0) {
      body.appendChild(section(report, key));
    }
  }
}

function namesList(names: readonly string[]): HTMLUListElement {
  const list = document.createElement("ul");
  for (const name of names) {
    const item = document.createElement("li");
    item.textContent = name;
    list.appendChild(item);
  }
  return list;
}

function section(report: HealthReport, key: FindingKey): HTMLElement {
  const node = document.createElement("section");
  node.className = "stats-section health-section";
  const finding = report[key];
  const title = document.createElement("h2");
  title.textContent = sectionTitle(key, finding.total);
  node.append(title);
  if (key === "partAlbums" || key === "unfollowedArtists") {
    tickedSection(node, title, report, key, key === "partAlbums" ? "albums" : "artists");
    return node;
  }
  const list = document.createElement("ul");
  list.className = "health-list";
  for (const row of rows(report, key)) {
    const item = document.createElement("li");
    item.append(...row);
    list.appendChild(item);
  }
  node.append(list);
  const more = moreLine(finding.total, finding.items.length);
  if (more !== "") {
    node.appendChild(note(more));
  }
  if (key === "orphans") {
    node.appendChild(canSaveOrphans(report) ? orphansControls(node, report.orphans.trackIds) : note(ORPHANS_NOT_OFFERED));
  }
  return node;
}

/** What each item of a finding without tick boxes shows, as nodes (text, or a link to a playlist). */
function rows(report: HealthReport, key: Exclude<FindingKey, "partAlbums" | "unfollowedArtists">): (string | Node)[][] {
  switch (key) {
    case "orphans":
      return report.orphans.items.map((one) => [songLine(one)]);
    case "quietArtists":
      return report.quietArtists.items.map((one) => [one.name]);
    case "doubleAlbums":
      return report.doubleAlbums.items.map((one) => [doubleLine(one)]);
    case "emptyPlaylists":
      return report.emptyPlaylists.items.map((one) => [playlistLink(one.id, one.name)]);
    case "twinPlaylists":
      return report.twinPlaylists.items.map((one) => {
        const compare = document.createElement("a");
        compare.href = routeHash({ kind: "new", tool: "combine" });
        compare.textContent = "Compare in Combine";
        compare.addEventListener("click", (event) => {
          event.preventDefault();
          combineOn([one.a.id, one.b.id]);
        });
        return [twinLine(one), " ", playlistLink(one.a.id, `Open ${one.a.name}`), " ", playlistLink(one.b.id, `Open ${one.b.name}`), " ", compare];
      });
  }
}

function playlistLink(id: PlaylistId, text: string): HTMLAnchorElement {
  const link = document.createElement("a");
  link.href = routeHash({ kind: "playlist", id });
  link.textContent = text;
  return link;
}

function note(text: string): HTMLElement {
  const node = document.createElement("p");
  node.className = "hint";
  node.textContent = text;
  return node;
}

/** A finding the page has gone through: its new total, for the headline. */
function lowerTotal(key: FindingKey, total: number): void {
  if (held !== undefined) {
    held[key].total = total;
    el("health-headline").textContent = headline(held);
  }
}

/**
 * The albums or the artists finding: a tick box per row that can be sent,
 * and a button that sends the rows ticked (after asking), then takes them off.
 */
function tickedSection(
  node: HTMLElement,
  title: HTMLElement,
  report: HealthReport,
  key: "partAlbums" | "unfollowedArtists",
  kind: FixKind,
): void {
  let state = { total: report[key].total, rows: fixRows(report, kind) };
  const ticks = new Set(state.rows.flatMap((row) => (row.ticked && row.id !== undefined ? [row.id] : [])));
  const items = new Map<string, HTMLLIElement>();
  const list = document.createElement("ul");
  list.className = "health-list health-ticks";
  const button = document.createElement("button");
  button.type = "button";
  let busy = false;
  const syncButton = (): void => {
    const ticked = tickedIds(state.rows, ticks).length;
    button.textContent = fixLabel(kind, ticked);
    button.disabled = busy || ticked === 0;
  };
  for (const row of state.rows) {
    const item = document.createElement("li");
    const id = row.id;
    if (id === undefined) {
      item.textContent = row.line;
    } else {
      const label = document.createElement("label");
      label.className = "checkbox health-tick";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = row.ticked;
      box.addEventListener("change", () => {
        if (box.checked) {
          ticks.add(id);
        } else {
          ticks.delete(id);
        }
        syncButton();
      });
      label.append(box, row.line);
      item.append(label);
      items.set(id, item);
    }
    list.appendChild(item);
  }
  const more = note(moreLine(state.total, state.rows.length));
  more.hidden = more.textContent === "";
  const box = document.createElement("div");
  box.className = "health-save";
  const error = document.createElement("p");
  error.className = "error";
  error.hidden = true;
  syncButton();
  button.addEventListener("click", () => {
    void (async () => {
      const mine = request;
      showError(error, undefined);
      const ids = tickedIds(state.rows, ticks);
      if (ids.length === 0) {
        return;
      }
      const ok = await openDialog({
        title: fixLabel(kind, ids.length),
        body: [confirmQuestion(kind, ids.length)],
        confirm: kind === "albums" ? "Add" : "Follow",
      });
      if (!ok || mine !== request) {
        return;
      }
      busy = true;
      sending += 1;
      syncButton();
      syncRunButton();
      try {
        const { added } = await api<{ added: number }>(
          "POST",
          "/api/health/apply",
          kind === "albums" ? { type: "favourite-albums", albumIds: ids } : { type: "follow-artists", artistIds: ids },
        );
        if (mine !== request) {
          return;
        }
        const after = afterFix(state, ids);
        state = { total: after.total, rows: after.rows };
        for (const id of ids) {
          items.get(id)?.remove();
          items.delete(id);
          ticks.delete(id);
        }
        title.textContent = sectionTitle(key, state.total);
        more.textContent = moreLine(state.total, state.rows.length);
        more.hidden = more.textContent === "";
        if (state.rows.length === 0) {
          node.remove();
        }
        lowerTotal(key, state.total);
        showError(el("health-result"), resultLine(kind, added, ids.length, after.rest));
      } catch (failure) {
        if (mine === request) {
          showError(error, (failure as Error).message);
        }
      } finally {
        busy = false;
        sending -= 1;
        syncButton();
        syncRunButton();
      }
    })();
  });
  box.append(button, error);
  node.append(list, more, box);
}

/** The save controls: a name, a public tick and a button, through /api/commit. */
function orphansControls(node: HTMLElement, trackIds: readonly TrackId[]): HTMLElement {
  const box = document.createElement("div");
  box.className = "health-save";
  const nameField = document.createElement("label");
  nameField.className = "field field-inline";
  const label = document.createElement("span");
  label.textContent = "Name";
  const name = document.createElement("input");
  name.type = "text";
  name.value = "Favourites in no playlist";
  nameField.append(label, name);
  const publicTick = document.createElement("label");
  publicTick.className = "checkbox";
  const isPublic = document.createElement("input");
  isPublic.type = "checkbox";
  // Made in code, so the saved default is applied here (the page fills only what the markup holds).
  isPublic.checked = publicDefault();
  publicTick.append(isPublic, " Public");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Create playlist";
  const error = document.createElement("p");
  error.className = "error";
  error.hidden = true;
  button.addEventListener("click", () => {
    void (async () => {
      const mine = request;
      showError(error, undefined);
      const text = name.value.trim();
      if (text === "") {
        showError(error, "Enter a name for the new playlist.");
        return;
      }
      button.disabled = true;
      button.textContent = "Saving...";
      sending += 1;
      syncRunButton();
      try {
        const done = await api<{ playlist?: Playlist; added: TrackId[] }>("POST", "/api/commit", {
          tool: "health",
          target: { type: "new", name: text, isPublic: isPublic.checked },
          trackIds,
        });
        if (mine !== request) {
          return;
        }
        // Made once: the section goes, so it cannot be made again from this report.
        node.remove();
        lowerTotal("orphans", 0);
        showError(el("health-result"), createdLine(done.playlist?.name ?? text, done.added.length));
      } catch (failure) {
        if (mine === request) {
          showError(error, (failure as Error).message);
        }
        button.disabled = false;
        button.textContent = "Create playlist";
      } finally {
        sending -= 1;
        syncRunButton();
      }
    })();
  });
  box.append(nameField, publicTick, button, error);
  return box;
}
