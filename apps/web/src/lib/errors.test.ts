import { describe, expect, it } from "vite-plus/test";

import { errorMessage } from "./errors";

const withIssues = (message: string, issues: unknown[]) =>
  Object.assign(new Error(message), { data: { issues } });

describe("errorMessage", () => {
  it("shows a plain error's message", () => {
    expect(errorMessage(new Error("Not found"))).toBe("Not found");
    expect(errorMessage("oops")).toBe("oops");
  });

  it("appends issues with their field or path", () => {
    expect(
      errorMessage(
        withIssues("Input validation failed", [
          { path: ["fields", 0, "key"], message: "Too long" },
          { field: "title", message: "Required" },
        ]),
      ),
    ).toBe("Input validation failed: fields.0.key: Too long; title: Required");
  });

  it("shows the trait collision message without repeating its issue", () => {
    expect(
      errorMessage(
        withIssues('Traits "One" and "Two" both have a field with key "shared"', [
          { field: "shared", message: 'Also in trait "One"' },
        ]),
      ),
    ).toBe('Traits "One" and "Two" both have a field with key "shared"');
  });

  it("drops an issue whose message is already in the error", () => {
    expect(
      errorMessage(
        withIssues('Invalid fields: Duplicate key "shared"', [
          { field: "shared.key", message: 'Duplicate key "shared"' },
        ]),
      ),
    ).toBe('Invalid fields: Duplicate key "shared"');
  });
});
