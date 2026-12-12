/**
 * Similar-artists view.
 *
 * Drives the estimate -> walk -> fetch tracks -> preview -> commit flow. As
 * the settings change, the server estimates the run's largest outcome and the
 * view shows it (a large run must be confirmed). The walk finds the similar
 * artists in one request; their tracks are then fetched in small batches, so
 * no single request runs long enough for the browser to abort it. The preview
 * shows each seed with the similar artists that came up for it (indented,
 * labelled with every artist they are similar to). An artist shared between
 * branches is listed in each place but added once, and its copies' ticks are
 * kept in sync. The user unticks or re-ticks tracks, chooses a destination,
 * then commits. This is DOM glue; the walk, the estimate and the
 * filtering live in the tested server modules.
 */

import type { ArtistId, PlaylistId, TrackId } from "../../services/ids.js";
import { api, type Artist, type ExcludedTrack, type Playlist, type Track } from "../api.js";
import { el, setStep, showError } from "../dom.js";
import { ignoreNever, onSettingsLoaded, settings } from "../never.js";
import { chosenSimilarFrom, fillSimilarFrom } from "./similar-from.js";
import { parsePlaylistId } from "../../features/music-links.js";
import { PlanControls } from "../plan.js";
import { Destination } from "../transfer.js";
import { keepUpdated } from "./managed.js";
import {
  groupHead,
  inRankOrder,
  readTerms,
  trackCountLabel,
  trackRow,
  trackSubline,
} from "../tracks.js";

interface SeedGroup {
  query: string;
  artist: Artist;
  /** The line was an artist link. */
  fromLink?: boolean;
  tracks: Track[];
  excluded: ExcludedTrack[];
}

interface SimilarGroup {
  artist: Artist;
  seed: Artist;
  via: Artist;
  level: number;
  /** Every artist this one came up as similar to, `via` first. */
  similarTo: Artist[];
  tracks: Track[];
  excluded: ExcludedTrack[];
}

/** One place a similar artist came up (see the server's `Appearance`). */
interface Appearance {
  artist: Artist;
  seed: Artist;
  via: Artist;
  level: number;
}

interface UnderfilledArtist {
  artist: Artist;
  trackCount: number;
  requested: number;
}

type FoundArtist = Omit<SimilarGroup, "tracks" | "excluded">;

interface WalkResponse {
  seeds: SeedGroup[];
  found: FoundArtist[];
  appearances: Appearance[];
  unresolvedArtists: string[];
  emptyArtists: UnderfilledArtist[];
  partialArtists: UnderfilledArtist[];
  truncated: boolean;
  excludedArtists: Artist[];
  /** The run's favourites and songs so far, to send with each track batch. */
  picker?: unknown;
}

interface TracksResponse {
  fetched: { artist: Artist; tracks: Track[]; excluded: SimilarGroup["excluded"] }[];
  emptyArtists: UnderfilledArtist[];
  partialArtists: UnderfilledArtist[];
  picker?: unknown;
}

interface EstimateResponse {
  large: boolean;
  summary: string;
}

/** Artists per `/api/similar/tracks` request: a few seconds of work each. */
const TRACK_BATCH = 25;

/** Inputs whose change alters the estimate. */
const ESTIMATE_INPUTS = [
  "similar-artists",
  "similar-source-link",
  "similar-seed-tracks",
  "similar-source-playlist",
  "similar-max-seeds",
  "similar-per-artist",
  "similar-depth",
  "similar-max-artists",
  "similar-tracks",
];

interface PlanResponse {
  seeds: SeedGroup[];
  similar: SimilarGroup[];
  appearances: Appearance[];
  unresolvedArtists: string[];
  emptyArtists: UnderfilledArtist[];
  partialArtists: UnderfilledArtist[];
  truncated: boolean;
  excludedArtists: Artist[];
}

type CommitTarget =
  | { type: "new"; name: string; isPublic: boolean }
  | { type: "existing"; playlistId: PlaylistId };

let playlistsLoaded = false;
let controls: PlanControls;
let destination: Destination;
/** The listed tracks, to send to another service. */
let shownTracks = new Map<TrackId, Track>();

