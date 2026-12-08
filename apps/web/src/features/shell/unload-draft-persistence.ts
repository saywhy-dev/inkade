import type {
  BatchOutlineNodesResult,
  DocumentId,
  OutlineBatchOperation,
  OutlineNode,
} from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import {
  isOfflineOrNetworkFailure,
  useInkadeClient,
  useLocalFirstOutlineBatch,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import type React from "react";
import { useEffect, useRef } from "react";
import { dispatchKeepaliveOutlineBatch } from "../../lib/api.ts";
import {
  readLocalStorageJson,
  removeLocalStorageKey,
  writeLocalStorageJson,
} from "../../lib/storage.ts";
import { resolveNewDocWorkspaceScope } from "./new-doc-draft.ts";
import {
  clearStoredEmergencyOutlineOps,
  readStoredEmergencyOutlineOps,
  reconcileEmergencyOutlineOps,
  recordEmergencyOutlineOps,
  type StoredEmergencyOutlineSnapshot,
} from "./unload-draft/outline-reconcile.ts";

export {
  clearStoredEmergencyOutlineOps,
  readStoredEmergencyOutlineOps,
  reconcileEmergencyOutlineOps,
  recordEmergencyOutlineOps,
  type StoredEmergencyOutlineSnapshot,
};

const EMERGENCY_ARTICLE_DRAFT_PREFIX = "inkade:doc-emergency-draft:v1:";

export interface StoredEmergencyArticleDraft {
  readonly documentId: DocumentId;
  readonly baseVersion: number;
  readonly cleanMarkdown: string;
  readonly contentMarkdown: string;
  readonly updatedAt: string;
}

function emergencyArticleDraftKey(workspaceScope: string, documentId: DocumentId): string {
  return `${EMERGENCY_ARTICLE_DRAFT_PREFIX}${workspaceScope}:${documentId}`;
}

export function readStoredEmergencyArticleDraft(
  workspaceScope: string,
  documentId: DocumentId,
): StoredEmergencyArticleDraft | null {
  if (typeof window === "undefined") return null;
  const parsed = readLocalStorageJson<Partial<StoredEmergencyArticleDraft>>(
    emergencyArticleDraftKey(workspaceScope, documentId),
  );
  if (
    !parsed ||
    typeof parsed !== "object" ||
    parsed.documentId !== documentId ||
    typeof parsed.baseVersion !== "number" ||
    typeof parsed.cleanMarkdown !== "string" ||
    typeof parsed.contentMarkdown !== "string" ||
    typeof parsed.updatedAt !== "string"
  ) {
    return null;
  }
  return {
    documentId,
    baseVersion: parsed.baseVersion,
    cleanMarkdown: parsed.cleanMarkdown,
    contentMarkdown: parsed.contentMarkdown,
    updatedAt: parsed.updatedAt,
  };
}

export function writeStoredEmergencyArticleDraft(
  workspaceScope: string,
  draft: StoredEmergencyArticleDraft,
): void {
  if (typeof window === "undefined") return;
  writeLocalStorageJson(emergencyArticleDraftKey(workspaceScope, draft.documentId), draft);
}

export function clearStoredEmergencyArticleDraft(
  workspaceScope: string,
  documentId: DocumentId,
): void {
  if (typeof window === "undefined") return;
  removeLocalStorageKey(emergencyArticleDraftKey(workspaceScope, documentId));
}

/**
 * Tracks browser unload transitions (`beforeunload` / `pagehide`) in capture phase
 * so child bubble-phase outline flushes see unloading state synchronously.
 */
export function usePageUnloadingRef(): React.RefObject<boolean> {
  const isUnloadingRef = useRef(false);
  const pageHideFiredRef = useRef(false);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const clearTimer = (): void => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
    };
    const handleBeforeUnload = (): void => {
      isUnloadingRef.current = true;
      clearTimer();
      resetTimerRef.current = setTimeout(() => {
        resetTimerRef.current = null;
        if (!pageHideFiredRef.current) isUnloadingRef.current = false;
      }, 0);
    };
    const handlePageHide = (): void => {
      pageHideFiredRef.current = true;
      isUnloadingRef.current = true;
      clearTimer();
    };
    const handlePageShow = (): void => {
      pageHideFiredRef.current = false;
      isUnloadingRef.current = false;
      clearTimer();
    };
    window.addEventListener("beforeunload", handleBeforeUnload, true);
    window.addEventListener("pagehide", handlePageHide, true);
    window.addEventListener("pageshow", handlePageShow, true);
    return () => {
      clearTimer();
      window.removeEventListener("beforeunload", handleBeforeUnload, true);
      window.removeEventListener("pagehide", handlePageHide, true);
      window.removeEventListener("pageshow", handlePageShow, true);
    };
  }, []);

  return isUnloadingRef;
}

