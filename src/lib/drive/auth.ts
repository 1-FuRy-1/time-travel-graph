"use client";

import {
  DRIVE_APPDATA_SCOPE,
  DRIVE_FILE_SCOPE,
  DRIVE_SCOPE,
  type DriveErrorCode,
} from "@/types/drive";

export interface GoogleEnvConfig {
  clientId: string;
  pickerApiKey: string;
  appId: string;
  configured: boolean;
  missingVars: string[];
}

export function getGoogleEnvConfig(): GoogleEnvConfig {
  const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim() ?? "";
  const pickerApiKey = process.env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY?.trim() ?? "";
  const appId = process.env.NEXT_PUBLIC_GOOGLE_APP_ID?.trim() ?? "";

  const missingVars: string[] = [];
  if (!clientId) missingVars.push("NEXT_PUBLIC_GOOGLE_CLIENT_ID");
  if (!pickerApiKey) missingVars.push("NEXT_PUBLIC_GOOGLE_PICKER_API_KEY");
  if (!appId) missingVars.push("NEXT_PUBLIC_GOOGLE_APP_ID");

  return {
    clientId,
    pickerApiKey,
    appId,
    configured: missingVars.length === 0,
    missingVars,
  };
}

// --- Tab-scoped OAuth access token storage (sessionStorage + memory, NEVER localStorage) ---

const SESSION_DRIVE_TOKEN_KEY = "star_atlas_drive_session";
const LOCAL_DRIVE_FOLDER_KEY = "star_atlas_drive_folder";
const SESSION_RETURN_TO_KEY = "star_atlas_return_to";

let memoryAccessToken: string | null = null;
let memoryTokenExpiresAt = 0;
let memoryAppDataGranted = false;

function readSessionToken(): {
  accessToken: string;
  expiresAt: number;
  appDataGranted: boolean;
} | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_DRIVE_TOKEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      accessToken?: string;
      expiresAt?: number;
      appDataGranted?: boolean;
    };
    if (
      typeof parsed.accessToken === "string" &&
      parsed.accessToken.length > 0 &&
      typeof parsed.expiresAt === "number" &&
      Date.now() < parsed.expiresAt
    ) {
      return {
        accessToken: parsed.accessToken,
        expiresAt: parsed.expiresAt,
        appDataGranted: parsed.appDataGranted === true,
      };
    }
    window.sessionStorage.removeItem(SESSION_DRIVE_TOKEN_KEY);
    return null;
  } catch {
    return null;
  }
}

export function setMemoryAccessToken(
  token: string,
  expiresInSeconds = 3600,
  appDataGranted = false
): void {
  const expiresAt = Date.now() + Math.max(60, expiresInSeconds - 60) * 1000;
  memoryAccessToken = token;
  memoryTokenExpiresAt = expiresAt;
  memoryAppDataGranted = appDataGranted;

  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.setItem(
        SESSION_DRIVE_TOKEN_KEY,
        JSON.stringify({ accessToken: token, expiresAt, appDataGranted })
      );
    } catch {
      // Ignore sessionStorage restrictions
    }
  }
}

export function getMemoryAccessToken(): string | null {
  if (memoryAccessToken && Date.now() < memoryTokenExpiresAt) {
    return memoryAccessToken;
  }
  const restored = readSessionToken();
  if (restored) {
    memoryAccessToken = restored.accessToken;
    memoryTokenExpiresAt = restored.expiresAt;
    memoryAppDataGranted = restored.appDataGranted;
    return restored.accessToken;
  }
  return memoryAccessToken;
}

export function hasAppDataScope(): boolean {
  if (memoryAccessToken && Date.now() < memoryTokenExpiresAt) {
    return memoryAppDataGranted;
  }
  const restored = readSessionToken();
  if (restored) {
    memoryAccessToken = restored.accessToken;
    memoryTokenExpiresAt = restored.expiresAt;
    memoryAppDataGranted = restored.appDataGranted;
    return restored.appDataGranted;
  }
  return false;
}