/** Wire up the similar-artists view. Call once on load. */
/** Open the Managed view with a new-releases feed of these artists and their similar artists. */
function onKeepUpdated(): void {
  const fromPlaylist =
    document.querySelector<HTMLInputElement>('input[name="similar-source"]:checked')?.value === "playlist";
  const fields: Record<string, string> = {
    "managed-name": "New from similar artists",
    "managed-similar": el<HTMLInputElement>("similar-per-artist").value,
    "managed-exclude-artists": el<HTMLTextAreaElement>("similar-exclude-artists").value,
    "managed-exclude-albums": el<HTMLTextAreaElement>("similar-exclude-albums").value,
    "managed-exclude-tracks": el<HTMLTextAreaElement>("similar-exclude-tracks").value,
  };
  if (!fromPlaylist) {
    fields["managed-source"] = "list";
    fields["managed-artists"] = el<HTMLTextAreaElement>("similar-artists").value;
    keepUpdated(fields);
    return;
  }
  // A pasted playlist link wins over the picker, as when finding similar artists.
  const link = el<HTMLInputElement>("similar-source-link").value.trim();
  const picked = el<HTMLSelectElement>("similar-source-playlist").value;
  const playlistId = parsePlaylistId(link !== "" ? link : picked);
  if (playlistId === undefined) {
    showError(el("resolve-similar-error"), "Choose a playlist, or paste a playlist link.");
    return;
  }
  fields["managed-source"] = "playlist";
  keepUpdated(fields, { playlistId });
}

export function initSimilarView(): void {
  el("similar-keep-updated").addEventListener("click", onKeepUpdated);
  controls = new PlanControls({
    prefix: "similar",
    countId: "similar-selected-count",
    // One group per artist: a seed's own rows, then each similar artist's.
    groups: () =>
      [
        ...document.querySelectorAll<HTMLElement>(
          "#similar-groups .artist-group, #similar-groups .similar-group",
        ),
      ].map((group) => [
        ...group.querySelectorAll<HTMLInputElement>(":scope > .track > input[type=checkbox]"),
      ]),
    fit: "fair",
    onUpdate: () => {
      el<HTMLButtonElement>("commit-similar").disabled = controls.count() === 0;
    },
  });
  destination = new Destination({ field: "similar-on-field", playlists: "similar-playlist-select", onChange: onTargetChange });
  el("resolve-similar").addEventListener("click", () => void onResolve());
  el("commit-similar").addEventListener("click", () => void onCommit());
  for (const radio of document.querySelectorAll('input[name="similar-source"]')) {
    radio.addEventListener("change", onSourceChange);
  }
  for (const radio of document.querySelectorAll('input[name="similar-target"]')) {
    radio.addEventListener("change", onTargetChange);
  }
  for (const id of ESTIMATE_INPUTS) {
    el(id).addEventListener("input", scheduleEstimate);
    el(id).addEventListener("change", scheduleEstimate);
  }
  el("similar-groups").addEventListener("change", syncCopies);
  const from = el<HTMLSelectElement>("similar-from");
  from.addEventListener("change", () => {
    from.dataset["touched"] = "1";
  });
  // The saved default fills it until the person chooses another.
  onSettingsLoaded(() => {
    const saved = settings()?.defaults.similarFrom;
    if (saved !== undefined && from.dataset["touched"] !== "1") {
      fillSimilarFrom(from, saved);
    }
  });
  scheduleEstimate();
}

function checkedValue(name: string, fallback: string): string {
  return (
    document.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value ?? fallback
  );
}

function numberInput(id: string): number {
  return Number(el<HTMLInputElement>(id).value);
}

function onSourceChange(): void {
  const fromPlaylist = checkedValue("similar-source", "artists") === "playlist";
  el("similar-artists-fields").hidden = fromPlaylist;
  el("similar-playlist-fields").hidden = !fromPlaylist;
  if (fromPlaylist) {
    void loadPlaylists().then(scheduleEstimate);
  }
  scheduleEstimate();
}

/**
 * The request body for the current settings, or a message saying what is
 * missing. Number fields are sent as typed; the server validates them.
 */
