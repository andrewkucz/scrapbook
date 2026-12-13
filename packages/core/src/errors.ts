/** Domain errors; the API layer maps them to HTTP/oRPC errors. */
export class NotFoundError extends Error {
  constructor(what = "Not found") {
    super(what);
    this.name = "NotFoundError";
  }
}

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export class ValidationError extends Error {
  constructor(
    message: string,
    readonly issues: { field: string | null; message: string }[] = [],
  ) {
    super(message);
    this.name = "ValidationError";
  }
}
