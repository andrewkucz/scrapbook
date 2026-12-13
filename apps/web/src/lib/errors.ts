type Issue = { field?: string | null; path?: Array<string | number>; message?: string };

/**
 * A readable message from an oRPC error, with input validation issues when present. Issues
 * that only repeat the message (or the field it already quotes) are left out, e.g.
 * `Traits "One" and "Two" both have a field with key "shared"`.
 */
export function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const data = (error as Error & { data?: unknown }).data;
  const issues =
    data && typeof data === "object" && "issues" in data && Array.isArray(data.issues)
      ? (data.issues as Issue[])
      : [];
  const details = issues
    .map((i) => ({ where: i.field ?? i.path?.join("."), message: i.message ?? "" }))
    .filter(
      ({ where, message }) =>
        !(message && error.message.includes(message)) &&
        !(where && error.message.includes(`"${where}"`)),
    )
    .slice(0, 5)
    .map(({ where, message }) => (where ? `${where}: ${message}` : message));
  return details.length === 0 ? error.message : `${error.message}: ${details.join("; ")}`;
}

/** An oRPC conflict (409), e.g. deleting something that's still in use. */
export function isConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: unknown; status?: unknown };
  return e.code === "CONFLICT" || e.status === 409;
}

/** An oRPC not-found (404), e.g. an id that was deleted. */
export function isNotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: unknown; status?: unknown };
  return e.code === "NOT_FOUND" || e.status === 404;
}
