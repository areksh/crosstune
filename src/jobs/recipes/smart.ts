/**
 * The "smart playlist" source: the tracks of some playlists and/or the
 * favourites that meet every rule, e.g. "hi-res favourites added in the last
 * 30 days" -- re-evaluated each pass, so tracks come and go as they start or
 * stop matching.
 */

import { SERVICE_LABELS, serviceOf, type ServiceName, type TrackId } from "../../services/ids.js";
import type { Track } from "../../services/model.js";
import { normaliseIsrc } from "../../services/isrc.js";
import { trackSignature, toDedupTrack } from "../../features/deduplicate.js";
import { isIsoDate, daysBefore } from "../../features/new-releases.js";
import { decadeOf, qualityOf } from "../../features/stats.js";
import { artistNameKey } from "../../features/spread.js";
import { neverSpec, type NeverList } from "../../features/never-list.js";
import { NO_FILTER, compileTrackFilter, normaliseArtistName, trackExclusion, withStanding, type TrackFilter } from "../../features/track-filter.js";
import { hasRuleOfType, ruleInputs, type ArtistRef, type PlaylistInput, type SmartRule, type SmartSource } from "../model.js";
import type { DesiredTrack } from "../reconcile.js";
import { describeInput, inputLabel, readInputs, type PlaylistInputsClient } from "./combined.js";
import { stableShuffle, stableSpread, type SourceResult } from "./common.js";

const DAY_MS = 86_400_000;

interface Candidate {
  track: Track;
  source: string;
  index: number;
}

function artistMatches(track: Track, artists: readonly ArtistRef[]): boolean {
  return artists.some((artist) =>
    track.artistId !== undefined
      ? track.artistId === artist.id
      : track.artist !== undefined && normaliseArtistName(track.artist) === normaliseArtistName(artist.name),
  );
}

/** The songs of a playlist, to ask whether a song is in it as Combine does: by id, ISRC or artist and title. */
export interface SongSet {
  has(track: Track): boolean;
}

export function songSet(tracks: readonly Track[]): SongSet {
  const ids = new Set<TrackId>();
  const isrcs = new Set<string>();
  const signatures = new Set<string>();
  const signatureOf = (track: Track) => trackSignature(toDedupTrack(track));
  for (const track of tracks) {
    ids.add(track.id);
    if (track.isrc !== undefined) {
      isrcs.add(normaliseIsrc(track.isrc));
    }
    signatures.add(signatureOf(track));
  }
  return {
    has: (track) =>
      ids.has(track.id) ||
      (track.isrc !== undefined && isrcs.has(normaliseIsrc(track.isrc))) ||
      signatures.has(signatureOf(track)),
  };
}

/** What a rule may need besides the track: the clock, and the other playlists it names. */
export interface RuleContext {
  now: Date;
  /** The songs of an input a rule names (the pass fails before this if one cannot be read). */
  inSongs(input: PlaylistInput): SongSet;
}

/** Title and album terms, compiled once per rule and not per track. */
const compiledTerms = new WeakMap<SmartRule, TrackFilter>();

function termsMatch(track: Track, rule: Extract<SmartRule, { type: "title" | "album" }>): boolean {
  let filter = compiledTerms.get(rule);
  if (filter === undefined) {
    filter = compileTrackFilter(rule.type === "title" ? { excludeTracks: rule.terms } : { excludeAlbums: rule.terms });
    compiledTerms.set(rule, filter);
  }
  return trackExclusion(track, filter) !== undefined;
}

/** A release date as YYYY-MM-DD; a year or a year and month is the first day of it. */
function wholeDate(releaseDate: string | undefined): string | undefined {
  if (releaseDate === undefined) {
    return undefined;
  }
  const padded = /^\d{4}$/.test(releaseDate)
    ? `${releaseDate}-01-01`
    : /^\d{4}-\d{2}$/.test(releaseDate)
      ? `${releaseDate}-01`
      : releaseDate.slice(0, 10);
  return isIsoDate(padded) ? padded : undefined;
}

