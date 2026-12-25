import { Button, Form, HStack, Host, Label, ProgressView, Section, Text } from "@expo/ui/swift-ui";
import { font, foregroundStyle, scrollDismissesKeyboard } from "@expo/ui/swift-ui/modifiers";
import type { Enricher, RecordItem, RecordRef, TypeDef } from "@scrapbook/contract";
import { isEmptyValue, type FieldDef, type RecordData } from "@scrapbook/fields/defs";
import { useQuery } from "@tanstack/react-query";
import { Stack, router } from "expo-router";
import { Fragment, useState } from "react";
import { Alert, View } from "react-native";

import {
  LinkedItemsSection,
  RecentSendsSection,
  SendProgressSection,
  useSendToDestination,
} from "@/components/record-integrations";
import { EnrichmentNotes } from "@/components/enrichment-notes";
import { FieldFormContext, FieldWidget } from "@/fields";
import { errorIssues, errorMessage, type FieldIssue } from "@/lib/errors";
import { client, orpc, queryClient } from "@/lib/orpc";

const red = foregroundStyle("red");
const orange = foregroundStyle("orange");
const footnote = font({ textStyle: "footnote" });

/** Relation values come back as ids in `data` and as refs in `relations`; prefer the refs. */
function initialValues(type: TypeDef, record: RecordItem | null): RecordData {
  const values: RecordData = { ...record?.data };
  for (const f of type.fields) {
    const refs = record?.relations[f.key];
    if (f.kind === "relation" && refs) values[f.key] = refs.map((r) => r.id);
  }
  return values;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (isEmptyValue(a) && isEmptyValue(b)) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** "Edit & accept" for an agent's proposal (ADR 0022): start from its data, accept on submit. */
export interface ProposalAccept {
  data: RecordData;
  issues: FieldIssue[];
  /** Accepts with the edited data; throws to keep the form open with the error. */
  accept: (data: RecordData) => Promise<void>;
}

/** Whether an enricher can refresh this record: it has a stored external ref to look up. */
function canRefresh(enricher: Enricher, record: RecordItem): boolean {
  return Boolean(enricher.refField && !isEmptyValue(record.data[enricher.refField]));
}

/**
 * The generated form for a type (create when `record` is null, otherwise edit).
 * Saving is lenient: invalid data saves with `valid=false`, and its issues show next to the
 * fields and in a banner. Strict types reject instead; the error shows in the banner.
 * With `proposal`, it's the form for accepting an agent's proposal instead of a create.
 */
export function RecordForm({
  type,
  record,
  proposal,
}: {
  type: TypeDef;
  record: RecordItem | null;
  proposal?: ProposalAccept;
}) {
  const [saved, setSaved] = useState<RecordItem | null>(record);
  const [values, setValues] = useState<RecordData>(() =>
    proposal ? { ...proposal.data } : initialValues(type, record),
  );
  const [baseline, setBaseline] = useState<RecordData>(() =>
    proposal ? { ...proposal.data } : initialValues(type, record),
  );
  const [relationRefs, setRelationRefs] = useState<Record<string, RecordRef[]>>(
    () => record?.relations ?? {},
  );
  const [showHidden, setShowHidden] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ message: string; issues: FieldIssue[] } | null>(null);
  const sender = useSendToDestination(saved, (id) => void refreshExternalRefs(id));
  const enrichers = useQuery({
    ...orpc.enrichers.list.queryOptions({ input: { typeId: type.id } }),
    enabled: Boolean(saved),
  });
  const [refreshing, setRefreshing] = useState<{ name: string; error?: string } | null>(null);
  const busyRefreshing = Boolean(refreshing && refreshing.error === undefined);

  // Sends use the saved record, so they wait until edits are saved.
  const dirty = [...new Set([...Object.keys(values), ...Object.keys(baseline)])].some(
    (key) => !sameValue(values[key], baseline[key]),
  );

  const visible = type.fields.filter((f) => !f.hidden);
  const hidden = type.fields.filter((f) => f.hidden);
  // A rejected save (strict type) shows its issues; otherwise the saved record's.
  const issues = error ? error.issues : (saved?.issues ?? proposal?.issues ?? []);
  const fieldName = (key: string | null) => type.fields.find((f) => f.key === key)?.name ?? key;

  function setValue(key: string, value: unknown) {
    setValues((prev) => ({ ...prev, [key]: value }));
  }

  async function save() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      if (proposal) {
        const data = Object.fromEntries(Object.entries(values).filter(([, v]) => !isEmptyValue(v)));
        await proposal.accept(data);
        router.back();
        return;
      }
      let result: RecordItem;
      if (!saved) {
        const data = Object.fromEntries(Object.entries(values).filter(([, v]) => !isEmptyValue(v)));
        result = await client.records.create({ typeId: type.id, data });
      } else {
        // `update` merges: send only what changed, with null for cleared values.
        const data: RecordData = {};
        for (const key of new Set([...Object.keys(values), ...Object.keys(baseline)])) {
          if (!sameValue(values[key], baseline[key])) {
            data[key] = isEmptyValue(values[key]) ? null : values[key];
          }
        }
        result = await client.records.update({ id: saved.id, data });
      }
      queryClient.setQueryData(orpc.records.get.queryKey({ input: { id: result.id } }), result);
      void queryClient.invalidateQueries({ queryKey: orpc.records.list.key() });
      void queryClient.invalidateQueries({ queryKey: orpc.types.key() });
      setSaved(result);
      setBaseline(initialValues(type, result));
      setRelationRefs((prev) => ({ ...prev, ...result.relations }));
      // Valid: done. Invalid: stay so the issues can be fixed (the record is saved either way).
      if (result.valid) router.back();
    } catch (e) {
      setError({ message: errorMessage(e), issues: errorIssues(e) });
    } finally {
      setPending(false);
    }
  }

  /** After a send, pick up the item it created without touching unsaved edits. */
  async function refreshExternalRefs(id: string) {
    try {
      const fresh = await client.records.get({ id });
      queryClient.setQueryData(orpc.records.get.queryKey({ input: { id } }), fresh);
      setSaved((prev) => (prev ? { ...prev, externalRefs: fresh.externalRefs } : prev));
    } catch {
      // The run succeeded; the linked item shows next time the record loads.
    }
  }

  /** Looks the stored external ref up again and fills fields (no preview step). */
  async function refreshFrom(enricher: Enricher) {
    if (!saved || busyRefreshing) return;
    setRefreshing({ name: enricher.name });
    try {
      const result = await client.enrichers.refresh({ id: enricher.id, recordId: saved.id });
      setRefreshing(null);
      const names = result.changed.map((key) => fieldName(key));
      // The record screen remounts this form with the fresh record once it refetches.
      await queryClient.invalidateQueries({ queryKey: orpc.records.key() });
      Alert.alert(
        names.length ? `Updated from ${enricher.name}` : "Nothing changed",
        names.length ? names.join(", ") : `${enricher.name} had nothing new for this record.`,
      );
    } catch (e) {
      setRefreshing({ name: enricher.name, error: errorMessage(e) });
    }
  }

  function confirmDelete() {
    if (!saved) return;
    Alert.alert("Delete this record?", undefined, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          void client.records.delete({ id: saved.id }).then(
            () => {
              void queryClient.invalidateQueries({ queryKey: orpc.records.key() });
              void queryClient.invalidateQueries({ queryKey: orpc.types.key() });
              router.back();
            },
            (e: unknown) => setError({ message: errorMessage(e), issues: [] }),
          );
        },
      },
    ]);
  }

  function renderField(f: FieldDef) {
    const fieldIssues = issues.filter((i) => i.field === f.key);
    return (
      <Fragment key={f.id}>
        <FieldWidget field={f} value={values[f.key]} onChange={(v) => setValue(f.key, v)} />
        {fieldIssues.map((i, n) => (
          <Label
            key={n}
            title={i.message}
            systemImage="exclamationmark.circle"
            modifiers={[red, footnote]}
          />
        ))}
      </Fragment>
    );
  }

  const title = proposal ? "Edit & accept" : saved ? (saved.title ?? "Untitled") : "New record";
  const enricherList = saved ? (enrichers.data ?? []) : [];

  /** A capture-time enrichment found several matches: pick one in the reviewed flow. */
  function pickMatch(enricherId: string) {
    if (!saved) return;
    if (!enricherList.some((e) => e.id === enricherId)) {
      Alert.alert("Lookup not found", "It may have been deleted.");
      return;
    }
    router.push({ pathname: "/enrich", params: { id: enricherId, recordId: saved.id } });
  }

  return (
    <View className="flex-1">
      <Stack.Screen options={{ title, headerLargeTitle: false }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Menu
          icon="paperplane"
          accessibilityLabel="Send to…"
          title={dirty ? "Save your changes to send" : "Send to"}
          hidden={!saved || sender.destinations.length === 0}
          disabled={Boolean(sender.progress)}
        >
          {sender.destinations.map((d) => (
            <Stack.Toolbar.MenuAction
              key={d.id}
              disabled={dirty}
              subtitle={d.accountLabel ?? undefined}
              onPress={() => void sender.send(d)}
            >
              {d.name}
            </Stack.Toolbar.MenuAction>
          ))}
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.Menu
          icon="wand.and.stars"
          accessibilityLabel="Look up"
          title={dirty ? "Save your changes to look up" : "Look up with"}
          hidden={enricherList.length === 0}
          disabled={busyRefreshing}
        >
          {enricherList.flatMap((e) => {
            const items = [
              <Stack.Toolbar.MenuAction
                key={e.id}
                icon="magnifyingglass"
                disabled={dirty}
                onPress={() =>
                  saved &&
                  router.push({ pathname: "/enrich", params: { id: e.id, recordId: saved.id } })
                }
              >
                {e.name}
              </Stack.Toolbar.MenuAction>,
            ];
            if (saved && canRefresh(e, saved)) {
              items.push(
                <Stack.Toolbar.MenuAction
                  key={`${e.id}:refresh`}
                  icon="arrow.clockwise"
                  disabled={dirty}
                  onPress={() => void refreshFrom(e)}
                >
                  {`Refresh from ${e.name}`}
                </Stack.Toolbar.MenuAction>,
              );
            }
            return items;
          })}
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.Button variant="done" disabled={pending} onPress={() => void save()}>
          {proposal ? (pending ? "Accepting…" : "Accept") : pending ? "Saving…" : "Save"}
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <FieldFormContext
        value={{
          relationRefs,
          setRelationRefs: (key, refs) => setRelationRefs((prev) => ({ ...prev, [key]: refs })),
        }}
      >
        <Host style={{ flex: 1 }}>
          <Form modifiers={[scrollDismissesKeyboard("interactively")]}>
            <SendProgressSection progress={sender.progress} />
            {refreshing ? (
              <Section>
                {refreshing.error === undefined ? (
                  <HStack spacing={10}>
                    <ProgressView />
                    <Text>{`Refreshing from ${refreshing.name}…`}</Text>
                  </HStack>
                ) : (
                  <>
                    <Label
                      title={`Couldn't refresh from ${refreshing.name}`}
                      systemImage="xmark.octagon.fill"
                      modifiers={[red]}
                    />
                    <Text modifiers={[footnote]}>{refreshing.error}</Text>
                    <Button label="OK" onPress={() => setRefreshing(null)} />
                  </>
                )}
              </Section>
            ) : null}
            {error ? (
              <Section>
                <Label
                  title={proposal ? "Not accepted" : "Not saved"}
                  systemImage="xmark.octagon.fill"
                  modifiers={[red]}
                />
                <Text modifiers={[footnote]}>{error.message}</Text>
                {error.issues.map((i, n) => (
                  <Text key={n} modifiers={[footnote]}>
                    {i.field ? `${fieldName(i.field)}: ${i.message}` : i.message}
                  </Text>
                ))}
              </Section>
            ) : proposal && proposal.issues.length > 0 ? (
              <Section>
                <Label
                  title={
                    type.settings.strict
                      ? "Fix these to accept (strict type)"
                      : "The proposed values need fixing"
                  }
                  systemImage="exclamationmark.triangle.fill"
                  modifiers={[orange]}
                />
                {issues.map((i, n) => (
                  <Text key={n} modifiers={[footnote]}>
                    {i.field ? `${fieldName(i.field)}: ${i.message}` : i.message}
                  </Text>
                ))}
              </Section>
            ) : null}
            {!error && saved && !saved.valid ? (
              <Section>
                <Label
                  title="Saved, but needs fixing"
                  systemImage="exclamationmark.triangle.fill"
                  modifiers={[orange]}
                />
                {issues.map((i, n) => (
                  <Text key={n} modifiers={[footnote]}>
                    {i.field ? `${fieldName(i.field)}: ${i.message}` : i.message}
                  </Text>
                ))}
              </Section>
            ) : null}

            {saved ? (
              <EnrichmentNotes
                outcomes={saved.enrichment}
                fields={type.fields}
                onPick={dirty ? undefined : pickMatch}
              />
            ) : null}

            <Section
              footer={
                type.settings.description ? <Text>{type.settings.description}</Text> : undefined
              }
            >
              {visible.map(renderField)}
            </Section>

            {hidden.length > 0 ? (
              <Section>
                <Button
                  label={
                    showHidden ? "Hide hidden fields" : `Show hidden fields (${hidden.length})`
                  }
                  systemImage={showHidden ? "eye.slash" : "eye"}
                  onPress={() => setShowHidden(!showHidden)}
                />
                {showHidden ? hidden.map(renderField) : null}
              </Section>
            ) : null}

            {saved ? <LinkedItemsSection refs={saved.externalRefs} /> : null}
            {saved ? <RecentSendsSection recordId={saved.id} /> : null}

            {saved ? (
              <Section>
                <Button label="Delete" role="destructive" onPress={confirmDelete} />
              </Section>
            ) : null}
          </Form>
        </Host>
      </FieldFormContext>
    </View>
  );
}
