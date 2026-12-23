import type { LocalOutboxStore, LocalReplicaStore, StoredSyncEntity, SyncEngine } from "@inkade/sync-engine";
import { useMutation, useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type {
  DocumentId,
  DocumentRecord,
  DocumentStatus,
  DocumentSummary,
  DocumentTriagePatch,
  SpaceId,
  SyncLifecycleTransition,
  UpdateDocumentInput,
} from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import { isInkadeApiError } from "@inkade/sdk";
import { inkadeInvalidations } from "@inkade/sdk";
import { inkadeQueryKeys } from "@inkade/sdk";
import type { InkadeMutationOptions } from "../mutations/mutation-helpers.ts";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { requireInkadeClient } from "../replica/replica-fallback.ts";
import { buildReplicaEntityRecord, readReplicaDocument } from "../replica/replica-readers.ts";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  applyOptimisticDocToCaches,
  applyOptimisticDocumentPatchSynchronously,
  mergeDocumentProperties,
  mergeDocumentTags,
  mergeDocumentTriage,
  projectDocumentSummary,
  pushQueuedState,
  removeQueuedState,
  replaceDocumentInListCaches,
  rollbackQuerySnapshots,
  shiftQueuedState,
  type QuerySnapshotEntry,
} from "./sync-hook-helpers.ts";
import { SYNC_LIFECYCLE_TRANSITIONS, SYNC_OP_NAMES, CORE_ENTITY_TYPES } from "@inkade/core/pure";

export interface LocalFirstPatchDocumentMetaInput {
  readonly documentId: DocumentId;
  readonly title?: string | undefined;
  readonly icon?: string | null | undefined;
  readonly docStatus?: DocumentStatus | null | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly pinned?: boolean | undefined;
  readonly addTags?: readonly string[] | undefined;
  readonly removeTags?: readonly string[] | undefined;
  readonly propertiesPatch?: Readonly<Record<string, unknown>> | undefined;
  readonly triagePatch?: DocumentTriagePatch | undefined;
  readonly syncBacklinks?: boolean | undefined;
  /**
   * Optimistic-lock token for the online path. When provided and stale, the server returns
   * `409 VERSION_CONFLICT` and the hook restores the authoritative document instead of leaving
   * a speculative local title/metadata in place.
   */
  readonly expectedVersion?: number | undefined;
  /**
   * Optional mutation ID of the immediately preceding local-first mutation (such as an Undo
   * closure). In SyncEngine mode, resolves `expectedVersion` from the live replica document
   * at enqueue time so follow-up Undos stay lock-compatible whether the first mutation is still
   * queued/in-flight or has already settled into the replica.
   */
  readonly followUpMutationId?: string | null | undefined;
}

export interface LocalFirstPatchDocumentMetaResult {
  readonly document: DocumentRecord | null;
  readonly mutationId: string | null;
}

export interface LocalFirstTrashRestoreDocumentInput {
  readonly documentId: DocumentId;
  readonly action:
    | Extract<SyncLifecycleTransition, "trash">
    | Extract<SyncLifecycleTransition, "restore">;
}

export interface LocalFirstTrashRestoreDocumentResult {
  readonly document: DocumentRecord | null;
  readonly mutationId: string | null;
}

function buildDirectMetaUpdateInput(
  vars: LocalFirstPatchDocumentMetaInput,
  existingDoc: DocumentRecord | null,
): UpdateDocumentInput {
  const nextTags =
    vars.addTags !== undefined || vars.removeTags !== undefined
      ? mergeDocumentTags(existingDoc?.tags ?? [], vars.addTags, vars.removeTags)
      : undefined;
  const nextProperties =
    vars.propertiesPatch !== undefined
      ? mergeDocumentProperties(existingDoc?.properties, vars.propertiesPatch)
      : undefined;
  return {
    ...(vars.title !== undefined ? { title: vars.title } : {}),
    ...(vars.icon !== undefined ? { icon: vars.icon } : {}),
    ...(vars.docStatus !== undefined ? { docStatus: vars.docStatus } : {}),
    ...(vars.spaceId !== undefined ? { spaceId: vars.spaceId } : {}),
    ...(vars.pinned !== undefined ? { pinned: vars.pinned } : {}),
    ...(nextTags !== undefined ? { tags: nextTags } : {}),
    ...(nextProperties !== undefined ? { properties: nextProperties } : {}),
    ...(vars.triagePatch !== undefined ? { triage: vars.triagePatch } : {}),
    ...(vars.syncBacklinks !== undefined ? { syncBacklinks: vars.syncBacklinks } : {}),
    ...(vars.expectedVersion !== undefined ? { expectedVersion: vars.expectedVersion } : {}),
  };
}

