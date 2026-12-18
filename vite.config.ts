import { defineConfig } from "vite-plus";

export default defineConfig({
  lint: {
    ignorePatterns: [
      "node_modules/**",
      "**/node_modules/**",
      "apps/web/dist/**",
      "apps/web/.vinxi/**",
      "apps/web/.tanstack/**",
      "apps/web/src/routeTree.gen.ts",
      "apps/mobile/.expo/**",
      "apps/mobile/dist/**",
      "apps/mobile/web-build/**",
      "apps/mobile/ios/**",
      "apps/mobile/android/**",
      "**/dist/**",
      "apps/web/.output/**",
      "packages/db/src/migrations/**",
    ],
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {
    ignorePatterns: [
      "node_modules/**",
      "**/node_modules/**",
      "apps/web/dist/**",
      "apps/web/.vinxi/**",
      "apps/web/.tanstack/**",
      "apps/web/src/routeTree.gen.ts",
      "apps/mobile/.expo/**",
      "apps/mobile/dist/**",
      "apps/mobile/web-build/**",
      "apps/mobile/ios/**",
      "apps/mobile/android/**",
      "**/dist/**",
      "apps/web/.output/**",
      "packages/db/src/migrations/**",
    ],
    singleQuote: false,
    semi: true,
    sortPackageJson: true,
  },
  test: {
    include: [
      "packages/*/src/**/*.test.ts",
      "apps/web/src/**/*.test.ts",
      "apps/bridge/src/**/*.test.ts",
    ],
    globalSetup: ["packages/test-postgres/src/global-setup.ts"],
    // Integration tests share one Postgres test database, on a server the global setup starts.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
  staged: {
    "*.{js,ts,jsx,tsx,vue,svelte,json,jsonc,css,md}": "vp check --fix",
  },
});
