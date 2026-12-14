import { createIsomorphicFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";

/** The shadcn sidebar's own cookie, read on both sides so a collapsed sidebar renders collapsed. */
const COOKIE = "sidebar_state";

export const readSidebarOpen = createIsomorphicFn()
  .server(() => getCookie(COOKIE) !== "false")
  .client(() => !document.cookie.split("; ").includes(`${COOKIE}=false`));
