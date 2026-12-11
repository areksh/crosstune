import { SOURCE_LABELS, type FactSourceName } from "./names.js";

export type SourceErrorKind = "bad-credentials" | "pro-required" | "no-user" | "not-found" | "rate-limited" | "unavailable";

/** Messages are our own fixed sentences: never a source's text, never a URL. */
export class SourceError extends Error {
  readonly source: FactSourceName;
  readonly kind: SourceErrorKind;
  constructor(source: FactSourceName, kind: SourceErrorKind, message: string) {
    super(message);
    this.name = "SourceError";
    this.source = source;
    this.kind = kind;
  }
}

function credentials(source: FactSourceName): string {
  const label = SOURCE_LABELS[source];
  switch (source) {
    case "lastfm":
      return `${label} refused the API key.`;
    case "listenbrainz":
      return `${label} refused the token.`;
    case "musicbrainz":
      return `${label} refused the request.`;
  }
}

function messageOf(source: FactSourceName, kind: SourceErrorKind): string {
  const label = SOURCE_LABELS[source];
  switch (kind) {
    case "bad-credentials":
      return credentials(source);
    case "pro-required":
      return `${label} answers this API key only if the account that owns it has ${label} Pro.`;
    case "no-user":
      return `${label} does not know this user.`;
    case "not-found":
      return `${label} does not know this.`;
    case "rate-limited":
      return `${label} asked us to slow down.`;
    case "unavailable":
      return `${label} is not answering just now.`;
  }
}

export function sourceError(source: FactSourceName, kind: SourceErrorKind): SourceError {
  return new SourceError(source, kind, messageOf(source, kind));
}

/** Kinds that mean every further question would fail too: the run stops. */
export const STOPS_EVERY_QUESTION: ReadonlySet<SourceErrorKind> = new Set<SourceErrorKind>([
  "bad-credentials",
  "pro-required",
  "no-user",
  "rate-limited",
  "unavailable",
]);
