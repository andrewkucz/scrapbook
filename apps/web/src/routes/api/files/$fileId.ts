import { createFileRoute } from "@tanstack/react-router";

import { handleFileDownload } from "@/server/handlers";

/** Serves an uploaded file (ADR 0040); session or API key, owner only. */
export const Route = createFileRoute("/api/files/$fileId")({
  server: {
    handlers: {
      GET: ({ request, params }) => handleFileDownload(request, params.fileId),
    },
  },
});
