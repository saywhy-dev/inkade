import { useMutation, useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type {
  AttachmentId,
  CreateDocumentInput,
  DocumentId,
  DocumentRecord,
  WorkspaceId,
} from "@inkade/core";
import {
  createClientDeterministicId,
  deduplicateTags,
  DOCUMENT_KINDS,
  stripMarkdownToExcerpt,
  ID_PREFIXES,
  stripMarkdownToPlainText,
  sha256Hex,
  slugifyTitle,
  ACTOR_TYPES,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
} from "@inkade/core/pure";
import { extractReferencedAttachmentIds } from "@inkade/sync-engine";
import type { DailyOutlineResponse } from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import type { InkadeMutationOptions } from "../mutations/mutation-helpers.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import { requireInkadeClient } from "../replica/replica-fallback.ts";
import { buildReplicaEntityRecord, readReplicaDocument } from "../replica/replica-readers.ts";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  applyOptimisticDocToCaches,
  applyOptimisticDocumentPatchSynchronously,
  persistOptimisticDocumentToReplicaAndCaches,
  prependDocumentToListCachesSynchronously,
  pushQueuedState,
  removeQueuedState,
  resolveWorkspaceId,
  resolveWorkspaceIdSync,
  rollbackQuerySnapshots,
  shiftQueuedState,
  type QuerySnapshotEntry,
} from "./sync-hook-helpers.ts";
import { clearPendingCreate, markPendingCreate } from "./pending-create.ts";

export interface LocalFirstCreateDocumentInput extends CreateDocumentInput {
  readonly id?: DocumentId | undefined;
  readonly requestId?: string | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly referencedAttachmentIds?: readonly AttachmentId[] | undefined;
}

export interface LocalFirstDocumentAttachmentItem {
  readonly id: string;
  readonly filename: string;
}

export type LocalFirstAttachmentUploadResult<TAttachment = LocalFirstDocumentAttachmentItem> =
  | {
      readonly ok: true;
      readonly item: TAttachment;
      readonly url: string;
      readonly filename: string;
    }
  | {
      readonly ok: false;
      readonly item: TAttachment;
      readonly error: string;
    };

export interface LocalFirstDocumentWriteReceipt<TAttachment = LocalFirstDocumentAttachmentItem> {
  readonly document: DocumentRecord;
  readonly mutationId: string | null;
  readonly requestId: string | null;
  readonly bodyPersisted: true;
  readonly attachmentResults: readonly LocalFirstAttachmentUploadResult<TAttachment>[];
  readonly failedAttachments: readonly TAttachment[];
  readonly canClearDraft: boolean;
  readonly retryFailedAttachments: () => Promise<LocalFirstDocumentWriteReceipt<TAttachment>>;
}

/**
 * Executes a document body write followed by independent per-attachment uploads so partial
 * failures never recreate the document and never clear the last usable draft prematurely.
 */
export async function executeDocumentWriteWithAttachments<TAttachment extends LocalFirstDocumentAttachmentItem>(params: {
  readonly persistBody: () => Promise<LocalFirstCreateDocumentResult>;
  readonly attachments: readonly TAttachment[];
  readonly uploadAttachment: (
    documentId: DocumentId,
    item: TAttachment,
  ) => Promise<{ readonly url: string; readonly filename: string }>;
  readonly onBodyPersisted?: ((body: LocalFirstCreateDocumentResult) => void | Promise<void>) | undefined;
  readonly onDraftClearAllowed?: ((receipt: LocalFirstDocumentWriteReceipt<TAttachment>) => void | Promise<void>) | undefined;
}): Promise<LocalFirstDocumentWriteReceipt<TAttachment>> {
  const body = await params.persistBody();
  await params.onBodyPersisted?.(body);

  // Shared mutable latest state so repeated calls on an older receipt always observe the current
  // attachment outcomes instead of replaying uploads that already succeeded.
  let latestResults: LocalFirstAttachmentUploadResult<TAttachment>[] = [];
  let latestFailed: TAttachment[] = [];
  let latestReceipt: LocalFirstDocumentWriteReceipt<TAttachment> | null = null;
  let inFlightRetry: Promise<LocalFirstDocumentWriteReceipt<TAttachment>> | null = null;

  const runUploads = async (
    targets: readonly TAttachment[],
  ): Promise<LocalFirstDocumentWriteReceipt<TAttachment>> => {
    const nextResults: LocalFirstAttachmentUploadResult<TAttachment>[] = latestResults.filter(
      (entry) => entry.ok,
    );
    const failedAttachments: TAttachment[] = [];

    for (const item of targets) {
      try {
        const uploaded = await params.uploadAttachment(body.document.id, item);
        nextResults.push({ ok: true, item, url: uploaded.url, filename: uploaded.filename });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        nextResults.push({ ok: false, item, error: message });
        failedAttachments.push(item);
      }
    }

    latestResults = nextResults;
    latestFailed = failedAttachments;
    const canClearDraft = failedAttachments.length === 0;
    const receipt: LocalFirstDocumentWriteReceipt<TAttachment> = {
      document: body.document,
      mutationId: body.mutationId,
      requestId: body.requestId ?? null,
      bodyPersisted: true,
      attachmentResults: nextResults,
      failedAttachments,
      canClearDraft,
      retryFailedAttachments: () => {
        if (latestFailed.length === 0) {
          return Promise.resolve(latestReceipt ?? receipt);
        }
        if (inFlightRetry) return inFlightRetry;
        inFlightRetry = runUploads(latestFailed).finally(() => {
          inFlightRetry = null;
        });
        return inFlightRetry;
      },
    };
    latestReceipt = receipt;

    if (canClearDraft) {
      await params.onDraftClearAllowed?.(receipt);
    }
    return receipt;
  };

  return runUploads(params.attachments);
}

