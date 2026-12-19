import {
  asDocumentId,
  type BatchOutlineNodesResult,
  type DocumentId,
  type OutlineBatchOperation,
  type OutlineNode,
} from "@inkade/core";
import type {
  DraftStorageAdapter,
  InkadeClient,
  PersistedDraftRecord,
} from "@inkade/sdk";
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
  doesDraftOwnerMatch,
  resolveCurrentDraftOwnerKey,
} from "../../lib/draft-owner-key.ts";
import {
  readLocalStorageJson,
  removeLocalStorageKey,
  writeLocalStorageJson,
} from "../../lib/storage.ts";
import { resolveNewDocWorkspaceScope } from "./new-doc-draft.ts";
import { isSyncOfflineNow } from "../shared/mutation-helpers.ts";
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
let nextEmergencyArticleSnapshotSeq = 0;

export interface StoredEmergencyArticleDraft {
  readonly documentId: DocumentId;
  readonly baseVersion: number;
  readonly cleanMarkdown: string;
  readonly contentMarkdown: string;
  readonly updatedAt: string;
  readonly ownerKey?: string | undefined;
  readonly snapshotId?: string | undefined;
  readonly sessionId?: string | undefined;
  readonly mountEpoch?: number | undefined;
}

function normalizeOptionalSessionId(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function normalizeOptionalMountEpoch(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : undefined;
}

export function isPriorSessionEmergencyDraft(
  draft: Pick<StoredEmergencyArticleDraft, "sessionId">,
  activeSessionId: string,
): boolean {
  return draft.sessionId === undefined || draft.sessionId !== activeSessionId;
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
  if (!doesDraftOwnerMatch(parsed.ownerKey, resolveCurrentDraftOwnerKey(workspaceScope))) {
    return null;
  }
  const sessionId = normalizeOptionalSessionId(parsed.sessionId);
  const mountEpoch = normalizeOptionalMountEpoch(parsed.mountEpoch);
  return {
    documentId,
    baseVersion: parsed.baseVersion,
    cleanMarkdown: parsed.cleanMarkdown,
    contentMarkdown: parsed.contentMarkdown,
    updatedAt: parsed.updatedAt,
    ...(typeof parsed.ownerKey === "string" && parsed.ownerKey.trim().length > 0
      ? { ownerKey: parsed.ownerKey.trim() }
      : {}),
    ...(typeof parsed.snapshotId === "string" && parsed.snapshotId.length > 0
      ? { snapshotId: parsed.snapshotId }
      : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(mountEpoch !== undefined ? { mountEpoch } : {}),
  };
}

export function writeStoredEmergencyArticleDraft(
  workspaceScope: string,
  draft: StoredEmergencyArticleDraft,
): boolean {
  if (typeof window === "undefined") return false;
  const ownerKey = draft.ownerKey?.trim() || resolveCurrentDraftOwnerKey(workspaceScope);
  const snapshotId =
    typeof draft.snapshotId === "string" && draft.snapshotId.length > 0
      ? draft.snapshotId
      : `${Date.now()}-${++nextEmergencyArticleSnapshotSeq}`;
  const { sessionId: rawSessionId, mountEpoch: rawMountEpoch, ...baseDraft } = draft;
  const sessionId = normalizeOptionalSessionId(rawSessionId);
  const mountEpoch = normalizeOptionalMountEpoch(rawMountEpoch);
  return writeLocalStorageJson(emergencyArticleDraftKey(workspaceScope, draft.documentId), {
    ...baseDraft,
    snapshotId,
    ...(ownerKey ? { ownerKey } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(mountEpoch !== undefined ? { mountEpoch } : {}),
  });
}

export function clearStoredEmergencyArticleDraft(
  workspaceScope: string,
  documentId: DocumentId,
): void {
  if (typeof window === "undefined") return;
  removeLocalStorageKey(emergencyArticleDraftKey(workspaceScope, documentId));
}

export function clearStoredEmergencyArticleDraftIfUnchanged(
  workspaceScope: string,
  documentId: DocumentId,
  expected: Pick<StoredEmergencyArticleDraft, "updatedAt" | "contentMarkdown" | "snapshotId">,
): boolean {
  const current = readStoredEmergencyArticleDraft(workspaceScope, documentId);
  if (!current) return false;
  if (expected.snapshotId !== undefined || current.snapshotId !== undefined) {
    if (current.snapshotId !== expected.snapshotId) return false;
  } else if (
    current.updatedAt !== expected.updatedAt ||
    current.contentMarkdown !== expected.contentMarkdown
  ) {
    return false;
  }
  clearStoredEmergencyArticleDraft(workspaceScope, documentId);
  return true;
}

export function createEmergencyArticleDraftStorageAdapter(
  workspaceScope: string,
): DraftStorageAdapter<StoredEmergencyArticleDraft> {
  const scopePrefix = `${EMERGENCY_ARTICLE_DRAFT_PREFIX}${workspaceScope}:`;
  return {
    saveDraft(record: PersistedDraftRecord<StoredEmergencyArticleDraft>): void {
      const ok = writeStoredEmergencyArticleDraft(workspaceScope, record.payload);
      if (!ok) {
        throw new Error(`Failed to persist emergency article draft for ${record.entityId}`);
      }
    },
    loadDraft(_entityType: string, entityId: string): PersistedDraftRecord<StoredEmergencyArticleDraft> | null {
      const payload = readStoredEmergencyArticleDraft(workspaceScope, asDocumentId(entityId));
      if (!payload) return null;
      return {
        key: `${entityTypeDoc}:${entityId}`,
        entityType: "document",
        entityId,
        revision: 1,
        payload,
        savedAt: payload.updatedAt,
      };
    },
    deleteDraft(_entityType: string, entityId: string): void {
      clearStoredEmergencyArticleDraft(workspaceScope, asDocumentId(entityId));
    },
    listDrafts(): readonly PersistedDraftRecord<StoredEmergencyArticleDraft>[] {
      if (typeof window === "undefined") return [];
      const records: PersistedDraftRecord<StoredEmergencyArticleDraft>[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (!key || !key.startsWith(scopePrefix)) continue;
        const docId = asDocumentId(key.slice(scopePrefix.length));
        const payload = readStoredEmergencyArticleDraft(workspaceScope, docId);
        if (!payload) continue;
        records.push({
          key: `document:${docId}`,
          entityType: "document",
          entityId: docId,
          revision: 1,
          payload,
          savedAt: payload.updatedAt,
        });
      }
      return records;
    },
  };
}

const entityTypeDoc = "document";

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

    const isOffline = isSyncOfflineNow(syncCtx?.engine);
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