function settingsBody(): { body: Record<string, unknown> } | { missing: string } {
  let source: unknown;
  if (checkedValue("similar-source", "artists") === "playlist") {
    const playlistId = sourcePlaylistId();
    if (playlistId === undefined) {
      const pasted = el<HTMLInputElement>("similar-source-link").value.trim().length > 0;
      return { missing: pasted ? "That is not a playlist link." : "Choose a playlist." };
    }
    source = {
      type: "playlist",
      playlistId,
      maxSeeds: numberInput("similar-max-seeds"),
    };
  } else {
    const artists = readTerms("similar-artists");
    if (artists.length === 0) {
      return { missing: "Enter at least one artist." };
    }
    source = { type: "artists", artists, tracksPerSeed: numberInput("similar-seed-tracks") };
  }
  const similarFrom = chosenSimilarFrom(el<HTMLSelectElement>("similar-from"));
  return {
    body: {
      source,
      similarPerArtist: numberInput("similar-per-artist"),
      depth: numberInput("similar-depth"),
      maxArtists: numberInput("similar-max-artists"),
      tracksPerSimilar: numberInput("similar-tracks"),
      replaceRepeats: el<HTMLInputElement>("similar-replace-repeats").checked,
      skipFavouriteArtists: el<HTMLInputElement>("similar-skip-favourite-artists").checked,
      // The select holds the saved default until the person changes it; none yet: left out, so the server uses the saved one.
      ...(similarFrom !== undefined && { similarFrom }),
      skipFavourites: el<HTMLInputElement>("similar-skip-favourites").checked,
      oneCopy: el<HTMLInputElement>("similar-one-copy").checked,
      filter: {
        excludeTracks: readTerms("similar-exclude-tracks"),
        excludeAlbums: readTerms("similar-exclude-albums"),
        excludeArtists: readTerms("similar-exclude-artists"),
        ignoreNever: ignoreNever("similar-ignore-never"),
      },
    },
  };
}

let estimateTimer: ReturnType<typeof setTimeout> | undefined;
let estimateRequest = 0;

/** Refresh the estimate shortly after the settings stop changing. */
function scheduleEstimate(): void {
  clearTimeout(estimateTimer);
  estimateTimer = setTimeout(() => void refreshEstimate(), 300);
}

/** Ask the server to size the current settings and show the result. */
async function refreshEstimate(): Promise<EstimateResponse | undefined> {
  const node = el("similar-estimate");
  const settings = settingsBody();
  if ("missing" in settings) {
    node.hidden = true;
    return undefined;
  }
  const request = (estimateRequest += 1);
  try {
    const estimate = await api<EstimateResponse>("POST", "/api/similar/estimate", settings.body);
    if (request === estimateRequest) {
      node.hidden = false;
      node.classList.toggle("large", estimate.large);
      node.textContent = estimate.large
        ? `This is a very large run: ${estimate.summary}. You will be asked to confirm.`
        : `This run could add ${estimate.summary}.`;
    }
    return estimate;
  } catch (error) {
    if (request === estimateRequest) {
      // Invalid settings: say why here, before the user presses the button.
      node.hidden = false;
      node.classList.add("large");
      node.textContent = (error as Error).message;
    }
    return undefined;
  }
}

async function onResolve(): Promise<void> {
  const button = el<HTMLButtonElement>("resolve-similar");
  const errorNode = el("resolve-similar-error");
  showError(errorNode, undefined);

  const settings = settingsBody();
  if ("missing" in settings) {
    showError(errorNode, settings.missing);
    return;
  }
  const fromPlaylist = checkedValue("similar-source", "artists") === "playlist";

  button.disabled = true;
  button.textContent = "Searching...";
  try {
    const estimate = await refreshEstimate();
    if (
      estimate?.large === true &&
      !window.confirm(`This run could add ${estimate.summary}. Go ahead?`)
    ) {
      return;
    }
    const walk = await api<WalkResponse>("POST", "/api/similar/walk", settings.body);
    const plan = await fetchTracksInBatches(walk, settings.body, button);
    renderPreview(plan, fromPlaylist);
  } catch (error) {
    showError(errorNode, (error as Error).message);
  } finally {
    button.disabled = false;
    button.textContent = "Find similar artists";
  }
}

/**
 * Fetch the walked artists' top tracks a batch at a time (showing progress on
 * the button), and join them into a plan. Artists with no tracks are dropped
 * and flagged, as the server does for a seed.
 */