export interface LocalFirstCreateDocumentResult {
  readonly document: DocumentRecord;
  readonly mutationId: string | null;
  readonly requestId?: string | null | undefined;
}

export interface LocalFirstSaveDocumentContentInput {
  readonly documentId: DocumentId;
  readonly contentMarkdown: string;
  readonly requestId?: string | undefined;
  readonly baseVersion?: number | undefined;
  readonly baseContentSha256?: string | undefined;
  readonly immediate?: boolean | undefined;
  readonly referencedAttachmentIds?: readonly AttachmentId[] | undefined;
  readonly onQueued?: ((mutationId: string) => void) | undefined;
}

export interface LocalFirstSaveDocumentContentResult {
  readonly document: DocumentRecord | null;
  readonly contentSha256: string;
  readonly referencedAttachmentIds: readonly AttachmentId[];
  readonly mutationId: string | null;
  readonly requestId?: string | null | undefined;
}

interface CreateDocumentSharedState {
  readonly docId: DocumentId;
  readonly requestId: string;
  readonly nowIso: string;
  readonly workspaceId: WorkspaceId;
  readonly optimisticDoc: DocumentRecord;
}

interface SaveContentSharedState {
  readonly requestId: string;
  readonly nowIso: string;
  readonly preMutateDetail: DocumentRecord | undefined;
}

const createDocumentSharedMap = new WeakMap<
  LocalFirstCreateDocumentInput,
  CreateDocumentSharedState[]
>();
const createDocumentRetryMap = new WeakMap<
  LocalFirstCreateDocumentInput,
  CreateDocumentSharedState
>();
const saveContentSharedMap = new WeakMap<
  LocalFirstSaveDocumentContentInput,
  SaveContentSharedState[]
>();
const saveContentRetryMap = new WeakMap<
  LocalFirstSaveDocumentContentInput,
  SaveContentSharedState
>();

function buildOptimisticDocumentRecord(params: {
  readonly docId: DocumentId;
  readonly workspaceId: WorkspaceId;
  readonly nowIso: string;
  readonly docInput: CreateDocumentInput;
}): DocumentRecord {
  const { docId, workspaceId, nowIso, docInput } = params;
  const contentMarkdown = docInput.contentMarkdown ?? "";
  const title = docInput.title ?? "";
  return {
    id: docId,
    workspaceId,
    spaceId: docInput.spaceId,
    kind: docInput.kind,
    visibility: DOCUMENT_VISIBILITIES.byKey.User,
    trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title,
    icon: docInput.icon ?? null,
    docStatus: docInput.docStatus ?? null,
    slug: docInput.slug ?? slugifyTitle(title || "untitled"),
    dailyDate: docInput.dailyDate ?? null,
    excerpt: stripMarkdownToExcerpt(contentMarkdown),
    tags: deduplicateTags(docInput.tags ?? []),
    sourceUrl: docInput.sourceUrl ?? null,
    sourceMeta: docInput.sourceMeta ?? null,
    properties: docInput.properties ?? null,
    version: 1,
    pinned: docInput.pinned ?? false,
    unreadAgentUpdate: false,
    lastEditedByType: ACTOR_TYPES.byKey.Human,
    trashedAt: null,
    trashGeneration: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    contentMarkdown,
    contentText: stripMarkdownToPlainText(contentMarkdown),
  };
}

