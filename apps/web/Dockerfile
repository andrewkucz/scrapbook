# Web app + API + pg-boss workers in one process (ADR 0006/0013).
# Build from the repo root: docker build -f apps/web/Dockerfile .
FROM node:26-slim AS builder
RUN npm install -g pnpm@12.29.0
WORKDIR /app

COPY . .
# Only the web app and the workspace packages it uses (skips Expo/React Native).
RUN --mount=type=cache,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir /pnpm-store --filter "@scrapbook/web..." --filter .

ENV NODE_ENV=production
# varlock validates the schema during the build; every value is read at runtime
# (`@defaultDynamic=true`, ssrInjectMode "auto-load"), so the build gets throwaway placeholders.
RUN cd apps/web && \
    BETTER_AUTH_SECRET=build-placeholder-build-placeholder-00 \
    BETTER_AUTH_URL=http://build.invalid \
    DATABASE_URL=postgresql://build.invalid/build \
    SECRETS_MASTER_KEY=YnVpbGQtcGxhY2Vob2xkZXItYnVpbGQtcGxhY2Vob2w= \
    pnpm run build

FROM node:26-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app /app

ENV HOST=0.0.0.0
ENV PORT=3001
EXPOSE 3001

# Runs from apps/web so varlock finds .env.schema and migrations resolve to packages/db.
WORKDIR /app/apps/web
# Workspace exports (EXPORT_DIR) and uploads (FILES_DIR); compose mounts volumes here.
RUN mkdir -p data/exports data/files && chown -R node:node data
USER node
CMD ["node", ".output/server/index.mjs"]
