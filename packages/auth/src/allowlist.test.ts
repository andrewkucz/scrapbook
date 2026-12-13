import { describe, expect, it } from "vite-plus/test";

import { signupAllowlist } from "./index";

describe("signupAllowlist", () => {
  it("matches exact emails case-insensitively and *@domain patterns", () => {
    const allowed = signupAllowlist("Me@Example.com, *@family.example");
    expect(allowed("me@example.com")).toBe(true);
    expect(allowed("anyone@family.example")).toBe(true);
    expect(allowed("other@example.com")).toBe(false);
    expect(allowed("x@notfamily.example")).toBe(false);
  });

  it("allows nobody when empty", () => {
    expect(signupAllowlist(undefined)("me@example.com")).toBe(false);
    expect(signupAllowlist("")("me@example.com")).toBe(false);
  });
});