async function fetchTracksInBatches(
  walk: WalkResponse,
  body: Record<string, unknown>,
  button: HTMLButtonElement,
): Promise<PlanResponse> {
  const byId = new Map<ArtistId, TracksResponse["fetched"][number]>();
  const emptyArtists = [...walk.emptyArtists];
  const partialArtists = [...walk.partialArtists];
  const total = walk.found.length;
  // The favourites and songs taken so far travel from batch to batch, so the
  // favourites are fetched once and "one copy" spans the whole plan.
  let picker = walk.picker;
  for (let start = 0; start < total; start += TRACK_BATCH) {
    button.textContent = `Fetching tracks ${start}/${total}...`;
    const batch = walk.found.slice(start, start + TRACK_BATCH).map((f) => f.artist);
    const result = await api<TracksResponse>("POST", "/api/similar/tracks", {
      artists: batch,
      tracksPerSimilar: body["tracksPerSimilar"],
      filter: body["filter"],
      ...(picker !== undefined && { picker }),
    });
    picker = result.picker;
    for (const entry of result.fetched) {
      byId.set(entry.artist.id, entry);
    }
    emptyArtists.push(...result.emptyArtists);
    partialArtists.push(...result.partialArtists);
  }
  const similar: SimilarGroup[] = [];
  for (const node of walk.found) {
    const entry = byId.get(node.artist.id);
    if (entry !== undefined) {
      similar.push({ ...node, tracks: entry.tracks, excluded: entry.excluded });
    }
  }
  return {
    seeds: walk.seeds,
    similar,
    appearances: walk.appearances,
    unresolvedArtists: walk.unresolvedArtists,
    emptyArtists,
    partialArtists,
    truncated: walk.truncated,
    excludedArtists: walk.excludedArtists,
  };
}

function renderPreview(plan: PlanResponse, fromPlaylist: boolean): void {
  const names = (list: UnderfilledArtist[]): string => list.map((a) => a.artist.name).join(", ");
  showError(
    el("similar-unresolved"),
    plan.unresolvedArtists.length > 0
      ? `Could not find: ${plan.unresolvedArtists.join(", ")}`
      : plan.seeds.length === 0
        ? "No artists to start from: the playlist has no tracks with an artist."
        : undefined,
  );
  showError(
    el("similar-truncated"),
    plan.truncated
      ? `Stopped at ${numberInput("similar-max-artists")} similar artists. Raise that limit, or lower the depth or the similar artists per artist, for a fuller walk.`
      : undefined,
  );
  showError(
    el("similar-left-out"),
    plan.excludedArtists.length > 0
      ? `Left out: ${plan.excludedArtists.map((a) => a.name).join(", ")}`
      : undefined,
  );
  showError(
    el("similar-empty"),
    plan.emptyArtists.length > 0
      ? `No tracks found (skipped): ${names(plan.emptyArtists)}`
      : undefined,
  );
  showError(
    el("similar-partial"),
    plan.partialArtists.length > 0
      ? `Fewer tracks than requested: ${plan.partialArtists
          .map((a) => `${a.artist.name} (${a.trackCount} of ${a.requested})`)
          .join(", ")}`
      : undefined,
  );

  const groups = el("similar-groups");
  groups.textContent = "";
  const byArtist = new Map(plan.similar.map((entry) => [entry.artist.id, entry]));
  const listed = new Set<ArtistId>();
  for (const seed of plan.seeds) {
    groups.appendChild(
      renderSeed(
        seed,
        plan.appearances.filter((a) => a.seed.id === seed.artist.id),
        byArtist,
        listed,
        fromPlaylist,
      ),
    );
  }

  shownTracks = new Map(
    [...plan.seeds, ...plan.similar]
      .flatMap((entry) => [...entry.tracks, ...entry.excluded.map((e) => e.track)])
      .map((track) => [track.id, track]),
  );
  destination.show();

  // Expanding a playlist most naturally adds back into it (when it is yours).
  const sourceId = sourcePlaylistId();
  if (fromPlaylist && sourceId !== undefined) {
    void preselectExisting(sourceId);
  }

  el("similar-preview").hidden = false;
  setStep("similar-steps", 1);
  showError(el("commit-similar-error"), undefined);
  showError(el("commit-similar-result"), undefined);
  controls.reset();
}

