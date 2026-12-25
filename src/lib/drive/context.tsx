"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  clearMemoryAccessToken,
  clearSelectedFolder,
  DriveAuthError,
  getGoogleEnvConfig,
  getMemoryAccessToken,
  hasAppDataScope,
  isMemoryTokenExpired,
  openGoogleFolderPicker,
  preloadGoogleIdentity,
  readSelectedFolder,
  requestGoogleAccessToken,
  revokeGoogleAccessToken,
  saveReturnRoute,
  saveSelectedFolder,
  type GoogleEnvConfig,
} from "@/lib/drive/auth";
import {
  createStarAtlasFolder,
  DriveApiError,
  findIndexFile,
  findIndexFileInFolder,
  findRootFolder,
  getDriveAccountInfo,
  setDriveTokenExpiredHandler,
  verifyFolderAccessible,
} from "@/lib/drive/client";
import {
  createInitialIndexFile,
  deleteSavedGeminiKey,
  deleteSavedGroqKey,
  loadIndexFile,
  loadSavedGeminiKey,
  loadSavedGroqKey,
  rebuildIndexFromFolder,
  saveGeminiKeyToAppData,
  saveGroqKeyToAppData,
  saveIndexMerged,
} from "@/lib/drive/sync";
import { formatKeyRejectedMessage } from "@/lib/api-key-errors";
import type { DriveErrorCode, DriveIndex } from "@/types/drive";

const LEGACY_SESSION_GEMINI_KEY = "star_atlas_gemini_api_key";
const LEGACY_SESSION_GROQ_KEY = "star_atlas_groq_api_key";

export type AuthStatus =
  | "signed_out"
  | "signing_in"
  | "signed_in"
  | "expired";

export type SetupStep =
  | "signed_out"
  | "folder"     // First-time Step 2: create/pick Drive folder
  | "api_key"    // Step 3: add & verify Gemini API key
  | "ready";

export interface DriveContextValue {
  envConfig: GoogleEnvConfig;
  authStatus: AuthStatus;
  setupStep: SetupStep;
  hydrating: boolean;
  isFirstTimeUser: boolean;
  readOnlyBrowse: boolean;
  folderId: string | null;
  folderName: string | null;
  indexFileId: string | null;
  driveIndex: DriveIndex | null;
  accountEmail: string | null;
  geminiApiKey: string | null;
  groqApiKey: string | null;
  geminiKeyVersion: number;
  groqKeyVersion: number;
  appDataGranted: boolean;
  hasSavedGeminiKey: boolean;
  hasSavedGroqKey: boolean;
  savedKeyMessage: string | null;
  savedKeyRetryable: boolean;
  savedKeyBusy: boolean;
  savedGroqKeyMessage: string | null;
  savedGroqKeyRetryable: boolean;
  savedGroqKeyBusy: boolean;
  driveError: { code: DriveErrorCode; message: string } | null;
  busy: boolean;
  folderBusy: "create" | "pick" | null;
  lastSyncedAt: string | null;
  syncStatus: "idle" | "syncing" | "synced" | "error";

  // Actions
  signIn: () => Promise<void>;
  reconnectDrive: (options?: { skipPausedAction?: boolean }) => Promise<void>;
  signOut: () => void;
  createFolderAndInit: (customName?: string) => Promise<void>;
  createNewFolderAndSwitch: (customName: string) => Promise<void>;
  pickFolderAndInit: () => Promise<void>;
  changeFolder: () => Promise<void>;
  verifyAndSaveGeminiKey: (
    apiKey: string,
    options?: { remember?: boolean; keepModalOpen?: boolean }
  ) => Promise<{ valid: boolean; error?: string; retryable?: boolean; rememberError?: string }>;
  verifyAndSaveGroqKey: (
    apiKey: string,
    options?: { remember?: boolean; keepModalOpen?: boolean }
  ) => Promise<{ valid: boolean; error?: string; retryable?: boolean; rememberError?: string }>;
  retrySavedGeminiKey: () => Promise<void>;
  retrySavedGroqKey: () => Promise<void>;
  removeSavedGeminiKey: () => Promise<{ ok: boolean; error?: string }>;
  removeSavedGroqKey: () => Promise<{ ok: boolean; error?: string }>;
  markGeminiKeyRejected: (message?: string) => void;
  markGroqKeyRejected: (message?: string) => void;
  clearGeminiKey: () => void;
  clearGroqKey: () => void;
  enableReadOnlyBrowse: () => void;
  refreshIndex: () => Promise<void>;
  updateLocalIndex: (nextIndex: DriveIndex) => void;
  saveIndexUpdate: (nextIndex: DriveIndex) => Promise<DriveIndex>;
  recoverCorruptIndex: () => Promise<void>;
  clearError: () => void;
  setSyncStatus: (status: "idle" | "syncing" | "synced" | "error") => void;
  markSyncedNow: () => void;
  runWithDriveErrorHandling: <T>(fn: () => Promise<T>) => Promise<T>;
  openKeyModal: () => void;
  closeKeyModal: () => void;
  isKeyModalOpen: boolean;
}

const DriveContext = createContext<DriveContextValue | null>(null);

function clearLegacySessionGeminiKey(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(LEGACY_SESSION_GEMINI_KEY);
    window.sessionStorage.removeItem(LEGACY_SESSION_GROQ_KEY);
  } catch {
    // Ignore sessionStorage restrictions
  }
}

async function getDriveAccountInfoWithRetry(): Promise<{ id: string | null; email: string | null }> {
  const first = await getDriveAccountInfo();
  if (first.id) return first;
  return getDriveAccountInfo();
}