interface PatchMetaSharedState {
  readonly nowIso: string;
  readonly prePatchDoc: DocumentRecord | DocumentSummary | null;
  converged: boolean;
}

interface TrashRestoreSharedState {
  readonly nowIso: string;
  readonly prePatchDetail: DocumentRecord | undefined;
}

const patchMetaSharedMap = new WeakMap<
  LocalFirstPatchDocumentMetaInput,
  PatchMetaSharedState[]
>();
const trashRestoreSharedMap = new WeakMap<
  LocalFirstTrashRestoreDocumentInput,
  TrashRestoreSharedState[]
>();

function isFullDocumentRecord(
  doc: DocumentRecord | DocumentSummary | null | undefined,
): doc is DocumentRecord {
  return doc !== null && doc !== undefined && "contentMarkdown" in doc && typeof doc.contentMarkdown === "string";
}

function isVersionConflict(error: unknown): boolean {
  return isInkadeApiError(error) && (error.status === 409 || error.code === "VERSION_CONFLICT");
}

async function convergeToAuthoritativeDocument(
  client: InkadeClient,
  queryClient: ReturnType<typeof useQueryClient>,
  replicaStore: LocalReplicaStore | null,
  documentId: DocumentId,
): Promise<boolean> {
  const latest = await client.documents.get(documentId).catch(() => null);
  if (!latest) return false;
  queryClient.setQueryData(inkadeQueryKeys.document(latest.id), latest);
  replaceDocumentInListCaches(queryClient, projectDocumentSummary(latest));
  if (replicaStore) {
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("document", latest.id, latest, {
        spaceId: latest.spaceId,
        scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
        scopeRootId: latest.id,
        version: latest.version,
        updatedAt: latest.updatedAt,
      }),
    ]);
  }
  return true;
}

function applyOptimisticMetaPatch(
  existingDoc: DocumentRecord | null,
  vars: LocalFirstPatchDocumentMetaInput,
  nowIso: string,
): DocumentRecord | null {
  if (!existingDoc) return null;
  return {
    ...existingDoc,
    ...(vars.title !== undefined ? { title: vars.title } : {}),
    ...(vars.icon !== undefined ? { icon: vars.icon } : {}),
    ...(vars.docStatus !== undefined ? { docStatus: vars.docStatus } : {}),
    ...(vars.spaceId !== undefined ? { spaceId: vars.spaceId } : {}),
    ...(vars.pinned !== undefined ? { pinned: vars.pinned } : {}),
    tags:
      vars.addTags !== undefined || vars.removeTags !== undefined
        ? mergeDocumentTags(existingDoc.tags, vars.addTags, vars.removeTags)
        : existingDoc.tags,
    ...(vars.propertiesPatch !== undefined
      ? { properties: mergeDocumentProperties(existingDoc.properties, vars.propertiesPatch) }
      : {}),
    ...(vars.triagePatch !== undefined
      ? { triage: mergeDocumentTriage(existingDoc.triage, vars.triagePatch) }
      : {}),
    updatedAt: nowIso,
  };
}

async function resolveFollowUpExpectedVersion(params: {
  readonly vars: LocalFirstPatchDocumentMetaInput;
  readonly engine: SyncEngine;
  readonly outboxStore: LocalOutboxStore | null;
  readonly replicaDoc: DocumentRecord | null;
}): Promise<number | undefined> {
  const { vars, engine, outboxStore, replicaDoc } = params;
  const followUpId = vars.followUpMutationId;
  if (!followUpId) return vars.expectedVersion;

  if (typeof engine.getSettledMutationVersion === "function") {
    const settledVersion = engine.getSettledMutationVersion(followUpId);
    if (settledVersion !== undefined) {
      return settledVersion;
    }
  }

  if (
    typeof engine.wasMutationDiscarded === "function" &&
    engine.wasMutationDiscarded(followUpId)
  ) {
    return vars.expectedVersion;
  }

  // Cold restart (or merged settlement from an earlier engine instance) lost the in-memory
  // settled-version map. Only fall back to the replica when the mutation is provably settled:
  // absent from outbox/dead-letter and the replica advanced by exactly one version.
  if (!outboxStore) {
    return vars.expectedVersion;
  }
  const unsettled = await outboxStore.getMutation(followUpId);
  if (unsettled) {
    return vars.expectedVersion;
  }
  const deadLetters = await outboxStore.listDeadLetters();
  if (deadLetters.some((entry) => entry.mutationId === followUpId)) {
    return vars.expectedVersion;
  }

  if (
    replicaDoc &&
    (vars.expectedVersion === undefined || replicaDoc.version === vars.expectedVersion + 1)
  ) {
    return replicaDoc.version;
  }
  return vars.expectedVersion;
}

