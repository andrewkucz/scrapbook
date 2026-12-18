import { FEEDBACK_LABEL, type FeedbackContext } from "@scrapbook/contract";
import { describe, expect, it } from "vite-plus/test";

import { FeedbackError, feedbackBody, feedbackTitle, fileFeedbackIssue } from "./feedback";

const context: FeedbackContext = {
  routeIds: ["/_auth", "/_auth/types/library"],
  pathname: "/types/library",
  search: "?q=1",
  viewport: { width: 1280, height: 800 },
  element: {
    selector: "main > button",
    tag: "button",
    text: "Add",
    ariaLabel: "Add `Restaurant` | now",
    slots: ["card", "button"],
    components: ["TypeLibrary", "Button"],
  },
};

describe("feedback issue", () => {
  it("titles the issue with the first line, shortened", () => {
    expect(feedbackTitle("  Spacing is off\nmore detail")).toBe("Spacing is off");
    const long = feedbackTitle("x".repeat(200));
    expect(long).toHaveLength(80);
    expect(long.endsWith("…")).toBe(true);
  });

  it("puts the note first, then a summary table and the full context", () => {
    const body = feedbackBody("Make this bigger", context);
    expect(body.startsWith("Make this bigger\n\n---")).toBe(true);
    expect(body).toContain("| Page | `/types/library?q=1` |");
    expect(body).toContain("| Route | `/_auth/types/library` |");
    // Backticks and pipes can't break out of the table cell.
    expect(body).toContain("| Element | `button` `Add 'Restaurant' \\| now` |");
    expect(body).toContain("| Components | `TypeLibrary › Button` |");
    expect(body).toContain('"selector": "main > button"');
  });

  it("files it with the feedback label", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Response.json({ number: 42, html_url: "https://github.com/o/r/issues/42" });
    }) as typeof fetch;
    const issue = await fileFeedbackIssue(
      { token: "tok", repo: "o/r", fetch: fakeFetch },
      "Fix it",
      context,
    );
    expect(issue).toEqual({ number: 42, url: "https://github.com/o/r/issues/42" });
    expect(calls[0]!.url).toBe("https://api.github.com/repos/o/r/issues");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer tok");
    const sent = JSON.parse(calls[0]!.init.body as string);
    expect(sent).toMatchObject({ title: "Fix it", labels: [FEEDBACK_LABEL] });
  });

  it("explains a refused token", async () => {
    const fakeFetch = (async () =>
      new Response("Bad credentials", { status: 401 })) as unknown as typeof fetch;
    await expect(
      fileFeedbackIssue({ token: "bad", repo: "o/r", fetch: fakeFetch }, "x", context),
    ).rejects.toThrow(FeedbackError);
    await expect(
      fileFeedbackIssue({ token: "bad", repo: "o/r", fetch: fakeFetch }, "x", context),
    ).rejects.toThrow(/401\)\. Check the token/);
  });
});
