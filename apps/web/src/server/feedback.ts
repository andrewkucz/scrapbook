/**
 * Files in-app feedback as GitHub issues (ADR 0031). Server-only: the token never reaches the
 * browser. The repo is public, so issues carry the note and page context, never the user.
 */
import { FEEDBACK_LABEL, type FeedbackContext } from "@scrapbook/contract";

export type FeedbackConfig = {
  /** Fine-grained token with Issues read/write on `repo`. */
  token: string;
  /** `owner/name`. */
  repo: string;
  /** Tests pass a fake. */
  fetch?: typeof fetch;
};

/** Where feedback goes unless `GITHUB_FEEDBACK_REPO` says otherwise. */
export const DEFAULT_FEEDBACK_REPO = "andrewkucz/scrapbook";

export class FeedbackError extends Error {}

const TITLE_MAX = 80;

/** The note's first line, shortened. */
export function feedbackTitle(message: string): string {
  const first = message.trim().split("\n")[0]!.trim();
  return first.length > TITLE_MAX ? `${first.slice(0, TITLE_MAX - 1).trimEnd()}…` : first;
}

/** Safe inside a table cell's inline code. */
const cell = (s: string) => `\`${s.replace(/`/g, "'").replace(/\|/g, "\\|").replace(/\n/g, " ")}\``;

export function feedbackBody(message: string, context: FeedbackContext): string {
  const rows: [string, string][] = [];
  const page = context.search ? `${context.pathname}${context.search}` : context.pathname;
  rows.push(["Page", cell(page)]);
  const leaf = context.routeIds.at(-1);
  if (leaf) rows.push(["Route", cell(leaf)]);
  const el = context.element;
  if (el) {
    const label = el.ariaLabel ?? el.text;
    rows.push(["Element", label ? `${cell(el.tag)} ${cell(label)}` : cell(el.tag)]);
    if (el.components.length) rows.push(["Components", cell(el.components.join(" › "))]);
    if (el.slots.length) rows.push(["Slots", cell(el.slots.join(" › "))]);
  }
  const table = ["| | |", "|---|---|", ...rows.map(([k, v]) => `| ${k} | ${v} |`)].join("\n");
  return [
    message.trim(),
    "---",
    table,
    "<details><summary>Full context</summary>\n\n````json\n" +
      JSON.stringify(context, null, 2) +
      "\n````\n\n</details>",
    "<sub>Filed with the in-app feedback button.</sub>",
  ].join("\n\n");
}

/** Creates the issue; returns its number and URL. */
export async function fileFeedbackIssue(
  config: FeedbackConfig,
  message: string,
  context: FeedbackContext,
): Promise<{ number: number; url: string }> {
  const doFetch = config.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(`https://api.github.com/repos/${config.repo}/issues`, {
      method: "POST",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${config.token}`,
        "content-type": "application/json",
        "user-agent": "scrapbook-feedback",
        "x-github-api-version": "2022-11-28",
      },
      body: JSON.stringify({
        title: feedbackTitle(message),
        body: feedbackBody(message, context),
        labels: [FEEDBACK_LABEL],
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    throw new FeedbackError(`Couldn't reach GitHub: ${(e as Error).message}`);
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    const hint =
      res.status === 401 || res.status === 403 || res.status === 404 ? " Check the token." : "";
    throw new FeedbackError(
      `GitHub refused the issue (${res.status}).${hint} ${detail.slice(0, 200)}`.trim(),
    );
  }
  const issue = (await res.json()) as { number: number; html_url: string };
  return { number: issue.number, url: issue.html_url };
}
