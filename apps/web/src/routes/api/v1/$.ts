import { createFileRoute } from "@tanstack/react-router";

import { handleOpenApi } from "@/server/handlers";

const handle = ({ request }: { request: Request }) => handleOpenApi(request);

export const Route = createFileRoute("/api/v1/$")({
  server: {
    handlers: {
      HEAD: handle,
      GET: handle,
      POST: handle,
      PUT: handle,
      PATCH: handle,
      DELETE: handle,
    },
  },
});