function buildObjectPatchFields(vars: LocalFirstPatchDocumentMetaInput) {
  return {
    ...(vars.title !== undefined ? { title: vars.title } : {}),
    ...(vars.icon !== undefined ? { icon: vars.icon } : {}),
    ...(vars.docStatus !== undefined ? { docStatus: vars.docStatus } : {}),
    ...(vars.spaceId !== undefined ? { spaceId: vars.spaceId } : {}),
    ...(vars.pinned !== undefined ? { pinned: vars.pinned } : {}),
    ...(vars.addTags !== undefined ? { addTags: vars.addTags } : {}),
    ...(vars.removeTags !== undefined ? { removeTags: vars.removeTags } : {}),
    ...(vars.propertiesPatch !== undefined ? { propertiesPatch: vars.propertiesPatch } : {}),
    ...(vars.triagePatch !== undefined ? { triagePatch: vars.triagePatch } : {}),
    ...(vars.syncBacklinks !== undefined ? { syncBacklinks: vars.syncBacklinks } : {}),
  };
}

async function executeDirectMetaPatch(params: {
  readonly vars: LocalFirstPatchDocumentMetaInput;
  readonly client: InkadeClient;
  readonly queryClient: ReturnType<typeof useQueryClient>;
  readonly replicaDoc: DocumentRecord | null;
  readonly shared: PatchMetaSharedState | undefined;
}): Promise<LocalFirstPatchDocumentMetaResult> {
  const { vars, client, queryClient, replicaDoc, shared } = params;
  try {
    const updated = await client.documents.update(
      vars.documentId,
      buildDirectMetaUpdateInput(vars, replicaDoc ?? (shared?.prePatchDoc as DocumentRecord | null) ?? null),
    );
    queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
    replaceDocumentInListCaches(queryClient, projectDocumentSummary(updated));
    await Promise.all(
      inkadeInvalidations.documentChanged(queryClient, {
        documentId: updated.id,
        kind: updated.kind,
      }),
    );
    return { document: updated, mutationId: null };
  } catch (error) {
    if (isVersionConflict(error)) {
      // Converge to the server's truth instead of keeping a speculative local value; the
      // caller's onError still surfaces the conflict to the user.
      const converged = await convergeToAuthoritativeDocument(
        client,
        queryClient,
        null,
        vars.documentId,
      );
      if (shared && converged) shared.converged = true;
    }
    throw error;
  }
}

async function executeSyncedMetaPatch(params: {
  readonly vars: LocalFirstPatchDocumentMetaInput;
  readonly engine: SyncEngine;
  readonly outboxStore: LocalOutboxStore | null;
  readonly replicaStore: LocalReplicaStore | null;
  readonly client: InkadeClient | null;
  readonly queryClient: ReturnType<typeof useQueryClient>;
  readonly existingEntity: StoredSyncEntity<DocumentRecord> | null;
  readonly replicaDoc: DocumentRecord | null;
  readonly existingDoc: DocumentRecord | null;
  readonly shared: PatchMetaSharedState | undefined;
}): Promise<LocalFirstPatchDocumentMetaResult> {
  const { vars, engine, outboxStore, replicaStore, client, queryClient, existingEntity, replicaDoc, existingDoc, shared } = params;
  const nowIso = shared?.nowIso ?? new Date().toISOString();
  const rawUpdatedDoc = applyOptimisticMetaPatch(existingDoc, vars, nowIso);
  const effectiveExpectedVersion = await resolveFollowUpExpectedVersion({
    vars,
    engine,
    outboxStore,
    replicaDoc,
  });
  const updatedDoc =
    rawUpdatedDoc &&
    effectiveExpectedVersion !== undefined &&
    effectiveExpectedVersion > rawUpdatedDoc.version
      ? { ...rawUpdatedDoc, version: effectiveExpectedVersion }
      : rawUpdatedDoc;
  const optimisticPut =
    updatedDoc && replicaStore
      ? buildReplicaEntityRecord("document", vars.documentId, updatedDoc, {
          existing: existingEntity,
          spaceId: updatedDoc.spaceId,
          scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
          scopeRootId: updatedDoc.id,
          version: updatedDoc.version,
          updatedAt: nowIso,
        })
      : null;
  let record: Awaited<ReturnType<typeof engine.enqueueMutation>>;
  try {
    const res = await engine.enqueueMutationWithProjection({
      ...(vars.followUpMutationId ? { followUpMutationId: vars.followUpMutationId } : {}),
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: vars.documentId,
        ...(effectiveExpectedVersion !== undefined
          ? { expectedVersion: effectiveExpectedVersion }
          : {}),
        patch: buildObjectPatchFields(vars),
      },
      ...(optimisticPut ? { projection: { puts: [optimisticPut] } } : {}),
    });
    record = res.record;
  } catch (error) {
    if (isVersionConflict(error) && client) {
      // Stale optimistic lock: restore the authoritative server document (and replica) so a
      // conflicted metadata patch never leaves speculative title/tags/properties in place.
      const converged = await convergeToAuthoritativeDocument(
        client,
        queryClient,
        replicaStore,
        vars.documentId,
      );
      if (shared && converged) shared.converged = true;
    }
    throw error;
  }

  let resultDoc = updatedDoc;
  if (updatedDoc) {
    const rebasedVersion =
      record.op.op === SYNC_OP_NAMES.byKey.ObjectPatch &&
      typeof record.op.expectedVersion === "number" &&
      record.op.expectedVersion > updatedDoc.version
        ? record.op.expectedVersion
        : updatedDoc.version;
    const nextDoc =
      rebasedVersion !== updatedDoc.version
        ? { ...updatedDoc, version: rebasedVersion }
        : updatedDoc;
    await applyOptimisticDocToCaches(queryClient, nextDoc, replicaStore);
    resultDoc = nextDoc;
  }
  return { document: resultDoc, mutationId: record.mutationId };
}

