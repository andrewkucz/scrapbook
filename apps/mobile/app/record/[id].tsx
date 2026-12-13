import { ContentUnavailableView, Host, ProgressView } from "@expo/ui/swift-ui";
import { useQuery } from "@tanstack/react-query";
import { Stack, useLocalSearchParams } from "expo-router";

import { RecordForm } from "@/components/record-form";
import { errorMessage } from "@/lib/errors";
import { orpc } from "@/lib/orpc";

/** Edit a record, or create one when `id` is "new" (with `typeId`). */
export default function RecordScreen() {
  const { id, typeId } = useLocalSearchParams<{ id: string; typeId?: string }>();
  const isNew = id === "new";
  const record = useQuery({
    ...orpc.records.get.queryOptions({ input: { id } }),
    enabled: !isNew,
    staleTime: 0,
  });
  const resolvedTypeId = isNew ? typeId : record.data?.typeId;
  const type = useQuery({
    ...orpc.types.get.queryOptions({ input: { id: resolvedTypeId ?? "" } }),
    enabled: Boolean(resolvedTypeId),
  });

  const error = record.error ?? type.error;
  // The form copies the record once, so wait for a fresh copy rather than a cached one.
  const ready = type.data && (isNew || (record.data && record.isFetchedAfterMount));
  const untyped = !isNew && record.data && !record.data.typeId;

  if (ready) {
    return <RecordForm key={id} type={type.data} record={isNew ? null : (record.data ?? null)} />;
  }

  return (
    <>
      <Stack.Screen options={{ title: "", headerLargeTitle: false }} />
      <Host style={{ flex: 1 }}>
        {error ? (
          <ContentUnavailableView
            title="Couldn't load"
            systemImage="exclamationmark.triangle"
            description={errorMessage(error)}
          />
        ) : untyped ? (
          <ContentUnavailableView
            title="No type"
            systemImage="questionmark.folder"
            description="This record has no type, so there's no form for it."
          />
        ) : (
          <ProgressView />
        )}
      </Host>
    </>
  );
}
