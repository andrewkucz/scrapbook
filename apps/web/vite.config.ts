import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { varlockVitePlugin } from "@varlock/vite-integration";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite-plus";

export default defineConfig({
  server: {
    port: 3001,
  },
  resolve: {
    tsconfigPaths: true,
  },
  build: {
    // Keeps React component names in production so in-app feedback can name the component an
    // element belongs to (ADR 0031).
    rolldownOptions: { output: { keepNames: true } },
  },
  plugins: [
    varlockVitePlugin({ ssrInjectMode: "auto-load" }),
    tailwindcss(),
    tanstackStart(),
    nitro({
      preset: "node-server",
      plugins: ["./src/server/plugins/boot.ts"],
      // The local bridge dials in over a WebSocket (ADR 0032).
      features: { websocket: true },
      handlers: [{ route: "/api/bridge/connect", handler: "./src/server/bridge-socket.ts" }],
    }),
    viteReact(),
  ],
});
