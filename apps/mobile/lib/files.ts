import type { FileValue } from "@scrapbook/fields/file";
import { filePath } from "@scrapbook/fields/file";
import { fileValueSchema } from "@scrapbook/contract";
import { useQuery } from "@tanstack/react-query";
import { Directory, File, Paths, UploadType } from "expo-file-system";

import { ENV } from "@/src/env";

import { authHeaders } from "./orpc";

const fileUrl = (id: string) => `${ENV.EXPO_PUBLIC_API_URL}${filePath(id)}`;

/** Opens the system file picker and uploads the pick; null if the user cancels. */
export async function pickAndUpload(): Promise<FileValue | null> {
  const picked = await File.pickFileAsync();
  if (picked.canceled) return null;
  const { result } = picked;
  const response = await result.upload(`${ENV.EXPO_PUBLIC_API_URL}/api/v1/files`, {
    uploadType: UploadType.MULTIPART,
    fieldName: "file",
    mimeType: result.type || "application/octet-stream",
    headers: await authHeaders(),
    sessionType: "foreground",
  });
  if (response.status !== 200) {
    throw new Error(
      response.status === 413 ? "The file is too big" : `Upload failed (${response.status})`,
    );
  }
  return fileValueSchema.parse(JSON.parse(response.body));
}

/** Downloads an upload to the cache and shows it in Quick Look. */
export async function previewFile(file: FileValue): Promise<void> {
  // One folder per id: names repeat, and Quick Look shows the file's name.
  const dir = new Directory(Paths.cache, "files", file.id);
  dir.create({ intermediates: true, idempotent: true });
  const target = new File(dir, file.name.replaceAll("/", "-"));
  if (!target.exists) {
    await File.downloadFileAsync(fileUrl(file.id), target, { headers: await authHeaders() });
  }
  await target.preview({ title: file.name });
}

/** Builds image sources for uploads, which need the session's headers. */
export function useFileSource(): (id: string) => { uri: string; headers?: Record<string, string> } {
  const headers = useQuery({ queryKey: ["auth-headers"], queryFn: authHeaders, staleTime: 60_000 });
  return (id) => ({ uri: fileUrl(id), headers: headers.data });
}
