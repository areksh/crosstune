import { describe, expect, it } from "vitest";

import { isOwnPath } from "./oauth-login.js";

describe("isOwnPath", () => {
  it("takes only the address the sign-in sent Qobuz back to", () => {
    expect(isOwnPath("/q/s3cret?code_autorisation=c", "s3cret")).toBe(true);
    expect(isOwnPath("/q/s3cret", "s3cret")).toBe(true);
  });

  it("refuses the bare address, a guess, and anything longer", () => {
    expect(isOwnPath("/?code_autorisation=c", "s3cret")).toBe(false);
    expect(isOwnPath("/q/guess?code_autorisation=c", "s3cret")).toBe(false);
    expect(isOwnPath("/q/s3cret/x?code_autorisation=c", "s3cret")).toBe(false);
    expect(isOwnPath("/favicon.ico", "s3cret")).toBe(false);
  });
});
