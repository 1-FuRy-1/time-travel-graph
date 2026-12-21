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
  DriveAuthError,
  getGoogleEnvConfig,
  getMemoryAccessToken,
  openGoogleFolderPicker,
  requestGoogleAccessToken,
  revokeGoogleAccessToken,
  type GoogleEnvConfig,
} from "@/lib/drive/auth";
import {
  createStarAtlasFolder,
  DriveApiError,
  findIndexFile,
  findRootFolder,
  setDriveTokenExpiredHandler,
} from "@/lib/drive/client";
import {
  createInitialIndexFile,
  loadIndexFile,
  rebuildIndexFromFolder,
  saveIndexMerged,
} from "@/lib/drive/sync";
import type { DriveErrorCode, DriveIndex } from "@/types/drive";

const SESSION_GEMINI_KEY = "star_atlas_gemini_api_key";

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
  isFirstTimeUser: boolean;
  readOnlyBrowse: boolean;
  folderId: string | null;
  folderName: string | null;
  indexFileId: string | null;
  driveIndex: DriveIndex | null;
  geminiApiKey: string | null;
  driveError: { code: DriveErrorCode; message: string } | null;
  busy: boolean;
  lastSyncedAt: string | null;
  syncStatus: "idle" | "syncing" | "synced" | "error";

  // Actions
  signIn: () => Promise<void>;
  reconnectDrive: () => Promise<void>;
  signOut: () => void;
  createFolderAndInit: () => Promise<void>;
  pickFolderAndInit: () => Promise<void>;
  verifyAndSaveGeminiKey: (apiKey: string) => Promise<{ valid: boolean; error?: string }>;
  clearGeminiKey: () => void;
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

function readSessionGeminiKey(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const val = window.sessionStorage.getItem(SESSION_GEMINI_KEY)?.trim();
    return val ? val : null;
  } catch {
    return null;
  }
}

function writeSessionGeminiKey(key: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (key) {
      window.sessionStorage.setItem(SESSION_GEMINI_KEY, key);
    } else {
      window.sessionStorage.removeItem(SESSION_GEMINI_KEY);
    }
  } catch {
    // Ignore sessionStorage restrictions
  }
}

