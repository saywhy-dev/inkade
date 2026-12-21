import {
  asDocumentId,
  DOCUMENT_KINDS,
  type DocumentId,
  type OutlineBatchOperation,
  type OutlineNode,
} from "@inkade/core";
import {
  DraftSafetyController,
  makeDraftStorageKey,
  type DraftFlushErrorEvent,
  type DraftFlushReason,
  type DraftStorageAdapter,
  type PersistedDraftRecord,
  type PlatformSuspendReason,
} from "@inkade/sdk";
import { registerScopedClientState } from "../../lib/user-scoped-storage.ts";
import {
  clearStoredEmergencyArticleDraft,
  doesEmergencyArticleDraftMatch,
  listStoredEmergencyArticleDrafts,
  normalizeEmergencyArticleDraftForWrite,
  readStoredEmergencyArticleDraft,
  writeStoredEmergencyArticleDraft,
  type StoredEmergencyArticleDraft,
} from "./unload-draft/article-storage.ts";
import {
  buildEmergencyOutlineOpsSnapshot,
  clearStoredEmergencyOutlineOps,
  listStoredEmergencyOutlineOps,
  readStoredEmergencyOutlineOps,
  writeStoredEmergencyOutlineOps,
  type StoredEmergencyOutlineSnapshot,
} from "./unload-draft/outline-reconcile.ts";

export const WEB_DRAFT_ENTITY_TYPES = {
  article: "document",
  outline: "outline_node",
} as const;

export type WebEmergencyDraftPayload =
  | {
      readonly kind: "article";
      readonly draft: StoredEmergencyArticleDraft;
    }
  | {
      readonly kind: "outline";
      readonly snapshot: StoredEmergencyOutlineSnapshot;
    };

export interface WebDraftPersistEvent {
  readonly workspaceScope: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly payload: WebEmergencyDraftPayload;
}

type WebDraftPersistListener = (event: WebDraftPersistEvent) => void;
type WebDraftFlushErrorListener = (event: DraftFlushErrorEvent) => void;

interface WebDraftSafetyEntry {
  readonly workspaceScope: string;
  readonly controller: DraftSafetyController<WebEmergencyDraftPayload>;
  readonly storage: DraftStorageAdapter<WebEmergencyDraftPayload>;
  readonly persistListeners: Set<WebDraftPersistListener>;
  readonly flushErrorListeners: Set<WebDraftFlushErrorListener>;
  readonly activeSyncCaptureKeys: Set<string>;
  readonly syncWriteOutcomeByKey: Map<string, boolean>;
}

function entityOutcomeKey(entityType: string, entityId: string): string {
  return `${entityType}:${entityId}`;
}

const controllersByScope = new Map<string, WebDraftSafetyEntry>();

function toArticlePersistedRecord(
  draft: StoredEmergencyArticleDraft,
): PersistedDraftRecord<WebEmergencyDraftPayload> {
  return {
    key: `${WEB_DRAFT_ENTITY_TYPES.article}:${draft.documentId}`,
    entityType: WEB_DRAFT_ENTITY_TYPES.article,
    entityId: draft.documentId,
    ...(draft.ownerKey !== undefined ? { ownerKey: draft.ownerKey } : {}),
    revision: 1,
    payload: { kind: "article", draft },
    savedAt: draft.updatedAt,
  };
}

function toOutlinePersistedRecord(
  snapshot: StoredEmergencyOutlineSnapshot,
): PersistedDraftRecord<WebEmergencyDraftPayload> {
  return {
    key: `${WEB_DRAFT_ENTITY_TYPES.outline}:${snapshot.documentId}`,
    entityType: WEB_DRAFT_ENTITY_TYPES.outline,
    entityId: snapshot.documentId,
    ...(snapshot.ownerKey !== undefined ? { ownerKey: snapshot.ownerKey } : {}),
    revision: 1,
    payload: { kind: "outline", snapshot },
    savedAt: snapshot.updatedAt,
  };
}