/**
 * A seed with its own tracks and, indented, each similar artist that came up
 * for it. `listed` collects artists already shown, so a repeat says so.
 */
function renderSeed(
  seed: SeedGroup,
  appearances: Appearance[],
  byArtist: ReadonlyMap<ArtistId, SimilarGroup>,
  listed: Set<ArtistId>,
  fromPlaylist: boolean,
): HTMLElement {
  const group = document.createElement("div");
  group.className = "artist-group";

  const ownTracks = seed.tracks.length > 0 || seed.excluded.length > 0;
  group.appendChild(
    groupHead("h3", seed.artist.name, {
      note: fromPlaylist
        ? "in the playlist"
        : [seed.fromLink === true ? "from a link" : "", ownTracks ? "" : "none of its own tracks"]
            .filter((part) => part.length > 0)
            .join("; "),
      ...(ownTracks && { count: trackCountLabel(seed) }),
    }),
  );
  appendTracks(group, seed);

  for (const appearance of appearances) {
    const entry = byArtist.get(appearance.artist.id);
    if (entry === undefined) {
      continue; // no tracks: called out above the preview
    }
    const sub = document.createElement("div");
    sub.className = "similar-group";
    const names = entry.similarTo.map((a) => a.name).join(", ");
    const branch = appearance.level > 1 ? ` (on ${appearance.seed.name}'s branch)` : "";
    const repeat = listed.has(entry.artist.id) ? "; also listed above, added once" : "";
    sub.appendChild(
      groupHead("h4", entry.artist.name, {
        note: `similar to ${names}${branch}${repeat}`,
        count: trackCountLabel(entry),
      }),
    );
    appendTracks(sub, entry);
    group.appendChild(sub);
    listed.add(entry.artist.id);
  }
  return group;
}

/** Tick or untick every copy of a track when one copy changes. */
function syncCopies(event: Event): void {
  const box = event.target;
  if (!(box instanceof HTMLInputElement) || box.type !== "checkbox") {
    return;
  }
  for (const other of document.querySelectorAll<HTMLInputElement>(
    `#similar-groups input[type=checkbox][data-track-id="${box.dataset["trackId"]}"]`,
  )) {
    other.checked = box.checked;
  }
  updateSelectedCount();
}

/** Tracks in popularity order, the excluded ones unticked where they ranked. */
function appendTracks(
  parent: HTMLElement,
  entry: { tracks: Track[]; excluded: ExcludedTrack[] },
): void {
  const ranked = inRankOrder(entry.tracks, entry.excluded);
  const rankedTracks = (): Track[] => ranked.map((item) => item.track);
  for (const { track, exclusion } of ranked) {
    parent.appendChild(
      trackRow(track, { ...rowOptions(track), list: rankedTracks, ...(exclusion !== undefined && { exclusion }) }),
    );
  }
}

function rowOptions(track: Track): { meta?: string; onChange: () => void } {
  const meta = trackSubline(track);
  return { ...(meta !== undefined && { meta }), onChange: updateSelectedCount };
}

function updateSelectedCount(): void {
  controls.refresh();
}

function onTargetChange(): void {
  const target = checkedValue("similar-target", "new");
  el("similar-new-fields").hidden = target !== "new";
  el("similar-existing-fields").hidden = target !== "existing";
  el<HTMLButtonElement>("commit-similar").textContent =
    target === "new" ? "Create playlist" : "Add to playlist";
  if (target === "existing") {
    void loadDestinations();
  }
}

/** Fill the destination's picker with the playlists where the songs go. */
async function loadDestinations(): Promise<void> {
  try {
    await destination.loadPlaylists();
  } catch (error) {
    showError(el("commit-similar-error"), (error as Error).message);
  }
}

/**
 * Switch the destination to "existing" with the given playlist selected, if
 * it is one of yours (a pasted link may be someone else's).
 */
