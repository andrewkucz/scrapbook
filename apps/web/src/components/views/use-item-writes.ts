import type { RecordItem, TypeDef } from "@scrapbook/contract";
import type { FieldDef } from "@scrapbook/fields/defs";
import { type QueryKey, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import { draftItem, insertItems, moveItem, removeItem, replaceItem } from "@/lib/lists";
import { client, orpc } from "@/utils/orpc";

import type { RecordList } from "./use-view-records";

/**
 * Ids of items added here. An item shows (and can be edited, moved or have others added after
 * it) before the server has given it an id, so it starts with a temporary one.
 */
class ItemIds {
  #next = 0;
  readonly #real = new Map<string, string>();
  readonly #temporary = new Map<string, string>();

  temporary(): string {
    return `new-${++this.#next}`;
  }
  saved(temporary: string, real: string) {
    this.#real.set(temporary, real);
    this.#temporary.set(real, temporary);
  }
  /** The id to send; undefined for an item that never got saved. */
  real(id: string): string | undefined {
    return id.startsWith("new-") ? this.#real.get(id) : id;
  }
  /** The id the cached list has it under now. */
  current(id: string): string {
    return this.real(id) ?? id;
  }
  /** A React key that stays the same once the item is saved, so typing in it isn't cut off. */
  key(id: string): string {
    return this.#temporary.get(id) ?? id;
  }
}

function requireSaved(id: string | undefined): string {
  if (!id) throw new Error("That item wasn't saved");
  return id;
}

/**
 * Adds, edits, moves and deletes list items (ADR 0043). The list changes at once; requests run
 * one at a time in order, since each can depend on the one before. The list is refetched after
 * the last one, which also undoes what failed.
 */
export function useItemWrites(queryKey: QueryKey, type: TypeDef, field: FieldDef | undefined) {
  const queryClient = useQueryClient();
  const [ids] = useState(() => new ItemIds());
  const mutationKey = ["list-items", type.id];

  const change = (apply: (list: RecordList) => RecordList) =>
    queryClient.setQueryData<RecordList>(queryKey, (list) => list && apply(list));

  const { mutate } = useMutation({
    mutationKey,
    scope: { id: mutationKey.join(":") },
    mutationFn: (run: () => Promise<unknown>) => run(),
    onError: (error) => toast.error(errorMessage(error)),
    onSettled: async () => {
      // A refetch while more writes wait would briefly take their changes back.
      if (queryClient.isMutating({ mutationKey }) > 1) return;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.records.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.types.key() }),
      ]);
    },
  });

  /** Changes the list now, in the order writes are made, and queues the request. */
  const write = (apply: (list: RecordList) => RecordList, run: () => Promise<unknown>) => {
    // Restores the list from before a running refetch, at once; so the change comes after.
    void queryClient.cancelQueries({ queryKey });
    change(apply);
    mutate(run);
  };

  return {
    keyOf: (id: string) => ids.key(id),

    /** Adds items after `after` (null: first, left out: last). Returns the last one's id. */
    add(texts: string[], after?: string | null): string | undefined {
      if (!field || !texts.length) return undefined;
      const drafts = texts.map((text) => draftItem(ids.temporary(), type, field, text));
      write(
        (list) => insertItems(list, drafts, after && ids.current(after)),
        async () => {
          const { items } = await client.records.addItems({
            typeId: type.id,
            texts,
            after: after ? ids.real(after) : after,
          });
          drafts.forEach((draft, i) => ids.saved(draft.id, items[i]!.id));
          change((list) => drafts.reduce((l, d, i) => replaceItem(l, d.id, items[i]!), list));
        },
      );
      return drafts.at(-1)!.id;
    },

    setText(record: RecordItem, text: string) {
      if (!field) return;
      write(
        (list) => ({
          ...list,
          items: list.items.map((r) =>
            r.id === ids.current(record.id)
              ? { ...r, title: text, data: { ...r.data, [field.key]: text } }
              : r,
          ),
        }),
        () => client.records.setText({ id: requireSaved(ids.real(record.id)), text }),
      );
    },

    move(id: string, after: string | null) {
      write(
        (list) => moveItem(list, ids.current(id), after && ids.current(after)),
        () =>
          client.records.move({
            id: requireSaved(ids.real(id)),
            after: after && requireSaved(ids.real(after)),
          }),
      );
    },

    remove(id: string) {
      write(
        (list) => removeItem(list, ids.current(id)),
        () => client.records.delete({ id: requireSaved(ids.real(id)) }),
      );
    },
  };
}
