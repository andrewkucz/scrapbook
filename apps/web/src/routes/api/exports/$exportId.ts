import { createFileRoute } from "@tanstack/react-router";

import { handleExportDownload } from "@/server/handlers";

/** Downloads a workspace export (ADR 0023); session auth, owner only. */
export const Route = createFileRoute("/api/exports/$exportId")({
  server: {
    handlers: {
      GET: ({ request, params }) => handleExportDownload(request, params.exportId),
    },
  },
});