/**
 * Executes an outline batch mutation while ensuring `pagehide`/`beforeunload` writes
 * survive page close via synchronous localStorage backup + `keepalive: true` POST.
 */
export async function executeOutlineBatchWithUnloadSupport(options: {
  readonly client: InkadeClient;
  readonly documentId: DocumentId;
  readonly operations: readonly OutlineBatchOperation[];
  readonly isUnloading: boolean;
  readonly isOffline: boolean;
  readonly workspaceScope: string;
  readonly currentNodes: readonly OutlineNode[];
  readonly applyNodesToCache: (nodes: readonly OutlineNode[]) => void;
  readonly executeOnlineBatch: () => Promise<BatchOutlineNodesResult | void>;
  readonly runOfflineBatch?: (() => Promise<BatchOutlineNodesResult>) | undefined;
  readonly flushLocalDrafts?: (() => Promise<void>) | undefined;
  readonly isNetworkFailure: (err: unknown) => boolean;
}): Promise<BatchOutlineNodesResult | void> {
  const {
    client,
    documentId,
    operations,
    isUnloading,
    isOffline,
    workspaceScope,
    currentNodes,
    applyNodesToCache,
    executeOnlineBatch,
    runOfflineBatch,
    flushLocalDrafts,
    isNetworkFailure,
  } = options;

  if (isUnloading) {
    recordEmergencyOutlineOps(workspaceScope, documentId, operations, currentNodes);
    if (!isOffline) {
      const keepalive = dispatchKeepaliveOutlineBatch(client, { documentId, operations });
      if (keepalive.dispatched) {
        return keepalive.promise
          .then((result) => {
            clearStoredEmergencyOutlineOps(workspaceScope, documentId);
            applyNodesToCache(result.nodes);
            return result;
          })
          .catch(async (err) => {
            if (isNetworkFailure(err) && runOfflineBatch) {
              const offlineRes = await runOfflineBatch();
              await flushLocalDrafts?.();
              clearStoredEmergencyOutlineOps(workspaceScope, documentId);
              return offlineRes;
            }
            throw err;
          });
      }
    }
    if (runOfflineBatch) {
      const offlineRes = await runOfflineBatch();
      await flushLocalDrafts?.();
      clearStoredEmergencyOutlineOps(workspaceScope, documentId);
      return offlineRes;
    }
    return undefined;
  }

  if (isOffline && runOfflineBatch) {
    const offlineRes = await runOfflineBatch();
    clearStoredEmergencyOutlineOps(workspaceScope, documentId);
    return offlineRes;
  }

  try {
    const result = await executeOnlineBatch();
    clearStoredEmergencyOutlineOps(workspaceScope, documentId);
    return result;
  } catch (err) {
    if (runOfflineBatch && isNetworkFailure(err)) {
      const offlineRes = await runOfflineBatch();
      clearStoredEmergencyOutlineOps(workspaceScope, documentId);
      return offlineRes;
    }
    throw err;
  }
}