function createWebEmergencyDraftStorageAdapter(
  workspaceScope: string,
  onPersisted: (event: WebDraftPersistEvent) => void,
  onSyncWriteOutcome: (entityType: string, entityId: string, ok: boolean) => void,
): DraftStorageAdapter<WebEmergencyDraftPayload> {
  return {
    saveDraft(record: PersistedDraftRecord<WebEmergencyDraftPayload>): void {
      if (record.payload.kind === DOCUMENT_KINDS.byKey.Article) {
        const ok = writeStoredEmergencyArticleDraft(workspaceScope, record.payload.draft);
        onSyncWriteOutcome(record.entityType, record.entityId, ok);
        if (!ok) {
          throw new Error(`Failed to persist emergency article draft for ${record.entityId}`);
        }
      } else {
        const ok = writeStoredEmergencyOutlineOps(workspaceScope, record.payload.snapshot);
        onSyncWriteOutcome(record.entityType, record.entityId, ok);
        if (!ok) {
          throw new Error(`Failed to persist emergency outline ops for ${record.entityId}`);
        }
      }
      onPersisted({
        workspaceScope,
        entityType: record.entityType,
        entityId: record.entityId,
        payload: record.payload,
      });
    },
    loadDraft(
      entityType: string,
      entityId: string,
    ): PersistedDraftRecord<WebEmergencyDraftPayload> | null {
      const documentId = asDocumentId(entityId);
      if (entityType === WEB_DRAFT_ENTITY_TYPES.outline) {
        const snapshot = readStoredEmergencyOutlineOps(workspaceScope, documentId);
        return snapshot ? toOutlinePersistedRecord(snapshot) : null;
      }
      const draft = readStoredEmergencyArticleDraft(workspaceScope, documentId);
      return draft ? toArticlePersistedRecord(draft) : null;
    },
    deleteDraft(entityType: string, entityId: string): void {
      const documentId = asDocumentId(entityId);
      if (entityType === WEB_DRAFT_ENTITY_TYPES.outline) {
        clearStoredEmergencyOutlineOps(workspaceScope, documentId);
        return;
      }
      clearStoredEmergencyArticleDraft(workspaceScope, documentId);
    },
    listDrafts(): readonly PersistedDraftRecord<WebEmergencyDraftPayload>[] {
      const articleRecords = listStoredEmergencyArticleDrafts(workspaceScope).map(
        toArticlePersistedRecord,
      );
      const outlineRecords = listStoredEmergencyOutlineOps(workspaceScope).map(
        toOutlinePersistedRecord,
      );
      return [...articleRecords, ...outlineRecords];
    },
  };
}

function getOrCreateEntry(workspaceScope: string): WebDraftSafetyEntry {
  const existing = controllersByScope.get(workspaceScope);
  if (existing) return existing;

  const persistListeners = new Set<WebDraftPersistListener>();
  const flushErrorListeners = new Set<WebDraftFlushErrorListener>();
  const activeSyncCaptureKeys = new Set<string>();
  const syncWriteOutcomeByKey = new Map<string, boolean>();
  const storage = createWebEmergencyDraftStorageAdapter(
    workspaceScope,
    (event) => {
      for (const listener of [...persistListeners]) {
        listener(event);
      }
    },
    (entityType, entityId, ok) => {
      const key = entityOutcomeKey(entityType, entityId);
      if (activeSyncCaptureKeys.has(key)) {
        syncWriteOutcomeByKey.set(key, ok);
      }
    },
  );
  const entry: WebDraftSafetyEntry = {
    workspaceScope,
    storage,
    controller: new DraftSafetyController<WebEmergencyDraftPayload>({
      storage,
      onFlushError: (event) => {
        for (const listener of [...flushErrorListeners]) {
          listener(event);
        }
      },
    }),
    persistListeners,
    flushErrorListeners,
    activeSyncCaptureKeys,
    syncWriteOutcomeByKey,
  };
  controllersByScope.set(workspaceScope, entry);
  return entry;
}

function buildFallbackPersistedRecord(
  entityType: string,
  entityId: string,
  revision: number,
  payload: WebEmergencyDraftPayload,
): PersistedDraftRecord<WebEmergencyDraftPayload> {
  return payload.kind === DOCUMENT_KINDS.byKey.Article
    ? { ...toArticlePersistedRecord(payload.draft), revision }
    : { ...toOutlinePersistedRecord(payload.snapshot), revision };
}

function notifyFlushFailure(
  entry: WebDraftSafetyEntry,
  entityType: string,
  entityId: string,
  revision: number,
  reason: DraftFlushReason,
  error: unknown,
): void {
  const event: DraftFlushErrorEvent = {
    key: makeDraftStorageKey(entityType, entityId),
    entityType,
    entityId,
    revision,
    reason,
    error,
    message: error instanceof Error ? error.message : String(error),
  };
  for (const listener of [...entry.flushErrorListeners]) {
    listener(event);
  }
}