/** Whether a track meets a rule (unknown values never match; `not` negates plainly). */
export function meetsRule(track: Track, rule: SmartRule, ctx: RuleContext): boolean {
  const { now } = ctx;
  switch (rule.type) {
    case "quality":
      return qualityOf(track) === rule.quality;
    case "decades":
      return rule.decades.includes(decadeOf(track.releaseDate));
    case "genres": {
      const genre = track.genre?.toLowerCase();
      return genre !== undefined && rule.genres.some((wanted) => wanted.toLowerCase() === genre);
    }
    case "favourited-within":
      return (
        track.favouritedAt !== undefined &&
        Date.parse(track.favouritedAt) >= now.getTime() - rule.days * DAY_MS
      );
    case "artists":
      return (
        (rule.include === undefined || artistMatches(track, rule.include)) &&
        (rule.exclude === undefined || !artistMatches(track, rule.exclude))
      );
    case "duration":
      return (
        track.duration !== undefined &&
        (rule.minSeconds === undefined || track.duration >= rule.minSeconds) &&
        (rule.maxSeconds === undefined || track.duration <= rule.maxSeconds)
      );
    case "explicit":
      // An unknown flag (undefined) equals neither true nor false.
      return track.explicit === (rule.explicit === "only");
    case "released-within": {
      // Whole UTC days on purpose, unlike the millisecond comparison of added-within and favourited-within.
      const date = wholeDate(track.releaseDate);
      return date !== undefined && date >= daysBefore(now, rule.days);
    }
    case "added-within": {
      const added = track.addedAt ?? track.favouritedAt;
      return added !== undefined && Date.parse(added) >= now.getTime() - rule.days * DAY_MS;
    }
    case "in":
      return rule.inputs.some((input) => ctx.inSongs(input).has(track));
    case "not-in":
      return !rule.inputs.some((input) => ctx.inSongs(input).has(track));
    case "title":
    case "album":
      return termsMatch(track, rule);
    case "any":
      return rule.rules.some((inner) => meetsRule(track, inner, ctx));
    case "not":
      return !meetsRule(track, rule.rule, ctx);
  }
}

/**
 * Fail when a service gave songs but said for none of them whether it is
 * explicit: the rule would match nothing and the pass would empty the playlist.
 */
function checkExplicitKnown(read: readonly { tracks?: readonly Track[] }[]): void {
  const songs = new Set<ServiceName>();
  const said = new Set<ServiceName>();
  for (const entry of read) {
    for (const track of entry.tracks ?? []) {
      if (track.other !== undefined) {
        continue;
      }
      songs.add(serviceOf(track.id));
      if (track.explicit !== undefined) {
        said.add(serviceOf(track.id));
      }
    }
  }
  const silent = [...songs].filter((service) => !said.has(service)).map((service) => SERVICE_LABELS[service]);
  if (silent.length > 0) {
    const who = silent.length === 1 ? silent[0] : `${silent.slice(0, -1).join(", ")} and ${silent[silent.length - 1]}`;
    throw new Error(`${who} did not say whether any of these songs is explicit, so the explicit rule cannot be applied.`);
  }
}

/** Newest first, unknown last, ties in listed order. */
function byNewest(key: (track: Track) => string | undefined) {
  return (a: Candidate, b: Candidate): number => {
    const ka = key(a.track);
    const kb = key(b.track);
    if (ka === kb) {
      return a.index - b.index;
    }
    if (ka === undefined) {
      return 1;
    }
    if (kb === undefined) {
      return -1;
    }
    return ka < kb ? 1 : -1;
  };
}

function order(candidates: Candidate[], def: SmartSource, jobId: string): Candidate[] {
  switch (def.order) {
    case "as-listed":
      return candidates;
    case "newest-favourited":
      return [...candidates].sort(byNewest((track) => track.favouritedAt));
    case "newest-release":
      return [...candidates].sort(byNewest((track) => track.releaseDate));
    case "by-artist": {
      const name = (track: Track) => normaliseArtistName(track.artist ?? "￿");
      return [...candidates].sort(
        (a, b) =>
          name(a.track).localeCompare(name(b.track)) ||
          (a.track.album ?? "").localeCompare(b.track.album ?? "") ||
          a.index - b.index,
      );
    }
    case "shuffle":
      return stableShuffle(jobId, candidates, (candidate) => candidate.track.id);
    case "spread":
      return stableSpread(
        jobId,
        candidates,
        (candidate) => candidate.track.id,
        (candidate) => artistNameKey(candidate.track.artist, candidate.track.id),
      );
  }
}

