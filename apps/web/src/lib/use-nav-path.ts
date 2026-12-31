import { useQuery } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";

import { navPath } from "@/lib/nav";
import { orpc } from "@/utils/orpc";

/** Where the current page sits in the nav: its path, with a list's pages under `/lists`. */
export function useNavPath(): string {
  const { pathname } = useLocation();
  const types = useQuery(orpc.types.list.queryOptions());
  return navPath(
    pathname,
    new Set(types.data?.flatMap((t) => (t.settings.list ? [t.id] : [])) ?? []),
  );
}
