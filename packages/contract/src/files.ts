/**
 * Uploaded files (ADR 0040). Upload first, then put the returned value (or just its id) in a
 * record's `file` field. Bytes are served by `GET /api/files/{id}`.
 */
import { oc } from "@orpc/contract";
import { z } from "zod";

export const MAX_UPLOAD_BYTES = 50_000_000;

/** Backups carry their files, so a restore may be much bigger than any one upload. */
export const MAX_RESTORE_BYTES = 1_000_000_000;

export const fileValueSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  contentType: z.string(),
  size: z.number().int(),
});

export const filesContract = {
  files: {
    upload: oc
      .route({ method: "POST", path: "/files", tags: ["files"], summary: "Upload a file" })
      .input(z.object({ file: z.file().max(MAX_UPLOAD_BYTES) }))
      .output(fileValueSchema),
  },
};