/**
 * Reconciles and replays any uncommitted outline emergency snapshot saved during a prior `pagehide`.
 */
export function useOutlineEmergencyRecovery(options: {
  readonly documentId: DocumentId | undefined;
  readonly loadedNodes: readonly OutlineNode[] | undefined;
  readonly isFetching: boolean;
  readonly applyNodesToCache: (nodes: readonly OutlineNode[]) => void;
  readonly onReplaySuccess?: (() => void) | undefined;
}): void {
  const { documentId, loadedNodes, isFetching, applyNodesToCache, onReplaySuccess } = options;
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const localOutlineBatch = useLocalFirstOutlineBatch();
  const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
  const optimisticAppliedKeyRef = useRef<string | null>(null);
  const replayedKeyRef = useRef<string | null>(null);
  const isUnloadingRef = usePageUnloadingRef();

  useEffect(() => {
    if (!documentId || loadedNodes === undefined || isUnloadingRef.current) return;
    const snapshot = readStoredEmergencyOutlineOps(workspaceScope, documentId);
    if (!snapshot) return;

    const { pendingOps, optimisticNodes } = reconcileEmergencyOutlineOps(
      documentId,
      snapshot,
      loadedNodes,
    );
    const snapshotKey = `${documentId}:${snapshot.updatedAt}`;
    if (pendingOps.length === 0) {
      clearStoredEmergencyOutlineOps(workspaceScope, documentId);
      return;
    }

    if (optimisticAppliedKeyRef.current !== snapshotKey) {
      optimisticAppliedKeyRef.current = snapshotKey;
      applyNodesToCache(optimisticNodes);
    }

    const isOffline =
      (typeof navigator !== "undefined" && navigator.onLine === false) ||
      syncCtx?.engine?.getState().online === false;
    if (!isOffline && isFetching) return;
    if (isOffline && !syncCtx?.engine) return;
    if (replayedKeyRef.current === snapshotKey) return;
    replayedKeyRef.current = snapshotKey;

    const replayOffline = (engine: NonNullable<typeof syncCtx>["engine"]): void => {
      if (!engine) return;
      void localOutlineBatch
        .mutateAsync({ documentId, operations: pendingOps })
        .then(async (res) => {
          await engine.flushLocalDraftsNow();
          clearStoredEmergencyOutlineOps(workspaceScope, documentId);
          applyNodesToCache(res.nodes);
          onReplaySuccess?.();
        })
        .catch(() => {
          replayedKeyRef.current = null;
        });
    };

    if (isOffline && syncCtx?.engine) {
      replayOffline(syncCtx.engine);
      return;
    }

    void client.outlineNodes
      .list(documentId)
      .then((freshNodes) => {
        const reconciled = reconcileEmergencyOutlineOps(documentId, snapshot, freshNodes);
        if (reconciled.pendingOps.length === 0) {
          clearStoredEmergencyOutlineOps(workspaceScope, documentId);
          applyNodesToCache(freshNodes);
          onReplaySuccess?.();
          return;
        }
        return client.outlineNodes
          .batch({ documentId, operations: reconciled.pendingOps })
          .then((res) => {
            clearStoredEmergencyOutlineOps(workspaceScope, documentId);
            applyNodesToCache(res.nodes);
            onReplaySuccess?.();
          });
      })
      .catch((err) => {
        const offlineEngine = syncCtx?.engine ?? null;
        if (offlineEngine && isOfflineOrNetworkFailure(err, offlineEngine)) {
          replayOffline(offlineEngine);
          return;
        }
        replayedKeyRef.current = null;
      });
  }, [
    applyNodesToCache,
    client.outlineNodes,
    documentId,
    isFetching,
    isUnloadingRef,
    loadedNodes,
    localOutlineBatch,
    onReplaySuccess,
    syncCtx?.engine,
    workspaceScope,
  ]);
}
