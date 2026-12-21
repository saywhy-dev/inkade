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
  readonly referencedAttachmentIds?: readonly AttachmentId[] | undefined;
}

export interface LocalFirstCreateDocumentResult {
  readonly document: DocumentRecord;
  readonly mutationId: string | null;
}

export interface LocalFirstSaveDocumentContentInput {
  readonly documentId: DocumentId;
  readonly contentMarkdown: string;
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
}

interface CreateDocumentSharedState {
  readonly docId: DocumentId;
  readonly nowIso: string;
  readonly workspaceId: WorkspaceId;
  readonly optimisticDoc: DocumentRecord;
}

interface SaveContentSharedState {
  readonly nowIso: string;
  readonly preMutateDetail: DocumentRecord | undefined;
}

const createDocumentSharedMap = new WeakMap<
  LocalFirstCreateDocumentInput,
  CreateDocumentSharedState[]
>();
const saveContentSharedMap = new WeakMap<
  LocalFirstSaveDocumentContentInput,
  SaveContentSharedState[]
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
    visibility: "user",
    trustTier: "owner_authored",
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
    lastEditedByType: "human",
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
      const { id: explicitId, referencedAttachmentIds: _ignoredRefs, ...docInput } = vars;
      const docId = explicitId ?? createClientDeterministicId(ID_PREFIXES.document);
      const nowIso = new Date().toISOString();
      const workspaceId = resolveWorkspaceIdSync(queryClient);
      const optimisticDoc = buildOptimisticDocumentRecord({
        docId,
        workspaceId,
        nowIso,
        docInput,
      });
      const shared: CreateDocumentSharedState = { docId, nowIso, workspaceId, optimisticDoc };
      pushQueuedState(createDocumentSharedMap, vars, shared);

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
      const shared = shiftQueuedState(createDocumentSharedMap, vars);
      const { id: explicitId, referencedAttachmentIds: explicitRefs, ...docInput } = vars;

      if (!syncCtx?.engine) {
        const created = await requireInkadeClient(sdkCtx?.client ?? null).documents.create(docInput);
        queryClient.setQueryData(inkadeQueryKeys.document(created.id), created);
        await Promise.all(
          inkadeInvalidations.documentChanged(queryClient, {
            documentId: created.id,
            kind: created.kind,
          }),
        );
        return { document: created, mutationId: null };
      }

      const replicaStore = syncCtx.replicaStore;
      const docId = shared?.docId ?? explicitId ?? createClientDeterministicId(ID_PREFIXES.document);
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
        ...(replicaStore
          ? {
              projection: {
                puts: [
                  buildReplicaEntityRecord("document", docId, optimisticDoc, {
                    spaceId: optimisticDoc.spaceId,
                    scopeRootType: "document",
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
      return { document: optimisticDoc, mutationId: record.mutationId };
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
      const shared: SaveContentSharedState = { nowIso, preMutateDetail: existingDetail };
      pushQueuedState(saveContentSharedMap, vars, shared);
      const userCtx = options?.onMutate?.(vars, mutCtx);
      return { snapshots, shared, userCtx };
    },
    mutationFn: async (vars): Promise<LocalFirstSaveDocumentContentResult> => {
      const shared = shiftQueuedState(saveContentSharedMap, vars);
      const contentSha256 = sha256Hex(vars.contentMarkdown);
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
        return { document: updated, contentSha256, referencedAttachmentIds, mutationId: null };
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
                scopeRootType: "document",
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

      return { document: resultDoc, contentSha256, referencedAttachmentIds, mutationId };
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
      options?.onSettled?.(data, error, vars, ctx?.userCtx ?? context, mutCtx);
    },
  });
}