async function preselectExisting(playlistId: PlaylistId): Promise<void> {
  if (destination.across !== undefined) {
    return; // The source playlist is on the page's service, not where the songs go.
  }
  await loadDestinations();
  const select = el<HTMLSelectElement>("similar-playlist-select");
  if (![...select.options].some((option) => option.value === String(playlistId))) {
    return;
  }
  const radio = document.querySelector<HTMLInputElement>(
    'input[name="similar-target"][value="existing"]',
  );
  if (radio !== null) {
    radio.checked = true;
    onTargetChange();
  }
  select.value = String(playlistId);
}

/**
 * The source playlist: a pasted link (any playlist) wins over the picker of
 * your playlists. Undefined when neither is given, or the link is not a
 * playlist's.
 */
function sourcePlaylistId(): PlaylistId | undefined {
  const link = el<HTMLInputElement>("similar-source-link").value.trim();
  if (link.length > 0) {
    return parsePlaylistId(link);
  }
  const chosen = el<HTMLSelectElement>("similar-source-playlist").value;
  return chosen === "" ? undefined : (chosen as PlaylistId);
}

/** Fill the source playlist picker once. */
async function loadPlaylists(): Promise<void> {
  if (playlistsLoaded) {
    return;
  }
  const selects = [el<HTMLSelectElement>("similar-source-playlist")];
  try {
    const { playlists } = await api<{ playlists: Playlist[] }>("GET", "/api/playlists");
    for (const select of selects) {
      select.textContent = "";
      if (playlists.length === 0) {
        select.appendChild(new Option("You have no playlists", ""));
        continue;
      }
      for (const playlist of playlists) {
        const label =
          playlist.trackCount === undefined
            ? playlist.name
            : `${playlist.name} (${playlist.trackCount} tracks)`;
        select.appendChild(new Option(label, String(playlist.id)));
      }
    }
    playlistsLoaded = playlists.length > 0;
  } catch (error) {
    for (const select of selects) {
      select.textContent = "";
      select.appendChild(new Option("Could not load playlists", ""));
    }
    showError(el("resolve-similar-error"), (error as Error).message);
  }
}

async function onCommit(): Promise<void> {
  const button = el<HTMLButtonElement>("commit-similar");
  const errorNode = el("commit-similar-error");
  const resultNode = el("commit-similar-result");
  showError(errorNode, undefined);
  showError(resultNode, undefined);

  // The ticked tracks, each once, in the chosen play order.
  const trackIds = controls.orderedTrackIds();
  if (trackIds.length === 0) {
    showError(errorNode, "Select at least one track.");
    return;
  }
  const target = buildTarget();
  if (target === undefined) {
    showError(errorNode, "Choose a destination.");
    return;
  }

  button.disabled = true;
  const original = button.textContent;
  button.textContent = "Working...";
  try {
    const across = destination.across;
    if (across !== undefined) {
      const text = await destination.commitAcross(across, trackIds.flatMap((id) => shownTracks.get(id) ?? []), target);
      if (text !== undefined) {
        showError(resultNode, text);
        setStep("similar-steps", 3);
      }
      return;
    }
    const result = await api<{ playlist?: Playlist; added: TrackId[]; skipped: TrackId[] }>(
      "POST",
      "/api/commit",
      { tool: "similar-artists", target, trackIds },
    );
    resultNode.hidden = false;
    setStep("similar-steps", 3);
    const added = `${result.added.length} track${result.added.length === 1 ? "" : "s"}`;
    resultNode.textContent =
      target.type === "new"
        ? `Created "${result.playlist?.name ?? target.name}" with ${added}.`
        : `Added ${added} to the playlist${
            result.skipped.length > 0
              ? ` (${result.skipped.length} already present, skipped)`
              : ""
          }.`;
  } catch (error) {
    showError(errorNode, (error as Error).message);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

function buildTarget(): CommitTarget | undefined {
  if (checkedValue("similar-target", "new") === "new") {
    const name = el<HTMLInputElement>("similar-playlist-name").value.trim();
    if (name.length === 0) {
      return undefined;
    }
    return {
      type: "new",
      name,
      isPublic: el<HTMLInputElement>("similar-playlist-public").checked,
    };
  }
  const value = el<HTMLSelectElement>("similar-playlist-select").value;
  return value === "" ? undefined : { type: "existing", playlistId: value as PlaylistId };
}