export function isMemoryTokenExpired(): boolean {
  if (memoryAccessToken && Date.now() < memoryTokenExpiresAt) {
    return false;
  }
  const restored = readSessionToken();
  if (restored) {
    memoryAccessToken = restored.accessToken;
    memoryTokenExpiresAt = restored.expiresAt;
    memoryAppDataGranted = restored.appDataGranted;
    return false;
  }
  return true;
}

export function clearMemoryAccessToken(): void {
  memoryAccessToken = null;
  memoryTokenExpiresAt = 0;
  memoryAppDataGranted = false;
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.removeItem(SESSION_DRIVE_TOKEN_KEY);
    } catch {
      // Ignore sessionStorage restrictions
    }
  }
}

// --- Saved Drive folder preference (localStorage so folder choice persists across sessions) ---

export function saveSelectedFolder(folderId: string, folderName: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      LOCAL_DRIVE_FOLDER_KEY,
      JSON.stringify({ folderId, folderName })
    );
  } catch {
    // Ignore localStorage restrictions
  }
}

export function readSelectedFolder(): { folderId: string; folderName: string } | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LOCAL_DRIVE_FOLDER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { folderId?: string; folderName?: string };
    if (typeof parsed.folderId === "string" && parsed.folderId.length > 0) {
      return {
        folderId: parsed.folderId,
        folderName: typeof parsed.folderName === "string" && parsed.folderName ? parsed.folderName : "Star Atlas",
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearSelectedFolder(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(LOCAL_DRIVE_FOLDER_KEY);
  } catch {
    // Ignore localStorage restrictions
  }
}

export function saveReturnRoute(path: string): void {
  if (typeof window === "undefined" || !path.startsWith("/") || path === "/") return;
  try {
    window.sessionStorage.setItem(SESSION_RETURN_TO_KEY, path);
  } catch {
    // Ignore sessionStorage restrictions
  }
}

export function consumeReturnRoute(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const val = window.sessionStorage.getItem(SESSION_RETURN_TO_KEY);
    if (val) {
      window.sessionStorage.removeItem(SESSION_RETURN_TO_KEY);
      return val.startsWith("/") ? val : null;
    }
    return null;
  } catch {
    return null;
  }
}

// --- Minimal global types for dynamically loaded Google scripts ---

