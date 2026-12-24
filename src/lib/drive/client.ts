"use client";

import type { z } from "zod";
import { UPLOAD_LIMITS } from "@/config/limits";
import {
  DRIVE_APP_ID_PROPERTY,
  type DriveErrorCode,
  type DriveFileRole,
} from "@/types/drive";
import {
  clearMemoryAccessToken,
  getMemoryAccessToken,
  isMemoryTokenExpired,
} from "@/lib/drive/auth";

const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3";

export interface DriveFileMeta {
  id: string;
  name: string;
  mimeType: string;
  trashed?: boolean;
  parents?: string[];
  modifiedTime?: string;
  appProperties?: Record<string, string>;
}

export class DriveApiError extends Error {
  readonly code: DriveErrorCode;
  readonly status?: number;
  constructor(code: DriveErrorCode, message: string, status?: number) {
    super(message);
    this.name = "DriveApiError";
    this.code = code;
    this.status = status;
  }
}

type TokenExpiredHandler = () => void;
let onTokenExpiredHandler: TokenExpiredHandler | null = null;

export function setDriveTokenExpiredHandler(handler: TokenExpiredHandler | null): void {
  onTokenExpiredHandler = handler;
}

async function parseGoogleErrorReason(res: Response): Promise<{ reason: string; message: string }> {
  try {
    const json = (await res.json()) as {
      error?: {
        message?: string;
        errors?: Array<{ reason?: string; message?: string }>;
      };
    };
    const reason = json.error?.errors?.[0]?.reason ?? "";
    const message = json.error?.message || json.error?.errors?.[0]?.message || res.statusText;
    return { reason, message };
  } catch {
    return { reason: "", message: res.statusText || "Google Drive request failed." };
  }
}

/**
 * Centralized fetch wrapper for Google Drive REST API v3.
 * - Never promises silent re-auth: on 401 or expired token, notifies context to show "Reconnect Drive".
 * - Cleanly maps 403 storageQuotaExceeded, 403 permission denied, 404 not found, and network errors.
 */
export async function driveFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const token = getMemoryAccessToken();
  if (!token || isMemoryTokenExpired()) {
    clearMemoryAccessToken();
    onTokenExpiredHandler?.();
    throw new DriveApiError(
      "TOKEN_EXPIRED",
      "Your Google Drive session expired. Click Reconnect Drive to continue.",
      401
    );
  }

  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);

  let res: Response;
  try {
    res = await fetch(url, { ...init, headers });
  } catch {
    throw new DriveApiError(
      "NETWORK_ERROR",
      "Network error while contacting Google Drive. Check your connection and retry."
    );
  }

  if (res.status === 401) {
    clearMemoryAccessToken();
    onTokenExpiredHandler?.();
    throw new DriveApiError(
      "TOKEN_EXPIRED",
      "Your Google Drive session expired. Click Reconnect Drive to continue.",
      401
    );
  }

  if (!res.ok) {
    const { reason, message } = await parseGoogleErrorReason(res);

    if (res.status === 403) {
      if (reason === "storageQuotaExceeded") {
        throw new DriveApiError(
          "STORAGE_QUOTA_EXCEEDED",
          "Your Google Drive storage is full. Free up space in Drive and try again.",
          403
        );
      }
      throw new DriveApiError(
        "PERMISSION_DENIED",
        message || "Google Drive permission denied.",
        403
      );
    }

    if (res.status === 404) {
      throw new DriveApiError(
        "FILE_NOT_FOUND",
        message || "The requested Drive file or folder was not found (it may have been deleted).",
        404
      );
    }

    throw new DriveApiError("UNKNOWN", message || `Drive error (${res.status})`, res.status);
  }

  return res;
}

/**
 * Fetches opaque permissionId (for account-switch detection) and account email (for Settings display)
 * from Drive's about endpoint using existing drive.file scope. Never logs or persists the email.
 */
export async function getDriveAccountInfo(): Promise<{ id: string | null; email: string | null }> {
  try {
    const res = await driveFetch(`${DRIVE_API_BASE}/about?fields=user(permissionId,emailAddress)`);
    const data = (await res.json()) as {
      user?: { permissionId?: string; emailAddress?: string };
    };
    const id = data.user?.permissionId?.trim() || null;
    const email = data.user?.emailAddress?.trim() || null;
    return { id, email };
  } catch {
    return { id: null, email: null };
  }
}

/**
 * Returns an opaque per-Google-account ID (permissionId) to detect account switches
 * without requesting email/profile scopes. Returns null if unavailable.
 */
