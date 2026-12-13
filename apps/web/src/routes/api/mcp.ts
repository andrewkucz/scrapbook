import { createFileRoute } from "@tanstack/react-router";

import { handleMcp } from "@/server/handlers";

const handle = ({ request }: { request: Request }) => handleMcp(request);

/** The MCP server for agents (ADR 0022). Authenticated by agent tokens, not sessions. */
export const Route = createFileRoute("/api/mcp")({
  server: {
    handlers: { GET: handle, POST: handle, DELETE: handle },
  },
});