export async function resolveSmart(
  client: PlaylistInputsClient,
  def: SmartSource,
  ctx: {
    now: Date;
    jobId: string;
    /** Original dates of favourites a tidy-up replaced (see TidyState favouriteDates). */
    favouriteDates?: ReadonlyMap<TrackId, string>;
    never?: NeverList;
  },
): Promise<SourceResult> {
  const read = await readInputs(client, def.from);
  // The playlists the rules name, each read once; those the job reads anyway are not read again.
  const keyOf = (input: PlaylistInput) => (input.type === "favourites" ? "favourites" : input.playlistId);
  const readByKey = new Map(read.map((entry) => [keyOf(entry.input), entry]));
  const ruleNamed = ruleInputs(def.rules);
  const named = ruleNamed.filter((input) => !readByKey.has(keyOf(input)));
  const readNamed = await readInputs(client, named);
  for (const entry of readNamed) {
    readByKey.set(keyOf(entry.input), entry);
  }
  // Without a playlist a rule names, `in` and `not-in` could let the wrong songs in
  // (an add goes through even on an incomplete pass), so the pass fails and is retried.
  const ruleKeys = new Set(ruleNamed.map(keyOf));
  const unreadable = [...read, ...readNamed].filter((entry) => entry.tracks === undefined && ruleKeys.has(keyOf(entry.input)));
  if (unreadable.length > 0) {
    const what = unreadable.map((entry) => `${describeInput(entry.input)} (${entry.error ?? "unknown error"})`).join(", ");
    throw new Error(`Could not read ${what}.`);
  }
  if (hasRuleOfType(def.rules, "explicit")) {
    checkExplicitKnown(read);
  }
  const notes = read
    .filter((entry) => entry.error !== undefined)
    .map((entry) => `Could not read ${describeInput(entry.input)} (${entry.error ?? "unknown error"}).`);
  const sets = new Map<string, SongSet>();
  const ruleContext: Omit<RuleContext, "now"> = {
    inSongs: (input) => {
      const key = keyOf(input);
      let set = sets.get(key);
      if (set === undefined) {
        set = songSet(readByKey.get(key)?.tracks ?? []);
        sets.set(key, set);
      }
      return set;
    },
  };
  // A track may be in a playlist and in the favourites: only the favourites
  // say when it was added, so carry that over to whichever copy comes first.
  const favouritedAt = new Map<TrackId, string>();
  for (const entry of read) {
    if (entry.input.type === "favourites") {
      for (const track of entry.tracks ?? []) {
        const at = ctx.favouriteDates?.get(track.id) ?? track.favouritedAt;
        if (at !== undefined) {
          favouritedAt.set(track.id, at);
        }
      }
    }
  }
  const never = ctx.never === undefined ? undefined : withStanding(NO_FILTER, neverSpec(ctx.never));
  const seen = new Set<TrackId>();
  const candidates: Candidate[] = [];
  for (const entry of read) {
    for (const raw of entry.tracks ?? []) {
      if (seen.has(raw.id)) {
        continue;
      }
      seen.add(raw.id);
      const added = favouritedAt.get(raw.id);
      const track = added !== undefined && raw.favouritedAt !== added ? { ...raw, favouritedAt: added } : raw;
      if (
        def.rules.every((rule) => meetsRule(track, rule, { now: ctx.now, ...ruleContext })) &&
        (never === undefined || trackExclusion(track, never) === undefined)
      ) {
        candidates.push({ track, source: inputLabel(entry.input), index: candidates.length });
      }
    }
  }
  const tracks: DesiredTrack[] = order(candidates, def, ctx.jobId).map(({ track, source }) => ({
    trackId: track.id,
    source,
    ...(track.duration !== undefined && { durationSeconds: track.duration }),
  }));
  return { tracks, complete: notes.length === 0, notes, state: {} };
}