export async function getDriveAccountId(): Promise<string | null> {
  const { id } = await getDriveAccountInfo();
  return id;
}

export async function listAppDataFilesByName(name: string): Promise<DriveFileMeta[]> {
  const escaped = name.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const q = encodeURIComponent(`name = '${escaped}' and trashed = false`);
  const fields = encodeURIComponent("files(id,name,mimeType,trashed,modifiedTime)");
  const res = await driveFetch(
    `${DRIVE_API_BASE}/files?spaces=appDataFolder&q=${q}&fields=${fields}&orderBy=modifiedTime desc&pageSize=10`
  );
  const data = (await res.json()) as { files?: DriveFileMeta[] };
  return data.files ?? [];
}

export async function createAppDataJsonFile(
  name: string,
  data: unknown
): Promise<DriveFileMeta> {
  const metadata = {
    name,
    parents: ["appDataFolder"],
    mimeType: "application/json",
  };
  const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
  const { body, boundary } = buildMultipartBody(metadata, blob, "application/json");

  const res = await driveFetch(
    `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,mimeType,trashed,modifiedTime`,
    {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body,
    }
  );
  return (await res.json()) as DriveFileMeta;
}

export async function deleteDriveFile(fileId: string): Promise<void> {
  try {
    await driveFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`, {
      method: "DELETE",
    });
  } catch (err) {
    if (err instanceof DriveApiError && err.code === "FILE_NOT_FOUND") {
      return;
    }
    throw err;
  }
}

/**
 * Hard guard: ensures Star Atlas can NEVER create loose files in My Drive root.
 */
function assertValidFolderId(folderId: string | null | undefined): asserts folderId is string {
  const trimmed = folderId?.trim();
  if (!trimmed || trimmed.toLowerCase() === "root") {
    throw new DriveApiError(
      "FOLDER_NOT_FOUND",
      "No valid Google Drive folder is selected. Please select or create a dedicated folder before saving files."
    );
  }
}

export async function getFileMetadata(fileId: string): Promise<DriveFileMeta> {
  const fields = encodeURIComponent("id,name,mimeType,trashed,parents,modifiedTime,appProperties");
  const res = await driveFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=${fields}`);
  return (await res.json()) as DriveFileMeta;
}

/**
 * Verifies a folder still exists and is not trashed. Throws FOLDER_NOT_FOUND or FOLDER_TRASHED cleanly.
 */
export async function verifyFolderAccessible(folderId: string): Promise<DriveFileMeta> {
  assertValidFolderId(folderId);
  try {
    const meta = await getFileMetadata(folderId);
    if (meta.trashed) {
      throw new DriveApiError(
        "FOLDER_TRASHED",
        "Your Star Atlas Drive folder was moved to Trash. Restore it, pick another folder, or create a new one.",
        404
      );
    }
    return meta;
  } catch (err) {
    if (err instanceof DriveApiError && err.code === "FILE_NOT_FOUND") {
      throw new DriveApiError(
        "FOLDER_NOT_FOUND",
        "Your Star Atlas Drive folder could not be found. Pick another folder or create a new one.",
        404
      );
    }
    throw err;
  }
}

export async function findIndexFileInFolder(folderId: string): Promise<DriveFileMeta | null> {
  assertValidFolderId(folderId);
  const q = encodeURIComponent(
    `'${folderId}' in parents and appProperties has { key='app' and value='${DRIVE_APP_ID_PROPERTY}' } and appProperties has { key='role' and value='index' } and trashed = false`
  );
  const fields = encodeURIComponent("files(id,name,mimeType,trashed,parents,modifiedTime,appProperties)");
  const res = await driveFetch(
    `${DRIVE_API_BASE}/files?q=${q}&fields=${fields}&orderBy=modifiedTime desc&pageSize=5`
  );
  const data = (await res.json()) as { files?: DriveFileMeta[] };
  return data.files?.[0] ?? null;
}

export async function findIndexFile(): Promise<DriveFileMeta | null> {
  const q = encodeURIComponent(
    `appProperties has { key='app' and value='${DRIVE_APP_ID_PROPERTY}' } and appProperties has { key='role' and value='index' } and trashed = false`
  );
  const fields = encodeURIComponent("files(id,name,mimeType,trashed,parents,modifiedTime,appProperties)");
  const res = await driveFetch(
    `${DRIVE_API_BASE}/files?q=${q}&fields=${fields}&orderBy=modifiedTime desc&pageSize=5`
  );
  const data = (await res.json()) as { files?: DriveFileMeta[] };
  return data.files?.[0] ?? null;
}

