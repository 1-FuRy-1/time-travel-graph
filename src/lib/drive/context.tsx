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
  setDriveTokenExpiredHandler,
  verifyFolderAccessible,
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
  hydrating: boolean;
  isFirstTimeUser: boolean;
  readOnlyBrowse: boolean;
  folderId: string | null;
  folderName: string | null;
  indexFileId: string | null;
  driveIndex: DriveIndex | null;
  geminiApiKey: string | null;
  driveError: { code: DriveErrorCode; message: string } | null;
  busy: boolean;
  folderBusy: "create" | "pick" | null;
  lastSyncedAt: string | null;
  syncStatus: "idle" | "syncing" | "synced" | "error";

  // Actions
  signIn: () => Promise<void>;
  reconnectDrive: () => Promise<void>;
  signOut: () => void;
  createFolderAndInit: (customName?: string) => Promise<void>;
  createNewFolderAndSwitch: (customName: string) => Promise<void>;
  pickFolderAndInit: () => Promise<void>;
  changeFolder: () => Promise<void>;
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
  const [hydrating, setHydrating] = useState(true);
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
  const [folderBusy, setFolderBusy] = useState<"create" | "pick" | null>(null);
  const [syncStatus, setSyncStatus] = useState<"idle" | "syncing" | "synced" | "error">("idle");
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [isKeyModalOpen, setIsKeyModalOpen] = useState(false);

  // In-flight mutex prevents double-clicks creating duplicate folders/index files
  const folderInitLockRef = useRef(false);
  // Remember the last paused action so clicking "Reconnect Drive" retries it cleanly
  const pausedActionRef = useRef<(() => Promise<unknown>) | null>(null);
  const didHydrateRef = useRef(false);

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

  // Hydrate Gemini key & tab-scoped OAuth session from sessionStorage on reload,
  // and preload Google Identity Services so Sign-In popup fires synchronously on click.
  useEffect(() => {
    if (didHydrateRef.current) return;
    didHydrateRef.current = true;

    void preloadGoogleIdentity();

    const storedKey = readSessionGeminiKey();
    if (storedKey) {
      setGeminiApiKey(storedKey);
    }

    const token = getMemoryAccessToken();
    if (!token || isMemoryTokenExpired()) {
      clearMemoryAccessToken();
      setHydrating(false);
      return;
    }

    // Active tab-scoped token survived Ctrl+R -> restore Drive state silently (read-only verify)
    setAuthStatus("signed_in");
    void discoverExistingDriveSetup().finally(() => {
      setHydrating(false);
    });
  }, [discoverExistingDriveSetup]);

  const signIn = useCallback(async () => {
    setAuthStatus("signing_in");
    setDriveError(null);
    // Start popup request SYNCHRONOUSLY before any await so browsers never block it
    const tokenPromise = requestGoogleAccessToken({ prompt: "" });
    try {
      await tokenPromise;
      // Discover Drive setup BEFORE switching authStatus to signed_in so Step 2 never flashes spinning
      await discoverExistingDriveSetup();
      setAuthStatus("signed_in");
    } catch (err) {
      setAuthStatus("signed_out");
      setDriveError(handleDriveFailure(err));
    }
  }, [discoverExistingDriveSetup, handleDriveFailure]);

  const reconnectDrive = useCallback(async () => {
    setDriveError(null);
    setBusy(true);
    // Start popup request SYNCHRONOUSLY inside click gesture
    const tokenPromise = requestGoogleAccessToken({ prompt: "" });
    try {
      await tokenPromise;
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
    setGeminiApiKey(null);
    writeSessionGeminiKey(null);
  }, []);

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
        const { fileId, index } = await createInitialIndexFile(folder.id);
        setFolderId(folder.id);
        setFolderName(folder.name);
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
        return; // User cancelled Picker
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
      saveSelectedFolder(picked.folderId, picked.folderName);
      markSyncedNow();
    } catch (err) {
      setDriveError(handleDriveFailure(err));
    } finally {
      setFolderBusy(null);
      folderInitLockRef.current = false;
    }
  }, [handleDriveFailure, markSyncedNow]);

  const changeFolder = useCallback(async () => {
    await pickFolderAndInit();
  }, [pickFolderAndInit]);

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
    if (!geminiApiKey && !readOnlyBrowse) return "api_key";
    return "ready";
  }, [authStatus, driveIndex, folderId, geminiApiKey, indexFileId, readOnlyBrowse]);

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
      geminiApiKey,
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
      clearGeminiKey,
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
      geminiApiKey,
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
      clearGeminiKey,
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
