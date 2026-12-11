// The sources of facts about music (who is similar to whom, which recording an
// id names), beside the music services. They are not MusicServices: no account.

export const FACT_SOURCES = ["lastfm", "listenbrainz", "musicbrainz"] as const;
export type FactSourceName = (typeof FACT_SOURCES)[number];

export const SOURCE_LABELS: Record<FactSourceName, string> = {
  lastfm: "Last.fm",
  listenbrainz: "ListenBrainz",
  musicbrainz: "MusicBrainz",
};

export type Capability = "similarSongs" | "similarArtists" | "recordingIds";

export const SOURCE_CAPABILITIES: Record<FactSourceName, readonly Capability[]> = {
  lastfm: ["similarSongs", "similarArtists"],
  listenbrainz: ["similarSongs", "similarArtists"],
  musicbrainz: ["recordingIds"],
};

export function sourcesOffering(capability: Capability): FactSourceName[] {
  return FACT_SOURCES.filter((name) => SOURCE_CAPABILITIES[name].includes(capability));
}
