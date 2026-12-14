import {
  Button,
  ContentUnavailableView,
  Form,
  HStack,
  Host,
  Image,
  Label,
  LabeledContent,
  ProgressView,
  RNHostView,
  Section,
  Spacer,
  Text,
  TextField,
  Toggle,
  VStack,
  type TextFieldRef,
} from "@expo/ui/swift-ui";
import {
  autocorrectionDisabled,
  bold,
  disabled,
  font,
  foregroundStyle,
  lineLimit,
  onSubmit,
  scrollDismissesKeyboard,
  submitLabel,
  textSelection,
} from "@expo/ui/swift-ui/modifiers";
import type { EnrichCandidate, TypeDef } from "@scrapbook/contract";
import { isEmptyValue } from "@scrapbook/fields/defs";
import { useQuery } from "@tanstack/react-query";
import { Stack, router, useLocalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useRef, useState } from "react";
import { Alert, Image as RNImage, View } from "react-native";

import { formatValue } from "@/fields/format";
import { asText } from "@/fields/label";
import { errorMessage } from "@/lib/errors";
import { client, orpc, queryClient } from "@/lib/orpc";

const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });
const primary = foregroundStyle({ type: "hierarchical", style: "primary" });
const red = foregroundStyle("red");
const subheadline = font({ textStyle: "subheadline" });
const footnote = font({ textStyle: "footnote" });

/**
 * Searches and previews call the outside source: never retry or refetch them behind the
 * user's back. Results stay cached for a few minutes so "back to results" is instant.
 */
const ONE_SHOT = { retry: false, staleTime: Infinity, gcTime: 5 * 60 * 1000 } as const;

/**
 * Enrich a record from one enricher (ADR 0024): search (HTTP) or read the record's URL
 * (ScrapeLoom), pick a candidate, review what would change, and apply the chosen fields.
 */
export default function EnrichScreen() {
  const { id, recordId } = useLocalSearchParams<{ id: string; recordId: string }>();
  const enricher = useQuery(orpc.enrichers.get.queryOptions({ input: { id } }));
  const record = useQuery(orpc.records.get.queryOptions({ input: { id: recordId } }));
  const type = useQuery({
    ...orpc.types.get.queryOptions({ input: { id: record.data?.typeId ?? "" } }),
    enabled: Boolean(record.data?.typeId),
  });
  const [picked, setPicked] = useState<EnrichCandidate | null>(null);
  // The submitted search; null = the enricher's own query, built from the record.
  const [query, setQuery] = useState<string | null>(null);

  const name = enricher.data?.name ?? "";
  const loadError = enricher.error ?? record.error;

  return (
    <>
      <Stack.Screen options={{ title: name ? `Enrich from ${name}` : "Enrich" }} />
      {picked ? (
        <PreviewStep
          enricherId={id}
          recordId={recordId}
          candidate={picked}
          type={type.data}
          onBack={() => setPicked(null)}
        />
      ) : (
        <>
          <Stack.Toolbar placement="left">
            <Stack.Toolbar.Button onPress={() => router.back()}>Cancel</Stack.Toolbar.Button>
          </Stack.Toolbar>
          <Host style={{ flex: 1 }}>
            {loadError ? (
              <ContentUnavailableView
                title="Couldn't load"
                systemImage="exclamationmark.triangle"
                description={errorMessage(loadError)}
              />
            ) : enricher.data ? (
              <SearchStep
                enricherId={id}
                recordId={recordId}
                byUrl={enricher.data.kind === "scrapeloom"}
                query={query}
                onQueryChange={setQuery}
                onPick={setPicked}
              />
            ) : (
              <ProgressView />
            )}
          </Host>
        </>
      )}
    </>
  );
}