export async function findRootFolder(name?: string): Promise<DriveFileMeta | null> {
  const escapedName = name ? name.replace(/'/g, "\\'") : "";
  const nameClause = escapedName ? ` and name = '${escapedName}'` : "";
  const q = encodeURIComponent(
    `appProperties has { key='app' and value='${DRIVE_APP_ID_PROPERTY}' } and appProperties has { key='role' and value='root-folder' } and mimeType = 'application/vnd.google-apps.folder'${nameClause} and trashed = false`
  );
  const fields = encodeURIComponent("files(id,name,mimeType,trashed,parents,modifiedTime,appProperties)");
  const res = await driveFetch(
    `${DRIVE_API_BASE}/files?q=${q}&fields=${fields}&orderBy=modifiedTime desc&pageSize=5`
  );
  const data = (await res.json()) as { files?: DriveFileMeta[] };
  return data.files?.[0] ?? null;
}

export async function findPdfInFolderByName(
  folderId: string,
  fileName: string
): Promise<DriveFileMeta | null> {
  assertValidFolderId(folderId);
  const escaped = fileName.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const q = encodeURIComponent(
    `'${folderId}' in parents and name = '${escaped}' and appProperties has { key='app' and value='${DRIVE_APP_ID_PROPERTY}' } and appProperties has { key='role' and value='source-pdf' } and trashed = false`
  );
  const fields = encodeURIComponent("files(id,name,mimeType,trashed,parents,modifiedTime,appProperties)");
  const res = await driveFetch(
    `${DRIVE_API_BASE}/files?q=${q}&fields=${fields}&orderBy=modifiedTime desc&pageSize=5`
  );
  const data = (await res.json()) as { files?: DriveFileMeta[] };
  return data.files?.[0] ?? null;
}

export async function listAppFilesInFolder(
  folderId: string,
  role?: DriveFileRole
): Promise<DriveFileMeta[]> {
  assertValidFolderId(folderId);
  const roleClause = role
    ? ` and appProperties has { key='role' and value='${role}' }`
    : "";
  const q = encodeURIComponent(
    `'${folderId}' in parents and appProperties has { key='app' and value='${DRIVE_APP_ID_PROPERTY}' }${roleClause} and trashed = false`
  );
  const fields = encodeURIComponent(
    "nextPageToken,files(id,name,mimeType,trashed,parents,modifiedTime,appProperties)"
  );
  const all: DriveFileMeta[] = [];
  let pageToken: string | undefined;

  while (true) {
    const tokenClause = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "";
    const res = await driveFetch(
      `${DRIVE_API_BASE}/files?q=${q}&fields=${fields}&pageSize=100${tokenClause}`
    );
    const data = (await res.json()) as { files?: DriveFileMeta[]; nextPageToken?: string };
    if (data.files?.length) {
      all.push(...data.files);
    }
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }

  return all;
}

/**
 * Lists non-trashed Star Atlas subject folders directly inside `mainFolderId`.
 */
export async function listSubjectFoldersInDrive(mainFolderId: string): Promise<DriveFileMeta[]> {
  assertValidFolderId(mainFolderId);
  const q = encodeURIComponent(
    `'${mainFolderId}' in parents and mimeType = 'application/vnd.google-apps.folder' and appProperties has { key='app' and value='${DRIVE_APP_ID_PROPERTY}' } and appProperties has { key='role' and value='subject-folder' } and trashed = false`
  );
  const fields = encodeURIComponent(
    "nextPageToken,files(id,name,mimeType,trashed,parents,modifiedTime,appProperties)"
  );
  const all: DriveFileMeta[] = [];
  let pageToken: string | undefined;

  while (true) {
    const tokenClause = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "";
    const res = await driveFetch(
      `${DRIVE_API_BASE}/files?q=${q}&fields=${fields}&pageSize=100${tokenClause}`
    );
    const data = (await res.json()) as { files?: DriveFileMeta[]; nextPageToken?: string };
    if (data.files?.length) {
      all.push(...data.files);
    }
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }

  return all;
}

/**
 * Creates a subfolder directly inside `parentFolderId` (never in My Drive root).
 */
export async function createSubfolderInFolder(
  parentFolderId: string,
  name: string,
  appProperties: Record<string, string>
): Promise<DriveFileMeta> {
  assertValidFolderId(parentFolderId);
  const res = await driveFetch(
    `${DRIVE_API_BASE}/files?fields=id,name,mimeType,trashed,parents,modifiedTime,appProperties`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        parents: [parentFolderId],
        mimeType: "application/vnd.google-apps.folder",
        appProperties: {
          app: DRIVE_APP_ID_PROPERTY,
          ...appProperties,
        },
      }),
    }
  );
  return (await res.json()) as DriveFileMeta;
}