function persistEntityThroughSingletonSync(
  entry: WebDraftSafetyEntry,
  entityType: string,
  entityId: string,
  payload: WebEmergencyDraftPayload,
  suspendReason?: PlatformSuspendReason,
): {
  readonly ok: boolean;
  readonly flushPromise: ReturnType<DraftSafetyController<WebEmergencyDraftPayload>["flushEntityNow"]> | null;
} {
  const outcomeKey = entityOutcomeKey(entityType, entityId);
  entry.activeSyncCaptureKeys.add(outcomeKey);
  entry.syncWriteOutcomeByKey.delete(outcomeKey);
  try {
    const marked = entry.controller.markDirty({
      entityType,
      entityId,
      payload,
      immediate: suspendReason === undefined,
    });
    const flushPromise =
      suspendReason !== undefined
        ? entry.controller.flushEntityNow(entityType, entityId, suspendReason)
        : null;
    const captured = entry.syncWriteOutcomeByKey.get(outcomeKey);
    if (captured !== undefined) {
      return { ok: captured, flushPromise };
    }
    // Same-tick writes can hit DraftSafetyController's microtask inFlightPromise window and defer
    // storage.saveDraft off this tick. Persist directly through the shared adapter so pagehide and
    // consecutive synchronous writes never lose bytes or report false negatives.
    try {
      void entry.storage.saveDraft(
        buildFallbackPersistedRecord(entityType, entityId, marked.dirtyRevision, payload),
      );
      return { ok: true, flushPromise };
    } catch (error) {
      notifyFlushFailure(
        entry,
        entityType,
        entityId,
        marked.dirtyRevision,
        suspendReason ?? "manual",
        error,
      );
      return { ok: false, flushPromise };
    }
  } finally {
    entry.activeSyncCaptureKeys.delete(outcomeKey);
    entry.syncWriteOutcomeByKey.delete(outcomeKey);
  }
}

/**
 * Returns the session-scoped singleton `DraftSafetyController` for `workspaceScope`,
 * managing both article emergency drafts (`"document"`) and outline emergency ops (`"outline_node"`).
 */
export function getWebDraftSafetyController(
  workspaceScope: string,
): DraftSafetyController<WebEmergencyDraftPayload> {
  return getOrCreateEntry(workspaceScope).controller;
}

export function registerWebDraftPersistListener(
  workspaceScope: string,
  listener: WebDraftPersistListener,
): () => void {
  const entry = getOrCreateEntry(workspaceScope);
  entry.persistListeners.add(listener);
  return () => {
    entry.persistListeners.delete(listener);
  };
}

export function registerWebDraftFlushErrorListener(
  workspaceScope: string,
  listener: WebDraftFlushErrorListener,
): () => void {
  const entry = getOrCreateEntry(workspaceScope);
  entry.flushErrorListeners.add(listener);
  return () => {
    entry.flushErrorListeners.delete(listener);
  };
}

export function readWebArticleEmergencyDraft(
  workspaceScope: string,
  documentId: DocumentId,
): StoredEmergencyArticleDraft | null {
  return readStoredEmergencyArticleDraft(workspaceScope, documentId);
}

/**
 * Persists an article emergency draft synchronously through the workspace singleton controller.
 */
export function writeWebArticleEmergencyDraft(
  workspaceScope: string,
  draft: StoredEmergencyArticleDraft,
): boolean {
  if (typeof window === "undefined") return false;
  const normalized = normalizeEmergencyArticleDraftForWrite(workspaceScope, draft);
  const entry = getOrCreateEntry(workspaceScope);
  return persistEntityThroughSingletonSync(entry, WEB_DRAFT_ENTITY_TYPES.article, normalized.documentId, {
    kind: "article",
    draft: normalized,
  }).ok;
}