/** Local-first document metadata patch hook (`title`, `spaceId`, `pinned`, `tags`, `properties`, `triage`). */
export function useLocalFirstPatchDocumentMeta(
  options?: InkadeMutationOptions<
    LocalFirstPatchDocumentMetaResult,
    LocalFirstPatchDocumentMetaInput
  >,
): UseMutationResult<
  LocalFirstPatchDocumentMetaResult,
  Error,
  LocalFirstPatchDocumentMetaInput
> {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: "always",
    ...options,
    onMutate: (vars, mutCtx) => {
      const nowIso = new Date().toISOString();
      const { snapshots, prePatchDetail, prePatchSummary } =
        applyOptimisticDocumentPatchSynchronously({
          queryClient,
          documentId: vars.documentId,
          patch: vars,
          nowIso,
        });
      const shared: PatchMetaSharedState = {
        nowIso,
        prePatchDoc: prePatchDetail ?? prePatchSummary,
        converged: false,
      };
      pushQueuedState(patchMetaSharedMap, vars, shared);
      const userCtx = options?.onMutate?.(vars, mutCtx);
      return { snapshots, shared, userCtx };
    },
    mutationFn: async (vars): Promise<LocalFirstPatchDocumentMetaResult> => {
      const replicaStore = syncCtx?.replicaStore ?? null;
      const shared = shiftQueuedState(patchMetaSharedMap, vars);
      const existingEntity = replicaStore
        ? await replicaStore.getEntity<DocumentRecord>("document", vars.documentId)
        : null;
      const replicaDoc = replicaStore ? await readReplicaDocument(replicaStore, vars.documentId) : null;
      const prePatchFullDoc = isFullDocumentRecord(shared?.prePatchDoc) ? shared.prePatchDoc : null;
      const existingDoc = replicaDoc ?? prePatchFullDoc;

      if (!syncCtx?.engine) {
        return executeDirectMetaPatch({
          vars,
          client: requireInkadeClient(sdkCtx?.client ?? null),
          queryClient,
          replicaDoc,
          shared,
        });
      }
      return executeSyncedMetaPatch({
        vars,
        engine: syncCtx.engine,
        outboxStore: syncCtx.outboxStore,
        replicaStore,
        client: sdkCtx?.client ?? null,
        queryClient,
        existingEntity,
        replicaDoc,
        existingDoc,
        shared,
      });
    },
    onError: (error, vars, context, mutCtx) => {
      const ctx = context as
        | {
            readonly snapshots?: readonly QuerySnapshotEntry[];
            readonly shared?: PatchMetaSharedState;
            readonly userCtx?: unknown;
          }
        | undefined;
      if (!ctx?.shared?.converged && ctx?.snapshots) {
        rollbackQuerySnapshots(queryClient, ctx.snapshots);
      }
      options?.onError?.(error, vars, ctx?.userCtx ?? context, mutCtx);
    },
    onSettled: (data, error, vars, context, mutCtx) => {
      const ctx = context as
        | { readonly shared?: PatchMetaSharedState; readonly userCtx?: unknown }
        | undefined;
      removeQueuedState(patchMetaSharedMap, vars, ctx?.shared);
      options?.onSettled?.(data, error, vars, ctx?.userCtx ?? context, mutCtx);
    },
  });
}