/**
 * Renames a Drive file or folder in place.
 */
export async function renameDriveFile(fileId: string, newName: string): Promise<DriveFileMeta> {
  const res = await driveFetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,trashed,parents,modifiedTime,appProperties`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newName }),
    }
  );
  return (await res.json()) as DriveFileMeta;
}

/**
 * Moves a Drive file or folder to Drive Trash (`trashed: true`) — never permanently deletes.
 * Tolerates 404 so retries after a partial failure remain idempotent.
 */
export async function trashDriveFile(fileId: string): Promise<void> {
  try {
    await driveFetch(
      `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=id,trashed`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trashed: true }),
      }
    );
  } catch (err) {
    if (err instanceof DriveApiError && err.code === "FILE_NOT_FOUND") {
      return;
    }
    throw err;
  }
}

/**
 * Idempotently moves a Drive file into `destinationFolderId`.
 * Reads current `parents` first; skips PATCH when already solely inside `destinationFolderId`.
 */
export async function moveDriveFileToFolder(
  fileId: string,
  destinationFolderId: string
): Promise<DriveFileMeta> {
  assertValidFolderId(destinationFolderId);
  const meta = await getFileMetadata(fileId);
  const currentParents = meta.parents ?? [];

  if (currentParents.length === 1 && currentParents[0] === destinationFolderId) {
    return meta;
  }

  const removeParents = currentParents.filter((p) => p !== destinationFolderId);
  const params = new URLSearchParams({
    fields: "id,name,mimeType,trashed,parents,modifiedTime,appProperties",
  });
  if (!currentParents.includes(destinationFolderId)) {
    params.set("addParents", destinationFolderId);
  }
  if (removeParents.length > 0) {
    params.set("removeParents", removeParents.join(","));
  }

  const res = await driveFetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?${params.toString()}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    }
  );
  return (await res.json()) as DriveFileMeta;
}

/**
 * Creates a new "Star Atlas" folder tagged with appProperties: { app: "star-atlas", role: "root-folder" }.
 */
export async function createStarAtlasFolder(name = "Star Atlas"): Promise<DriveFileMeta> {
  const res = await driveFetch(`${DRIVE_API_BASE}/files?fields=id,name,mimeType,trashed,appProperties`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name,
      mimeType: "application/vnd.google-apps.folder",
      appProperties: {
        app: DRIVE_APP_ID_PROPERTY,
        role: "root-folder",
      },
    }),
  });
  return (await res.json()) as DriveFileMeta;
}

function buildMultipartBody(
  metadata: Record<string, unknown>,
  contentBlob: Blob,
  contentType: string
): { body: Blob; boundary: string } {
  const boundary = `star_atlas_${Math.random().toString(36).slice(2)}`;
  const metaPart =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${contentType}\r\n\r\n`;
  const closing = `\r\n--${boundary}--`;
  return {
    body: new Blob([metaPart, contentBlob, closing], {
      type: `multipart/related; boundary=${boundary}`,
    }),
    boundary,
  };
}

export async function createJsonFile(params: {
  name: string;
  folderId: string;
  data: unknown;
  appProperties: Record<string, string>;
}): Promise<DriveFileMeta> {
  assertValidFolderId(params.folderId);
  const metadata = {
    name: params.name,
    parents: [params.folderId],
    mimeType: "application/json",
    appProperties: {
      app: DRIVE_APP_ID_PROPERTY,
      ...params.appProperties,
    },
  };
  const blob = new Blob([JSON.stringify(params.data)], { type: "application/json" });
  const { body, boundary } = buildMultipartBody(metadata, blob, "application/json");

  const res = await driveFetch(
    `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,mimeType,trashed,parents,modifiedTime,appProperties`,
    {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body,
    }
  );
  return (await res.json()) as DriveFileMeta;
}

export async function updateJsonFile(fileId: string, data: unknown): Promise<DriveFileMeta> {
  const res = await driveFetch(
    `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=id,name,mimeType,trashed,modifiedTime`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }
  );
  return (await res.json()) as DriveFileMeta;
}

/**
 * Downloads a JSON file from Drive and validates it strictly with Zod.
 * Throws DriveApiError("CORRUPT_JSON") if the JSON is truncated or fails schema validation.
 */
