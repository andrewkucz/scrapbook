import { type FieldDef, fieldListSchema, newFieldId } from "@scrapbook/fields";

import { ValidationError } from "./errors";

/**
 * Validates a field list from a client: fills in missing field ids, then checks kinds,
 * options and duplicate keys. Issues name the field's key when it has one.
 */
export function parseFieldList(fields: unknown[]): FieldDef[] {
  const withIds = fields.map((f) =>
    f && typeof f === "object" && !("id" in f && f.id) ? { ...f, id: newFieldId() } : f,
  );
  const parsed = fieldListSchema.safeParse(withIds);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.map((i) => {
    const [index, ...rest] = i.path;
    const field = withIds[Number(index)] as { key?: unknown } | undefined;
    const name = typeof field?.key === "string" ? field.key : String(index ?? "");
    return { field: [name, ...rest.map(String)].join("."), message: i.message };
  });
  throw new ValidationError(
    issues.length === 1 ? `Invalid fields: ${issues[0]!.message}` : "Invalid fields",
    issues,
  );
}
