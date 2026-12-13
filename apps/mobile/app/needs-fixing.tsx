import { useQuery } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { useState } from "react";

import { RecordList } from "@/components/record-list";
import { orpc } from "@/lib/orpc";
import { useDebounced } from "@/lib/use-debounced";

/** Invalid records (`valid=false`) across all types in the workspace. */
export default function NeedsFixingScreen() {
  const types = useQuery(orpc.types.list.queryOptions());
  const [search, setSearch] = useState("");
  const debounced = useDebounced(search);

  return (
    <>
      <Stack.SearchBar
        placeholder="Search"
        hideWhenScrolling={false}
        onChangeText={(e) => setSearch(e.nativeEvent.text)}
        onCancelButtonPress={() => setSearch("")}
      />
      <RecordList needsFixing search={debounced} types={types.data ?? []} />
    </>
  );
}
