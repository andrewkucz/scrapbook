import { describe, expect, it } from "vite-plus/test";

import { emailLabel, emailSource } from "./email";

describe("email source", () => {
  it("reads purpose and sender from mailed items", () => {
    const source = { kind: "email", purpose: "bills", from: "billing@example.com", fromName: "B" };
    expect(emailSource(source)).toEqual({ purpose: "bills", from: "billing@example.com" });
    expect(emailLabel(emailSource(source)!)).toBe("Email · bills · from billing@example.com");
  });

  it("falls back to the sender's name, then leaves the sender out", () => {
    expect(emailSource({ kind: "email", purpose: "save", fromName: "Ann" })?.from).toBe("Ann");
    const bare = emailSource({ kind: "email" })!;
    expect(bare).toEqual({ purpose: "email", from: null });
    expect(emailLabel(bare)).toBe("Email · email");
  });

  it("is null for other sources", () => {
    expect(emailSource({ kind: "share", app: "Safari" })).toBeNull();
    expect(emailSource({})).toBeNull();
  });
});
