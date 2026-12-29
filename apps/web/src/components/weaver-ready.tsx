import { Link, useRouteContext } from "@tanstack/react-router";

/** Why the workspace can't start a Scrape Weaver flow now (ADR 0039). */
export type WeaverProblem = "not-configured" | "not-connected";

/**
 * Why this workspace can't use Scrape Weaver now, or null when it can: the server has no
 * `SCRAPE_WEAVER_URL`, or the workspace isn't connected (or Weaver disconnected it). Read from
 * the signed-in context, so pages say so before a Weaver button is clicked.
 */
export function useWeaverProblem(): WeaverProblem | null {
  const { me } = useRouteContext({ from: "/_auth" });
  if (!me.weaver.configured) return "not-configured";
  if (!me.weaver.connected) return "not-connected";
  return null;
}

/** What to do about it, in a sentence. */
export function WeaverProblemText({ problem }: { problem: WeaverProblem }) {
  if (problem === "not-configured") {
    return (
      <>
        Scrape Weaver isn't set up on this server: set <code>SCRAPE_WEAVER_URL</code>.
      </>
    );
  }
  return (
    <>
      Connect this workspace to Scrape Weaver in{" "}
      <Link to="/settings/workspace" className="underline">
        Workspace settings
      </Link>{" "}
      first.
    </>
  );
}
