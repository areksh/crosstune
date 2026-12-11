/**
 * What the routes of every fact source share: a {@link SourceError} as the
 * response it deserves. The body is a fixed sentence of ours, never a
 * source's text.
 */

import { SourceError, type SourceErrorKind } from "../sources/errors.js";
import type { ApiResponse } from "./router.js";

const STATUS_BY_KIND: Record<SourceErrorKind, number> = {
  "bad-credentials": 400,
  "pro-required": 403,
  "no-user": 400,
  "not-found": 404,
  "rate-limited": 429,
  unavailable: 502,
};

export function failed(error: unknown): ApiResponse {
  if (error instanceof SourceError) {
    return { status: STATUS_BY_KIND[error.kind], body: { error: error.message, kind: error.kind } };
  }
  throw error;
}