export function DriveProvider({ children }: { children: React.ReactNode }) {
  const envConfig = useMemo(() => getGoogleEnvConfig(), []);

  const [authStatus, setAuthStatus] = useState<AuthStatus>("signed_out");
  const [isFirstTimeUser, setIsFirstTimeUser] = useState(false);
  const [readOnlyBrowse, setReadOnlyBrowse] = useState(false);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [folderName, setFolderName] = useState<string | null>(null);
  const [indexFileId, setIndexFileId] = useState<string | null>(null);
  const [driveIndex, setDriveIndex] = useState<DriveIndex | null>(null);
  const [geminiApiKey, setGeminiApiKey] = useState<string | null>(null);
  const [driveError, setDriveError] = useState<{ code: DriveErrorCode; message: string } | null>(
    null
  );
  const [busy, setBusy] = useState(false);
  const [syncStatus, setSyncStatus] = useState<"idle" | "syncing" | "synced" | "error">("idle");
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [isKeyModalOpen, setIsKeyModalOpen] = useState(false);

  // In-flight mutex prevents double-clicks creating duplicate folders/index files
  const folderInitLockRef = useRef(false);
  // Remember the last paused action so clicking "Reconnect Drive" retries it cleanly
  const pausedActionRef = useRef<(() => Promise<unknown>) | null>(null);

  // Hydrate verified Gemini key strictly from sessionStorage (survives reloads, clears on tab close)
  useEffect(() => {
    const stored = readSessionGeminiKey();
    if (stored) {
      setGeminiApiKey(stored);
    }
  }, []);

  // Wire centralized driveFetch 401 handler -> show "Reconnect Drive" button (never silent re-auth)
  useEffect(() => {
    setDriveTokenExpiredHandler(() => {
      setAuthStatus("expired");
      setSyncStatus("error");
      setDriveError({
        code: "TOKEN_EXPIRED",
        message: "Your Google Drive session expired. Click Reconnect Drive to continue.",
      });
    });
    return () => setDriveTokenExpiredHandler(null);
  }, []);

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

  const discoverExistingDriveSetup = useCallback(async () => {
    setBusy(true);
    setDriveError(null);
    try {
      const idxMeta = await findIndexFile();
      if (!idxMeta) {
        // First-time user: check if an untagged-index root folder already exists?
        // Per spec, no index.json -> show Step 2 folder picker / create button.
        setIsFirstTimeUser(true);
        setFolderId(null);
        setIndexFileId(null);
        setDriveIndex(null);
        return;
      }

      setIndexFileId(idxMeta.id);
      const index = await loadIndexFile(idxMeta.id);
      setFolderId(index.folderId);
      setDriveIndex(index);
      setIsFirstTimeUser(false);
      markSyncedNow();
    } catch (err) {
      const mapped = handleDriveFailure(err);
      setDriveError(mapped);
      if (mapped.code === "CORRUPT_JSON") {
        // Try to locate root folder so user can rebuild index.json safely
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
      } else if (mapped.code === "FOLDER_NOT_FOUND" || mapped.code === "FOLDER_TRASHED") {
        setIsFirstTimeUser(false);
      }
    } finally {
      setBusy(false);
    }
  }, [handleDriveFailure, markSyncedNow]);

  const signIn = useCallback(async () => {
    setAuthStatus("signing_in");
    setDriveError(null);
    try {
      await requestGoogleAccessToken({ prompt: "" });
      setAuthStatus("signed_in");
      await discoverExistingDriveSetup();
    } catch (err) {
      setAuthStatus("signed_out");
      setDriveError(handleDriveFailure(err));
    }
  }, [discoverExistingDriveSetup, handleDriveFailure]);

  const reconnectDrive = useCallback(async () => {
    setDriveError(null);
    setBusy(true);
    try {
      await requestGoogleAccessToken({ prompt: "" });
      setAuthStatus("signed_in");
      setSyncStatus("idle");

      const retryFn = pausedActionRef.current;
      pausedActionRef.current = null;
      if (retryFn) {
        await retryFn();
      } else if (!driveIndex) {
        await discoverExistingDriveSetup();
      }
    } catch (err) {
      setAuthStatus("expired");
      setDriveError(handleDriveFailure(err));
    } finally {
      setBusy(false);
    }
  }, [discoverExistingDriveSetup, driveIndex, handleDriveFailure]);

  const signOut = useCallback(() => {
    const token = getMemoryAccessToken();
    revokeGoogleAccessToken(token);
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
    // Keep or clear session key on sign-out? Clear for privacy on shared machines
    setGeminiApiKey(null);
    writeSessionGeminiKey(null);
  }, []);

  const createFolderAndInit = useCallback(async () => {
    if (folderInitLockRef.current) return;
    folderInitLockRef.current = true;
    setBusy(true);
    setDriveError(null);
    try {
      // Idempotency guard: if an index.json already exists in Drive, attach to it instead of duplicating
      const existingIdx = await findIndexFile();
      if (existingIdx) {
        const index = await loadIndexFile(existingIdx.id);
        setIndexFileId(existingIdx.id);
        setFolderId(index.folderId);
        setDriveIndex(index);
        markSyncedNow();
        return;
      }

      const existingFolder = await findRootFolder();
      const folder = existingFolder ?? (await createStarAtlasFolder("Star Atlas"));
      const { fileId, index } = await createInitialIndexFile(folder.id);

      setFolderId(folder.id);
      setFolderName(folder.name);
      setIndexFileId(fileId);
      setDriveIndex(index);
      markSyncedNow();
    } catch (err) {
      setDriveError(handleDriveFailure(err));
    } finally {
      setBusy(false);
      folderInitLockRef.current = false;
    }
  }, [handleDriveFailure, markSyncedNow]);

  const pickFolderAndInit = useCallback(async () => {
    if (folderInitLockRef.current) return;
    const token = getMemoryAccessToken();
    if (!token) {
      setAuthStatus("expired");
      setDriveError({
        code: "TOKEN_EXPIRED",
        message: "Your Google Drive session expired. Click Reconnect Drive to continue.",
      });
      return;
    }

    folderInitLockRef.current = true;
    setBusy(true);
    setDriveError(null);
    try {
      const picked = await openGoogleFolderPicker(token);
      if (!picked) {
        return; // User cancelled Picker
      }

      // Check if folder already contains a Star Atlas index.json
      const rebuiltOrFound = await findIndexFile();
      if (rebuiltOrFound && rebuiltOrFound.parents?.includes(picked.folderId)) {
        const loaded = await loadIndexFile(rebuiltOrFound.id);
        setFolderId(picked.folderId);
        setFolderName(picked.folderName);
        setIndexFileId(rebuiltOrFound.id);
        setDriveIndex(loaded);
        markSyncedNow();
        return;
      }

      const { fileId, index } = await createInitialIndexFile(picked.folderId);
      setFolderId(picked.folderId);
      setFolderName(picked.folderName);
      setIndexFileId(fileId);
      setDriveIndex(index);
      markSyncedNow();
    } catch (err) {
      setDriveError(handleDriveFailure(err));
    } finally {
      setBusy(false);
      folderInitLockRef.current = false;
    }
  }, [handleDriveFailure, markSyncedNow]);

  const verifyAndSaveGeminiKey = useCallback(
    async (rawKey: string): Promise<{ valid: boolean; error?: string }> => {
      const trimmed = rawKey.trim();
      if (!trimmed) {
        return { valid: false, error: "Please paste your free Gemini API key." };
      }

      try {
        const res = await fetch("/api/verify-key", {
          method: "POST",
          headers: { "x-user-api-key": trimmed },
        });
        const data = (await res.json()) as { valid?: boolean; error?: string };
        if (!res.ok || !data.valid) {
          return {
            valid: false,
            error: data.error || "Invalid Gemini API key. Check Google AI Studio and try again.",
          };
        }

        setGeminiApiKey(trimmed);
        writeSessionGeminiKey(trimmed);
        setIsKeyModalOpen(false);
        return { valid: true };
      } catch {
        return { valid: false, error: "Network error while verifying key. Please try again." };
      }
    },
    []
  );

  const clearGeminiKey = useCallback(() => {
    setGeminiApiKey(null);
    writeSessionGeminiKey(null);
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
    if (!geminiApiKey && !readOnlyBrowse) return "api_key";
    return "ready";
  }, [authStatus, driveIndex, folderId, geminiApiKey, indexFileId, readOnlyBrowse]);

  const value = useMemo<DriveContextValue>(
    () => ({
      envConfig,
      authStatus,
      setupStep,
      isFirstTimeUser,
      readOnlyBrowse,
      folderId,
      folderName,
      indexFileId,
      driveIndex,
      geminiApiKey,
      driveError,
      busy,
      lastSyncedAt,
      syncStatus,
      signIn,
      reconnectDrive,
      signOut,
      createFolderAndInit,
      pickFolderAndInit,
      verifyAndSaveGeminiKey,
      clearGeminiKey,
      enableReadOnlyBrowse,
      refreshIndex,
      updateLocalIndex,
      saveIndexUpdate,
      recoverCorruptIndex,
      clearError: () => setDriveError(null),
      setSyncStatus,
      markSyncedNow,
      runWithDriveErrorHandling,
      openKeyModal: () => setIsKeyModalOpen(true),
      closeKeyModal: () => setIsKeyModalOpen(false),
      isKeyModalOpen,
    }),
    [
      envConfig,
      authStatus,
      setupStep,
      isFirstTimeUser,
      readOnlyBrowse,
      folderId,
      folderName,
      indexFileId,
      driveIndex,
      geminiApiKey,
      driveError,
      busy,
      lastSyncedAt,
      syncStatus,
      signIn,
      reconnectDrive,
      signOut,
      createFolderAndInit,
      pickFolderAndInit,
      verifyAndSaveGeminiKey,
      clearGeminiKey,
      enableReadOnlyBrowse,
      refreshIndex,
      updateLocalIndex,
      saveIndexUpdate,
      recoverCorruptIndex,
      markSyncedNow,
      runWithDriveErrorHandling,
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
