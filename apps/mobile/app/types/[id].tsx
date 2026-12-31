import { Label, Section, Text } from "@expo/ui/swift-ui";
import { foregroundStyle } from "@expo/ui/swift-ui/modifiers";
import type { TypeDef, View as SavedView } from "@scrapbook/contract";
import { isPlainList } from "@scrapbook/fields/defs";
import { VIEW_KIND_INFO, viewFilters, viewSort } from "@scrapbook/fields/views";
import { useQuery } from "@tanstack/react-query";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { useState } from "react";

import { ItemList } from "@/components/item-list";
import { RecordList } from "@/components/record-list";
import { BoardView } from "@/components/views/board-view";
import { CalendarView } from "@/components/views/calendar-view";
import { GalleryView } from "@/components/views/gallery-view";
import { MapView } from "@/components/views/map-view";
import { RankedView } from "@/components/views/ranked-view";
import { VIEW_ICON, shownFields } from "@/components/views/shared";
import { orpc } from "@/lib/orpc";
import { useDebounced } from "@/lib/use-debounced";

const orange = foregroundStyle("orange");

/** The view picked per type, kept for the session so going back and forth keeps it. */
const lastView = new Map<string, string | null>();

/**
 * One type's records: the implicit list (editable in place for a type kept as a list, ADR
 * 0043), or one of the type's saved views (ADR 0021), picked from the toolbar menu. Views are created and edited on the web; iOS shows them natively.
 */
export default function TypeScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const type = useQuery(orpc.types.get.queryOptions({ input: { id } }));
  const views = useQuery(orpc.views.list.queryOptions({ input: { typeId: id } }));
  const [selectedId, setSelectedId] = useState<string | null>(() => lastView.get(id) ?? null);
  const [editing, setEditing] = useState(false);
  const [search, setSearch] = useState("");
  const debounced = useDebounced(search);

  const saved = views.data ?? [];
  // A view deleted elsewhere falls back to the list.
  const view = saved.find((v) => v.id === selectedId) ?? null;
  const isList = Boolean(type.data?.settings.list);
  const canEdit = view ? view.kind === "ranked" && view.issues.length === 0 : isList;

  function select(next: string | null) {
    lastView.set(id, next);
    setSelectedId(next);
    setEditing(false);
  }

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
        <Stack.Toolbar.Menu
          icon={VIEW_ICON[view?.kind ?? "list"]}
          accessibilityLabel={`View: ${view?.name ?? "All records"}`}
          title="Views"
        >
          <Stack.Toolbar.MenuAction
            icon="list.bullet"
            isOn={!view}
            subtitle="The default list"
            onPress={() => select(null)}
          >
            All records
          </Stack.Toolbar.MenuAction>
          {saved.map((v) => (
            <Stack.Toolbar.MenuAction
              key={v.id}
              icon={VIEW_ICON[v.kind]}
              isOn={v.id === view?.id}
              subtitle={viewSubtitle(v)}
              onPress={() => select(v.id)}
            >
              {v.name}
            </Stack.Toolbar.MenuAction>
          ))}
          {saved.length === 0 && views.isSuccess ? (
            <Stack.Toolbar.MenuAction disabled subtitle="Gallery, board, calendar, map, ranked">
              Add views on the web
            </Stack.Toolbar.MenuAction>
          ) : null}
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.Button hidden={!canEdit} onPress={() => setEditing((e) => !e)}>
          {editing ? "Done" : "Edit"}
        </Stack.Toolbar.Button>
        <Stack.Toolbar.Button
          // A plain list is added to on its last line.
          hidden={type.data && isPlainList(type.data)}
          icon="plus"
          accessibilityLabel="New record"
          onPress={() =>
            router.push({ pathname: "/record/[id]", params: { id: "new", typeId: id } })
          }
        />
      </Stack.Toolbar>
      {type.data && view ? (
        <SavedViewContent
          key={view.id}
          type={type.data}
          view={view}
          search={debounced}
          editing={editing}
        />
      ) : type.data?.settings.list ? (
        <ItemList type={type.data} search={debounced} editing={editing} />
      ) : (
        <RecordList typeId={id} search={debounced} types={type.data ? [type.data] : []} />
      )}
    </>
  );
}

/** The kind under a view's name, unless the name already says it; or that it needs fixing. */
function viewSubtitle(view: SavedView): string | undefined {
  if (view.issues.length) return "Needs fixing";
  const label = VIEW_KIND_INFO[view.kind].label;
  return view.name.trim().toLowerCase() === label.toLowerCase() ? undefined : label;
}

function SavedViewContent({
  type,
  view,
  search,
  editing,
}: {
  type: TypeDef;
  view: SavedView;
  search: string;
  editing: boolean;
}) {
  const props = { type, view, search };
  // A view whose bound field is gone (or the wrong kind) shows why, over the plain list.
  if (view.issues.length) {
    return (
      <RecordList
        typeId={type.id}
        search={search}
        types={[type]}
        header={<ViewIssues view={view} />}
      />
    );
  }
  switch (view.kind) {
    case "gallery":
      return <GalleryView {...props} />;
    case "board":
      return <BoardView {...props} />;
    case "calendar":
      return <CalendarView {...props} />;
    case "map":
      return <MapView {...props} />;
    case "ranked":
      return <RankedView {...props} editing={editing} />;
    case "table":
    case "list":
      return (
        <RecordList
          typeId={type.id}
          search={search}
          types={[type]}
          sort={viewSort(view.config, type.fields)}
          filters={viewFilters(view.config, type.fields)}
          summary={view.config.fields?.length ? shownFields(type, view) : undefined}
        />
      );
  }
}

function ViewIssues({ view }: { view: SavedView }) {
  return (
    <Section
      title={`“${view.name}” needs fixing`}
      footer={<Text>Showing all records instead. Pick new fields for this view on the web.</Text>}
    >
      {view.issues.map((issue) => (
        <Label
          key={issue}
          title={issue}
          systemImage="exclamationmark.triangle.fill"
          modifiers={[orange]}
        />
      ))}
    </Section>
  );
}
