/**
 * App shell: the frame (top bar and library sidebar), and hash-based routing.
 *
 * Each view is a section in the page, shown by the URL hash (src/ui/routes.ts:
 * "#/" is the library, "#/p/<id>" a playlist, "#/p/<id>/repeats" a tool on it,
 * "#/new/artists" a tool that starts a playlist; see src/web/hosting.ts), so views are
 * linkable and the back button works; old addresses are sent to their new
 * homes. Each view module wires its own controls once on load. This is DOM
 * glue; the logic it drives lives in tested modules.
 */

import type { AccountView } from "../accounts/accounts.js";
import { SERVICE_LABELS } from "../services/names.js";
import { api } from "./api.js";
import { askAboutArtwork, initArtworkToggle } from "./artwork.js";
import { initAsk } from "./ask.js";
import { el } from "./dom.js";
import { applyPrefill } from "./prefill.js";
import { parseRoute, redirectFor, viewOf, type Route } from "../ui/routes.js";
import { initLibrary, markActive, refreshLibrary } from "./library.js";
import { chooseTab, currentTab, initShell, TAB_CHANGED } from "./shell.js";
import type { Tab } from "../ui/library.js";
import { prepareHosting, reloadHere, showHosting } from "./hosting.js";
import { VIEW_SHOWN } from "./route-state.js";
import { initFavouritesView } from "./playlist-page.js";
import { attentionBadge, linkAttention } from "../sync/wording.js";
import { accountNotices, linkNotices, showNotices, type Notice } from "./notices.js";
import {
  chosenService,
  connectedServices,
  preferredService,
  rememberedService,
  rememberService,
  setConnectedServices,
  settleServices,
  workingService,
} from "./service.js";
import { serviceToRemember } from "../ui/defaults.js";
import { initDefaults } from "./defaults.js";
import { workingNotice } from "../ui/working-service.js";
import { initPlayer } from "./player/bar.js";
import { initAccountsView } from "./views/accounts.js";
import { initBackupView } from "./views/backup.js";
import { initDoctorView } from "./views/doctor.js";
import { initNotificationsView } from "./views/notifications.js";
import { initSettingsView } from "./views/settings.js";
import { initDefaultsSettings } from "./views/defaults-settings.js";
import { initLastfmSettings } from "./views/lastfm-settings.js";
import { initListenbrainzSettings } from "./views/listenbrainz-settings.js";
import { initMusicbrainzSettings } from "./views/musicbrainz-settings.js";
import { initCacheSettings } from "./views/cache-settings.js";
import { initPreferencesSettings } from "./views/preferences-settings.js";
import { loadSettings } from "./never.js";
import { initAlbumsView } from "./views/albums.js";
import { initCombineView } from "./views/combine.js";
import { initCompareView } from "./views/compare.js";
import { initDeduplicateView } from "./views/deduplicate.js";
import { initHealthView } from "./views/health.js";
import { initHistoryView, initLastChange } from "./views/history.js";
import { initHomeView } from "./views/home.js";
import { initImportExportView } from "./views/import-export.js";
import { fetchLinks, initLinksView, LINKS_CHANGED, servicesKnown as linksServicesKnown, type LinksList } from "./views/links.js";
import { initManagedView } from "./views/managed.js";
import { initNewReleasesView } from "./views/new-releases.js";
import { guardUnsavedPlaylist } from "./views/playlist-editor.js";
import { initPlaylistsView } from "./views/playlists.js";
import { initPlaylistView } from "./views/playlist.js";
import { initSimilarView } from "./views/similar.js";
import { initSplitView } from "./views/split.js";
import { initSuggestSongsView } from "./views/suggest-songs.js";
import { initStatsView } from "./views/stats.js";
import { initWordPlayView } from "./views/word-play.js";
import { initUpgradeView } from "./views/upgrade.js";

const VIEWS = [
  "home",
  "playlist",
  "albums",
  "similar",
  "word-play",
  "playlists",
  "deduplicate",
  "combine",
  "compare",
  "upgrade",
  "stats",
  "health",
  "split",
  "suggest-songs",
  "new-releases",
  "managed",
  "import-export",
  "history",
  "accounts",
  "favourites",
] as const;
type View = (typeof VIEWS)[number];

function isView(value: string): value is View {
  return (VIEWS as readonly string[]).includes(value);
}

/** The views that only read the library, so leaving them changes nothing in it. */
const LIBRARY_VIEWS: readonly View[] = ["home", "playlists", "favourites", "accounts"];
let shown: View | undefined;

/** The section that shows a route, when the page has it. */
function viewFor(route: Route): View {
  const view = viewOf(route);
  return isView(view) ? view : "home";
}

/** The view the current URL hash shows. */
function currentView(): View {
  return viewFor(parseRoute(location.hash));
}

/** Show what the address names; `stay` undoes what led here if the user stays rather than reload. */
function route(stay?: () => void): void {
  const redirect = redirectFor(location.hash, workingService());
  if (redirect !== undefined) {
    // Fires hashchange again, which shows the new address.
    location.replace(redirect);
    return;
  }
  const where = parseRoute(location.hash);
  if (prepareHosting(where, stay) === "reload") {
    return;
  }
  const active = viewFor(where);
  // A tool (or History's undo) may have written: read the library again on leaving it.
  if (shown !== undefined && shown !== active && !LIBRARY_VIEWS.includes(shown)) {
    void refreshLibrary();
  }
  shown = active;
  for (const view of VIEWS) {
    el(`view-${view}`).hidden = view !== active;
  }
  markActive(where);
  showHosting(where);
  // Fill in what another view handed over, if it was for this one.
  applyPrefill(active);
  renderNotices();
  window.dispatchEvent(new CustomEvent<string>(VIEW_SHOWN, { detail: active }));
}

