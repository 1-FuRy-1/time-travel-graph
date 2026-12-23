import { mergeProgressFiles } from "@/lib/drive-merge";
import type { DriveProgressFile } from "@/types/drive";

export interface ProgressQueueLogger {
  onToggle?: (info: {
    nodeId: string;
    source: string;
    previous: boolean;
    next: boolean;
    updatedAt: string;
  }) => void;
  onSaveStart?: (info: { seq: number; conceptsCount: number; updatedAt: string }) => void;
  onSaveMerged?: (info: {
    seq: number;
    remoteMerged: DriveProgressFile;
    reconciled: DriveProgressFile;
    hadNewerLocalChanges: boolean;
  }) => void;
  onSaveError?: (info: { seq: number; error: unknown }) => void;
}

export interface ProgressQueueOptions {
  initialProgress: DriveProgressFile;
  debounceMs?: number;
  /** Runs a single Drive Read-Merge-Write cycle and returns the merged file saved to Drive. */
  saveToDrive: (snapshot: DriveProgressFile) => Promise<DriveProgressFile>;
  /** Receives the latest authoritative local state (immediately on toggle and after merge). */
  onStateChange: (next: DriveProgressFile) => void;
  logger?: ProgressQueueLogger;
  /** Optional clock override for deterministic unit tests. */
  now?: () => number;
}

/**
 * Single-flight, monotonic-timestamp progress controller:
 * - One click flips state exactly once, immediately (never reads stale React closures).
 * - Guarantees strictly increasing per-concept ISO timestamps even for same-ms toggles.
 * - Ensures ONLY ONE Drive save runs at a time; rapid toggles coalesce into the final state.
 * - Reconciles every completed remote merge against the CURRENT local state so slow/old
 *   saves can NEVER overwrite newer clicks.
 */
export function createProgressQueue(options: ProgressQueueOptions) {
  const {
    debounceMs = 600,
    saveToDrive,
    onStateChange,
    logger,
    now = () => Date.now(),
  } = options;

  let current: DriveProgressFile = options.initialProgress;
  let lastIssuedMs = Date.parse(current.updatedAt) || 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let dirty = false;
  let saveSeq = 0;
  let disposed = false;

  const nextMonotonicIso = (existingIso?: string): string => {
    const existingMs = existingIso ? Date.parse(existingIso) : 0;
    const candidate = Math.max(
      now(),
      lastIssuedMs + 1,
      Number.isFinite(existingMs) ? existingMs + 1 : 0
    );
    lastIssuedMs = candidate;
    return new Date(candidate).toISOString();
  };

  const replaceFromRemote = (remote: DriveProgressFile) => {
    const merged = mergeProgressFiles(remote, current);
    const mergedMs = Date.parse(merged.updatedAt);
    if (Number.isFinite(mergedMs)) {
      lastIssuedMs = Math.max(lastIssuedMs, mergedMs);
    }
    current = merged;
    onStateChange(current);
  };

  const runFlushLoop = async (): Promise<void> => {
    if (inFlight || disposed) return;
    inFlight = true;

    try {
      while (dirty && !disposed) {
        dirty = false;
        const snapshot = current;
        const seq = ++saveSeq;
        logger?.onSaveStart?.({
          seq,
          conceptsCount: Object.keys(snapshot.concepts).length,
          updatedAt: snapshot.updatedAt,
        });

        try {
          const remoteMerged = await saveToDrive(snapshot);
          // Reconcile remote result with CURRENT latest local state so clicks made
          // while this save was in flight ALWAYS win!
          const reconciled = mergeProgressFiles(remoteMerged, current);
          const hadNewerLocalChanges =
            dirty ||
            Object.entries(current.concepts).some(([id, localEntry]) => {
              const remEntry = remoteMerged.concepts[id];
              return !remEntry || Date.parse(localEntry.updatedAt) > Date.parse(remEntry.updatedAt);
            });

          current = reconciled;
          const recMs = Date.parse(reconciled.updatedAt);
          if (Number.isFinite(recMs)) {
            lastIssuedMs = Math.max(lastIssuedMs, recMs);
          }

          logger?.onSaveMerged?.({ seq, remoteMerged, reconciled, hadNewerLocalChanges });
          onStateChange(current);

          if (hadNewerLocalChanges) {
            // Ensure the newer in-flight local state gets written on the next pass
            dirty = true;
          }
        } catch (err) {
          logger?.onSaveError?.({ seq, error: err });
          // Stop tight retry loop on error; user's latest local state stays intact
          dirty = true;
          break;
        }
      }
    } finally {
      inFlight = false;
    }
  };

  const scheduleFlush = () => {
    if (disposed) return;
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      void runFlushLoop();
    }, debounceMs);
  };

  return {
    getState(): DriveProgressFile {
      return current;
    },
    isInFlight(): boolean {
      return inFlight;
    },
    isDirty(): boolean {
      return dirty;
    },
    toggle(nodeId: string, source = "ui-click"): DriveProgressFile {
      const prevEntry = current.concepts[nodeId];
      const previous = prevEntry?.understood === true;
      const next = !previous;
      const updatedAt = nextMonotonicIso(prevEntry?.updatedAt);

      current = {
        ...current,
        updatedAt,
        concepts: {
          ...current.concepts,
          [nodeId]: { understood: next, updatedAt },
        },
      };

      dirty = true;
      logger?.onToggle?.({ nodeId, source, previous, next, updatedAt });
      onStateChange(current);
      scheduleFlush();
      return current;
    },
    /** Immediately flushes any pending dirty state (coalesced if already in flight). */
    async flushNow(): Promise<DriveProgressFile> {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      await runFlushLoop();
      return current;
    },
    replaceFromRemote,
    dispose() {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}
