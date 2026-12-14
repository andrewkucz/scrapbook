import {
  Button,
  ContentUnavailableView,
  Form,
  Host,
  LabeledContent,
  ProgressView,
  Section,
  Text,
} from "@expo/ui/swift-ui";
import { textSelection } from "@expo/ui/swift-ui/modifiers";
import type { RecordItem } from "@scrapbook/contract";
import { useQuery } from "@tanstack/react-query";
import { Stack, useLocalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";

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
    // Keyed by `updatedAt` so a change made elsewhere (an enrichment) reloads the form.
    return (
      <RecordForm
        key={`${id}:${record.data?.updatedAt ?? ""}`}
        type={type.data}
        record={isNew ? null : (record.data ?? null)}
      />
    );
  }
  if (untyped && record.data) return <UntypedRecord record={record.data} />;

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
        ) : (
          <ProgressView />
        )}
      </Host>
    </>
  );
}

const display = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

/** Untyped records (e.g. "Just save" from the inbox) have no form: show what they hold. */
function UntypedRecord({ record }: { record: RecordItem }) {
  const entries = Object.entries(record.data);
  const url = typeof record.data.url === "string" ? record.data.url : null;
  return (
    <>
      <Stack.Screen options={{ title: record.title ?? "Saved item", headerLargeTitle: false }} />
      <Host style={{ flex: 1 }}>
        <Form>
          <Section footer={<Text>No type yet: give it one on the web to edit it as a form.</Text>}>
            {entries.map(([key, value]) => (
              <LabeledContent key={key} label={key}>
                <Text modifiers={[textSelection(true)]}>{display(value)}</Text>
              </LabeledContent>
            ))}
          </Section>
          {url ? (
            <Section>
              <Button onPress={() => void WebBrowser.openBrowserAsync(url)}>
                <Text>Open link</Text>
              </Button>
            </Section>
          ) : null}
        </Form>
      </Host>
    </>
  );
}
