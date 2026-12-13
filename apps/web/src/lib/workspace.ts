import { WORKSPACE_COOKIE } from "@scrapbook/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";

/** Remembers the selected workspace; the server reads it when no `x-workspace-id` is sent. */
export function setWorkspaceCookie(id: string) {
  const maxAge = 60 * 60 * 24 * 365;
  document.cookie = `${WORKSPACE_COOKIE}=${encodeURIComponent(id)}; path=/; max-age=${maxAge}; samesite=lax`;
}

/** Pages that show one workspace-owned item; switching leaves them for their list. */
const ITEM_PAGES: Array<
  [RegExp, "/types" | "/traits" | "/needs-fixing" | "/inbox" | "/routes" | "/rules"]
> = [
  [/^\/types\/.+/, "/types"],
  [/^\/traits\/.+/, "/traits"],
  [/^\/records\/.+/, "/needs-fixing"],
  [/^\/inbox\/.+/, "/inbox"],
  [/^\/routes\/.+/, "/routes"],
  [/^\/rules\/.+/, "/rules"],
];

export function useSwitchWorkspace() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  return async (id: string) => {
    setWorkspaceCookie(id);
    const target = ITEM_PAGES.find(([re]) => re.test(pathname))?.[1];
    if (target) await navigate({ to: target });
    await queryClient.invalidateQueries();
    await router.invalidate();
  };
}
