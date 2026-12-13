/** A readable message from an oRPC error, including input validation issues when present. */
export function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const data = (error as Error & { data?: unknown }).data;
  const issues =
    data && typeof data === "object" && "issues" in data && Array.isArray(data.issues)
      ? (data.issues as Array<{
          field?: string | null;
          path?: Array<string | number>;
          message?: string;
        }>)
      : [];
  if (issues.length === 0) return error.message;
  const details = issues
    .slice(0, 5)
    .map((i) => {
      const where = i.field ?? i.path?.join(".");
      return where ? `${where}: ${i.message}` : i.message;
    })
    .join("; ");
  return `${error.message}: ${details}`;
}
