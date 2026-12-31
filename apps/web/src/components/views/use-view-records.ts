import type { RecordItem, TypeDef, View } from "@scrapbook/contract";
import {
  type QueryKey,
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { viewRecordsInput } from "@/lib/views";
import { orpc } from "@/utils/orpc";

export type RecordList = { items: RecordItem[]; total: number };

/** The records a view shows: one page, or all of them for kinds that need that. */
export function useViewRecords(
  type: TypeDef,
  view: Pick<View, "kind" | "config">,
  opts: { sort?: { sort: string; dir: "asc" | "desc" }; page?: number } = {},
) {
  const options = orpc.records.list.queryOptions({
    input: viewRecordsInput(type, view, opts),
  });
  const query = useQuery({ ...options, placeholderData: keepPreviousData });
  return { query, queryKey: options.queryKey as QueryKey };
}

/**
 * A write from a view (board move, reschedule, rerank): the list cache changes first, the
 * request runs, and a failure puts the list back and says why. Records and type counts are
 * refetched afterwards either way.
 */
export function useOptimisticWrite(queryKey: QueryKey, typeId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      run,
    }: {
      apply: (list: RecordList) => RecordList;
      run: () => Promise<unknown>;
    }) => run(),
    onMutate: async ({ apply }) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<RecordList>(queryKey);
      if (previous) queryClient.setQueryData<RecordList>(queryKey, apply(previous));
      return { previous };
    },
    onError: (error, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(queryKey, ctx.previous);
      toast.error(errorMessage(error));
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.records.key() }),
        queryClient.invalidateQueries({
          queryKey: orpc.types.get.key({ input: { id: typeId } }),
        }),
      ]),
  });
}

/** Opens a record's page (cards, rows, events, pins). */
export function useOpenRecord() {
  const navigate = useNavigate();
  return useCallback(
    (record: Pick<RecordItem, "id">) =>
      void navigate({ to: "/records/$recordId", params: { recordId: record.id } }),
    [navigate],
  );
}
