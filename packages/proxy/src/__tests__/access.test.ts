import { describe, expect, it } from "vitest";
import { getRequiredToken } from "../access.js";

describe("getRequiredToken", () => {
  const PORTA_ACCESS_TOKEN = "secret";

  it.each(["1", "true", "YES", " on "])("asks for it with %j", (setting) => {
    const env = { PORTA_REQUIRE_AUTH: setting };
    expect(getRequiredToken({ ...env, PORTA_ACCESS_TOKEN })).toBe("secret");
    // Then nobody gets in.
    expect(getRequiredToken(env)).toBe("");
  });

  it.each([undefined, "", "0", "false", "No", "off"])(
    "does not ask with %j",
    (setting) => {
      const env = { PORTA_REQUIRE_AUTH: setting, PORTA_ACCESS_TOKEN };
      expect(getRequiredToken(env)).toBeUndefined();
    },
  );

  it("does not guess", () => {
    expect(() => getRequiredToken({ PORTA_REQUIRE_AUTH: "maybe" })).toThrow(
      "PORTA_REQUIRE_AUTH must be",
    );
  });
});