export function DriveProvider({ children }: { children: React.ReactNode }) {
  const envConfig = useMemo(() => getGoogleEnvConfig(), []);

  const [authStatus, setAuthStatus] = useState<AuthStatus>("signed_out");
  const [hydrating, setHydrating] = useState(true);
  const [isFirstTimeUser, setIsFirstTimeUser] = useState(false);
  const [readOnlyBrowse, setReadOnlyBrowse] = useState(false);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [folderName, setFolderName] = useState<string | null>(null);
  const [indexFileId, setIndexFileId] = useState<string | null>(null);
  const [driveIndex, setDriveIndex] = useState<DriveIndex | null>(null);
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const [geminiApiKey, setGeminiApiKey] = useState<string | null>(null);
  const [groqApiKey, setGroqApiKey] = useState<string | null>(null);
  const [geminiKeyVersion, setGeminiKeyVersion] = useState(0);
  const [groqKeyVersion, setGroqKeyVersion] = useState(0);
  const [appDataGranted, setAppDataGranted] = useState(false);
  const [savedKeyFileId, setSavedKeyFileId] = useState<string | null>(null);
  const [savedGroqKeyFileId, setSavedGroqKeyFileId] = useState<string | null>(null);
  const [hasSavedGeminiKey, setHasSavedGeminiKey] = useState(false);
  const [hasSavedGroqKey, setHasSavedGroqKey] = useState(false);
  const [savedKeyMessage, setSavedKeyMessage] = useState<string | null>(null);
  const [savedKeyRetryable, setSavedKeyRetryable] = useState(false);
  const [savedKeyBusy, setSavedKeyBusy] = useState(false);
  const [savedGroqKeyMessage, setSavedGroqKeyMessage] = useState<string | null>(null);
  const [savedGroqKeyRetryable, setSavedGroqKeyRetryable] = useState(false);
  const [savedGroqKeyBusy, setSavedGroqKeyBusy] = useState(false);
  const [driveError, setDriveError] = useState<{ code: DriveErrorCode; message: string } | null>(
    null
  );
  const [busy, setBusy] = useState(false);
  const [folderBusy, setFolderBusy] = useState<"create" | "pick" | null>(null);
  const [syncStatus, setSyncStatus] = useState<"idle" | "syncing" | "synced" | "error">("idle");
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [isKeyModalOpen, setIsKeyModalOpen] = useState(false);

  // In-flight mutex prevents double-clicks creating duplicate folders/index files
  const folderInitLockRef = useRef(false);
  // Remember the last paused action so clicking "Reconnect Drive" retries it cleanly
  const pausedActionRef = useRef<(() => Promise<unknown>) | null>(null);
  const didHydrateRef = useRef(false);
  // Guards async saved-key loads/verifies against sign-out or account switches
  const authSessionGenRef = useRef(0);
  // Per-provider guards so clearing/removing one key never cancels the other key's work
  const geminiKeyGenRef = useRef(0);
  const groqKeyGenRef = useRef(0);
  // Opaque Google Drive user permissionId held in memory only to detect account switches
  const activeAccountIdRef = useRef<string | null>(null);
  // Temporarily holds unverified saved keys in memory only for Retry after 429/503
  const pendingSavedKeyRef = useRef<string | null>(null);
  const pendingSavedGroqKeyRef = useRef<string | null>(null);

  const markSyncedNow = useCallback(() => {
    setLastSyncedAt(new Date().toISOString());
    setSyncStatus("synced");
  }, []);

  const handleDriveFailure = useCallback((err: unknown): { code: DriveErrorCode; message: string } => {
    if (err instanceof DriveApiError || err instanceof DriveAuthError) {
      return { code: err.code, message: err.message };
    }
    return {
      code: "UNKNOWN",
      message: err instanceof Error ? err.message : "An unexpected Google Drive error occurred.",
    };
  }, []);

  /**
   * Read-only Drive discovery:
   * 1. If a saved folderId exists in localStorage, verify it via read-only metadata call.
   *    NEVER auto-create a folder!
   * 2. Otherwise search Drive for an existing index.json to resume on a new device.
   * 3. If neither exists, show Step 2 with BOTH Create & Pick buttons idle and clickable.
   */
  const discoverExistingDriveSetup = useCallback(async (): Promise<boolean> => {
    setDriveError(null);
    try {
      const savedFolder = readSelectedFolder();

      if (savedFolder) {
        try {
          const folderMeta = await verifyFolderAccessible(savedFolder.folderId);
          const idxInFolder = await findIndexFileInFolder(folderMeta.id);

          if (idxInFolder) {
            const index = await loadIndexFile(idxInFolder.id);
            setFolderId(folderMeta.id);
            setFolderName(folderMeta.name);
            setIndexFileId(idxInFolder.id);
            setDriveIndex(index);
            setIsFirstTimeUser(false);
            saveSelectedFolder(folderMeta.id, folderMeta.name);
            markSyncedNow();
            return true;
          }

          // Folder exists & is accessible but has no index.json yet — initialize manifest only
          // (no new folder created!)
          const { fileId, index } = await createInitialIndexFile(folderMeta.id);
          setFolderId(folderMeta.id);
          setFolderName(folderMeta.name);
          setIndexFileId(fileId);
          setDriveIndex(index);
          setIsFirstTimeUser(false);
          saveSelectedFolder(folderMeta.id, folderMeta.name);
          markSyncedNow();
          return true;
        } catch (err) {
          if (err instanceof DriveApiError && err.code === "TOKEN_EXPIRED") {
            throw err;
          }
          // ONLY clear saved folder if Drive explicitly confirms it was deleted (404) or trashed.
          // Never wipe localStorage on transient network or 5xx errors!
          if (
            err instanceof DriveApiError &&
            (err.code === "FOLDER_NOT_FOUND" || err.code === "FOLDER_TRASHED")
          ) {
            clearSelectedFolder();
            setFolderId(null);
            setFolderName(null);
            setIndexFileId(null);
            setDriveIndex(null);
            setIsFirstTimeUser(false);
          } else {
            // Keep saved folder preference intact so the user can retry without losing their folder
            setFolderId(savedFolder.folderId);
            setFolderName(savedFolder.folderName);
          }
          setDriveError(handleDriveFailure(err));
          return false;
        }
      }

      // No saved folder in localStorage -> check if user already has an index.json in Drive
      const idxMeta = await findIndexFile();
      if (!idxMeta) {
        setIsFirstTimeUser(true);
        setFolderId(null);
        setFolderName(null);
        setIndexFileId(null);
        setDriveIndex(null);
        return false;
      }

      setIndexFileId(idxMeta.id);
      const index = await loadIndexFile(idxMeta.id);
      const resolvedFolderMeta = await verifyFolderAccessible(index.folderId).catch(() => null);
      const resolvedName = resolvedFolderMeta?.name ?? "Star Atlas";

      setFolderId(index.folderId);
      setFolderName(resolvedName);
      setDriveIndex(index);
      setIsFirstTimeUser(false);
      saveSelectedFolder(index.folderId, resolvedName);
      markSyncedNow();
      return true;
    } catch (err) {
      const mapped = handleDriveFailure(err);
      setDriveError(mapped);
      if (mapped.code === "CORRUPT_JSON") {
        try {
          const root = await findRootFolder();
          if (root) {
            setFolderId(root.id);
            setFolderName(root.name);
          }
        } catch {
          // Ignore secondary lookup error
        }
        setIsFirstTimeUser(false);
      } else if (mapped.code === "TOKEN_EXPIRED") {
        clearMemoryAccessToken();
        setAuthStatus("expired");
      } else {
        setIsFirstTimeUser(false);
      }
      return false;
    }
  }, [handleDriveFailure, markSyncedNow]);

  const clearGeminiKeyMemoryState = useCallback(() => {
    geminiKeyGenRef.current += 1;
    groqKeyGenRef.current += 1;
    pendingSavedKeyRef.current = null;
    pendingSavedGroqKeyRef.current = null;
    setGeminiApiKey(null);
    setGroqApiKey(null);
    setSavedKeyFileId(null);
    setSavedGroqKeyFileId(null);
    setHasSavedGeminiKey(false);
    setHasSavedGroqKey(false);
    setSavedKeyMessage(null);
    setSavedKeyRetryable(false);
    setSavedGroqKeyMessage(null);
    setSavedGroqKeyRetryable(false);
  }, []);

  const verifyLoadedSavedKey = useCallback(
    async (fileId: string, apiKey: string, sessionGen: number, keyGen: number): Promise<void> => {
      if (sessionGen !== authSessionGenRef.current || keyGen !== geminiKeyGenRef.current) return;
      setSavedKeyFileId(fileId);
      setHasSavedGeminiKey(true);

      try {
        const res = await fetch("/api/verify-key", {
          method: "POST",
          headers: { "x-user-api-key": apiKey },
        });
        const data = (await res.json().catch(() => ({}))) as {
          valid?: boolean;
          error?: string;
          retryable?: boolean;
        };
        if (sessionGen !== authSessionGenRef.current || keyGen !== geminiKeyGenRef.current) return;

        if (res.ok && data.valid) {
          pendingSavedKeyRef.current = null;
          setGeminiApiKey(apiKey);
          setGeminiKeyVersion((v) => v + 1);
          setSavedKeyMessage(null);
          setSavedKeyRetryable(false);
          return;
        }

        setGeminiApiKey(null);
        if (res.status === 429 || res.status === 503 || data.retryable === true) {
          // Temporary failure — keep saved key in Drive and allow Retry without calling it rejected
          pendingSavedKeyRef.current = apiKey;
          setSavedKeyRetryable(true);
          setSavedKeyMessage(
            res.status === 429
              ? "Couldn't verify your saved Gemini key right now (rate limit reached). Please try again shortly."
              : "Couldn't verify your saved Gemini key right now (temporarily unavailable). Please try again shortly."
          );
          return;
        }

        if (res.status === 401) {
          pendingSavedKeyRef.current = null;
          setSavedKeyRetryable(false);
          setSavedKeyMessage("Your saved Gemini key was rejected. Please enter a new key.");
          return;
        }

        pendingSavedKeyRef.current = apiKey;
        setSavedKeyRetryable(true);
        setSavedKeyMessage(
          "Couldn't verify your saved Gemini key right now. Please try again shortly."
        );
      } catch {
        if (sessionGen !== authSessionGenRef.current || keyGen !== geminiKeyGenRef.current) return;
        setGeminiApiKey(null);
        pendingSavedKeyRef.current = apiKey;
        setSavedKeyRetryable(true);
        setSavedKeyMessage(
          "Couldn't verify your saved Gemini key right now. Please try again shortly."
        );
      }
    },
    []
  );

  const verifyLoadedSavedGroqKey = useCallback(
    async (fileId: string, apiKey: string, sessionGen: number, keyGen: number): Promise<void> => {
      if (sessionGen !== authSessionGenRef.current || keyGen !== groqKeyGenRef.current) return;
      setSavedGroqKeyFileId(fileId);
      setHasSavedGroqKey(true);

      try {
        const res = await fetch("/api/verify-groq-key", {
          method: "POST",
          headers: { "x-user-groq-key": apiKey },
        });
        const data = (await res.json().catch(() => ({}))) as {
          valid?: boolean;
          error?: string;
          retryable?: boolean;
        };
        if (sessionGen !== authSessionGenRef.current || keyGen !== groqKeyGenRef.current) return;

        if (res.ok && data.valid) {
          pendingSavedGroqKeyRef.current = null;
          setGroqApiKey(apiKey);
          setGroqKeyVersion((v) => v + 1);
          setSavedGroqKeyMessage(null);
          setSavedGroqKeyRetryable(false);
          return;
        }

        setGroqApiKey(null);
        if (res.status === 429 || res.status === 503 || data.retryable === true) {
          pendingSavedGroqKeyRef.current = apiKey;
          setSavedGroqKeyRetryable(true);
          setSavedGroqKeyMessage(
            res.status === 429
              ? "Couldn't verify your saved Groq key right now (rate limit reached). Please try again shortly."
              : "Couldn't verify your saved Groq key right now (temporarily unavailable). Please try again shortly."
          );
          return;
        }

        if (res.status === 401) {
          pendingSavedGroqKeyRef.current = null;
          setSavedGroqKeyRetryable(false);
          setSavedGroqKeyMessage("Your saved Groq key was rejected. Please enter a new key.");
          return;
        }

        pendingSavedGroqKeyRef.current = apiKey;
        setSavedGroqKeyRetryable(true);
        setSavedGroqKeyMessage(
          "Couldn't verify your saved Groq key right now. Please try again shortly."
        );
      } catch {
        if (sessionGen !== authSessionGenRef.current || keyGen !== groqKeyGenRef.current) return;
        setGroqApiKey(null);
        pendingSavedGroqKeyRef.current = apiKey;
        setSavedGroqKeyRetryable(true);
        setSavedGroqKeyMessage(
          "Couldn't verify your saved Groq key right now. Please try again shortly."
        );
      }
    },
    []
  );

  /**
   * Loads gemini-key.json and groq-key.json independently from the hidden Drive appDataFolder
   * (if drive.appdata was granted), verifies each separately, and places valid keys in JS memory ONLY.
   * Never logs keys and never overwrites an existing gemini-key.json when groq-key.json is absent.
   */
  const loadAndVerifySavedGeminiKey = useCallback(
    async (granted: boolean, sessionGen: number): Promise<void> => {
      if (sessionGen !== authSessionGenRef.current) return;
      const keyGen = ++geminiKeyGenRef.current;

      if (!granted) {
        pendingSavedKeyRef.current = null;
        setGeminiApiKey(null);
        setSavedKeyFileId(null);
        setHasSavedGeminiKey(false);
        setSavedKeyRetryable(false);
        setSavedKeyMessage(
          "Saved-key permission was declined. You can enter your keys for this session."
        );
        return;
      }

      let loaded: { fileId: string; apiKey: string } | null = null;
      try {
        loaded = await loadSavedGeminiKey();
      } catch (err) {
        if (sessionGen !== authSessionGenRef.current || keyGen !== geminiKeyGenRef.current) return;
        if (err instanceof DriveApiError && err.code === "TOKEN_EXPIRED") {
          return;
        }
        pendingSavedKeyRef.current = null;
        setGeminiApiKey(null);
        setSavedKeyFileId(null);
        setHasSavedGeminiKey(false);
        setSavedKeyRetryable(false);
        setSavedKeyMessage(
          "Couldn't load your saved Gemini key from Google Drive. You can enter a key for this session."
        );
        return;
      }

      if (sessionGen !== authSessionGenRef.current || keyGen !== geminiKeyGenRef.current) return;
      if (!loaded) {
        pendingSavedKeyRef.current = null;
        setGeminiApiKey(null);
        setSavedKeyFileId(null);
        setHasSavedGeminiKey(false);
        setSavedKeyRetryable(false);
        setSavedKeyMessage(null);
        return;
      }

      await verifyLoadedSavedKey(loaded.fileId, loaded.apiKey, sessionGen, keyGen);
    },
    [verifyLoadedSavedKey]
  );

  const loadAndVerifySavedGroqKey = useCallback(
    async (granted: boolean, sessionGen: number): Promise<void> => {
      if (sessionGen !== authSessionGenRef.current) return;
      const keyGen = ++groqKeyGenRef.current;

      if (!granted) {
        pendingSavedGroqKeyRef.current = null;
        setGroqApiKey(null);
        setSavedGroqKeyFileId(null);
        setHasSavedGroqKey(false);
        setSavedGroqKeyRetryable(false);
        setSavedGroqKeyMessage(null);
        return;
      }

      let loaded: { fileId: string; apiKey: string } | null = null;
      try {
        loaded = await loadSavedGroqKey();
      } catch (err) {
        if (sessionGen !== authSessionGenRef.current || keyGen !== groqKeyGenRef.current) return;
        if (err instanceof DriveApiError && err.code === "TOKEN_EXPIRED") {
          return;
        }
        pendingSavedGroqKeyRef.current = null;
        setGroqApiKey(null);
        setSavedGroqKeyFileId(null);
        setHasSavedGroqKey(false);
        setSavedGroqKeyRetryable(false);
        setSavedGroqKeyMessage(
          "Couldn't load your saved Groq key from Google Drive. You can enter a key for this session."
        );
        return;
      }

      if (sessionGen !== authSessionGenRef.current || keyGen !== groqKeyGenRef.current) return;
      if (!loaded) {
        pendingSavedGroqKeyRef.current = null;
        setGroqApiKey(null);
        setSavedGroqKeyFileId(null);
        setHasSavedGroqKey(false);
        setSavedGroqKeyRetryable(false);
        setSavedGroqKeyMessage(null);
        return;
      }

      await verifyLoadedSavedGroqKey(loaded.fileId, loaded.apiKey, sessionGen, keyGen);
    },
    [verifyLoadedSavedGroqKey]
  );

  const retrySavedGeminiKey = useCallback(async (): Promise<void> => {
    const sessionGen = authSessionGenRef.current;
    const keyGen = ++geminiKeyGenRef.current;
    setSavedKeyBusy(true);
    try {
      const pendingKey = pendingSavedKeyRef.current;
      if (pendingKey && savedKeyFileId) {
        await verifyLoadedSavedKey(savedKeyFileId, pendingKey, sessionGen, keyGen);
      } else {
        await loadAndVerifySavedGeminiKey(hasAppDataScope(), sessionGen);
      }
    } finally {
      setSavedKeyBusy(false);
    }
  }, [loadAndVerifySavedGeminiKey, savedKeyFileId, verifyLoadedSavedKey]);

  const retrySavedGroqKey = useCallback(async (): Promise<void> => {
    const sessionGen = authSessionGenRef.current;
    const keyGen = ++groqKeyGenRef.current;
    setSavedGroqKeyBusy(true);
    try {
      const pendingKey = pendingSavedGroqKeyRef.current;
      if (pendingKey && savedGroqKeyFileId) {
        await verifyLoadedSavedGroqKey(savedGroqKeyFileId, pendingKey, sessionGen, keyGen);
      } else {
        await loadAndVerifySavedGroqKey(hasAppDataScope(), sessionGen);
      }
    } finally {
      setSavedGroqKeyBusy(false);
    }
  }, [loadAndVerifySavedGroqKey, savedGroqKeyFileId, verifyLoadedSavedGroqKey]);

  // Wire centralized driveFetch 401 handler -> clear token, preserve current route, show "Reconnect Drive"
  useEffect(() => {
    setDriveTokenExpiredHandler(() => {
      if (typeof window !== "undefined") {
        saveReturnRoute(window.location.pathname);
      }
      setAuthStatus("expired");
      setSyncStatus("error");
      setDriveError({
        code: "TOKEN_EXPIRED",
        message: "Your Google Drive session expired. Click Reconnect Drive to continue.",
      });
    });
    return () => setDriveTokenExpiredHandler(null);
  }, []);

  // Preload Google Identity Services, scrub any legacy sessionStorage Gemini key,
  // and on tab reload restore Drive setup + load any remembered key from appDataFolder into memory.
  useEffect(() => {
    if (didHydrateRef.current) return;
    didHydrateRef.current = true;

    void preloadGoogleIdentity();
    clearLegacySessionGeminiKey();

    const token = getMemoryAccessToken();
    if (!token || isMemoryTokenExpired()) {
      clearMemoryAccessToken();
      setAppDataGranted(false);
      setHydrating(false);
      return;
    }

    const granted = hasAppDataScope();
    const sessionGen = ++authSessionGenRef.current;
    setAppDataGranted(granted);
    setAuthStatus("signed_in");

    void Promise.all([
      discoverExistingDriveSetup(),
      loadAndVerifySavedGeminiKey(granted, sessionGen),
      loadAndVerifySavedGroqKey(granted, sessionGen),
      getDriveAccountInfo().then((info) => {
        if (sessionGen === authSessionGenRef.current) {
          activeAccountIdRef.current = info.id;
          setAccountEmail(info.email);
        }
      }),
    ]).finally(() => {
      setHydrating(false);
    });
  }, [discoverExistingDriveSetup, loadAndVerifySavedGeminiKey, loadAndVerifySavedGroqKey]);

  const signIn = useCallback(async () => {
    const sessionGen = ++authSessionGenRef.current;
    activeAccountIdRef.current = null;
    setAccountEmail(null);
    clearGeminiKeyMemoryState();
    setAppDataGranted(false);
    setAuthStatus("signing_in");
    setDriveError(null);
    // Start popup request SYNCHRONOUSLY before any await so browsers never block it
    const tokenPromise = requestGoogleAccessToken({ prompt: "" });
    try {
      const tokenRes = await tokenPromise;
      if (sessionGen !== authSessionGenRef.current) return;
      setAppDataGranted(tokenRes.appDataGranted);
      // Discover Drive setup & load any saved key BEFORE switching authStatus to signed_in
      await Promise.all([
        discoverExistingDriveSetup(),
        loadAndVerifySavedGeminiKey(tokenRes.appDataGranted, sessionGen),
        loadAndVerifySavedGroqKey(tokenRes.appDataGranted, sessionGen),
        getDriveAccountInfo().then((info) => {
          if (sessionGen === authSessionGenRef.current) {
            activeAccountIdRef.current = info.id;
            setAccountEmail(info.email);
          }
        }),
      ]);
      if (sessionGen !== authSessionGenRef.current) return;
      if (!isMemoryTokenExpired()) {
        setAuthStatus("signed_in");
      }
    } catch (err) {
      if (sessionGen !== authSessionGenRef.current) return;
      setAuthStatus("signed_out");
      setDriveError(handleDriveFailure(err));
    }
  }, [
    clearGeminiKeyMemoryState,
    discoverExistingDriveSetup,
    handleDriveFailure,
    loadAndVerifySavedGeminiKey,
    loadAndVerifySavedGroqKey,
  ]);

  const reconnectDrive = useCallback(async (options?: { skipPausedAction?: boolean }) => {
    setDriveError(null);
    setBusy(true);
    // Start popup request SYNCHRONOUSLY inside click gesture
    const tokenPromise = requestGoogleAccessToken({ prompt: "" });
    try {
      const tokenRes = await tokenPromise;
      const previousAccountId = activeAccountIdRef.current;
      const nextInfo = await getDriveAccountInfoWithRetry();
      const nextAccountId = nextInfo.id;
      const sameVerifiedAccount = Boolean(
        previousAccountId && nextAccountId && previousAccountId === nextAccountId
      );

      setAppDataGranted(tokenRes.appDataGranted);
      setAuthStatus("signed_in");
      setSyncStatus("idle");

      if (!sameVerifiedAccount) {
        const sessionGen = ++authSessionGenRef.current;
        activeAccountIdRef.current = nextAccountId;
        setAccountEmail(nextInfo.email);
        pausedActionRef.current = null;
        clearLegacySessionGeminiKey();
        clearGeminiKeyMemoryState();
        clearSelectedFolder();
        setFolderId(null);
        setFolderName(null);
        setIndexFileId(null);
        setDriveIndex(null);
        setIsFirstTimeUser(false);
        setReadOnlyBrowse(false);
        setLastSyncedAt(null);
        await Promise.all([
          discoverExistingDriveSetup(),
          loadAndVerifySavedGeminiKey(tokenRes.appDataGranted, sessionGen),
          loadAndVerifySavedGroqKey(tokenRes.appDataGranted, sessionGen),
        ]);
        return;
      }

      const retryFn = options?.skipPausedAction ? null : pausedActionRef.current;
      pausedActionRef.current = null;
      if (retryFn) {
        await retryFn();
      } else {
        if (nextInfo.email) setAccountEmail(nextInfo.email);
        const sessionGen = authSessionGenRef.current;
        const loads: Promise<void>[] = [];
        if (!driveIndex) {
          loads.push(discoverExistingDriveSetup().then(() => undefined));
        }
        // Apply identical guards whether driveIndex is loaded or still null so a rejected saved
        // key stays unused and a newer in-memory key is never overwritten on reconnect.
        if (tokenRes.appDataGranted) {
          if (!geminiApiKey && !savedKeyFileId) {
            loads.push(loadAndVerifySavedGeminiKey(true, sessionGen));
          }
          if (!groqApiKey && !savedGroqKeyFileId) {
            loads.push(loadAndVerifySavedGroqKey(true, sessionGen));
          }
        }
        if (loads.length > 0) await Promise.all(loads);
      }
    } catch (err) {
      setAuthStatus("expired");
      setDriveError(handleDriveFailure(err));
    } finally {
      setBusy(false);
    }
  }, [
    clearGeminiKeyMemoryState,
    discoverExistingDriveSetup,
    driveIndex,
    geminiApiKey,
    groqApiKey,
    handleDriveFailure,
    loadAndVerifySavedGeminiKey,
    loadAndVerifySavedGroqKey,
    savedGroqKeyFileId,
    savedKeyFileId,
  ]);

  const signOut = useCallback(() => {
    authSessionGenRef.current += 1;
    activeAccountIdRef.current = null;
    setAccountEmail(null);
    const token = getMemoryAccessToken();
    revokeGoogleAccessToken(token);
    clearLegacySessionGeminiKey();
    pausedActionRef.current = null;
    setAuthStatus("signed_out");
    setIsFirstTimeUser(false);
    setReadOnlyBrowse(false);
    setFolderId(null);
    setFolderName(null);
    setIndexFileId(null);
    setDriveIndex(null);
    setDriveError(null);
    setSyncStatus("idle");
    setLastSyncedAt(null);
    setAppDataGranted(false);
    clearGeminiKeyMemoryState();
  }, [clearGeminiKeyMemoryState]);

  /**
   * User-triggered "Create Folder" during onboarding.
   * Checks first for an existing app-tagged folder with the same name & reuses it instead of duplicating.
   */
  const createFolderAndInit = useCallback(
    async (customName?: string) => {
      if (folderInitLockRef.current) return;
      const desiredName = customName?.trim() || "Star Atlas";
      folderInitLockRef.current = true;
      setFolderBusy("create");
      setDriveError(null);
      try {
        const existingFolder = await findRootFolder(desiredName);
        const folder = existingFolder ?? (await createStarAtlasFolder(desiredName));

        const existingIdx = await findIndexFileInFolder(folder.id);

        if (existingIdx) {
          const index = await loadIndexFile(existingIdx.id);
          setFolderId(folder.id);
          setFolderName(folder.name);
          setIndexFileId(existingIdx.id);
          setDriveIndex(index);
          setIsFirstTimeUser(false);
          saveSelectedFolder(folder.id, folder.name);
          markSyncedNow();
          return;
        }

        const { fileId, index } = await createInitialIndexFile(folder.id);
        setFolderId(folder.id);
        setFolderName(folder.name);
        setIndexFileId(fileId);
        setDriveIndex(index);
        saveSelectedFolder(folder.id, folder.name);
        markSyncedNow();
      } catch (err) {
        setDriveError(handleDriveFailure(err));
      } finally {
        setFolderBusy(null);
        folderInitLockRef.current = false;
      }
    },
    [handleDriveFailure, markSyncedNow]
  );

  /**
   * Explicitly creates a fresh folder in Drive (Dashboard -> Folder Options -> Create New Folder),
   * initializes index.json inside it, and switches the active workspace to it.
   */
  const createNewFolderAndSwitch = useCallback(
    async (customName: string) => {
      if (folderInitLockRef.current) return;
      const desiredName = customName.trim() || "Star Atlas";
      folderInitLockRef.current = true;
      setFolderBusy("create");
      setDriveError(null);
      try {
        const folder = await createStarAtlasFolder(desiredName);
        // Clear old folder's index immediately so old graphs never remain if init fails halfway
        setFolderId(folder.id);
        setFolderName(folder.name);
        setIndexFileId(null);
        setDriveIndex(null);
        setLastSyncedAt(null);
        const { fileId, index } = await createInitialIndexFile(folder.id);
        setIndexFileId(fileId);
        setDriveIndex(index);
        setIsFirstTimeUser(false);
        saveSelectedFolder(folder.id, folder.name);
        markSyncedNow();
      } catch (err) {
        setDriveError(handleDriveFailure(err));
        throw err;
      } finally {
        setFolderBusy(null);
        folderInitLockRef.current = false;
      }
    },
    [handleDriveFailure, markSyncedNow]
  );

  const pickFolderAndInit = useCallback(async () => {
    if (folderInitLockRef.current) return;
    const token = getMemoryAccessToken();
    if (!token || isMemoryTokenExpired()) {
      clearMemoryAccessToken();
      setAuthStatus("expired");
      setDriveError({
        code: "TOKEN_EXPIRED",
        message: "Your Google Drive session expired. Click Reconnect Drive to continue.",
      });
      return;
    }

    folderInitLockRef.current = true;
    setFolderBusy("pick");
    setDriveError(null);
    try {
      const picked = await openGoogleFolderPicker(token);
      if (!picked) {
        return; // User cancelled Picker — keep current folder intact
      }

      // Clear old folder's graphs immediately when switching to a different folder
      if (picked.folderId !== folderId) {
        setFolderId(picked.folderId);
        setFolderName(picked.folderName);
        setIndexFileId(null);
        setDriveIndex(null);
        setLastSyncedAt(null);
      }

      const idxInPicked = await findIndexFileInFolder(picked.folderId);
      if (idxInPicked) {
        const loaded = await loadIndexFile(idxInPicked.id);
        setFolderId(picked.folderId);
        setFolderName(picked.folderName);
        setIndexFileId(idxInPicked.id);
        setDriveIndex(loaded);
        setIsFirstTimeUser(false);
        saveSelectedFolder(picked.folderId, picked.folderName);
        markSyncedNow();
        return;
      }

      const { fileId, index } = await createInitialIndexFile(picked.folderId);
      setFolderId(picked.folderId);
      setFolderName(picked.folderName);
      setIndexFileId(fileId);
      setDriveIndex(index);
      setIsFirstTimeUser(false);
      saveSelectedFolder(picked.folderId, picked.folderName);
      markSyncedNow();
    } catch (err) {
      setDriveError(handleDriveFailure(err));
    } finally {
      setFolderBusy(null);
      folderInitLockRef.current = false;
    }
  }, [folderId, handleDriveFailure, markSyncedNow]);

  const changeFolder = useCallback(async () => {
    await pickFolderAndInit();
  }, [pickFolderAndInit]);

  const verifyAndSaveGeminiKey = useCallback(
    async (
      rawKey: string,
      options?: { remember?: boolean; keepModalOpen?: boolean }
    ): Promise<{ valid: boolean; error?: string; retryable?: boolean; rememberError?: string }> => {
      const trimmed = rawKey.trim();
      if (!trimmed) {
        return { valid: false, error: "Please paste your free Gemini API key.", retryable: false };
      }

      const sessionGen = authSessionGenRef.current;
      const keyGen = ++geminiKeyGenRef.current;
      try {
        const res = await fetch("/api/verify-key", {
          method: "POST",
          headers: { "x-user-api-key": trimmed },
        });
        const data = (await res.json().catch(() => ({}))) as {
          valid?: boolean;
          error?: string;
          retryable?: boolean;
        };
        if (sessionGen !== authSessionGenRef.current || keyGen !== geminiKeyGenRef.current) {
          return { valid: false, error: "Session changed while verifying key.", retryable: false };
        }
        if (!res.ok || !data.valid) {
          if (res.status === 429) {
            return {
              valid: false,
              retryable: true,
              error: "Gemini rate limit reached right now. Please try again shortly.",
            };
          }
          if (res.status === 503 || data.retryable === true) {
            return {
              valid: false,
              retryable: true,
              error: "Gemini is temporarily unavailable right now. Please try again shortly.",
            };
          }
          return {
            valid: false,
            retryable: false,
            error: data.error || "Invalid Gemini API key. Check Google AI Studio and try again.",
          };
        }

        pendingSavedKeyRef.current = null;
        setGeminiApiKey(trimmed);
        setGeminiKeyVersion((v) => v + 1);
        setSavedKeyMessage(null);
        setSavedKeyRetryable(false);

        if (options?.remember) {
          if (!hasAppDataScope()) {
            const rememberError =
              "Saved-key permission was declined. Your key is active for this session only.";
            setSavedKeyMessage(rememberError);
            setDriveError({ code: "PERMISSION_DENIED", message: rememberError });
            return { valid: true, rememberError };
          }

          setSavedKeyBusy(true);
          try {
            const fileId = await saveGeminiKeyToAppData(trimmed, savedKeyFileId);
            if (sessionGen === authSessionGenRef.current && keyGen === geminiKeyGenRef.current) {
              setSavedKeyFileId(fileId);
              setHasSavedGeminiKey(true);
            }
          } catch (err) {
            const rememberError =
              err instanceof DriveApiError && err.code === "PERMISSION_DENIED"
                ? "Saved-key permission was declined. Your key is active for this session only."
                : "Couldn't save your Gemini key to Google Drive. It is active for this session only.";
            setSavedKeyMessage(rememberError);
            setDriveError({
              code: err instanceof DriveApiError ? err.code : "UNKNOWN",
              message: rememberError,
            });
            return { valid: true, rememberError };
          } finally {
            setSavedKeyBusy(false);
          }
        }

        if (!options?.keepModalOpen) {
          setIsKeyModalOpen(false);
        }
        return { valid: true };
      } catch {
        return {
          valid: false,
          retryable: true,
          error: "Couldn't reach the verification service. Please try again shortly.",
        };
      }
    },
    [savedKeyFileId]
  );

  const verifyAndSaveGroqKey = useCallback(
    async (
      rawKey: string,
      options?: { remember?: boolean; keepModalOpen?: boolean }
    ): Promise<{ valid: boolean; error?: string; retryable?: boolean; rememberError?: string }> => {
      const trimmed = rawKey.trim();
      if (!trimmed) {
        return { valid: false, error: "Please paste your free Groq API key.", retryable: false };
      }

      const sessionGen = authSessionGenRef.current;
      const keyGen = ++groqKeyGenRef.current;
      try {
        const res = await fetch("/api/verify-groq-key", {
          method: "POST",
          headers: { "x-user-groq-key": trimmed },
        });
        const data = (await res.json().catch(() => ({}))) as {
          valid?: boolean;
          error?: string;
          retryable?: boolean;
        };
        if (sessionGen !== authSessionGenRef.current || keyGen !== groqKeyGenRef.current) {
          return { valid: false, error: "Session changed while verifying key.", retryable: false };
        }
        if (!res.ok || !data.valid) {
          if (res.status === 429) {
            return {
              valid: false,
              retryable: true,
              error: "Groq rate limit reached right now. Please try again shortly.",
            };
          }
          if (res.status === 503 || data.retryable === true) {
            return {
              valid: false,
              retryable: true,
              error: "Groq is temporarily unavailable right now. Please try again shortly.",
            };
          }
          return {
            valid: false,
            retryable: false,
            error: data.error || "Invalid Groq API key. Check the Groq Console and try again.",
          };
        }

        pendingSavedGroqKeyRef.current = null;
        setGroqApiKey(trimmed);
        setGroqKeyVersion((v) => v + 1);
        setSavedGroqKeyMessage(null);
        setSavedGroqKeyRetryable(false);

        if (options?.remember) {
          if (!hasAppDataScope()) {
            const rememberError =
              "Saved-key permission was declined. Your key is active for this session only.";
            setSavedGroqKeyMessage(rememberError);
            setDriveError({ code: "PERMISSION_DENIED", message: rememberError });
            return { valid: true, rememberError };
          }

          setSavedGroqKeyBusy(true);
          try {
            const fileId = await saveGroqKeyToAppData(trimmed, savedGroqKeyFileId);
            if (sessionGen === authSessionGenRef.current && keyGen === groqKeyGenRef.current) {
              setSavedGroqKeyFileId(fileId);
              setHasSavedGroqKey(true);
            }
          } catch (err) {
            const rememberError =
              err instanceof DriveApiError && err.code === "PERMISSION_DENIED"
                ? "Saved-key permission was declined. Your key is active for this session only."
                : "Couldn't save your Groq key to Google Drive. It is active for this session only.";
            setSavedGroqKeyMessage(rememberError);
            setDriveError({
              code: err instanceof DriveApiError ? err.code : "UNKNOWN",
              message: rememberError,
            });
            return { valid: true, rememberError };
          } finally {
            setSavedGroqKeyBusy(false);
          }
        }

        if (!options?.keepModalOpen) {
          setIsKeyModalOpen(false);
        }
        return { valid: true };
      } catch {
        return {
          valid: false,
          retryable: true,
          error: "Couldn't reach the verification service. Please try again shortly.",
        };
      }
    },
    [savedGroqKeyFileId]
  );

  const removeSavedGeminiKey = useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    geminiKeyGenRef.current += 1;
    pendingSavedKeyRef.current = null;
    setGeminiApiKey(null);
    setSavedKeyMessage(null);
    setSavedKeyRetryable(false);
    clearLegacySessionGeminiKey();

    if (!hasAppDataScope()) {
      setSavedKeyFileId(null);
      setHasSavedGeminiKey(false);
      return { ok: true };
    }

    setSavedKeyBusy(true);
    try {
      await deleteSavedGeminiKey(savedKeyFileId);
      setSavedKeyFileId(null);
      setHasSavedGeminiKey(false);
      return { ok: true };
    } catch (err) {
      const mapped = handleDriveFailure(err);
      setDriveError(mapped);
      return { ok: false, error: mapped.message };
    } finally {
      setSavedKeyBusy(false);
    }
  }, [handleDriveFailure, savedKeyFileId]);

  const removeSavedGroqKey = useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    groqKeyGenRef.current += 1;
    pendingSavedGroqKeyRef.current = null;
    setGroqApiKey(null);
    setSavedGroqKeyMessage(null);
    setSavedGroqKeyRetryable(false);
    clearLegacySessionGeminiKey();

    if (!hasAppDataScope()) {
      setSavedGroqKeyFileId(null);
      setHasSavedGroqKey(false);
      return { ok: true };
    }

    setSavedGroqKeyBusy(true);
    try {
      await deleteSavedGroqKey(savedGroqKeyFileId);
      setSavedGroqKeyFileId(null);
      setHasSavedGroqKey(false);
      return { ok: true };
    } catch (err) {
      const mapped = handleDriveFailure(err);
      setDriveError(mapped);
      return { ok: false, error: mapped.message };
    } finally {
      setSavedGroqKeyBusy(false);
    }
  }, [handleDriveFailure, savedGroqKeyFileId]);

  // Stops using a rejected key immediately in memory while keeping any saved copy in Drive
  // appDataFolder untouched until the user replaces or removes it.
  const markGeminiKeyRejected = useCallback((message?: string) => {
    geminiKeyGenRef.current += 1;
    pendingSavedKeyRef.current = null;
    setGeminiApiKey(null);
    setSavedKeyRetryable(false);
    setSavedKeyMessage(message || formatKeyRejectedMessage("gemini"));
  }, []);

  const markGroqKeyRejected = useCallback((message?: string) => {
    groqKeyGenRef.current += 1;
    pendingSavedGroqKeyRef.current = null;
    setGroqApiKey(null);
    setSavedGroqKeyRetryable(false);
    setSavedGroqKeyMessage(message || formatKeyRejectedMessage("groq"));
  }, []);

  const clearGeminiKey = useCallback(() => {
    geminiKeyGenRef.current += 1;
    pendingSavedKeyRef.current = null;
    setGeminiApiKey(null);
    setSavedKeyRetryable(false);
    clearLegacySessionGeminiKey();
  }, []);

  const clearGroqKey = useCallback(() => {
    groqKeyGenRef.current += 1;
    pendingSavedGroqKeyRef.current = null;
    setGroqApiKey(null);
    setSavedGroqKeyRetryable(false);
    clearLegacySessionGeminiKey();
  }, []);

  const enableReadOnlyBrowse = useCallback(() => {
    setReadOnlyBrowse(true);
  }, []);

  const runWithDriveErrorHandling = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T> => {
      try {
        return await fn();
      } catch (err) {
        const mapped = handleDriveFailure(err);
        if (mapped.code === "TOKEN_EXPIRED") {
          if (typeof window !== "undefined") {
            saveReturnRoute(window.location.pathname);
          }
          pausedActionRef.current = fn;
          setAuthStatus("expired");
        }
        setDriveError(mapped);
        setSyncStatus("error");
        throw err;
      }
    },
    [handleDriveFailure]
  );

  const refreshIndex = useCallback(async () => {
    if (!indexFileId) return;
    setSyncStatus("syncing");
    await runWithDriveErrorHandling(async () => {
      const index = await loadIndexFile(indexFileId);
      setDriveIndex(index);
      setFolderId(index.folderId);
      markSyncedNow();
    });
  }, [indexFileId, markSyncedNow, runWithDriveErrorHandling]);

  const updateLocalIndex = useCallback((nextIndex: DriveIndex) => {
    setDriveIndex(nextIndex);
  }, []);

  const saveIndexUpdate = useCallback(
    async (nextIndex: DriveIndex): Promise<DriveIndex> => {
      if (!indexFileId) {
        throw new Error("Drive index file is not initialized.");
      }
      setSyncStatus("syncing");
      return runWithDriveErrorHandling(async () => {
        const merged = await saveIndexMerged(indexFileId, nextIndex);
        setDriveIndex(merged);
        markSyncedNow();
        return merged;
      });
    },
    [indexFileId, markSyncedNow, runWithDriveErrorHandling]
  );

  const recoverCorruptIndex = useCallback(async () => {
    if (!folderId) {
      setDriveError({
        code: "FOLDER_NOT_FOUND",
        message: "Pick your Star Atlas folder or create a new folder to rebuild index.json.",
      });
      return;
    }
    setBusy(true);
    setDriveError(null);
    try {
      const { fileId, index } = await rebuildIndexFromFolder(folderId, indexFileId ?? undefined);
      setIndexFileId(fileId);
      setDriveIndex(index);
      markSyncedNow();
    } catch (err) {
      setDriveError(handleDriveFailure(err));
    } finally {
      setBusy(false);
    }
  }, [folderId, handleDriveFailure, indexFileId, markSyncedNow]);

  const setupStep: SetupStep = useMemo(() => {
    if (authStatus === "signed_out" || authStatus === "signing_in") return "signed_out";
    if (!driveIndex || !folderId || !indexFileId) return "folder";
    if ((!geminiApiKey || !groqApiKey) && !readOnlyBrowse) return "api_key";
    return "ready";
  }, [authStatus, driveIndex, folderId, geminiApiKey, groqApiKey, indexFileId, readOnlyBrowse]);

  const clearError = useCallback(() => setDriveError(null), []);
  const openKeyModal = useCallback(() => setIsKeyModalOpen(true), []);
  const closeKeyModal = useCallback(() => setIsKeyModalOpen(false), []);

  const value = useMemo<DriveContextValue>(
    () => ({
      envConfig,
      authStatus,
      setupStep,
      hydrating,
      isFirstTimeUser,
      readOnlyBrowse,
      folderId,
      folderName,
      indexFileId,
      driveIndex,
      accountEmail,
      geminiApiKey,
      groqApiKey,
      geminiKeyVersion,
      groqKeyVersion,
      appDataGranted,
      hasSavedGeminiKey,
      hasSavedGroqKey,
      savedKeyMessage,
      savedKeyRetryable,
      savedKeyBusy,
      savedGroqKeyMessage,
      savedGroqKeyRetryable,
      savedGroqKeyBusy,
      driveError,
      busy,
      folderBusy,
      lastSyncedAt,
      syncStatus,
      signIn,
      reconnectDrive,
      signOut,
      createFolderAndInit,
      createNewFolderAndSwitch,
      pickFolderAndInit,
      changeFolder,
      verifyAndSaveGeminiKey,
      verifyAndSaveGroqKey,
      retrySavedGeminiKey,
      retrySavedGroqKey,
      removeSavedGeminiKey,
      removeSavedGroqKey,
      markGeminiKeyRejected,
      markGroqKeyRejected,
      clearGeminiKey,
      clearGroqKey,
      enableReadOnlyBrowse,
      refreshIndex,
      updateLocalIndex,
      saveIndexUpdate,
      recoverCorruptIndex,
      clearError,
      setSyncStatus,
      markSyncedNow,
      runWithDriveErrorHandling,
      openKeyModal,
      closeKeyModal,
      isKeyModalOpen,
    }),
    [
      envConfig,
      authStatus,
      setupStep,
      hydrating,
      isFirstTimeUser,
      readOnlyBrowse,
      folderId,
      folderName,
      indexFileId,
      driveIndex,
      accountEmail,
      geminiApiKey,
      groqApiKey,
      geminiKeyVersion,
      groqKeyVersion,
      appDataGranted,
      hasSavedGeminiKey,
      hasSavedGroqKey,
      savedKeyMessage,
      savedKeyRetryable,
      savedKeyBusy,
      savedGroqKeyMessage,
      savedGroqKeyRetryable,
      savedGroqKeyBusy,
      driveError,
      busy,
      folderBusy,
      lastSyncedAt,
      syncStatus,
      signIn,
      reconnectDrive,
      signOut,
      createFolderAndInit,
      createNewFolderAndSwitch,
      pickFolderAndInit,
      changeFolder,
      verifyAndSaveGeminiKey,
      verifyAndSaveGroqKey,
      retrySavedGeminiKey,
      retrySavedGroqKey,
      removeSavedGeminiKey,
      removeSavedGroqKey,
      markGeminiKeyRejected,
      markGroqKeyRejected,
      clearGeminiKey,
      clearGroqKey,
      enableReadOnlyBrowse,
      refreshIndex,
      updateLocalIndex,
      saveIndexUpdate,
      recoverCorruptIndex,
      clearError,
      markSyncedNow,
      runWithDriveErrorHandling,
      openKeyModal,
      closeKeyModal,
      isKeyModalOpen,
    ]
  );

  return <DriveContext.Provider value={value}>{children}</DriveContext.Provider>;
}

export function useDrive(): DriveContextValue {
  const ctx = useContext(DriveContext);
  if (!ctx) {
    throw new Error("useDrive must be used inside <DriveProvider>");
  }
  return ctx;
}
