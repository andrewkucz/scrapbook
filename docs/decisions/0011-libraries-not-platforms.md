# 0011 — Libraries, not platforms

Accepted

## Decision

- Everything generic comes from mature libraries and services ([stack](../stack.md)). Only the thin core is custom: kernel, field kinds, type editor, view composition, inbox/classifier/triage, routes/rules/mappings, connectors, generated projections.
- No platform as the base. **NocoBase and Glide Data Grid are ruled out.**
- Each library sits behind a small seam (view-kind wrapper, connector) so it can be swapped.

## Why

Platforms such as NocoBase, Directus, Baserow, Teable and Payload own the model, the UI or the license in ways that conflict with [0004](0004-storage-postgres-with-metadata-layer.md), [0007](0007-workspaces.md) and [0010](0010-classification-first-class.md).

## Revisit when

The custom core drags (consider an optional grid over the SQL views), or a permissively licensed platform appears with runtime types on Postgres and an embeddable UI.