/** Local-first document creation hook with 0ms optimistic replica/cache write and outbox enqueue. */
export function useLocalFirstCreateDocument(
  options?: InkadeMutationOptions<LocalFirstCreateDocumentResult, LocalFirstCreateDocumentInput>,
): UseMutationResult<LocalFirstCreateDocumentResult, Error, LocalFirstCreateDocumentInput> {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: "always",
    ...options,
    onMutate: (vars, mutCtx) => {
      if (!syncCtx?.engine) {
        return options?.onMutate?.(vars, mutCtx);
      }
      const {
        id: explicitId,
        requestId: explicitRequestId,
        idempotencyKey: explicitIdempotencyKey,
        referencedAttachmentIds: _ignoredRefs,
        ...docInput
      } = vars;
      const docId = explicitId ?? createClientDeterministicId(ID_PREFIXES.document);
      const requestId = explicitIdempotencyKey ?? explicitRequestId ?? `req_${docId}`;
      const nowIso = new Date().toISOString();
      const workspaceId = resolveWorkspaceIdSync(queryClient);
      const optimisticDoc = buildOptimisticDocumentRecord({
        docId,
        workspaceId,
        nowIso,
        docInput,
      });
      const shared: CreateDocumentSharedState = { docId, requestId, nowIso, workspaceId, optimisticDoc };
      pushQueuedState(createDocumentSharedMap, vars, shared);
      createDocumentRetryMap.set(vars, shared);

      const snapshots: QuerySnapshotEntry[] = [
        [inkadeQueryKeys.document(docId), queryClient.getQueryData(inkadeQueryKeys.document(docId))],
      ];
      snapshots.push(...prependDocumentToListCachesSynchronously(queryClient, optimisticDoc));
      const dailyDate = docInput.dailyDate ?? null;
      if (dailyDate && optimisticDoc.kind === DOCUMENT_KINDS.byKey.Outline) {
        const dailyKey = inkadeQueryKeys.dailyOutline(dailyDate);
        snapshots.push([dailyKey, queryClient.getQueryData(dailyKey)]);
        queryClient.setQueryData<DailyOutlineResponse>(dailyKey, {
          document: optimisticDoc,
          nodes: [],
          created: true,
        });
      }
      queryClient.setQueryData(inkadeQueryKeys.document(docId), optimisticDoc);
      markPendingCreate(docId);

      const userCtx = options?.onMutate?.(vars, mutCtx);
      return { snapshots, docId, shared, userCtx };
    },
    mutationFn: async (vars): Promise<LocalFirstCreateDocumentResult> => {
      const shared = shiftQueuedState(createDocumentSharedMap, vars) ?? createDocumentRetryMap.get(vars);
      const {
        id: explicitId,
        requestId: explicitRequestId,
        idempotencyKey: explicitIdempotencyKey,
        referencedAttachmentIds: explicitRefs,
        ...docInput
      } = vars;
      const docId = shared?.docId ?? explicitId ?? createClientDeterministicId(ID_PREFIXES.document);
      const requestId =
        shared?.requestId ?? explicitIdempotencyKey ?? explicitRequestId ?? `req_${docId}`;

      if (!syncCtx?.engine) {
        if (!shared) {
          const nowIso = new Date().toISOString();
          const workspaceId = resolveWorkspaceIdSync(queryClient);
          const optimisticDoc = buildOptimisticDocumentRecord({ docId, workspaceId, nowIso, docInput });
          createDocumentRetryMap.set(vars, { docId, requestId, nowIso, workspaceId, optimisticDoc });
        }
        const created = await requireInkadeClient(sdkCtx?.client ?? null).documents.create(docInput, {
          idempotencyKey: requestId,
        });
        queryClient.setQueryData(inkadeQueryKeys.document(created.id), created);
        await Promise.all(
          inkadeInvalidations.documentChanged(queryClient, {
            documentId: created.id,
            kind: created.kind,
          }),
        );
        return { document: created, mutationId: null, requestId };
      }

      const replicaStore = syncCtx.replicaStore;
      const nowIso = shared?.nowIso ?? new Date().toISOString();
      const workspaceId = await resolveWorkspaceId(replicaStore, queryClient);
      const contentMarkdown = docInput.contentMarkdown ?? "";
      const dailyDate = docInput.dailyDate ?? null;
      const mergedRefs = [
        ...new Set([...(explicitRefs ?? []), ...extractReferencedAttachmentIds(contentMarkdown)]),
      ];

      const optimisticDoc: DocumentRecord =
        shared && shared.workspaceId === workspaceId
          ? shared.optimisticDoc
          : buildOptimisticDocumentRecord({ docId, workspaceId, nowIso, docInput });
      if (!shared) {
        createDocumentRetryMap.set(vars, { docId, requestId, nowIso, workspaceId, optimisticDoc });
      }

      const { contentMarkdown: _ignoredContent, ...documentMeta } = docInput;
      const { record } = await syncCtx.engine.enqueueMutationWithProjection({
        op: {
          op: "object.upsert",
          entityType: "document",
          entityId: docId,
          payload: {
            ...documentMeta,
            contentMarkdown,
            ...(mergedRefs.length > 0 ? { referencedAttachmentIds: mergedRefs } : {}),
          },
        },
        requestId,
        ...(replicaStore
          ? {
              projection: {
                puts: [
                  buildReplicaEntityRecord("document", docId, optimisticDoc, {
                    spaceId: optimisticDoc.spaceId,
                    scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
                    scopeRootId: docId,
                    version: optimisticDoc.version,
                    updatedAt: nowIso,
                  }),
                ],
              },
            }
          : {}),
      });

      await applyOptimisticDocToCaches(queryClient, optimisticDoc, replicaStore);
      if (dailyDate && optimisticDoc.kind === DOCUMENT_KINDS.byKey.Outline) {
        queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(dailyDate), {
          document: optimisticDoc,
          nodes: [],
          created: true,
        });
      }

      // Navigate immediately: the document page must know this id is only locally optimistic
      // until the create mutation settles remotely, so its secondary queries stay gated.
      markPendingCreate(docId);
      return { document: optimisticDoc, mutationId: record.mutationId, requestId };
    },
    onError: (error, vars, context, mutCtx) => {
      const ctx = context as
        | { readonly snapshots?: readonly QuerySnapshotEntry[]; readonly docId?: DocumentId; readonly userCtx?: unknown }
        | undefined;
      if (ctx?.docId) {
        clearPendingCreate(ctx.docId);
      }
      if (ctx?.snapshots) {
        rollbackQuerySnapshots(queryClient, ctx.snapshots);
      }
      options?.onError?.(error, vars, ctx?.userCtx ?? context, mutCtx);
    },
    onSettled: (data, error, vars, context, mutCtx) => {
      const ctx = context as
        | { readonly shared?: CreateDocumentSharedState; readonly userCtx?: unknown }
        | undefined;
      removeQueuedState(createDocumentSharedMap, vars, ctx?.shared);
      if (!error && (!ctx?.shared || createDocumentRetryMap.get(vars) === ctx.shared)) {
        createDocumentRetryMap.delete(vars);
      }
      options?.onSettled?.(data, error, vars, ctx?.userCtx ?? context, mutCtx);
    },
  });
}