export function flushWebArticleDraftOnSuspend(
  workspaceScope: string,
  draft: StoredEmergencyArticleDraft,
  reason: PlatformSuspendReason,
): { readonly promise: ReturnType<DraftSafetyController<WebEmergencyDraftPayload>["handlePlatformSuspend"]>; readonly failedSync: boolean } {
  const normalized = normalizeEmergencyArticleDraftForWrite(workspaceScope, draft);
  const entry = getOrCreateEntry(workspaceScope);
  const { ok, flushPromise } = persistEntityThroughSingletonSync(
    entry,
    WEB_DRAFT_ENTITY_TYPES.article,
    normalized.documentId,
    { kind: "article", draft: normalized },
    reason,
  );
  const summaryPromise = (flushPromise ?? entry.controller.flushEntityNow(WEB_DRAFT_ENTITY_TYPES.article, normalized.documentId, reason)).then(
    (result) => ({
      reason,
      attempted: 1,
      persisted: result.persisted ? 1 : 0,
      failed: result.persisted ? 0 : 1,
      errors: result.persisted ? [] : [{ key: result.key, error: result.error ?? "Draft flush failed" }],
    }),
  );
  return { promise: summaryPromise, failedSync: !ok };
}

export function clearWebArticleEmergencyDraft(
  workspaceScope: string,
  documentId: DocumentId,
): void {
  const controller = getWebDraftSafetyController(workspaceScope);
  void controller.markClean(WEB_DRAFT_ENTITY_TYPES.article, documentId, undefined, {
    deletePersisted: true,
  });
}

export function clearWebArticleEmergencyDraftIfUnchanged(
  workspaceScope: string,
  documentId: DocumentId,
  expected: Pick<StoredEmergencyArticleDraft, "updatedAt" | "contentMarkdown" | "snapshotId">,
): boolean {
  const current = readStoredEmergencyArticleDraft(workspaceScope, documentId);
  if (!current || !doesEmergencyArticleDraftMatch(current, expected)) return false;
  clearWebArticleEmergencyDraft(workspaceScope, documentId);
  return true;
}

export function readWebOutlineEmergencyOps(
  workspaceScope: string,
  documentId: DocumentId,
): StoredEmergencyOutlineSnapshot | null {
  return readStoredEmergencyOutlineOps(workspaceScope, documentId);
}

/**
 * Records merged outline emergency operations synchronously through the workspace singleton controller.
 */
export function recordWebOutlineEmergencyOps(
  workspaceScope: string,
  documentId: DocumentId,
  operations: readonly OutlineBatchOperation[],
  baselineNodes: readonly OutlineNode[],
): StoredEmergencyOutlineSnapshot | null {
  if (typeof window === "undefined" || operations.length === 0) return null;
  const snapshot = buildEmergencyOutlineOpsSnapshot(
    workspaceScope,
    documentId,
    operations,
    baselineNodes,
  );
  if (!snapshot) return null;
  const entry = getOrCreateEntry(workspaceScope);
  const { ok } = persistEntityThroughSingletonSync(entry, WEB_DRAFT_ENTITY_TYPES.outline, documentId, {
    kind: "outline",
    snapshot,
  });
  return ok ? snapshot : null;
}

export function clearWebOutlineEmergencyOps(
  workspaceScope: string,
  documentId: DocumentId,
): void {
  const controller = getWebDraftSafetyController(workspaceScope);
  void controller.markClean(WEB_DRAFT_ENTITY_TYPES.outline, documentId, undefined, {
    deletePersisted: true,
  });
}

/**
 * Disposes singleton controller(s) so pending debounce timers stop before identity wipe/sign-out.
 */
function quiesceWebDraftSafetyControllers(workspaceScope?: string): void {
  if (workspaceScope !== undefined) {
    const entry = controllersByScope.get(workspaceScope);
    if (!entry) return;
    entry.controller.dispose();
    entry.persistListeners.clear();
    entry.flushErrorListeners.clear();
    entry.activeSyncCaptureKeys.clear();
    entry.syncWriteOutcomeByKey.clear();
    controllersByScope.delete(workspaceScope);
    return;
  }
  for (const entry of controllersByScope.values()) {
    entry.controller.dispose();
    entry.persistListeners.clear();
    entry.flushErrorListeners.clear();
    entry.activeSyncCaptureKeys.clear();
    entry.syncWriteOutcomeByKey.clear();
  }
  controllersByScope.clear();
}

export function resetWebDraftSafetyControllersForTesting(workspaceScope?: string): void {
  quiesceWebDraftSafetyControllers(workspaceScope);
}

registerScopedClientState("web-draft-safety-controllers", {
  scope: "identity",
  reset: () => quiesceWebDraftSafetyControllers(),
});