export async function downloadJsonFile<T>(fileId: string, schema: z.ZodSchema<T>): Promise<T> {
  const res = await driveFetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`
  );
  const rawText = await res.text();

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new DriveApiError(
      "CORRUPT_JSON",
      "A saved file in Google Drive appears corrupted or truncated (invalid JSON)."
    );
  }

  const validated = schema.safeParse(parsed);
  if (!validated.success) {
    throw new DriveApiError(
      "CORRUPT_JSON",
      "A saved file in Google Drive does not match the expected Star Atlas schema."
    );
  }
  return validated.data;
}

/**
 * Uploads a source PDF directly from browser to Google Drive.
 * Uses multipart upload for files <= 5 MB and Drive resumable upload for files > 5 MB.
 */
export async function uploadPdfToDrive(params: {
  file: File;
  folderId: string;
  graphId: string;
  sourceId: string;
  onProgress?: (percent: number) => void;
}): Promise<DriveFileMeta> {
  const { file, folderId, graphId, sourceId, onProgress } = params;
  assertValidFolderId(folderId);
  const metadata = {
    name: file.name,
    parents: [folderId],
    mimeType: file.type || "application/pdf",
    appProperties: {
      app: DRIVE_APP_ID_PROPERTY,
      role: "source-pdf",
      graphId,
      sourceId,
    },
  };

  if (file.size <= UPLOAD_LIMITS.DRIVE_RESUMABLE_UPLOAD_THRESHOLD_BYTES) {
    const { body, boundary } = buildMultipartBody(metadata, file, file.type || "application/pdf");
    const res = await driveFetch(
      `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,mimeType,appProperties`,
      {
        method: "POST",
        headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
        body,
      }
    );
    onProgress?.(100);
    return (await res.json()) as DriveFileMeta;
  }

  // Resumable upload session for PDFs > 5 MB
  const initRes = await driveFetch(
    `${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&fields=id,name,mimeType,appProperties`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": file.type || "application/pdf",
        "X-Upload-Content-Length": String(file.size),
      },
      body: JSON.stringify(metadata),
    }
  );

  const sessionUrl = initRes.headers.get("Location");
  if (!sessionUrl) {
    throw new DriveApiError("UNKNOWN", "Drive did not return a resumable upload session URL.");
  }

  const chunkSize = 2 * 1024 * 1024; // 2 MB chunks (multiple of 256 KB per Drive spec)
  let offset = 0;

  while (offset < file.size) {
    const end = Math.min(offset + chunkSize, file.size);
    const chunk = file.slice(offset, end);
    const isFinalChunk = end >= file.size;

    const token = getMemoryAccessToken();
    if (!token || isMemoryTokenExpired()) {
      onTokenExpiredHandler?.();
      throw new DriveApiError(
        "TOKEN_EXPIRED",
        "Your Google Drive session expired during upload. Click Reconnect Drive and retry.",
        401
      );
    }

    const chunkRes = await fetch(sessionUrl, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": file.type || "application/pdf",
        "Content-Range": `bytes ${offset}-${end - 1}/${file.size}`,
      },
      body: chunk,
    });

    if (chunkRes.status === 401) {
      onTokenExpiredHandler?.();
      throw new DriveApiError(
        "TOKEN_EXPIRED",
        "Your Google Drive session expired during upload. Click Reconnect Drive and retry.",
        401
      );
    }

    if (isFinalChunk) {
      if (!chunkRes.ok) {
        const { reason, message } = await parseGoogleErrorReason(chunkRes);
        if (reason === "storageQuotaExceeded") {
          throw new DriveApiError(
            "STORAGE_QUOTA_EXCEEDED",
            "Your Google Drive storage is full. Free up space and try again.",
            403
          );
        }
        throw new DriveApiError("UNKNOWN", message || "Failed to finish PDF upload.", chunkRes.status);
      }
      onProgress?.(100);
      return (await chunkRes.json()) as DriveFileMeta;
    }

    // 308 Resume Incomplete is the expected response for intermediate chunks
    if (chunkRes.status !== 308 && !chunkRes.ok) {
      const { message } = await parseGoogleErrorReason(chunkRes);
      throw new DriveApiError("UNKNOWN", message || "Resumable PDF upload failed.", chunkRes.status);
    }

    offset = end;
    onProgress?.(Math.round((offset / file.size) * 100));
  }

  throw new DriveApiError("UNKNOWN", "PDF upload ended unexpectedly.");
}