function SearchStep({
  enricherId,
  recordId,
  byUrl,
  query,
  onQueryChange: setQuery,
  onPick,
}: {
  enricherId: string;
  recordId: string;
  /** ScrapeLoom reads the record's URL: there's nothing to type, and one candidate. */
  byUrl: boolean;
  query: string | null;
  onQueryChange: (query: string) => void;
  onPick: (candidate: EnrichCandidate) => void;
}) {
  const draft = useRef("");
  const edited = useRef(false);
  const field = useRef<TextFieldRef>(null);
  const search = useQuery({
    ...orpc.enrichers.search.queryOptions({ input: { id: enricherId, recordId, query } }),
    ...ONE_SHOT,
  });

  // Prefill the query field with the query the server built, until it's edited.
  const serverQuery = search.data?.query ?? null;
  useEffect(() => {
    if (byUrl || edited.current || serverQuery === null) return;
    draft.current = serverQuery;
    void field.current?.setText(serverQuery);
  }, [byUrl, serverQuery]);

  function run() {
    const next = draft.current.trim();
    if (!next) return;
    if (next === query) void search.refetch();
    else setQuery(next);
  }

  const candidates = search.data?.candidates ?? [];

  return (
    <Form modifiers={[scrollDismissesKeyboard("interactively")]}>
      {byUrl ? (
        <Section footer={<Text>Reads the record's link.</Text>}>
          <LabeledContent label="Link">
            <Text modifiers={[secondary, lineLimit(2), textSelection(true)]}>
              {search.data?.query ?? "…"}
            </Text>
          </LabeledContent>
        </Section>
      ) : (
        <Section title="Search">
          <HStack spacing={10}>
            <Image systemName="magnifyingglass" color="gray" size={15} />
            <TextField
              ref={field}
              placeholder="Search"
              onTextChange={(text) => {
                draft.current = text;
                edited.current = true;
              }}
              modifiers={[autocorrectionDisabled(), submitLabel("search"), onSubmit(run)]}
            />
          </HStack>
          <Button
            label="Search"
            systemImage="magnifyingglass"
            onPress={run}
            modifiers={[disabled(search.isFetching)]}
          />
        </Section>
      )}

      <Section title={byUrl ? "Found" : "Results"}>
        {search.isFetching ? (
          <ProgressView />
        ) : search.error ? (
          <ErrorRows
            title={byUrl ? "Couldn't read the link" : "Search failed"}
            error={search.error}
          >
            <Button
              label="Try again"
              systemImage="arrow.clockwise"
              onPress={() => void search.refetch()}
            />
          </ErrorRows>
        ) : candidates.length === 0 ? (
          <Text modifiers={[secondary]}>No matches. Try another search.</Text>
        ) : (
          candidates.map((c, n) => (
            <Button key={`${c.id}:${n}`} onPress={() => onPick(c)} modifiers={[primary]}>
              <CandidateRow candidate={c} chevron />
            </Button>
          ))
        )}
      </Section>
    </Form>
  );
}

function PreviewStep({
  enricherId,
  recordId,
  candidate,
  type,
  onBack,
}: {
  enricherId: string;
  recordId: string;
  candidate: EnrichCandidate;
  type: TypeDef | undefined;
  onBack: () => void;
}) {
  const preview = useQuery({
    ...orpc.enrichers.preview.queryOptions({ input: { id: enricherId, recordId, candidate } }),
    ...ONE_SHOT,
  });
  // The user's toggles; untouched changes use the server's default (`apply`).
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<unknown>(null);

  const changes = preview.data?.changes ?? [];
  const isOn = (c: { field: string; apply: boolean }) => chosen[c.field] ?? c.apply;
  const fields = changes.filter(isOn).map((c) => c.field);

  function show(key: string, value: unknown): string {
    if (isEmptyValue(value)) return "empty";
    const field = type?.fields.find((f) => f.key === key);
    return (field ? formatValue(field, value) : "") || asText(value);
  }

  async function apply() {
    if (applying || fields.length === 0) return;
    setApplying(true);
    setApplyError(null);
    try {
      await client.enrichers.apply({ id: enricherId, recordId, candidate, fields });
      await queryClient.invalidateQueries({ queryKey: orpc.records.key() });
      void queryClient.invalidateQueries({ queryKey: orpc.types.key() });
      router.back();
    } catch (e) {
      setApplyError(e);
    } finally {
      setApplying(false);
    }
  }

  const url = candidate.url;

  return (
    <>
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button icon="chevron.left" onPress={onBack} disabled={applying}>
          Results
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          variant="done"
          disabled={applying || preview.isFetching || fields.length === 0}
          onPress={() => void apply()}
        >
          {applying ? "Applying…" : "Apply"}
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Host style={{ flex: 1 }}>
        <Form>
          <Section>
            <CandidateRow candidate={candidate} />
            {url ? (
              <Button
                label="Open link"
                systemImage="safari"
                onPress={() =>
                  void WebBrowser.openBrowserAsync(url).catch((e: unknown) =>
                    Alert.alert("Couldn't open link", errorMessage(e)),
                  )
                }
              />
            ) : null}
          </Section>

          {applyError ? (
            <Section>
              <ErrorRows title="Couldn't apply" error={applyError} />
            </Section>
          ) : null}

          {preview.isFetching ? (
            <Section>
              <ProgressView />
            </Section>
          ) : preview.error ? (
            <Section>
              <ErrorRows title="Couldn't preview" error={preview.error}>
                <Button
                  label="Try again"
                  systemImage="arrow.clockwise"
                  onPress={() => void preview.refetch()}
                />
              </ErrorRows>
            </Section>
          ) : preview.data ? (
            <>
              {preview.data.errors.length ? (
                <Section title="Mapping problems">
                  {preview.data.errors.map((m, n) => (
                    <Text key={n} modifiers={[red, footnote, textSelection(true)]}>
                      {m}
                    </Text>
                  ))}
                </Section>
              ) : null}
              <Section
                title="Changes"
                footer={
                  changes.length ? (
                    <Text>
                      Fields that already have a value are off unless the enricher overwrites.
                    </Text>
                  ) : undefined
                }
              >
                {changes.length === 0 ? (
                  <Text modifiers={[secondary]}>
                    Nothing to change: the record already matches.
                  </Text>
                ) : (
                  changes.map((c) => (
                    <Toggle
                      key={c.field}
                      isOn={isOn(c)}
                      onIsOnChange={(on) => setChosen((prev) => ({ ...prev, [c.field]: on }))}
                    >
                      <VStack alignment="leading" spacing={2}>
                        <Text>{c.name}</Text>
                        <Text modifiers={[secondary, footnote, lineLimit(2)]}>
                          {show(c.field, c.from)}
                        </Text>
                        <HStack spacing={4}>
                          <Image systemName="arrow.right" color="gray" size={11} />
                          <Text modifiers={[subheadline, lineLimit(3)]}>{show(c.field, c.to)}</Text>
                        </HStack>
                      </VStack>
                    </Toggle>
                  ))
                )}
              </Section>
            </>
          ) : null}
        </Form>
      </Host>
    </>
  );
}

function CandidateRow({ candidate, chevron }: { candidate: EnrichCandidate; chevron?: boolean }) {
  const image = candidate.image && /^https?:\/\//.test(candidate.image) ? candidate.image : null;
  return (
    <HStack spacing={12}>
      {image ? (
        <RNHostView matchContents>
          <View pointerEvents="none">
            <RNImage
              source={{ uri: image }}
              resizeMode="cover"
              accessibilityIgnoresInvertColors
              style={{ width: 44, height: 44, borderRadius: 6, backgroundColor: "#8882" }}
            />
          </View>
        </RNHostView>
      ) : (
        <Image systemName="photo" color="gray" size={22} />
      )}
      <VStack alignment="leading" spacing={2}>
        <Text modifiers={[bold(), lineLimit(2)]}>{candidate.title ?? candidate.id}</Text>
        {candidate.subtitle ? (
          <Text modifiers={[secondary, subheadline, lineLimit(2)]}>{candidate.subtitle}</Text>
        ) : null}
      </VStack>
      <Spacer />
      {chevron ? <Image systemName="chevron.right" color="gray" size={13} /> : null}
    </HStack>
  );
}

function ErrorRows({
  title,
  error,
  children,
}: {
  title: string;
  error: unknown;
  children?: React.ReactNode;
}) {
  return (
    <>
      <Label title={title} systemImage="xmark.octagon.fill" modifiers={[red]} />
      <Text modifiers={[footnote, textSelection(true)]}>{errorMessage(error)}</Text>
      {children}
    </>
  );
}