/** Local-first document trash / restore hook updating replica & query caches optimistically. */
export function useLocalFirstTrashRestoreDocument(
  options?: InkadeMutationOptions<
    LocalFirstTrashRestoreDocumentResult,
    LocalFirstTrashRestoreDocumentInput
  >,
): UseMutationResult<
  LocalFirstTrashRestoreDocumentResult,
  Error,
  LocalFirstTrashRestoreDocumentInput
> {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: "always",
    ...options,
    onMutate: (vars, mutCtx) => {
      const nowIso = new Date().toISOString();
      const { snapshots, prePatchDetail } = applyOptimisticDocumentPatchSynchronously({
        queryClient,
        documentId: vars.documentId,
        patch: { trashedAt: vars.action === SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash ? nowIso : null },
        nowIso,
      });
      const shared: TrashRestoreSharedState = { nowIso, prePatchDetail };
      pushQueuedState(trashRestoreSharedMap, vars, shared);
      const userCtx = options?.onMutate?.(vars, mutCtx);
      return { snapshots, shared, userCtx };
    },
    mutationFn: async (vars): Promise<LocalFirstTrashRestoreDocumentResult> => {
      const shared = shiftQueuedState(trashRestoreSharedMap, vars);
      if (!syncCtx?.engine) {
        const client = requireInkadeClient(sdkCtx?.client ?? null);
        const updated =
          vars.action === SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash
            ? await client.documents.trash(vars.documentId)
            : await client.documents.restore(vars.documentId);
        queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
        replaceDocumentInListCaches(queryClient, projectDocumentSummary(updated));
        await Promise.all(
          inkadeInvalidations.documentChanged(queryClient, {
            documentId: updated.id,
            kind: updated.kind,
          }),
        );
        return { document: updated, mutationId: null };
      }

      const replicaStore = syncCtx.replicaStore;
      const existingEntity = replicaStore
        ? await replicaStore.getEntity<DocumentRecord>("document", vars.documentId)
        : null;
      const existingDoc =
        (replicaStore ? await readReplicaDocument(replicaStore, vars.documentId) : null) ??
        shared?.prePatchDetail ??
        null;

      const nowIso = shared?.nowIso ?? new Date().toISOString();
      let updatedDoc: DocumentRecord | null = null;
      if (existingDoc) {
        updatedDoc = {
          ...existingDoc,
          trashGeneration: null,
          trashedAt: vars.action === SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash ? nowIso : null,
          updatedAt: nowIso,
        };
      }

      const optimisticPut =
        updatedDoc && replicaStore
          ? buildReplicaEntityRecord("document", vars.documentId, updatedDoc, {
              existing: existingEntity,
              spaceId: updatedDoc.spaceId,
              scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
              scopeRootId: updatedDoc.id,
              version: updatedDoc.version,
              updatedAt: nowIso,
            })
          : null;
      const { record } = await syncCtx.engine.enqueueMutationWithProjection({
        op: {
          op: "object.lifecycle",
          entityType: "document",
          entityId: vars.documentId,
          transition: vars.action,
        },
        ...(optimisticPut ? { projection: { puts: [optimisticPut] } } : {}),
      });

      const resultDoc = updatedDoc;
      if (updatedDoc) {
        await applyOptimisticDocToCaches(queryClient, updatedDoc, replicaStore);
      }
      await Promise.all(
        inkadeInvalidations.documentChanged(queryClient, {
          documentId: vars.documentId,
          kind: resultDoc?.kind ?? existingDoc?.kind,
        }),
      );
      return { document: resultDoc, mutationId: record.mutationId };
    },
    onError: (error, vars, context, mutCtx) => {
      const ctx = context as
        | { readonly snapshots?: readonly QuerySnapshotEntry[]; readonly userCtx?: unknown }
        | undefined;
      if (ctx?.snapshots) {
        rollbackQuerySnapshots(queryClient, ctx.snapshots);
      }
      options?.onError?.(error, vars, ctx?.userCtx ?? context, mutCtx);
    },
    onSettled: (data, error, vars, context, mutCtx) => {
      const ctx = context as
        | { readonly shared?: TrashRestoreSharedState; readonly userCtx?: unknown }
        | undefined;
      removeQueuedState(trashRestoreSharedMap, vars, ctx?.shared);
      options?.onSettled?.(data, error, vars, ctx?.userCtx ?? context, mutCtx);
    },
  });
}
