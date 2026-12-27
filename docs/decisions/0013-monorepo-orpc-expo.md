# 0013 — Monorepo: web + oRPC API, iOS Expo app, Vite+

Accepted

## Decision

**Layout:**

```
apps/
  web/         TanStack Start: UI, oRPC handlers (src/server), Better Auth, the OAuth return route, pg-boss workers (same process)
  mobile/      Expo (iOS): capture, triage, lists/views
packages/
  contract/    oRPC contract (shared by web, mobile, OpenAPI)
  core/        kernel logic: workspace-scoped data access, jobs, type registry, records, routes/rules, classifier
  db/          Drizzle kernel schema, migrations, generated per-type SQL views
  fields/      field kinds: schema fragment, Ajv validator, converters; widgets split web/native
  connectors/  ActionProvider contract + openapi/native/webhook/mcp connectors
  auth/        Better Auth instance factory (shared by the web app and tests)
  ui/          shared shadcn/ui components
  config/      shared tsconfig
```

- Procedure handlers live in `apps/web/src/server/router.ts` and take their services (`db`, `jobs`) from the oRPC context, so tests mount the same handlers on a test database.
- The mobile app depends only on `@scrapbook/contract`, never on server code.

**Tooling:** **Vite+** with pnpm workspaces and a catalog.

- `vp check` runs lint, format and types (`typeAware` + `typeCheck` on); `vp test` runs all unit and integration tests from the root config; `vp run -r` / `--filter` runs tasks across packages; `vp dev` / `vp build` handle the web app.
- Expo uses Metro, not Vite. Run its scripts with `vp run --filter ./apps/mobile …`.
- Keep a single React / React Native version via the catalog (duplicates break Expo).
- The Vite+ test runner can't parse React Native's Flow sources, so mobile tests stay in pure-TS packages.
- `expo-dev-client` is left out for now: its SDK 58 launcher doesn't compile with Xcode 27.0. Debug builds load from Metro without it.

**API: oRPC** mounted in TanStack Start server routes. No Hono.

- `RPCHandler` at `/api/rpc/*` serves the web and Expo clients.
- `OpenAPIHandler` at `/api/v1/*` serves the personal REST API and its OpenAPI spec (curl, scripts, n8n, iOS Shortcuts, later MCP).
- The contract is defined first (`@orpc/contract`) in `packages/contract`. The web app also calls through the oRPC client, so there is one API surface.

**Mobile: Expo, iOS only.** No Android build; we don't design for it.

- `RPCLink` needs an explicit base URL (`EXPO_PUBLIC_API_URL`).
- Auth: `@better-auth/expo` (server `expo()` plugin + `expoClient`, sessions in `expo-secure-store`). There's a reported issue with colon-separated keys in `expo-secure-store`.
- **Share target: `expo-sharing` receive support** (SDK 58+, experimental).
  - The config plugin adds an iOS share extension with `activationRule` `supportsWebUrlWithMaxCount`. `useIncomingShare` plus an Expo Router `+native-intent` handler routes to the inbox screen.
  - Caveat: the extension opens the main app, which Apple doesn't officially support.
  - Fallbacks: `expo-share-intent` (same mechanism), or `expo-share-extension`, which renders RN UI inside the share sheet (Apple-sanctioned; allows picking a route in place).
- **UI: `@expo/ui` SwiftUI components** (`Form`, `Section`, `Picker`, `DatePicker`, `Toggle`, `TextField`, `BottomSheet`, `ContextMenu`) for generated forms and triage sheets.
  - Components live in a `<Host>`, and layout inside it uses HStack/VStack, not flexbox.
  - Custom layouts (cards, gallery, ranked) use plain RN views + **Uniwind**.
  - The app doesn't mirror the web UI.

## Consequences

- Each field kind needs two widget sets (shadcn and SwiftUI).
- The REST API comes free from the same procedures.

## Revisit when

Expo turns out too heavy for capture and triage. The fallback is a PWA plus an iOS Shortcut.
