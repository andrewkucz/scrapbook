# 0036 — The map: a visual editor over existing pieces, not a workflow engine

Accepted

## Decision

- **`/map` draws how a workspace's pieces connect.** The lanes are In (capture, email, agents, importers), Sort (inbox, rules), Routes, Store (types and their enrichers), Out (triggers, digests, exporters, dashboard), Destinations and Connections (connectors, sites, accounts). Each node shows its health and a headline number.
- **Edges only exist where the data model already has a reference.** For example:
  - a rule's outcome points at a route (or narrows to a few);
  - a route's `typeId` and `destinationId`;
  - an importer's or enricher's type;
  - a trigger's type and destination;
  - a digest's destination and its tiles' types;
  - an exporter's type;
  - a destination's or importer's connector and account.

  The map adds no tables and no "wires". Removing a page's reference removes the edge.

- **`map.get` is a read model.** It's one aggregated, workspace-scoped read in `packages/core` (through `WorkspaceScope`, like every other read). It returns nodes, edges and whether AI is configured, and it has an integration test.
- **Editing the map calls the ordinary procedures.** Dragging a route onto a type or a destination runs `routes.update`. Dragging a type onto a destination opens a prefilled `triggers.create`. Dragging a rule onto a route changes the rule's outcome, and a digest onto a destination changes the digest. Deleting an edge clears that reference or deletes the trigger or rule, always behind a confirm. Each lane's **+ Add** links to the existing create pages. The map has no write procedures of its own.
- **Layout is computed, not stored.** Columns are fixed by lane, and the order within a lane follows its neighbours. There's no node dragging and no saved positions.
- Rendering uses `@xyflow/react`, loaded only on the map page.

## Why

- The owner needs to see the in → stored → out picture and fix a missing link without visiting six pages. Those links are already explicit in the data, so drawing them costs nothing at run time.
- A workflow engine (nodes that run in the order they're wired, branching, per-edge mappings) would be a second automation model next to routes, rules and triggers. It would also be a second place for automation to break. n8n already covers long chains ([0009](0009-connector-contract.md)).

## Revisit when

- People keep wanting a relationship the model doesn't have (e.g. a chain from one destination to the next). Add it to the model first; the map then just draws it.
