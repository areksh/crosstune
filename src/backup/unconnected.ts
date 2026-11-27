/** Services that could not be connected count as failed in a backup's outcome. Pure. */

import type { ServiceName } from "../services/names.js";
import type { BackupOutcome } from "./model.js";

export function withUnconnected(
  outcome: BackupOutcome,
  unconnected: readonly { service: ServiceName; error: string }[],
): BackupOutcome {
  if (unconnected.length === 0) {
    return outcome;
  }
  const services = [
    ...outcome.services,
    ...unconnected.map(({ service, error }) => ({ service, result: "failed" as const, removed: 0, error })),
  ];
  const bad = services.filter((entry) => entry.result === "failed").length;
  const { error: _error, ...rest } = outcome;
  return { ...rest, status: bad === services.length ? "failed" : "partial", services };
}
