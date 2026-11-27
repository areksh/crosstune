import { describe, expect, it } from "vitest";

import { formatDoctor, type CheckResult, type CheckStatus, type DoctorReport } from "../cli/doctor.js";
import { errorText, NOT_WIRED, statusWord, summary, visible } from "./doctor-view.js";

const result = (id: string, status: CheckStatus): CheckResult => ({ id, label: id, status, detail: "d" });
const reportOf = (...statuses: CheckStatus[]): DoctorReport => {
  const results = statuses.map((s, i) => result(`c${i}`, s));
  return {
    at: "2026-11-27T10:00:00.000Z",
    results,
    failed: statuses.filter((s) => s === "fail").length,
    warnings: statuses.filter((s) => s === "warn").length,
  };
};

describe("summary", () => {
  it("says what the command line's closing line says", () => {
    const table: CheckStatus[][] = [[], ["ok", "skip"], ["fail"], ["fail", "fail", "warn"], ["warn", "warn", "warn"], ["warn", "ok", "fail"]];
    for (const statuses of table) {
      const report = reportOf(...statuses);
      expect(formatDoctor(report).split("\n").pop()).toBe(summary(report));
    }
  });

  it("uses the words of the brief", () => {
    expect(summary(reportOf("ok"))).toBe("All good.");
    expect(summary(reportOf("fail"))).toBe("1 problem.");
    expect(summary(reportOf("fail", "fail", "warn"))).toBe("2 problems, 1 warning.");
    expect(summary(reportOf("warn", "warn", "warn"))).toBe("3 warnings.");
  });
});

describe("statusWord", () => {
  it("names each status in words", () => {
    expect(statusWord("ok")).toBe("OK");
    expect(statusWord("warn")).toBe("Check");
    expect(statusWord("fail")).toBe("Problem");
    expect(statusWord("skip")).toBe("Skipped");
  });
  it("names a status it does not know Unknown", () => {
    expect(statusWord("banana" as CheckStatus)).toBe("Unknown");
    expect(statusWord("toString" as CheckStatus)).toBe("Unknown");
  });
});

describe("visible", () => {
  it("lists problems, then warnings, then the rest, each in the report's order, and sets skipped ones apart", () => {
    const results = [result("a", "ok"), result("b", "warn"), result("c", "skip"), result("d", "fail"), result("e", "ok"), result("f", "fail"), result("g", "warn"), result("h", "skip")];
    const { shown, skipped } = visible(results);
    expect(shown.map((r) => r.id)).toEqual(["d", "f", "b", "g", "a", "e"]);
    expect(skipped.map((r) => r.id)).toEqual(["c", "h"]);
  });

  it("keeps a result whose status it does not know, after the ok ones", () => {
    const odd = { ...result("x", "ok"), status: "banana" as CheckStatus };
    const { shown, skipped } = visible([odd, result("a", "ok"), result("b", "fail"), result("c", "skip")]);
    expect(shown.map((r) => r.id)).toEqual(["b", "a", "x"]);
    expect(skipped.map((r) => r.id)).toEqual(["c"]);
  });

  it("does not change what it is given", () => {
    const results = [result("a", "ok"), result("b", "fail")];
    visible(results);
    expect(results.map((r) => r.id)).toEqual(["a", "b"]);
  });
});

describe("errorText", () => {
  it("explains a server that has no doctor, and passes any other message through", () => {
    expect(errorText("not found")).toBe(NOT_WIRED);
    expect(NOT_WIRED).toBe("This crosstune cannot check itself from the page; run crosstune doctor instead.");
    expect(errorText("HTTP 502")).toBe("HTTP 502");
  });
});