/** Local-first document content save hook routing through draft debounce or immediate outbox. */
export function useLocalFirstSaveDocumentContent(
  options?: InkadeMutationOptions<
    LocalFirstSaveDocumentContentResult,
    LocalFirstSaveDocumentContentInput
  >,
): UseMutationResult<
  LocalFirstSaveDocumentContentResult,
  Error,
  LocalFirstSaveDocumentContentInput
> {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: "always",
    ...options,
    onMutate: (vars, mutCtx) => {
      const nowIso = new Date().toISOString();
      const detailKey = inkadeQueryKeys.document(vars.documentId);
      const existingDetail = queryClient.getQueryData<DocumentRecord>(detailKey);
      const excerpt = stripMarkdownToExcerpt(vars.contentMarkdown);
      const { snapshots } = applyOptimisticDocumentPatchSynchronously({
        queryClient,
        documentId: vars.documentId,
        patch: { excerpt },
        nowIso,
      });
      if (existingDetail !== undefined) {
        queryClient.setQueryData<DocumentRecord>(detailKey, {
          ...existingDetail,
          contentMarkdown: vars.contentMarkdown,
          contentText: stripMarkdownToPlainText(vars.contentMarkdown),
          excerpt,
          updatedAt: nowIso,
        });
      }
      const existingRetry = saveContentRetryMap.get(vars);
      const requestId =
        vars.requestId ??
        existingRetry?.requestId ??
        `req_save_${vars.documentId}_${createClientDeterministicId(ID_PREFIXES.document)}`;
      const shared: SaveContentSharedState = { requestId, nowIso, preMutateDetail: existingDetail };
      pushQueuedState(saveContentSharedMap, vars, shared);
      saveContentRetryMap.set(vars, shared);
      const userCtx = options?.onMutate?.(vars, mutCtx);
      return { snapshots, shared, userCtx };
    },
    mutationFn: async (vars): Promise<LocalFirstSaveDocumentContentResult> => {
      const shared = shiftQueuedState(saveContentSharedMap, vars) ?? saveContentRetryMap.get(vars);
      const contentSha256 = sha256Hex(vars.contentMarkdown);
      const requestId =
        shared?.requestId ??
        vars.requestId ??
        `req_save_${vars.documentId}_${createClientDeterministicId(ID_PREFIXES.document)}`;
      const referencedAttachmentIds = [
        ...new Set([
          ...(vars.referencedAttachmentIds ?? []),
          ...extractReferencedAttachmentIds(vars.contentMarkdown),
        ]),
      ];

      if (!syncCtx?.engine) {
        const updated = await requireInkadeClient(sdkCtx?.client ?? null).documents.update(
          vars.documentId,
          {
            contentMarkdown: vars.contentMarkdown,
            ...(vars.baseVersion !== undefined ? { expectedVersion: vars.baseVersion } : {}),
          },
        );
        queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
        await Promise.all(
          inkadeInvalidations.documentChanged(queryClient, {
            documentId: updated.id,
            kind: updated.kind,
          }),
        );
        return { document: updated, contentSha256, referencedAttachmentIds, mutationId: null, requestId };
      }

      const replicaStore = syncCtx.replicaStore;
      const existingEntity = replicaStore
        ? await replicaStore.getEntity<DocumentRecord>("document", vars.documentId)
        : null;
      const existingDoc =
        (replicaStore ? await readReplicaDocument(replicaStore, vars.documentId) : null) ??
        shared?.preMutateDetail ??
        null;

      const baseVersion = vars.baseVersion ?? existingDoc?.version ?? 1;
      const baseContentSha256 =
        vars.baseContentSha256 ??
        (existingEntity?.oversize === true && typeof existingDoc?.contentMarkdown === "string"
          ? sha256Hex(existingDoc.contentMarkdown)
          : typeof existingEntity?.contentSha256 === "string" &&
              existingEntity.contentSha256.length > 0
            ? existingEntity.contentSha256
            : sha256Hex(existingDoc?.contentMarkdown ?? ""));
      const nowIso = shared?.nowIso ?? new Date().toISOString();
      if (!shared) {
        saveContentRetryMap.set(vars, {
          requestId,
          nowIso,
          preMutateDetail: existingDoc ?? undefined,
        });
      }
      const updatedDoc: DocumentRecord | null = existingDoc
        ? {
            ...existingDoc,
            contentMarkdown: vars.contentMarkdown,
            contentText: stripMarkdownToPlainText(vars.contentMarkdown),
            excerpt: stripMarkdownToExcerpt(vars.contentMarkdown),
            updatedAt: nowIso,
          }
        : null;

      let mutationId: string | null = null;
      let resultDoc = updatedDoc;
      if (vars.immediate) {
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
            op: "prose.patch",
            documentId: vars.documentId,
            baseVersion,
            baseContentSha256,
            contentMarkdown: vars.contentMarkdown,
            contentSha256,
            referencedAttachmentIds,
          },
          requestId,
          ...(optimisticPut ? { projection: { puts: [optimisticPut] } } : {}),
        });
        mutationId = record.mutationId;
        vars.onQueued?.(record.mutationId);
        if (updatedDoc) {
          await applyOptimisticDocToCaches(queryClient, updatedDoc, replicaStore);
        }
      } else {
        syncCtx.engine.enqueueDraftContent({
          documentId: vars.documentId,
          baseVersion,
          baseContentSha256,
          contentMarkdown: vars.contentMarkdown,
          ...(referencedAttachmentIds.length > 0 ? { referencedAttachmentIds } : {}),
        });
        if (updatedDoc) {
          resultDoc = await persistOptimisticDocumentToReplicaAndCaches({
            queryClient,
            replicaStore,
            documentId: vars.documentId,
            existingEntity,
            updatedDoc,
            nowIso,
          });
        }
      }

      return {
        document: resultDoc,
        contentSha256,
        referencedAttachmentIds,
        mutationId,
        requestId: vars.immediate ? requestId : null,
      };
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
        | { readonly shared?: SaveContentSharedState; readonly userCtx?: unknown }
        | undefined;
      removeQueuedState(saveContentSharedMap, vars, ctx?.shared);
      if (!error && (!ctx?.shared || saveContentRetryMap.get(vars) === ctx.shared)) {
        saveContentRetryMap.delete(vars);
      }
      options?.onSettled?.(data, error, vars, ctx?.userCtx ?? context, mutCtx);
    },
  });
}
