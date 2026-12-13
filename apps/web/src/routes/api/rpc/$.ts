import { createFileRoute } from "@tanstack/react-router";

import { handleRpc } from "@/server/handlers";

const handle = ({ request }: { request: Request }) => handleRpc(request);

export const Route = createFileRoute("/api/rpc/$")({
  server: { handlers: { GET: handle, POST: handle } },
});
