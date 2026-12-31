/** The `file` kind's value: a reference to an upload. Pure, so clients can import it. */

export interface FileValue {
  id: string;
  name: string;
  contentType: string;
  /** Bytes. */
  size: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isFileId = (value: unknown): value is string =>
  typeof value === "string" && UUID.test(value);

/** The value as a file reference, if it is one (invalid records can hold anything). */
export function asFileValue(value: unknown): FileValue | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { id, name, contentType, size } = value as Record<string, unknown>;
  if (!isFileId(id) || typeof name !== "string") return null;
  return {
    id,
    name,
    contentType: typeof contentType === "string" ? contentType : "application/octet-stream",
    size: typeof size === "number" ? size : 0,
  };
}

/** Where the app serves the bytes (session or API key, owner only). */
export const filePath = (id: string) => `/api/files/${id}`;

/** An image browsers and iOS can show in place. */
export const isImageFile = (file: FileValue) =>
  /^image\/(png|jpeg|gif|webp|avif)$/.test(file.contentType);