/**
 * Read the accounts: which services the frame offers, and what needs attention.
 * Calls that name no service wait for this, and for the settings' first read,
 * however each ends (src/web/api.ts).
 */
async function loadAccounts(settingsRead: Promise<void>): Promise<void> {
  try {
    await readAccounts(settingsRead.catch(() => undefined));
  } finally {
    settleServices();
  }
}

async function readAccounts(settingsRead: Promise<unknown>): Promise<void> {
  let accounts: AccountView[];
  try {
    ({ accounts } = await api<{ accounts: AccountView[] }>("GET", "/api/accounts"));
  } catch {
    el("lib-status").textContent = "The accounts could not be read; is crosstune still running?";
    await settingsRead;
    return;
  }
  const connected = accounts.filter((account) => account.status === "connected").map((account) => account.service);
  // The saved default service decides where the page falls back to: known before the views are told.
  await settingsRead;
  setConnectedServices(connected);
  // Nothing is stored unless the remembered service can no longer be used: then the fallback, visibly.
  const store = serviceToRemember(rememberedService(), connected, preferredService());
  if (store !== "keep") {
    rememberService(store);
  }
  initShell(connected);
  askAboutArtwork(connected.length);
  initLibrary(connected);
  notices = accountNotices(accounts);
  renderNotices();
  if (connected.length === 0 && parseRoute(redirectFor(location.hash) ?? location.hash).kind === "home") {
    location.hash = "#/settings";
  }
}

/** The views that can show every service at once; the others work on one. */
const ALL_VIEWS: readonly View[] = ["home", "playlists", "favourites", "stats", "combine", "compare", "history", "accounts", "managed", "import-export"];
let notices: Notice[] = [];
/** What the linked playlists need, on every page until it is settled. */
let linksNeed: Notice[] = [];

function renderNotices(): void {
  // A tool on a source works on the source's service, and a new playlist on the tab's when it is one.
  const where = parseRoute(location.hash);
  const decided =
    ((where.kind === "playlist" || where.kind === "favourites" || where.kind === "all") && where.tool !== undefined) ||
    (where.kind === "new" && currentTab() !== "all");
  const working = workingNotice(chosenService(), connectedServices(), decided || ALL_VIEWS.includes(currentView()), preferredService());
  const one: Notice[] =
    working === undefined
      ? []
      : [
          {
            text: working.text,
            links: working.switchTo.map((service) => ({
              href: location.hash,
              text: `Use ${SERVICE_LABELS[service]}`,
              onClick: () => {
                void reloadHere(() => rememberService(service));
              },
            })),
          },
        ];
  showNotices([...one, ...linksNeed, ...notices]);
}

/** The links' notices, and the count beside Managed playlists. */
function showLinks(list: LinksList | undefined): void {
  const attention = linkAttention(list?.links ?? []);
  linksNeed = linkNotices(attention);
  renderNotices();
  const nav = document.querySelector<HTMLAnchorElement>("#nav-jobs");
  nav?.querySelector(".nav-badge")?.remove();
  const badge = attentionBadge(attention);
  if (nav !== null && badge !== undefined) {
    const node = document.createElement("span");
    node.className = badge.urgent ? "nav-badge urgent" : "nav-badge";
    node.title = badge.text;
    const count = document.createElement("span");
    count.setAttribute("aria-hidden", "true");
    count.textContent = String(badge.count);
    const words = document.createElement("span");
    words.className = "visually-hidden";
    words.textContent = `, ${badge.text}`;
    node.append(count, words);
    nav.appendChild(node);
  }
}


// First, so that it can keep the user on an unsaved playlist before any view reacts.
guardUnsavedPlaylist();
initArtworkToggle();
initFavouritesView();
initAsk();
initHomeView();
initPlaylistView();
initAlbumsView();
initSimilarView();
initWordPlayView();
initPlaylistsView();
initDeduplicateView();
initCombineView();
initCompareView();
initStatsView();
initHealthView();
initSplitView();
initSuggestSongsView();
initUpgradeView();
initImportExportView();
initNewReleasesView();
initManagedView();
initLinksView();
initHistoryView();
initAccountsView();
initSettingsView();
initDefaultsSettings();
initLastfmSettings();
initListenbrainzSettings();
initMusicbrainzSettings();
initCacheSettings();
initPreferencesSettings();
initNotificationsView();
initBackupView();
initDoctorView();
// The fields the defaults fill are filled when the settings are read.
initDefaults();
// The accounts wait for the read (the saved default service decides where the page falls back to);
// a failed read (or a failing listener) leaves the page without the settings, working all the same.
const settingsRead = loadSettings();
initLastChange();
void initPlayer();
// A new playlist is made on the tab's service: a tab change moves the tool there
// (staying, if asked, puts the tab back).
let lastTab: Tab | undefined;
window.addEventListener(TAB_CHANGED, (event) => {
  const previous = lastTab;
  lastTab = (event as CustomEvent<Tab>).detail;
  if (parseRoute(location.hash).kind === "new") {
    route(() => {
      if (previous !== undefined) {
        chooseTab(previous);
      }
    });
  } else {
    renderNotices();
  }
});
window.addEventListener(LINKS_CHANGED, (event) => showLinks((event as CustomEvent<LinksList>).detail));
// Not available, or failing: no notices from links, and nothing else changes.
void fetchLinks().then(showLinks, () => undefined);
// The views load once the services are known, as they name them.
void loadAccounts(settingsRead).finally(() => {
  lastTab = currentTab();
  window.addEventListener("hashchange", () => route());
  route();
  linksServicesKnown();
});
