// What a fact source can answer, as the minimal interfaces the features take.

export interface SimilarTrack { artist: string; title: string; match: number; mbid?: string } // match 0..1
export interface SimilarArtistName { name: string; match: number; mbid?: string }
/** What else is known about the seed song, to help a source find it. */
export interface SongHint { isrc?: string }

export interface SimilarSongs {
  /** undefined: the source does not know the song. */
  similarTracks(artist: string, title: string, limit: number, hint?: SongHint): Promise<SimilarTrack[] | undefined>;
  /** Whether an answer is cached (no request made). */
  hasTracks(artist: string, title: string): boolean;
}

export interface SimilarArtists {
  similarArtists(name: string, limit: number): Promise<SimilarArtistName[] | undefined>;
}

export interface RecordingIds {
  recordingIds(q: { artist: string; title: string; isrc?: string }): Promise<string[] | undefined>;
  artistIds(name: string): Promise<string[] | undefined>;
}