interface GisTokenResponse {
  access_token?: string;
  expires_in?: number | string;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface GisErrorResponse {
  type?: string;
  message?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

interface GoogleGlobal {
  accounts?: {
    oauth2?: {
      initTokenClient: (config: {
        client_id: string;
        scope: string;
        callback: (response: GisTokenResponse) => void;
        error_callback?: (error: GisErrorResponse) => void;
      }) => GisTokenClient;
      hasGrantedAllScopes?: (response: GisTokenResponse, ...scopes: string[]) => boolean;
      revoke?: (token: string, done?: () => void) => void;
    };
  };
  picker?: {
    Action: { PICKED: string; CANCEL: string };
    Feature: { SUPPORT_DRIVES?: string };
    ViewId: { FOLDERS: string };
    DocsView: new (viewId: string) => {
      setIncludeFolders: (include: boolean) => unknown;
      setSelectFolderEnabled: (enabled: boolean) => unknown;
      setMimeTypes: (mimeTypes: string) => unknown;
      setMode: (mode: string) => unknown;
    };
    PickerBuilder: new () => {
      addView: (view: unknown) => ReturnType<GoogleGlobal["picker"] extends infer P ? (P extends { PickerBuilder: new () => infer B } ? () => B : never) : never>;
      setOAuthToken: (token: string) => unknown;
      setDeveloperKey: (key: string) => unknown;
      setAppId: (appId: string) => unknown;
      setTitle: (title: string) => unknown;
      setCallback: (cb: (data: { action: string; docs?: Array<{ id: string; name: string }> }) => void) => unknown;
      build: () => { setVisible: (visible: boolean) => void };
    };
  };
}

interface GapiGlobal {
  load: (api: string, options: { callback: () => void; onerror?: () => void }) => void;
}

declare global {
  interface Window {
    google?: GoogleGlobal;
    gapi?: GapiGlobal;
  }
}

const GIS_SCRIPT_URL = "https://accounts.google.com/gsi/client";
const GAPI_SCRIPT_URL = "https://apis.google.com/js/api.js";

const loadedScripts = new Map<string, Promise<void>>();

function loadExternalScript(src: string): Promise<void> {
  const existing = loadedScripts.get(src);
  if (existing) return existing;

  const promise = new Promise<void>((resolve, reject) => {
    const alreadyInDom = document.querySelector(`script[src="${src}"]`) as HTMLScriptElement | null;
    if (alreadyInDom && alreadyInDom.dataset.loaded === "true") {
      resolve();
      return;
    }

    const script = alreadyInDom ?? document.createElement("script");
    script.src = src;
    script.async = true;
    script.defer = true;

    const handleLoad = () => {
      script.dataset.loaded = "true";
      resolve();
    };
    const handleError = () => {
      loadedScripts.delete(src);
      script.remove();
      reject(new Error(`Failed to load script: ${src}. Check your network or ad-blocker.`));
    };

    script.addEventListener("load", handleLoad, { once: true });
    script.addEventListener("error", handleError, { once: true });

    if (!alreadyInDom) {
      document.head.appendChild(script);
    }
  });

  loadedScripts.set(src, promise);
  return promise;
}

export async function ensureGisLoaded(): Promise<void> {
  if (typeof window === "undefined") {
    throw new Error("Google Identity Services can only run in the browser.");
  }
  await loadExternalScript(GIS_SCRIPT_URL);
  if (!window.google?.accounts?.oauth2) {
    throw new Error("Google Identity Services loaded but oauth2 API is unavailable.");
  }
}

export async function ensurePickerLoaded(): Promise<void> {
  if (typeof window === "undefined") {
    throw new Error("Google Picker can only run in the browser.");
  }
  await loadExternalScript(GAPI_SCRIPT_URL);
  if (!window.gapi) {
    throw new Error("Google API loader (gapi) is unavailable.");
  }
  if (window.google?.picker) return;

  await new Promise<void>((resolve, reject) => {
    window.gapi!.load("picker", {
      callback: () => resolve(),
      onerror: () => reject(new Error("Failed to initialize Google Picker API.")),
    });
  });

  if (!window.google?.picker) {
    throw new Error("Google Picker API failed to attach to window.google.picker.");
  }
}

export class DriveAuthError extends Error {
  readonly code: DriveErrorCode;
  constructor(code: DriveErrorCode, message: string) {
    super(message);
    this.name = "DriveAuthError";
    this.code = code;
  }
}

// --- Preloaded synchronous GIS token client (prevents browser popup blockers) ---

let cachedTokenClient: GisTokenClient | null = null;
let cachedTokenClientId: string | null = null;
let pendingTokenResolve:
  | ((value: { accessToken: string; expiresIn: number; appDataGranted: boolean }) => void)
  | null = null;
let pendingTokenReject: ((reason: Error) => void) | null = null;

function initCachedTokenClient(clientId: string): GisTokenClient | null {
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) return null;
  if (cachedTokenClient && cachedTokenClientId === clientId) {
    return cachedTokenClient;
  }

  cachedTokenClientId = clientId;
  cachedTokenClient = oauth2.initTokenClient({
    client_id: clientId,
    scope: DRIVE_SCOPE,
    callback: (response) => {
      const resolve = pendingTokenResolve;
      const reject = pendingTokenReject;
      pendingTokenResolve = null;
      pendingTokenReject = null;

      if (response.error) {
        if (response.error === "access_denied") {
          reject?.(
            new DriveAuthError(
              "PERMISSION_DENIED",
              "Google Drive access was denied. Please allow Drive file access to continue."
            )
          );
          return;
        }
        reject?.(
          new DriveAuthError(
            "SIGN_IN_CANCELLED",
            response.error_description || "Google Sign-In was cancelled."
          )
        );
        return;
      }

      const token = response.access_token;
      if (!token) {
        reject?.(new DriveAuthError("SIGN_IN_CANCELLED", "No access token returned by Google."));
        return;
      }

      const fileScopeGranted = oauth2.hasGrantedAllScopes
        ? oauth2.hasGrantedAllScopes(response, DRIVE_FILE_SCOPE)
        : (response.scope ?? "").includes("drive.file");

      if (!fileScopeGranted) {
        reject?.(
          new DriveAuthError(
            "SCOPE_NOT_GRANTED",
            "Star Atlas requires the Google Drive file permission (drive.file) checkbox to save your graphs."
          )
        );
        return;
      }

      const appDataGranted = oauth2.hasGrantedAllScopes
        ? oauth2.hasGrantedAllScopes(response, DRIVE_APPDATA_SCOPE)
        : (response.scope ?? "").includes("drive.appdata");

      const parsedExpires = Number(response.expires_in);
      const expiresIn = Number.isFinite(parsedExpires) && parsedExpires > 0 ? parsedExpires : 3600;
      setMemoryAccessToken(token, expiresIn, appDataGranted);
      resolve?.({ accessToken: token, expiresIn, appDataGranted });
    },
    error_callback: (error) => {
      const reject = pendingTokenReject;
      pendingTokenResolve = null;
      pendingTokenReject = null;

      if (error.type === "popup_failed_to_open") {
        reject?.(
          new DriveAuthError(
            "POPUP_BLOCKED",
            "Sign-in popup was blocked by your browser. Allow popups for this site and try again."
          )
        );
        return;
      }
      if (error.type === "popup_closed") {
        reject?.(
          new DriveAuthError(
            "SIGN_IN_CANCELLED",
            "Sign-in window was closed before completing authorization."
          )
        );
        return;
      }
      reject?.(
        new DriveAuthError(
          "UNKNOWN",
          error.message || "Google Sign-In encountered an unexpected error."
        )
      );
    },
  });

  return cachedTokenClient;
}

/**
 * Preloads Google Identity Services and pre-initializes the token client ahead of user clicks
 * so `requestGoogleAccessToken()` can trigger the popup synchronously inside the click gesture.
 */
export function preloadGoogleIdentity(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  const env = getGoogleEnvConfig();
  if (!env.clientId) return Promise.resolve();

  return ensureGisLoaded()
    .then(() => {
      initCachedTokenClient(env.clientId);
    })
    .catch(() => {
      // Errors surface gracefully if the user actually clicks Sign In
    });
}

/**
 * Opens the Google OAuth popup synchronously inside a user click gesture when GIS is preloaded,
 * avoiding browser popup blockers caused by an async `await` before `requestAccessToken()`.
 * Requests `drive.file` (required) and `drive.appdata` (optional, for remembered Gemini key).
 */
export function requestGoogleAccessToken(
  options: { prompt?: "consent" | "select_account" | "" } = {}
): Promise<{ accessToken: string; expiresIn: number; appDataGranted: boolean }> {
  const env = getGoogleEnvConfig();
  if (!env.clientId) {
    return Promise.reject(
      new DriveAuthError(
        "UNKNOWN",
        "Missing NEXT_PUBLIC_GOOGLE_CLIENT_ID. Configure .env.local to enable Google Sign-In."
      )
    );
  }

  // Fast synchronous path: GIS already preloaded -> call requestAccessToken directly inside click
  const readyClient = initCachedTokenClient(env.clientId);
  if (readyClient) {
    return new Promise<{ accessToken: string; expiresIn: number; appDataGranted: boolean }>(
      (resolve, reject) => {
        pendingTokenResolve = resolve;
        pendingTokenReject = reject;
        try {
          readyClient.requestAccessToken({ prompt: options.prompt ?? "" });
        } catch (err) {
          pendingTokenResolve = null;
          pendingTokenReject = null;
          reject(
            new DriveAuthError(
              "POPUP_BLOCKED",
              err instanceof Error ? err.message : "Could not open Google Sign-In popup."
            )
          );
        }
      }
    );
  }

  // Fallback if user clicked before preload finished: load script and initialize cleanly
  return ensureGisLoaded()
    .then(() => {
      const client = initCachedTokenClient(env.clientId);
      if (!client) {
        throw new DriveAuthError("NETWORK_ERROR", "Google Sign-In failed to initialize.");
      }
      return new Promise<{ accessToken: string; expiresIn: number; appDataGranted: boolean }>(
        (resolve, reject) => {
          pendingTokenResolve = resolve;
          pendingTokenReject = reject;
          try {
            client.requestAccessToken({ prompt: options.prompt ?? "" });
          } catch {
            pendingTokenResolve = null;
            pendingTokenReject = null;
            reject(
              new DriveAuthError(
                "POPUP_BLOCKED",
                "Google Sign-In popup was blocked because the Google script was still loading. Click Sign in with Google again."
              )
            );
          }
        }
      );
    })
    .catch((err) => {
      if (err instanceof DriveAuthError) throw err;
      throw new DriveAuthError(
        "NETWORK_ERROR",
        err instanceof Error ? err.message : "Could not load Google Sign-In script."
      );
    });
}

export function revokeGoogleAccessToken(token: string | null): void {
  clearMemoryAccessToken();
  if (token && typeof window !== "undefined" && window.google?.accounts?.oauth2?.revoke) {
    try {
      window.google.accounts.oauth2.revoke(token, () => {});
    } catch {
      // Ignore revoke errors on sign-out
    }
  }
}

/**
 * Opens Google Picker to let the user choose an existing Drive folder.
 * Passes BOTH setOAuthToken AND setAppId (numeric project number) so drive.file grants access.
 */
export async function openGoogleFolderPicker(
  accessToken: string
): Promise<{ folderId: string; folderName: string } | null> {
  const env = getGoogleEnvConfig();
  if (!env.pickerApiKey || !env.appId) {
    throw new DriveAuthError(
      "UNKNOWN",
      "Missing NEXT_PUBLIC_GOOGLE_PICKER_API_KEY or NEXT_PUBLIC_GOOGLE_APP_ID in .env.local."
    );
  }

  try {
    await ensurePickerLoaded();
  } catch (err) {
    throw new DriveAuthError(
      "NETWORK_ERROR",
      err instanceof Error ? err.message : "Could not load Google Picker."
    );
  }

  const pickerNs = window.google!.picker!;
  const view = new pickerNs.DocsView(pickerNs.ViewId.FOLDERS);
  view.setIncludeFolders(true);
  view.setSelectFolderEnabled(true);
  view.setMimeTypes("application/vnd.google-apps.folder");

  return new Promise<{ folderId: string; folderName: string } | null>((resolve) => {
    const builder = new pickerNs.PickerBuilder() as unknown as {
      addView: (v: unknown) => typeof builder;
      setOAuthToken: (t: string) => typeof builder;
      setDeveloperKey: (k: string) => typeof builder;
      setAppId: (id: string) => typeof builder;
      setTitle: (title: string) => typeof builder;
      setCallback: (
        cb: (data: { action: string; docs?: Array<{ id: string; name: string }> }) => void
      ) => typeof builder;
      build: () => { setVisible: (visible: boolean) => void };
    };

    const picker = builder
      .addView(view)
      .setOAuthToken(accessToken)
      .setDeveloperKey(env.pickerApiKey)
      .setAppId(env.appId)
      .setTitle("Choose a folder for Star Atlas")
      .setCallback((data) => {
        if (data.action === pickerNs.Action.PICKED && data.docs && data.docs.length > 0) {
          const picked = data.docs[0];
          resolve({ folderId: picked.id, folderName: picked.name });
        } else if (data.action === pickerNs.Action.CANCEL) {
          resolve(null);
        }
      })
      .build();

    picker.setVisible(true);
  });
}
