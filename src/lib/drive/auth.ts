"use client";

import { DRIVE_SCOPE, type DriveErrorCode } from "@/types/drive";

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

// --- Strictly in-memory OAuth access token storage (never localStorage/sessionStorage/cookies) ---

let memoryAccessToken: string | null = null;
let memoryTokenExpiresAt = 0;

export function setMemoryAccessToken(token: string, expiresInSeconds = 3600): void {
  memoryAccessToken = token;
  // Treat token as expired 60s early to avoid mid-request expiry races
  memoryTokenExpiresAt = Date.now() + Math.max(60, expiresInSeconds - 60) * 1000;
}

export function getMemoryAccessToken(): string | null {
  return memoryAccessToken;
}

export function isMemoryTokenExpired(): boolean {
  if (!memoryAccessToken) return true;
  return Date.now() >= memoryTokenExpiresAt;
}

export function clearMemoryAccessToken(): void {
  memoryAccessToken = null;
  memoryTokenExpiresAt = 0;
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

/**
 * Opens the Google OAuth popup (must be called directly from a user click gesture).
 * Requests strictly `https://www.googleapis.com/auth/drive.file` scope.
 * Never persists the access token outside JS memory.
 */
export async function requestGoogleAccessToken(
  options: { prompt?: "consent" | "select_account" | "" } = {}
): Promise<{ accessToken: string; expiresIn: number }> {
  const env = getGoogleEnvConfig();
  if (!env.clientId) {
    throw new DriveAuthError(
      "UNKNOWN",
      "Missing NEXT_PUBLIC_GOOGLE_CLIENT_ID. Configure .env.local to enable Google Sign-In."
    );
  }

  try {
    await ensureGisLoaded();
  } catch (err) {
    throw new DriveAuthError(
      "NETWORK_ERROR",
      err instanceof Error ? err.message : "Could not load Google Sign-In script."
    );
  }

  const oauth2 = window.google!.accounts!.oauth2!;

  return new Promise<{ accessToken: string; expiresIn: number }>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: env.clientId,
      scope: DRIVE_SCOPE,
      callback: (response) => {
        if (response.error) {
          if (response.error === "access_denied") {
            reject(
              new DriveAuthError(
                "PERMISSION_DENIED",
                "Google Drive access was denied. Please allow Drive file access to continue."
              )
            );
            return;
          }
          reject(
            new DriveAuthError(
              "SIGN_IN_CANCELLED",
              response.error_description || "Google Sign-In was cancelled."
            )
          );
          return;
        }

        const token = response.access_token;
        if (!token) {
          reject(new DriveAuthError("SIGN_IN_CANCELLED", "No access token returned by Google."));
          return;
        }

        const scopeGranted = oauth2.hasGrantedAllScopes
          ? oauth2.hasGrantedAllScopes(response, DRIVE_SCOPE)
          : (response.scope ?? "").includes("drive.file");

        if (!scopeGranted) {
          reject(
            new DriveAuthError(
              "SCOPE_NOT_GRANTED",
              "Star Atlas requires the Google Drive file permission (drive.file) checkbox to save your graphs."
            )
          );
          return;
        }

        const parsedExpires = Number(response.expires_in);
        const expiresIn = Number.isFinite(parsedExpires) && parsedExpires > 0 ? parsedExpires : 3600;
        setMemoryAccessToken(token, expiresIn);
        resolve({ accessToken: token, expiresIn });
      },
      error_callback: (error) => {
        if (error.type === "popup_failed_to_open") {
          reject(
            new DriveAuthError(
              "POPUP_BLOCKED",
              "Sign-in popup was blocked by your browser. Allow popups for this site and try again."
            )
          );
          return;
        }
        if (error.type === "popup_closed") {
          reject(
            new DriveAuthError(
              "SIGN_IN_CANCELLED",
              "Sign-in window was closed before completing authorization."
            )
          );
          return;
        }
        reject(
          new DriveAuthError(
            "UNKNOWN",
            error.message || "Google Sign-In encountered an unexpected error."
          )
        );
      },
    });

    client.requestAccessToken({ prompt: options.prompt ?? "" });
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
