import { useQuery } from "@tanstack/react-query";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { useState } from "react";

import { RecordList } from "@/components/record-list";
import { orpc } from "@/lib/orpc";
import { useDebounced } from "@/lib/use-debounced";

/** One type's records. */
export default function TypeScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const type = useQuery(orpc.types.get.queryOptions({ input: { id } }));
  const [search, setSearch] = useState("");
  const debounced = useDebounced(search);

  return (
    <>
      <Stack.Screen options={{ title: type.data?.name ?? "" }} />
      <Stack.SearchBar
        placeholder="Search"
        hideWhenScrolling={false}
        onChangeText={(e) => setSearch(e.nativeEvent.text)}
        onCancelButtonPress={() => setSearch("")}
      />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          icon="plus"
          accessibilityLabel="New record"
          onPress={() =>
            router.push({ pathname: "/record/[id]", params: { id: "new", typeId: id } })
          }
        />
      </Stack.Toolbar>
      <RecordList typeId={id} search={debounced} types={type.data ? [type.data] : []} />
    </>
  );
}
