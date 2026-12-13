/** A readable message from an oRPC/fetch error. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "Something went wrong";
}

/** The oRPC error code (e.g. "NOT_FOUND"), if any. */
export function errorCode(error: unknown): string | undefined {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return undefined;
}

export interface FieldIssue {
  field: string | null;
  message: string;
}

/** Issues a strict type sent back with a rejected record (`BAD_REQUEST`, `data.issues`). */
export function errorIssues(error: unknown): FieldIssue[] {
  if (!error || typeof error !== "object" || !("data" in error)) return [];
  const data = error.data;
  if (!data || typeof data !== "object" || !("issues" in data) || !Array.isArray(data.issues)) {
    return [];
  }
  return data.issues.filter(
    (i): i is FieldIssue =>
      Boolean(i) && typeof i === "object" && typeof (i as FieldIssue).message === "string",
  );
}
