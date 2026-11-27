/**
 * What Settings' "Check everything" says, as text: the closing line, the word
 * for each status, and the order of the list. DOM-free and tested;
 * src/web/views/doctor.ts draws it. Only types from the doctor: the page
 * bundle must not pull in the server's modules.
 */

import type { CheckResult, CheckStatus, DoctorReport } from "../cli/doctor.js";

export const NOT_WIRED = "This crosstune cannot check itself from the page; run crosstune doctor instead.";

const counted = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** The same words as the command line's closing line. */
export function summary(report: Pick<DoctorReport, "failed" | "warnings">): string {
  const parts = [
    ...(report.failed > 0 ? [counted(report.failed, "problem")] : []),
    ...(report.warnings > 0 ? [counted(report.warnings, "warning")] : []),
  ];
  return parts.length === 0 ? "All good." : `${parts.join(", ")}.`;
}

const WORDS: Record<CheckStatus, string> = { ok: "OK", warn: "Check", fail: "Problem", skip: "Skipped" };

/** The word for a status; one it does not know (a newer server's) is "Unknown". */
export function statusWord(status: CheckStatus): string {
  return Object.hasOwn(WORDS, status) ? WORDS[status] : "Unknown";
}

/**
 * Problems first, then warnings, then the rest, each in the report's order;
 * skipped ones apart. A result whose status it does not know is kept, after the ok ones.
 */
export function visible(results: readonly CheckResult[]): { shown: CheckResult[]; skipped: CheckResult[] } {
  const of = (status: CheckStatus) => results.filter((r) => r.status === status);
  const unknown = results.filter((r) => !Object.hasOwn(WORDS, r.status));
  return { shown: [...of("fail"), ...of("warn"), ...of("ok"), ...unknown], skipped: of("skip") };
}

/** A failed request's message: a server without the doctor answers "not found". */
export function errorText(message: string): string {
  return message === "not found" ? NOT_WIRED : message;
}
