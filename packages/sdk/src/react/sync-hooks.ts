import {
  useMutation,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import {
  asOutlineNodeId,
  asWorkspaceId,
  createClientDeterministicId,
  createOrderKeyBetween,
  deduplicateTags,
  extractExcerpt,
  ID_PREFIXES,
  isPlainRecord,
  markdownToPlainText,
  normalizeTagKey,
  sha256Hex,
  slugifyTitle,
  updateMarkdownTaskLine,
  type AttachmentId,
  type CreateDocumentHighlightInput,
  type CreateDocumentInput,
  type CreateSpaceInput,
  type DocumentHighlight,
  type DocumentId,
  type DocumentRecord,
  type DocumentTriagePatch,
  type DocumentTriageState,
  type HighlightComment,
  type HighlightCommentId,
  type HighlightId,
  type MarkdownTaskPatch,
  type OutlineNode,
  type OutlineNodeId,
  type Space,
  type SpaceId,
  type SyncDailyAppendInput,
  type SyncOutlineBatchOperation,
  type SyncUpsertSpaceInput,
  type TaskTargetId,
  type UpdateDocumentHighlightInput,
  type UpdateDocumentInput,
  type UpdateTaskInput,
  type WorkspaceId,
} from "@inkade/core";
import {
  extractReferencedAttachmentIds,
  type EntityDeleteRef,
  type LocalReplicaStore,
  type StoredSyncEntity,
} from "@inkade/sync-engine";
import type { DailyOutlineResponse, HighlightCommentsResponse } from "../client.ts";
import { inkadeInvalidations, inkadeQueryKeys } from "../query-keys.ts";
import type { InkadeMutationOptions } from "./mutations/mutation-helpers.ts";
import { useOptionalInkadeSdkContext } from "./provider.tsx";
import { useOptionalSyncEngine } from "./sync-provider.tsx";
import {
  buildReplicaEntityRecord,
  hydrateDocumentListsFromReplica,
  readReplicaDocument,
  readReplicaHighlights,
  readReplicaOutlineNodes,
  readReplicaSpaces,
  requireInkadeClient,
} from "./sync-query-bridge.ts";

const DEFAULT_WORKSPACE_ID = asWorkspaceId("ws_default");

async function resolveWorkspaceId(
  replicaStore: LocalReplicaStore | null,
  queryClient: QueryClient,
): Promise<WorkspaceId> {
  const whoami = queryClient.getQueryData<{ readonly workspaceId?: WorkspaceId }>(
    inkadeQueryKeys.whoami(),
  );
  if (whoami?.workspaceId) {
    return whoami.workspaceId;
  }
  if (replicaStore) {
    const workspaces = await replicaStore.listEntities<{ readonly id: WorkspaceId }>("workspace");
    const firstWs = workspaces[0];
    if (firstWs && isPlainRecord(firstWs.data) && typeof firstWs.data.id === "string") {
      return asWorkspaceId(firstWs.data.id);
    }
    const spaces = await readReplicaSpaces(replicaStore, { includeArchived: true });
    if (spaces[0]?.workspaceId) {
      return spaces[0].workspaceId;
    }
  }
  const cachedSpaces = queryClient.getQueryData<readonly Space[]>(inkadeQueryKeys.spaces(false));
  if (cachedSpaces?.[0]?.workspaceId) {
    return cachedSpaces[0].workspaceId;
  }
  return DEFAULT_WORKSPACE_ID;
}

function compareOrderKeyAndId(a: OutlineNode, b: OutlineNode): number {
  if (a.orderKey < b.orderKey) return -1;
  if (a.orderKey > b.orderKey) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function computeSiblingOrderKey(
  allNodes: ReadonlyMap<OutlineNodeId, OutlineNode>,
  parentNodeId: OutlineNodeId | null,
  afterNodeId: OutlineNodeId | null | undefined,
  beforeNodeId: OutlineNodeId | null | undefined,
  explicitKey: string | undefined,
  excludeId?: OutlineNodeId,
): string {
  if (explicitKey !== undefined) {
    return explicitKey;
  }

  const siblings = [...allNodes.values()]
    .filter(
      (n) =>
        n.deletedAt === null &&
        n.parentNodeId === parentNodeId &&
        (excludeId === undefined || n.id !== excludeId),
    )
    .sort(compareOrderKeyAndId);

  const afterIdx =
    afterNodeId !== undefined && afterNodeId !== null
      ? siblings.findIndex((s) => s.id === afterNodeId)
      : -1;
  const beforeIdx =
    beforeNodeId !== undefined && beforeNodeId !== null
      ? siblings.findIndex((s) => s.id === beforeNodeId)
      : -1;

  if (afterIdx >= 0 && beforeIdx >= 0 && afterIdx < beforeIdx) {
    return createOrderKeyBetween(
      siblings[afterIdx]?.orderKey ?? null,
      siblings[beforeIdx]?.orderKey ?? null,
    );
  }
  if (afterIdx >= 0) {
    return createOrderKeyBetween(
      siblings[afterIdx]?.orderKey ?? null,
      siblings[afterIdx + 1]?.orderKey ?? null,
    );
  }
  if (beforeIdx >= 0) {
    return createOrderKeyBetween(
      beforeIdx > 0 ? (siblings[beforeIdx - 1]?.orderKey ?? null) : null,
      siblings[beforeIdx]?.orderKey ?? null,
    );
  }
  const lastSibling = siblings[siblings.length - 1];
  return createOrderKeyBetween(lastSibling?.orderKey ?? null, null);
}

function resolveMappedNodeId(
  rawId: string | null | undefined,
  tempIdMap: Readonly<Record<string, OutlineNodeId>>,
): OutlineNodeId | null {
  if (rawId === undefined || rawId === null) {
    return null;
  }
  return tempIdMap[rawId] ?? asOutlineNodeId(rawId);
}

function collectSubtreeNodeIds(
  rootId: OutlineNodeId,
  nodesById: ReadonlyMap<OutlineNodeId, OutlineNode>,
): OutlineNodeId[] {
  const collected: OutlineNodeId[] = [];
  const queue: OutlineNodeId[] = [rootId];
  const seen = new Set<OutlineNodeId>();

  while (queue.length > 0) {
    const currentId = queue.shift();
    if (!currentId || seen.has(currentId)) continue;
    seen.add(currentId);
    collected.push(currentId);
    for (const candidate of nodesById.values()) {
      if (candidate.parentNodeId === currentId && !seen.has(candidate.id)) {
        queue.push(candidate.id);
      }
    }
  }
  return collected;
}

function applyOptimisticDocToCaches(
  queryClient: QueryClient,
  doc: DocumentRecord,
  replicaStore: LocalReplicaStore | null,
): Promise<void> {
  queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);
  if (replicaStore) {
    return hydrateDocumentListsFromReplica(queryClient, replicaStore);
  }
  return Promise.resolve();
}

function mapUpdateTaskInputToMarkdownPatch(patch: UpdateTaskInput): MarkdownTaskPatch {
  const completed = patch.completed ?? patch.checked;
  return {
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.contentMarkdown !== undefined ? { contentMarkdown: patch.contentMarkdown } : {}),
    ...(completed !== undefined ? { completed } : {}),
    ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
    ...(patch.scheduledDate !== undefined ? { scheduledDate: patch.scheduledDate } : {}),
    ...(patch.scheduledStartMin !== undefined ? { scheduledStartMin: patch.scheduledStartMin } : {}),
    ...(patch.durationMin !== undefined ? { durationMin: patch.durationMin } : {}),
    ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
    ...(patch.recurrenceRule !== undefined ? { recurrenceRule: patch.recurrenceRule } : {}),
  };
}

function mergeDocumentTags(
  existingTags: readonly string[],
  addTags: readonly string[] | undefined,
  removeTags: readonly string[] | undefined,
): string[] {
  const removeSet = new Set((removeTags ?? []).map(normalizeTagKey));
  const kept = existingTags.filter((tag) => !removeSet.has(normalizeTagKey(tag)));
  return deduplicateTags([...kept, ...(addTags ?? [])]);
}

function mergeDocumentProperties(
  existing: Record<string, unknown> | null | undefined,
  patch: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(existing ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined) {
      delete next[key];
    } else {
      next[key] = value;
    }
  }
  return next;
}

function mergeDocumentTriage(
  existing: DocumentTriageState | undefined,
  patch: DocumentTriagePatch,
): DocumentTriageState {
  return {
    archived: patch.archived ?? existing?.archived ?? false,
    snoozedUntil:
      patch.snoozedUntil !== undefined ? patch.snoozedUntil : (existing?.snoozedUntil ?? null),
    markedUnread: patch.markedUnread ?? existing?.markedUnread ?? false,
    noteMarkdown:
      patch.noteMarkdown !== undefined ? patch.noteMarkdown : (existing?.noteMarkdown ?? null),
  };
}

export interface LocalFirstCreateDocumentInput extends CreateDocumentInput {
  readonly id?: DocumentId | undefined;
  readonly singletonKind?: "tasks_inbox" | undefined;
  readonly referencedAttachmentIds?: readonly AttachmentId[] | undefined;
}

export interface LocalFirstCreateDocumentResult {
  readonly document: DocumentRecord;
  readonly mutationId: string | null;
}

/**
 * Local-first document creation hook: generates deterministic `doc_<ulid>`, updates
 * `LocalReplicaStore` and `QueryClient` in 0ms (including offline), and enqueues `document.create`.
 */
export function useLocalFirstCreateDocument(
  options?: InkadeMutationOptions<LocalFirstCreateDocumentResult, LocalFirstCreateDocumentInput>,
): UseMutationResult<LocalFirstCreateDocumentResult, Error, LocalFirstCreateDocumentInput> {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: "always",
    ...options,
    mutationFn: async (vars): Promise<LocalFirstCreateDocumentResult> => {
      const { id: explicitId, singletonKind, referencedAttachmentIds: explicitRefs, ...docInput } =
        vars;

      if (!syncCtx?.engine) {
        const client = requireInkadeClient(sdkCtx?.client ?? null);
        const created = await client.documents.create(docInput);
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
      const docId = explicitId ?? createClientDeterministicId(ID_PREFIXES.document);
      const workspaceId = await resolveWorkspaceId(replicaStore, queryClient);
      const nowIso = new Date().toISOString();
      const contentMarkdown = docInput.contentMarkdown ?? "";
      const contentText = markdownToPlainText(contentMarkdown);
      const excerpt = extractExcerpt(contentMarkdown);
      const tags = deduplicateTags(docInput.tags ?? []);
      const dailyDate = docInput.dailyDate ?? null;
      const title = docInput.title ?? "";
      const slug = docInput.slug ?? slugifyTitle(title || "untitled");
      const mergedRefs = [
        ...new Set([
          ...(explicitRefs ?? []),
          ...extractReferencedAttachmentIds(contentMarkdown),
        ]),
      ];

      const optimisticDoc: DocumentRecord = {
        id: docId,
        workspaceId,
        spaceId: docInput.spaceId,
        kind: docInput.kind,
        visibility: singletonKind === "tasks_inbox" ? "tasks_inbox" : "user",
        title,
        slug,
        dailyDate,
        excerpt,
        tags,
        ...(docInput.sourceUrl !== undefined ? { sourceUrl: docInput.sourceUrl } : {}),
        ...(docInput.sourceMeta !== undefined ? { sourceMeta: docInput.sourceMeta } : {}),
        ...(docInput.properties !== undefined ? { properties: docInput.properties } : {}),
        version: 1,
        pinned: docInput.pinned ?? false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        contentMarkdown,
        contentText,
      };

      if (replicaStore) {
        await replicaStore.applyEntriesMonotonic([
          buildReplicaEntityRecord("document", docId, optimisticDoc, {
            spaceId: optimisticDoc.spaceId,
            documentId: docId,
            version: optimisticDoc.version,
            updatedAt: nowIso,
          }),
        ]);
      }

      await applyOptimisticDocToCaches(queryClient, optimisticDoc, replicaStore);
      if (dailyDate && optimisticDoc.kind === "outline") {
        queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(dailyDate), {
          document: optimisticDoc,
          nodes: [],
          created: true,
        });
      }

      const record = await syncCtx.engine.enqueueMutation({
        kind: "document.create",
        entityId: docId,
        ...(dailyDate ? { dailyDate } : {}),
        ...(singletonKind ? { singletonKind } : {}),
        ...(mergedRefs.length > 0 ? { referencedAttachmentIds: mergedRefs } : {}),
        input: docInput,
      });

      return { document: optimisticDoc, mutationId: record.mutationId };
    },
  });
}

export interface LocalFirstSaveDocumentContentInput {
  readonly documentId: DocumentId;
  readonly contentMarkdown: string;
  readonly baseVersion?: number | undefined;
  readonly immediate?: boolean | undefined;
  readonly referencedAttachmentIds?: readonly AttachmentId[] | undefined;
}

export interface LocalFirstSaveDocumentContentResult {
  readonly document: DocumentRecord | null;
  readonly contentSha256: string;
  readonly referencedAttachmentIds: readonly AttachmentId[];
  readonly mutationId: string | null;
}

/**
 * Local-first document content save hook: computes `sha256Hex` + attachment refs,
 * updates `LocalReplicaStore` + `QueryClient` optimistically, and routes through
 * `SyncEngine.enqueueDraftContent` (`<= 250ms` debounce) or immediate `enqueueMutation`.
 */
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
    mutationFn: async (vars): Promise<LocalFirstSaveDocumentContentResult> => {
      const contentSha256 = sha256Hex(vars.contentMarkdown);
      const referencedAttachmentIds = [
        ...new Set([
          ...(vars.referencedAttachmentIds ?? []),
          ...extractReferencedAttachmentIds(vars.contentMarkdown),
        ]),
      ];

      if (!syncCtx?.engine) {
        const client = requireInkadeClient(sdkCtx?.client ?? null);
        const updated = await client.documents.update(vars.documentId, {
          contentMarkdown: vars.contentMarkdown,
          ...(vars.baseVersion !== undefined ? { expectedVersion: vars.baseVersion } : {}),
        });
        queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
        await Promise.all(
          inkadeInvalidations.documentChanged(queryClient, {
            documentId: updated.id,
            kind: updated.kind,
          }),
        );
        return {
          document: updated,
          contentSha256,
          referencedAttachmentIds,
          mutationId: null,
        };
      }

      const replicaStore = syncCtx.replicaStore;
      const existingEntity = replicaStore
        ? await replicaStore.getEntity<DocumentRecord>("document", vars.documentId)
        : null;
      const existingDoc =
        (replicaStore ? await readReplicaDocument(replicaStore, vars.documentId) : null) ??
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(vars.documentId)) ??
        null;

      const baseVersion = vars.baseVersion ?? existingDoc?.version ?? 1;
      const nowIso = new Date().toISOString();
      const updatedDoc: DocumentRecord | null = existingDoc
        ? {
            ...existingDoc,
            contentMarkdown: vars.contentMarkdown,
            contentText: markdownToPlainText(vars.contentMarkdown),
            excerpt: extractExcerpt(vars.contentMarkdown),
            updatedAt: nowIso,
          }
        : null;

      if (updatedDoc) {
        if (replicaStore) {
          await replicaStore.applyEntriesMonotonic([
            buildReplicaEntityRecord("document", vars.documentId, updatedDoc, {
              existing: existingEntity,
              spaceId: updatedDoc.spaceId,
              documentId: updatedDoc.id,
              version: updatedDoc.version,
              updatedAt: nowIso,
            }),
          ]);
        }
        await applyOptimisticDocToCaches(queryClient, updatedDoc, replicaStore);
      }

      if (vars.immediate) {
        const record = await syncCtx.engine.enqueueMutation({
          kind: "document.update_content",
          entityId: vars.documentId,
          baseVersion,
          contentMarkdown: vars.contentMarkdown,
          contentSha256,
          ...(referencedAttachmentIds.length > 0 ? { referencedAttachmentIds } : {}),
        });
        return {
          document: updatedDoc,
          contentSha256,
          referencedAttachmentIds,
          mutationId: record.mutationId,
        };
      }

      syncCtx.engine.enqueueDraftContent({
        documentId: vars.documentId,
        baseVersion,
        contentMarkdown: vars.contentMarkdown,
        ...(referencedAttachmentIds.length > 0 ? { referencedAttachmentIds } : {}),
      });
      return {
        document: updatedDoc,
        contentSha256,
        referencedAttachmentIds,
        mutationId: null,
      };
    },
  });
}

export interface LocalFirstPatchDocumentMetaInput {
  readonly documentId: DocumentId;
  readonly title?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly pinned?: boolean | undefined;
  readonly addTags?: readonly string[] | undefined;
  readonly removeTags?: readonly string[] | undefined;
  readonly propertiesPatch?: Readonly<Record<string, unknown>> | undefined;
  readonly triagePatch?: DocumentTriagePatch | undefined;
  readonly syncBacklinks?: boolean | undefined;
}

export interface LocalFirstPatchDocumentMetaResult {
  readonly document: DocumentRecord | null;
  readonly mutationId: string | null;
}

/**
 * Local-first document metadata patch hook (`title`, `spaceId`, `pinned`, `tags`, `properties`, `triage`).
 */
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
    mutationFn: async (vars): Promise<LocalFirstPatchDocumentMetaResult> => {
      const replicaStore = syncCtx?.replicaStore ?? null;
      const existingEntity = replicaStore
        ? await replicaStore.getEntity<DocumentRecord>("document", vars.documentId)
        : null;
      const existingDoc =
        (replicaStore ? await readReplicaDocument(replicaStore, vars.documentId) : null) ??
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(vars.documentId)) ??
        null;

      if (!syncCtx?.engine) {
        const client = requireInkadeClient(sdkCtx?.client ?? null);
        const nextTags =
          vars.addTags !== undefined || vars.removeTags !== undefined
            ? mergeDocumentTags(existingDoc?.tags ?? [], vars.addTags, vars.removeTags)
            : undefined;
        const nextProperties =
          vars.propertiesPatch !== undefined
            ? mergeDocumentProperties(existingDoc?.properties, vars.propertiesPatch)
            : undefined;
        const updateInput: UpdateDocumentInput = {
          ...(vars.title !== undefined ? { title: vars.title } : {}),
          ...(vars.spaceId !== undefined ? { spaceId: vars.spaceId } : {}),
          ...(vars.pinned !== undefined ? { pinned: vars.pinned } : {}),
          ...(nextTags !== undefined ? { tags: nextTags } : {}),
          ...(nextProperties !== undefined ? { properties: nextProperties } : {}),
          ...(vars.triagePatch !== undefined ? { triage: vars.triagePatch } : {}),
          ...(vars.syncBacklinks !== undefined ? { syncBacklinks: vars.syncBacklinks } : {}),
        };
        const updated = await client.documents.update(vars.documentId, updateInput);
        queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
        await Promise.all(
          inkadeInvalidations.documentChanged(queryClient, {
            documentId: updated.id,
            kind: updated.kind,
          }),
        );
        return { document: updated, mutationId: null };
      }

      const nowIso = new Date().toISOString();
      const updatedDoc: DocumentRecord | null = existingDoc
        ? {
            ...existingDoc,
            ...(vars.title !== undefined ? { title: vars.title } : {}),
            ...(vars.spaceId !== undefined ? { spaceId: vars.spaceId } : {}),
            ...(vars.pinned !== undefined ? { pinned: vars.pinned } : {}),
            tags:
              vars.addTags !== undefined || vars.removeTags !== undefined
                ? mergeDocumentTags(existingDoc.tags, vars.addTags, vars.removeTags)
                : existingDoc.tags,
            ...(vars.propertiesPatch !== undefined
              ? {
                  properties: mergeDocumentProperties(
                    existingDoc.properties,
                    vars.propertiesPatch,
                  ),
                }
              : {}),
            ...(vars.triagePatch !== undefined
              ? {
                  triage: mergeDocumentTriage(existingDoc.triage, vars.triagePatch),
                  unreadAgentUpdate:
                    vars.triagePatch.markedUnread ?? existingDoc.unreadAgentUpdate,
                }
              : {}),
            updatedAt: nowIso,
          }
        : null;

      if (updatedDoc) {
        if (replicaStore) {
          await replicaStore.applyEntriesMonotonic([
            buildReplicaEntityRecord("document", vars.documentId, updatedDoc, {
              existing: existingEntity,
              spaceId: updatedDoc.spaceId,
              documentId: updatedDoc.id,
              version: updatedDoc.version,
              updatedAt: nowIso,
            }),
          ]);
        }
        await applyOptimisticDocToCaches(queryClient, updatedDoc, replicaStore);
      }

      const record = await syncCtx.engine.enqueueMutation({
        kind: "document.patch_meta",
        entityId: vars.documentId,
        patch: {
          ...(vars.title !== undefined ? { title: vars.title } : {}),
          ...(vars.spaceId !== undefined ? { spaceId: vars.spaceId } : {}),
          ...(vars.pinned !== undefined ? { pinned: vars.pinned } : {}),
          ...(vars.addTags !== undefined ? { addTags: vars.addTags } : {}),
          ...(vars.removeTags !== undefined ? { removeTags: vars.removeTags } : {}),
          ...(vars.propertiesPatch !== undefined
            ? { propertiesPatch: vars.propertiesPatch }
            : {}),
          ...(vars.triagePatch !== undefined ? { triagePatch: vars.triagePatch } : {}),
          ...(vars.syncBacklinks !== undefined ? { syncBacklinks: vars.syncBacklinks } : {}),
        },
      });

      return { document: updatedDoc, mutationId: record.mutationId };
    },
  });
}

export interface LocalFirstTrashRestoreDocumentInput {
  readonly documentId: DocumentId;
  readonly action: "trash" | "restore";
}

export interface LocalFirstTrashRestoreDocumentResult {
  readonly document: DocumentRecord | null;
  readonly mutationId: string | null;
}

/**
 * Local-first document trash / restore hook updating replica & query caches optimistically.
 */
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
    mutationFn: async (vars): Promise<LocalFirstTrashRestoreDocumentResult> => {
      if (!syncCtx?.engine) {
        const client = requireInkadeClient(sdkCtx?.client ?? null);
        const updated =
          vars.action === "trash"
            ? await client.documents.trash(vars.documentId)
            : await client.documents.restore(vars.documentId);
        queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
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
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(vars.documentId)) ??
        null;

      const nowIso = new Date().toISOString();
      const updatedDoc: DocumentRecord | null = existingDoc
        ? {
            ...existingDoc,
            trashedAt: vars.action === "trash" ? nowIso : null,
            updatedAt: nowIso,
          }
        : null;

      if (updatedDoc) {
        if (replicaStore) {
          await replicaStore.applyEntriesMonotonic([
            buildReplicaEntityRecord("document", vars.documentId, updatedDoc, {
              existing: existingEntity,
              spaceId: updatedDoc.spaceId,
              documentId: updatedDoc.id,
              version: updatedDoc.version,
              updatedAt: nowIso,
            }),
          ]);
        }
        await applyOptimisticDocToCaches(queryClient, updatedDoc, replicaStore);
      }

      const record = await syncCtx.engine.enqueueMutation({
        kind: vars.action === "trash" ? "document.trash" : "document.restore",
        entityId: vars.documentId,
      });

      return { document: updatedDoc, mutationId: record.mutationId };
    },
  });
}

export interface LocalFirstOutlineBatchInput {
  readonly documentId: DocumentId;
  readonly dailyDate?: string | undefined;
  readonly operations: readonly SyncOutlineBatchOperation[];
}

export interface LocalFirstOutlineBatchResult {
  readonly documentId: DocumentId;
  readonly nodes: readonly OutlineNode[];
  readonly tempIdMap: Readonly<Record<string, OutlineNodeId>>;
  readonly mutationId: string | null;
}

/**
 * Local-first outline batch mutation hook: assigns deterministic `nod_<ulid>` IDs to created
 * nodes, resolves `tempId` chains, updates `LocalReplicaStore` and `QueryClient`, and enqueues
 * `outline.batch`.
 */
export function useLocalFirstOutlineBatch(
  options?: InkadeMutationOptions<LocalFirstOutlineBatchResult, LocalFirstOutlineBatchInput>,
): UseMutationResult<LocalFirstOutlineBatchResult, Error, LocalFirstOutlineBatchInput> {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: "always",
    ...options,
    mutationFn: async (vars): Promise<LocalFirstOutlineBatchResult> => {
      if (!syncCtx?.engine) {
        const client = requireInkadeClient(sdkCtx?.client ?? null);
        const result = await client.outlineNodes.batch({
          documentId: vars.documentId,
          operations: [...vars.operations],
        });
        queryClient.setQueryData(inkadeQueryKeys.outlineNodes(vars.documentId), result.nodes);
        await Promise.all(inkadeInvalidations.outlineChanged(queryClient, vars.documentId));
        return {
          documentId: result.documentId,
          nodes: result.nodes,
          tempIdMap: result.tempIdMap,
          mutationId: null,
        };
      }

      const replicaStore = syncCtx.replicaStore;
      const nowIso = new Date().toISOString();
      const doc = replicaStore
        ? await readReplicaDocument(replicaStore, vars.documentId)
        : (queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(vars.documentId)) ??
          null);

      const existingNodes = replicaStore
        ? await readReplicaOutlineNodes(replicaStore, vars.documentId)
        : [...(queryClient.getQueryData<readonly OutlineNode[]>(inkadeQueryKeys.outlineNodes(vars.documentId)) ?? [])];

      const existingEntitiesById = new Map<OutlineNodeId, StoredSyncEntity>();
      if (replicaStore) {
        const rawEntities = await replicaStore.listEntities("outline_node", {
          documentId: vars.documentId,
        });
        for (const entity of rawEntities) {
          existingEntitiesById.set(asOutlineNodeId(entity.entityId), entity);
        }
      }

      const nodesById = new Map<OutlineNodeId, OutlineNode>(
        existingNodes.map((n) => [n.id, n]),
      );
      const dirtyPutIds = new Set<OutlineNodeId>();
      const deleteIds = new Set<OutlineNodeId>();
      const tempIdMap: Record<string, OutlineNodeId> = {};
      const normalizedOps: SyncOutlineBatchOperation[] = [];

      for (const rawOp of vars.operations) {
        switch (rawOp.op) {
          case "create": {
            const nodeId = rawOp.id ?? createClientDeterministicId(ID_PREFIXES.outlineNode);
            if (rawOp.tempId) {
              tempIdMap[rawOp.tempId] = nodeId;
            }
            const parentNodeId = resolveMappedNodeId(rawOp.parentNodeId, tempIdMap);
            const afterNodeId = resolveMappedNodeId(rawOp.afterNodeId, tempIdMap);
            const beforeNodeId = resolveMappedNodeId(rawOp.beforeNodeId, tempIdMap);
            const mirrorOfNodeId = resolveMappedNodeId(rawOp.mirrorOfNodeId, tempIdMap);
            const orderKey = computeSiblingOrderKey(
              nodesById,
              parentNodeId,
              afterNodeId,
              beforeNodeId,
              rawOp.explicitOrderKey ?? rawOp.orderKey,
            );
            const contentMarkdown = rawOp.contentMarkdown ?? "";
            const noteMarkdown = rawOp.noteMarkdown;
            const createdNode: OutlineNode = {
              id: nodeId,
              documentId: vars.documentId,
              parentNodeId,
              orderKey,
              contentMarkdown,
              contentText: markdownToPlainText(contentMarkdown),
              ...(noteMarkdown !== undefined
                ? {
                    noteMarkdown,
                    noteText: noteMarkdown ? markdownToPlainText(noteMarkdown) : "",
                  }
                : {}),
              checked: rawOp.checked ?? null,
              collapsed: rawOp.collapsed ?? false,
              authorType: rawOp.authorType ?? "human",
              authorId: null,
              sourceBindingId: rawOp.sourceBindingId ?? null,
              ...(mirrorOfNodeId !== null ? { mirrorOfNodeId } : {}),
              ...(rawOp.priority !== undefined ? { priority: rawOp.priority } : {}),
              ...(rawOp.scheduledDate !== undefined ? { scheduledDate: rawOp.scheduledDate } : {}),
              ...(rawOp.scheduledSlot !== undefined ? { scheduledSlot: rawOp.scheduledSlot } : {}),
              ...(rawOp.scheduledStartMin !== undefined
                ? { scheduledStartMin: rawOp.scheduledStartMin }
                : {}),
              ...(rawOp.dueDate !== undefined ? { dueDate: rawOp.dueDate } : {}),
              ...(rawOp.durationMin !== undefined ? { durationMin: rawOp.durationMin } : {}),
              ...(rawOp.recurrenceRule !== undefined
                ? { recurrenceRule: rawOp.recurrenceRule }
                : {}),
              createdAt: nowIso,
              updatedAt: nowIso,
              deletedAt: null,
            };

            nodesById.set(nodeId, createdNode);
            dirtyPutIds.add(nodeId);
            deleteIds.delete(nodeId);

            normalizedOps.push({
              ...rawOp,
              id: nodeId,
              parentNodeId,
              ...(afterNodeId !== null ? { afterNodeId } : {}),
              ...(beforeNodeId !== null ? { beforeNodeId } : {}),
              ...(mirrorOfNodeId !== null ? { mirrorOfNodeId } : {}),
              orderKey,
              explicitOrderKey: orderKey,
            });
            break;
          }

          case "update": {
            const nodeId = resolveMappedNodeId(rawOp.nodeId, tempIdMap) ?? rawOp.nodeId;
            const prev = nodesById.get(nodeId);
            const mirrorOfNodeId =
              rawOp.mirrorOfNodeId !== undefined
                ? resolveMappedNodeId(rawOp.mirrorOfNodeId, tempIdMap)
                : undefined;

            if (prev) {
              const nextContent = rawOp.contentMarkdown ?? prev.contentMarkdown;
              const nextNote =
                rawOp.noteMarkdown !== undefined ? rawOp.noteMarkdown : prev.noteMarkdown;
              const updatedNode: OutlineNode = {
                ...prev,
                contentMarkdown: nextContent,
                contentText:
                  rawOp.contentMarkdown !== undefined
                    ? markdownToPlainText(nextContent)
                    : prev.contentText,
                ...(nextNote !== undefined
                  ? {
                      noteMarkdown: nextNote,
                      noteText:
                        rawOp.noteMarkdown !== undefined
                          ? nextNote
                            ? markdownToPlainText(nextNote)
                            : ""
                          : prev.noteText,
                    }
                  : {}),
                ...(rawOp.checked !== undefined ? { checked: rawOp.checked } : {}),
                ...(rawOp.collapsed !== undefined ? { collapsed: rawOp.collapsed } : {}),
                ...(rawOp.sourceBindingId !== undefined
                  ? { sourceBindingId: rawOp.sourceBindingId }
                  : {}),
                ...(mirrorOfNodeId !== undefined ? { mirrorOfNodeId } : {}),
                ...(rawOp.rolledOverToDocId !== undefined
                  ? { rolledOverToDocId: rawOp.rolledOverToDocId }
                  : {}),
                ...(rawOp.priority !== undefined ? { priority: rawOp.priority } : {}),
                ...(rawOp.scheduledDate !== undefined
                  ? { scheduledDate: rawOp.scheduledDate }
                  : {}),
                ...(rawOp.scheduledSlot !== undefined
                  ? { scheduledSlot: rawOp.scheduledSlot }
                  : {}),
                ...(rawOp.scheduledStartMin !== undefined
                  ? { scheduledStartMin: rawOp.scheduledStartMin }
                  : {}),
                ...(rawOp.dueDate !== undefined ? { dueDate: rawOp.dueDate } : {}),
                ...(rawOp.durationMin !== undefined ? { durationMin: rawOp.durationMin } : {}),
                ...(rawOp.recurrenceRule !== undefined
                  ? { recurrenceRule: rawOp.recurrenceRule }
                  : {}),
                ...(rawOp.spawnedNextNodeId !== undefined
                  ? { spawnedNextNodeId: rawOp.spawnedNextNodeId }
                  : {}),
                updatedAt: nowIso,
                deletedAt: null,
              };
              nodesById.set(nodeId, updatedNode);
              dirtyPutIds.add(nodeId);
              deleteIds.delete(nodeId);
            }

            normalizedOps.push({
              ...rawOp,
              nodeId,
              ...(mirrorOfNodeId !== undefined ? { mirrorOfNodeId } : {}),
            });
            break;
          }

          case "move": {
            const nodeId = resolveMappedNodeId(rawOp.nodeId, tempIdMap) ?? rawOp.nodeId;
            const parentNodeId = resolveMappedNodeId(rawOp.parentNodeId, tempIdMap);
            const afterNodeId = resolveMappedNodeId(rawOp.afterNodeId, tempIdMap);
            const beforeNodeId = resolveMappedNodeId(rawOp.beforeNodeId, tempIdMap);
            const orderKey = computeSiblingOrderKey(
              nodesById,
              parentNodeId,
              afterNodeId,
              beforeNodeId,
              rawOp.explicitOrderKey ?? rawOp.orderKey,
              nodeId,
            );
            const prev = nodesById.get(nodeId);
            if (prev) {
              nodesById.set(nodeId, {
                ...prev,
                parentNodeId,
                orderKey,
                updatedAt: nowIso,
              });
              dirtyPutIds.add(nodeId);
            }
            normalizedOps.push({
              ...rawOp,
              nodeId,
              parentNodeId,
              ...(afterNodeId !== null ? { afterNodeId } : {}),
              ...(beforeNodeId !== null ? { beforeNodeId } : {}),
              orderKey,
              explicitOrderKey: orderKey,
            });
            break;
          }

          case "delete": {
            const nodeId = resolveMappedNodeId(rawOp.nodeId, tempIdMap) ?? rawOp.nodeId;
            const subtreeIds = collectSubtreeNodeIds(nodeId, nodesById);
            for (const targetId of subtreeIds) {
              nodesById.delete(targetId);
              dirtyPutIds.delete(targetId);
              deleteIds.add(targetId);
            }
            normalizedOps.push({
              ...rawOp,
              nodeId,
            });
            break;
          }
        }
      }

      const puts: StoredSyncEntity[] = [];
      for (const putId of dirtyPutIds) {
        const node = nodesById.get(putId);
        if (!node) continue;
        puts.push(
          buildReplicaEntityRecord("outline_node", putId, node, {
            existing: existingEntitiesById.get(putId),
            spaceId: doc?.spaceId ?? null,
            documentId: vars.documentId,
            version: null,
            updatedAt: nowIso,
          }),
        );
      }
      const deletes: EntityDeleteRef[] = [...deleteIds].map((id) => ({
        entityType: "outline_node",
        entityId: id,
      }));

      if (replicaStore && (puts.length > 0 || deletes.length > 0)) {
        await replicaStore.applyEntriesMonotonic(puts, deletes);
      }

      const sortedNodes = [...nodesById.values()]
        .filter((n) => n.deletedAt === null)
        .sort(compareOrderKeyAndId);

      queryClient.setQueryData(inkadeQueryKeys.outlineNodes(vars.documentId), sortedNodes);
      const effectiveDailyDate = vars.dailyDate ?? doc?.dailyDate ?? undefined;
      if (effectiveDailyDate && doc) {
        queryClient.setQueryData<DailyOutlineResponse>(
          inkadeQueryKeys.dailyOutline(effectiveDailyDate),
          {
            document: doc,
            nodes: sortedNodes,
            created: false,
          },
        );
      }

      const record = await syncCtx.engine.enqueueMutation({
        kind: "outline.batch",
        entityId: vars.documentId,
        ...(vars.dailyDate !== undefined ? { dailyDate: vars.dailyDate } : {}),
        operations: normalizedOps,
      });

      return {
        documentId: vars.documentId,
        nodes: sortedNodes,
        tempIdMap,
        mutationId: record.mutationId,
      };
    },
  });
}

export interface LocalFirstDailyAppendInput {
  readonly date: string;
  readonly input: SyncDailyAppendInput;
  readonly nodeId?: OutlineNodeId | undefined;
  readonly documentId?: DocumentId | undefined;
}

export interface LocalFirstDailyAppendResult {
  readonly node: OutlineNode;
  readonly documentId: DocumentId | null;
  readonly mutationId: string | null;
}

/**
 * Local-first daily outline append hook: creates a deterministic `nod_<ulid>`, updates
 * `LocalReplicaStore` and the daily/outline query caches optimistically, and enqueues `daily.append`.
 */
export function useLocalFirstDailyAppend(
  options?: InkadeMutationOptions<LocalFirstDailyAppendResult, LocalFirstDailyAppendInput>,
): UseMutationResult<LocalFirstDailyAppendResult, Error, LocalFirstDailyAppendInput> {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: "always",
    ...options,
    mutationFn: async (vars): Promise<LocalFirstDailyAppendResult> => {
      if (!syncCtx?.engine) {
        const client = requireInkadeClient(sdkCtx?.client ?? null);
        const daily = await client.documents.getDaily(vars.date);
        const created = await client.outlineNodes.create({
          documentId: daily.document.id,
          parentNodeId: vars.input.parentNodeId ?? null,
          contentMarkdown: vars.input.contentMarkdown,
          ...(vars.input.noteMarkdown !== undefined
            ? { noteMarkdown: vars.input.noteMarkdown }
            : {}),
          ...(vars.input.checked !== undefined ? { checked: vars.input.checked } : {}),
          ...(vars.input.collapsed !== undefined ? { collapsed: vars.input.collapsed } : {}),
          ...(vars.input.orderKey !== undefined ? { orderKey: vars.input.orderKey } : {}),
          ...(vars.input.priority !== undefined ? { priority: vars.input.priority } : {}),
          ...(vars.input.scheduledDate !== undefined
            ? { scheduledDate: vars.input.scheduledDate }
            : {}),
          ...(vars.input.scheduledSlot !== undefined
            ? { scheduledSlot: vars.input.scheduledSlot }
            : {}),
          ...(vars.input.scheduledStartMin !== undefined
            ? { scheduledStartMin: vars.input.scheduledStartMin }
            : {}),
          ...(vars.input.dueDate !== undefined ? { dueDate: vars.input.dueDate } : {}),
          ...(vars.input.durationMin !== undefined
            ? { durationMin: vars.input.durationMin }
            : {}),
          ...(vars.input.recurrenceRule !== undefined
            ? { recurrenceRule: vars.input.recurrenceRule }
            : {}),
        });
        await Promise.all(inkadeInvalidations.outlineChanged(queryClient, daily.document.id));
        return { node: created, documentId: daily.document.id, mutationId: null };
      }

      const replicaStore = syncCtx.replicaStore;
      const nodeId = vars.nodeId ?? createClientDeterministicId(ID_PREFIXES.outlineNode);
      const nowIso = new Date().toISOString();

      let targetDoc: DocumentRecord | null = null;
      if (replicaStore) {
        if (vars.documentId) {
          targetDoc = await readReplicaDocument(replicaStore, vars.documentId);
        } else {
          const allDocs = await replicaStore.listEntities<DocumentRecord>("document");
          for (const entity of allDocs) {
            if (
              isPlainRecord(entity.data) &&
              entity.data.dailyDate === vars.date &&
              entity.data.trashedAt === null &&
              entity.data.kind === "outline"
            ) {
              targetDoc = await readReplicaDocument(replicaStore, entity.data.id);
              break;
            }
          }
        }
      }
      if (!targetDoc) {
        const cachedDaily = queryClient.getQueryData<DailyOutlineResponse>(
          inkadeQueryKeys.dailyOutline(vars.date),
        );
        targetDoc = cachedDaily?.document ?? null;
      }

      const resolvedDocId = targetDoc?.id ?? vars.documentId ?? null;
      const existingNodes =
        resolvedDocId && replicaStore
          ? await readReplicaOutlineNodes(replicaStore, resolvedDocId)
          : (queryClient.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(vars.date))
              ?.nodes ?? []);

      const nodesById = new Map<OutlineNodeId, OutlineNode>(
        existingNodes.map((n) => [n.id, n]),
      );
      const parentNodeId = vars.input.parentNodeId ?? null;
      const orderKey = computeSiblingOrderKey(
        nodesById,
        parentNodeId,
        null,
        null,
        vars.input.orderKey,
      );

      const placeholderDocId = resolvedDocId ?? createClientDeterministicId(ID_PREFIXES.document);
      const optimisticNode: OutlineNode = {
        id: nodeId,
        documentId: placeholderDocId,
        parentNodeId,
        orderKey,
        contentMarkdown: vars.input.contentMarkdown,
        contentText: markdownToPlainText(vars.input.contentMarkdown),
        ...(vars.input.noteMarkdown !== undefined
          ? {
              noteMarkdown: vars.input.noteMarkdown,
              noteText: vars.input.noteMarkdown
                ? markdownToPlainText(vars.input.noteMarkdown)
                : "",
            }
          : {}),
        checked: vars.input.checked ?? null,
        collapsed: vars.input.collapsed ?? false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        ...(vars.input.priority !== undefined ? { priority: vars.input.priority } : {}),
        ...(vars.input.scheduledDate !== undefined
          ? { scheduledDate: vars.input.scheduledDate }
          : {}),
        ...(vars.input.scheduledSlot !== undefined
          ? { scheduledSlot: vars.input.scheduledSlot }
          : {}),
        ...(vars.input.scheduledStartMin !== undefined
          ? { scheduledStartMin: vars.input.scheduledStartMin }
          : {}),
        ...(vars.input.dueDate !== undefined ? { dueDate: vars.input.dueDate } : {}),
        ...(vars.input.durationMin !== undefined
          ? { durationMin: vars.input.durationMin }
          : {}),
        ...(vars.input.recurrenceRule !== undefined
          ? { recurrenceRule: vars.input.recurrenceRule }
          : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
      };

      const nextNodes = [...existingNodes, optimisticNode].sort(compareOrderKeyAndId);
      if (replicaStore && resolvedDocId) {
        await replicaStore.applyEntriesMonotonic([
          buildReplicaEntityRecord("outline_node", nodeId, optimisticNode, {
            spaceId: targetDoc?.spaceId ?? null,
            documentId: resolvedDocId,
            version: null,
            updatedAt: nowIso,
          }),
        ]);
      }

      if (resolvedDocId) {
        queryClient.setQueryData(inkadeQueryKeys.outlineNodes(resolvedDocId), nextNodes);
      }
      queryClient.setQueryData<DailyOutlineResponse | undefined>(
        inkadeQueryKeys.dailyOutline(vars.date),
        (prev) => {
          const doc = targetDoc ?? prev?.document;
          if (!doc) return prev;
          return {
            document: doc,
            nodes: nextNodes,
            created: prev?.created ?? false,
          };
        },
      );

      const record = await syncCtx.engine.enqueueMutation({
        kind: "daily.append",
        entityId: resolvedDocId ?? `daily:${vars.date}`,
        date: vars.date,
        nodeId,
        input: vars.input,
      });

      return { node: optimisticNode, documentId: resolvedDocId, mutationId: record.mutationId };
    },
  });
}

export interface LocalFirstMarkdownTaskPatchInput {
  readonly documentId: DocumentId;
  readonly selector: {
    readonly blockKey: string;
    readonly title: string;
    readonly lineIndex?: number | undefined;
  };
  readonly patch: UpdateTaskInput;
  readonly taskId?: TaskTargetId | undefined;
}

export interface LocalFirstMarkdownTaskPatchResult {
  readonly document: DocumentRecord | null;
  readonly mutationId: string | null;
}

/**
 * Local-first Markdown task patch hook: updates the target `- [ ]` task line optimistically in
 * `LocalReplicaStore` + `QueryClient` and enqueues `markdown_task.patch`.
 */
export function useLocalFirstMarkdownTaskPatch(
  options?: InkadeMutationOptions<
    LocalFirstMarkdownTaskPatchResult,
    LocalFirstMarkdownTaskPatchInput
  >,
): UseMutationResult<
  LocalFirstMarkdownTaskPatchResult,
  Error,
  LocalFirstMarkdownTaskPatchInput
> {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: "always",
    ...options,
    mutationFn: async (vars): Promise<LocalFirstMarkdownTaskPatchResult> => {
      const mdPatch = mapUpdateTaskInputToMarkdownPatch(vars.patch);

      if (!syncCtx?.engine) {
        const client = requireInkadeClient(sdkCtx?.client ?? null);
        if (vars.taskId) {
          const res = await client.tasks.update(vars.taskId, vars.patch);
          await Promise.all([
            ...inkadeInvalidations.taskChanged(queryClient),
            ...inkadeInvalidations.documentChanged(queryClient, { documentId: vars.documentId }),
          ]);
          return { document: res.document ?? null, mutationId: null };
        }
        const doc = await client.documents.get(vars.documentId);
        const patched = updateMarkdownTaskLine(doc.contentMarkdown, vars.selector, mdPatch);
        const updated = patched
          ? await client.documents.update(vars.documentId, {
              contentMarkdown: patched.markdown,
              expectedVersion: doc.version,
            })
          : doc;
        queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
        await Promise.all([
          ...inkadeInvalidations.taskChanged(queryClient),
          ...inkadeInvalidations.documentChanged(queryClient, { documentId: vars.documentId }),
        ]);
        return { document: updated, mutationId: null };
      }

      const replicaStore = syncCtx.replicaStore;
      const existingEntity = replicaStore
        ? await replicaStore.getEntity<DocumentRecord>("document", vars.documentId)
        : null;
      const existingDoc =
        (replicaStore ? await readReplicaDocument(replicaStore, vars.documentId) : null) ??
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(vars.documentId)) ??
        null;

      let updatedDoc: DocumentRecord | null = existingDoc;
      if (existingDoc) {
        const patched = updateMarkdownTaskLine(existingDoc.contentMarkdown, vars.selector, mdPatch);
        if (patched) {
          const nowIso = new Date().toISOString();
          updatedDoc = {
            ...existingDoc,
            contentMarkdown: patched.markdown,
            contentText: markdownToPlainText(patched.markdown),
            excerpt: extractExcerpt(patched.markdown),
            updatedAt: nowIso,
          };
          if (replicaStore) {
            await replicaStore.applyEntriesMonotonic([
              buildReplicaEntityRecord("document", vars.documentId, updatedDoc, {
                existing: existingEntity,
                spaceId: updatedDoc.spaceId,
                documentId: updatedDoc.id,
                version: updatedDoc.version,
                updatedAt: nowIso,
              }),
            ]);
          }
          await applyOptimisticDocToCaches(queryClient, updatedDoc, replicaStore);
        }
      }

      const record = await syncCtx.engine.enqueueMutation({
        kind: "markdown_task.patch",
        entityId: vars.documentId,
        selector: vars.selector,
        patch: vars.patch,
      });

      return { document: updatedDoc, mutationId: record.mutationId };
    },
  });
}

export interface LocalFirstCreateHighlightInput {
  readonly documentId: DocumentId;
  readonly input: CreateDocumentHighlightInput;
  readonly baseDocVersion?: number | undefined;
  readonly id?: HighlightId | undefined;
}

export interface LocalFirstHighlightResult {
  readonly highlight: DocumentHighlight;
  readonly mutationId: string | null;
}

export interface LocalFirstPatchHighlightInput {
  readonly highlightId: HighlightId;
  readonly documentId: DocumentId;
  readonly patch: UpdateDocumentHighlightInput;
}

export interface LocalFirstPatchHighlightResult {
  readonly highlight: DocumentHighlight | null;
  readonly mutationId: string | null;
}

export interface LocalFirstDeleteHighlightInput {
  readonly highlightId: HighlightId;
  readonly documentId: DocumentId;
}

export interface LocalFirstCreateHighlightCommentInput {
  readonly highlightId: HighlightId;
  readonly documentId: DocumentId;
  readonly bodyMarkdown: string;
  readonly id?: HighlightCommentId | undefined;
  readonly authorName?: string | undefined;
}

export interface LocalFirstHighlightCommentResult {
  readonly comment: HighlightComment;
  readonly mutationId: string | null;
}

export interface LocalFirstDeleteHighlightCommentInput {
  readonly commentId: HighlightCommentId;
  readonly highlightId: HighlightId;
  readonly documentId: DocumentId;
}

export interface UseLocalFirstHighlightMutationsResult {
  readonly create: UseMutationResult<
    LocalFirstHighlightResult,
    Error,
    LocalFirstCreateHighlightInput
  >;
  readonly patch: UseMutationResult<
    LocalFirstPatchHighlightResult,
    Error,
    LocalFirstPatchHighlightInput
  >;
  readonly remove: UseMutationResult<
    { readonly mutationId: string | null },
    Error,
    LocalFirstDeleteHighlightInput
  >;
  readonly createComment: UseMutationResult<
    LocalFirstHighlightCommentResult,
    Error,
    LocalFirstCreateHighlightCommentInput
  >;
  readonly deleteComment: UseMutationResult<
    { readonly mutationId: string | null },
    Error,
    LocalFirstDeleteHighlightCommentInput
  >;
}

/**
 * Local-first highlight & comment mutations updating `LocalReplicaStore`, `QueryClient`,
 * and `SyncEngine` outbox (with deterministic IDs and direct `InkadeClient` fallback).
 */
export function useLocalFirstHighlightMutations(): UseLocalFirstHighlightMutationsResult {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();

  const create = useMutation({
    networkMode: "always",
    mutationFn: async (
      vars: LocalFirstCreateHighlightInput,
    ): Promise<LocalFirstHighlightResult> => {
      if (!syncCtx?.engine) {
        const client = requireInkadeClient(sdkCtx?.client ?? null);
        const created = await client.highlights.create(vars.documentId, vars.input);
        await Promise.all(
          inkadeInvalidations.highlightChanged(queryClient, {
            documentId: vars.documentId,
            highlightId: created.id,
          }),
        );
        return { highlight: created, mutationId: null };
      }

      const replicaStore = syncCtx.replicaStore;
      const highlightId = vars.id ?? createClientDeterministicId(ID_PREFIXES.highlight);
      const workspaceId = await resolveWorkspaceId(replicaStore, queryClient);
      const doc = replicaStore
        ? await readReplicaDocument(replicaStore, vars.documentId)
        : (queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(vars.documentId)) ??
          null);
      const baseDocVersion = vars.baseDocVersion ?? doc?.version ?? 1;
      const nowIso = new Date().toISOString();

      const optimisticHighlight: DocumentHighlight = {
        id: highlightId,
        workspaceId,
        documentId: vars.documentId,
        quote: vars.input.quote,
        prefixContext: vars.input.prefixContext ?? "",
        suffixContext: vars.input.suffixContext ?? "",
        color: vars.input.color ?? "amber",
        noteMarkdown: vars.input.noteMarkdown ?? "",
        bindingId: vars.input.bindingId ?? null,
        status: "open",
        anchorStatus: "anchored",
        resolvedAt: null,
        resolvedByType: null,
        commentCount: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      if (replicaStore) {
        await replicaStore.applyEntriesMonotonic([
          buildReplicaEntityRecord("document_highlight", highlightId, optimisticHighlight, {
            spaceId: doc?.spaceId ?? null,
            documentId: vars.documentId,
            version: null,
            updatedAt: nowIso,
          }),
        ]);
        const nextList = await readReplicaHighlights(replicaStore, vars.documentId);
        queryClient.setQueryData(inkadeQueryKeys.highlights(vars.documentId), nextList);
      } else {
        queryClient.setQueryData<readonly DocumentHighlight[]>(
          inkadeQueryKeys.highlights(vars.documentId),
          (prev) => [optimisticHighlight, ...(prev ?? [])],
        );
      }

      const record = await syncCtx.engine.enqueueMutation({
        kind: "highlight.create",
        entityId: highlightId,
        documentId: vars.documentId,
        baseDocVersion,
        input: vars.input,
      });

      return { highlight: optimisticHighlight, mutationId: record.mutationId };
    },
  });

  const patch = useMutation({
    networkMode: "always",
    mutationFn: async (
      vars: LocalFirstPatchHighlightInput,
    ): Promise<LocalFirstPatchHighlightResult> => {
      if (!syncCtx?.engine) {
        const client = requireInkadeClient(sdkCtx?.client ?? null);
        const updated = await client.highlights.update(vars.highlightId, vars.patch);
        await Promise.all(
          inkadeInvalidations.highlightChanged(queryClient, {
            documentId: vars.documentId,
            highlightId: vars.highlightId,
          }),
        );
        return { highlight: updated, mutationId: null };
      }

      const replicaStore = syncCtx.replicaStore;
      const existingEntity = replicaStore
        ? await replicaStore.getEntity<DocumentHighlight>("document_highlight", vars.highlightId)
        : null;
      const cachedList =
        queryClient.getQueryData<readonly DocumentHighlight[]>(
          inkadeQueryKeys.highlights(vars.documentId),
        ) ?? [];
      const existingHighlight =
        (existingEntity && isPlainRecord(existingEntity.data)
          ? (existingEntity.data as DocumentHighlight)
          : undefined) ??
        cachedList.find((h) => h.id === vars.highlightId) ??
        null;

      const nowIso = new Date().toISOString();
      let updatedHighlight: DocumentHighlight | null = existingHighlight;
      if (existingHighlight) {
        const nextStatus = vars.patch.status ?? existingHighlight.status;
        let resolvedAt: string | null = existingHighlight.resolvedAt;
        if (vars.patch.resolvedAt !== undefined) {
          resolvedAt = vars.patch.resolvedAt;
        } else if (vars.patch.status === "resolved") {
          resolvedAt = nowIso;
        } else if (vars.patch.status === "open") {
          resolvedAt = null;
        }

        let resolvedByType: DocumentHighlight["resolvedByType"] = existingHighlight.resolvedByType;
        if (vars.patch.resolvedByType !== undefined) {
          resolvedByType = vars.patch.resolvedByType;
        } else if (vars.patch.status === "resolved") {
          resolvedByType = "human";
        } else if (vars.patch.status === "open") {
          resolvedByType = null;
        }
        updatedHighlight = {
          ...existingHighlight,
          ...(vars.patch.color !== undefined ? { color: vars.patch.color } : {}),
          ...(vars.patch.noteMarkdown !== undefined
            ? { noteMarkdown: vars.patch.noteMarkdown }
            : {}),
          ...(vars.patch.bindingId !== undefined ? { bindingId: vars.patch.bindingId } : {}),
          ...(vars.patch.anchorStatus !== undefined
            ? { anchorStatus: vars.patch.anchorStatus }
            : {}),
          status: nextStatus,
          resolvedAt,
          resolvedByType,
          updatedAt: nowIso,
        };
        if (replicaStore) {
          await replicaStore.applyEntriesMonotonic([
            buildReplicaEntityRecord("document_highlight", vars.highlightId, updatedHighlight, {
              existing: existingEntity,
              documentId: vars.documentId,
              version: null,
              updatedAt: nowIso,
            }),
          ]);
          const nextList = await readReplicaHighlights(replicaStore, vars.documentId);
          queryClient.setQueryData(inkadeQueryKeys.highlights(vars.documentId), nextList);
        } else {
          queryClient.setQueryData<readonly DocumentHighlight[]>(
            inkadeQueryKeys.highlights(vars.documentId),
            cachedList.map((item) =>
              item.id === vars.highlightId && updatedHighlight ? updatedHighlight : item,
            ),
          );
        }
      }

      const record = await syncCtx.engine.enqueueMutation({
        kind: "highlight.patch",
        entityId: vars.highlightId,
        documentId: vars.documentId,
        patch: vars.patch,
      });

      return { highlight: updatedHighlight, mutationId: record.mutationId };
    },
  });

  const remove = useMutation({
    networkMode: "always",
    mutationFn: async (
      vars: LocalFirstDeleteHighlightInput,
    ): Promise<{ readonly mutationId: string | null }> => {
      if (!syncCtx?.engine) {
        const client = requireInkadeClient(sdkCtx?.client ?? null);
        await client.highlights.delete(vars.highlightId);
        await Promise.all(
          inkadeInvalidations.highlightChanged(queryClient, {
            documentId: vars.documentId,
            highlightId: vars.highlightId,
          }),
        );
        return { mutationId: null };
      }

      const replicaStore = syncCtx.replicaStore;
      if (replicaStore) {
        await replicaStore.deleteEntity("document_highlight", vars.highlightId);
        const nextList = await readReplicaHighlights(replicaStore, vars.documentId);
        queryClient.setQueryData(inkadeQueryKeys.highlights(vars.documentId), nextList);
      } else {
        queryClient.setQueryData<readonly DocumentHighlight[]>(
          inkadeQueryKeys.highlights(vars.documentId),
          (prev) => (prev ?? []).filter((h) => h.id !== vars.highlightId),
        );
      }
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.highlightComments(vars.highlightId) });

      const record = await syncCtx.engine.enqueueMutation({
        kind: "highlight.delete",
        entityId: vars.highlightId,
        documentId: vars.documentId,
      });

      return { mutationId: record.mutationId };
    },
  });

  const createComment = useMutation({
    networkMode: "always",
    mutationFn: async (
      vars: LocalFirstCreateHighlightCommentInput,
    ): Promise<LocalFirstHighlightCommentResult> => {
      if (!syncCtx?.engine) {
        const client = requireInkadeClient(sdkCtx?.client ?? null);
        const res = await client.highlights.addComment(vars.highlightId, {
          bodyMarkdown: vars.bodyMarkdown,
          ...(vars.authorName !== undefined ? { authorName: vars.authorName } : {}),
        });
        await Promise.all(
          inkadeInvalidations.highlightChanged(queryClient, {
            documentId: vars.documentId,
            highlightId: vars.highlightId,
          }),
        );
        return { comment: res.comment, mutationId: null };
      }

      const replicaStore = syncCtx.replicaStore;
      const commentId = vars.id ?? createClientDeterministicId(ID_PREFIXES.highlightComment);
      const workspaceId = await resolveWorkspaceId(replicaStore, queryClient);
      const nowIso = new Date().toISOString();

      const optimisticComment: HighlightComment = {
        id: commentId,
        workspaceId,
        highlightId: vars.highlightId,
        documentId: vars.documentId,
        authorType: "human",
        authorId: null,
        authorName: vars.authorName ?? "You",
        bodyMarkdown: vars.bodyMarkdown,
        sentToAgentAt: null,
        wakeEventId: null,
        createdAt: nowIso,
      };

      if (replicaStore) {
        const existingHighlightEntity = await replicaStore.getEntity<DocumentHighlight>(
          "document_highlight",
          vars.highlightId,
        );
        const entries: StoredSyncEntity[] = [
          buildReplicaEntityRecord("highlight_comment", commentId, optimisticComment, {
            spaceId: existingHighlightEntity?.spaceId ?? null,
            documentId: vars.documentId,
            version: null,
            updatedAt: nowIso,
          }),
        ];
        if (existingHighlightEntity && isPlainRecord(existingHighlightEntity.data)) {
          const prevHl = existingHighlightEntity.data;
          const nextHl: DocumentHighlight = {
            ...prevHl,
            commentCount: (prevHl.commentCount ?? 0) + 1,
            updatedAt: nowIso,
          };
          entries.push(
            buildReplicaEntityRecord("document_highlight", vars.highlightId, nextHl, {
              existing: existingHighlightEntity,
              documentId: vars.documentId,
              version: null,
              updatedAt: nowIso,
            }),
          );
        }
        await replicaStore.applyEntriesMonotonic(entries);
        const nextHighlights = await readReplicaHighlights(replicaStore, vars.documentId);
        queryClient.setQueryData(inkadeQueryKeys.highlights(vars.documentId), nextHighlights);
      }

      queryClient.setQueryData<HighlightCommentsResponse | undefined>(
        inkadeQueryKeys.highlightComments(vars.highlightId),
        (prev) =>
          prev
            ? {
                ...prev,
                comments: [...prev.comments, optimisticComment],
              }
            : prev,
      );

      const record = await syncCtx.engine.enqueueMutation({
        kind: "highlight_comment.create",
        entityId: commentId,
        highlightId: vars.highlightId,
        documentId: vars.documentId,
        bodyMarkdown: vars.bodyMarkdown,
      });

      return { comment: optimisticComment, mutationId: record.mutationId };
    },
  });

  const deleteComment = useMutation({
    networkMode: "always",
    mutationFn: async (
      vars: LocalFirstDeleteHighlightCommentInput,
    ): Promise<{ readonly mutationId: string | null }> => {
      if (!syncCtx?.engine) {
        throw new Error(
          "Direct highlight comment deletion requires an active SyncEngine instance",
        );
      }

      const replicaStore = syncCtx.replicaStore;
      if (replicaStore) {
        await replicaStore.deleteEntity("highlight_comment", vars.commentId);
        const existingHighlightEntity = await replicaStore.getEntity<DocumentHighlight>(
          "document_highlight",
          vars.highlightId,
        );
        if (existingHighlightEntity && isPlainRecord(existingHighlightEntity.data)) {
          const prevHl = existingHighlightEntity.data;
          const nextCount = Math.max(0, (prevHl.commentCount ?? 1) - 1);
          await replicaStore.applyEntriesMonotonic([
            buildReplicaEntityRecord(
              "document_highlight",
              vars.highlightId,
              {
                ...prevHl,
                commentCount: nextCount,
                updatedAt: new Date().toISOString(),
              },
              {
                existing: existingHighlightEntity,
                documentId: vars.documentId,
                version: null,
                updatedAt: new Date().toISOString(),
              },
            ),
          ]);
        }
        const nextHighlights = await readReplicaHighlights(replicaStore, vars.documentId);
        queryClient.setQueryData(inkadeQueryKeys.highlights(vars.documentId), nextHighlights);
      }

      queryClient.setQueryData<HighlightCommentsResponse | undefined>(
        inkadeQueryKeys.highlightComments(vars.highlightId),
        (prev) =>
          prev
            ? {
                ...prev,
                comments: prev.comments.filter((c) => c.id !== vars.commentId),
              }
            : prev,
      );

      const record = await syncCtx.engine.enqueueMutation({
        kind: "highlight_comment.delete",
        entityId: vars.commentId,
        highlightId: vars.highlightId,
        documentId: vars.documentId,
      });

      return { mutationId: record.mutationId };
    },
  });

  return { create, patch, remove, createComment, deleteComment };
}

export interface LocalFirstUpsertSpaceInput {
  readonly spaceId?: SpaceId | undefined;
  readonly input: SyncUpsertSpaceInput;
}

export interface LocalFirstSpaceResult {
  readonly space: Space;
  readonly mutationId: string | null;
}

export interface LocalFirstArchiveSpaceInput {
  readonly spaceId: SpaceId;
  readonly archived?: boolean | undefined;
}

export interface LocalFirstDeleteSpaceInput {
  readonly spaceId: SpaceId;
}

export interface UseLocalFirstSpaceMutationsResult {
  readonly upsert: UseMutationResult<
    LocalFirstSpaceResult,
    Error,
    LocalFirstUpsertSpaceInput
  >;
  readonly archive: UseMutationResult<
    { readonly space: Space | null; readonly mutationId: string | null },
    Error,
    LocalFirstArchiveSpaceInput
  >;
  readonly remove: UseMutationResult<
    { readonly mutationId: string | null },
    Error,
    LocalFirstDeleteSpaceInput
  >;
}

/**
 * Local-first space lifecycle mutations (`upsert`, `archive`, `remove`) writing optimistically
 * to `LocalReplicaStore` + `QueryClient` and enqueueing into `SyncEngine`.
 */
export function useLocalFirstSpaceMutations(): UseLocalFirstSpaceMutationsResult {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();

  const syncSpaceCaches = async (replicaStore: LocalReplicaStore | null): Promise<void> => {
    if (!replicaStore) return;
    const [activeSpaces, allSpaces] = await Promise.all([
      readReplicaSpaces(replicaStore, { includeArchived: false }),
      readReplicaSpaces(replicaStore, { includeArchived: true }),
    ]);
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), activeSpaces);
    queryClient.setQueryData(inkadeQueryKeys.spaces(true), allSpaces);
  };

  const upsert = useMutation({
    networkMode: "always",
    mutationFn: async (vars: LocalFirstUpsertSpaceInput): Promise<LocalFirstSpaceResult> => {
      if (!syncCtx?.engine) {
        const client = requireInkadeClient(sdkCtx?.client ?? null);
        const space = vars.spaceId
          ? await client.spaces.update(vars.spaceId, vars.input)
          : await client.spaces.create(vars.input as CreateSpaceInput);
        queryClient.setQueryData(inkadeQueryKeys.space(space.id), space);
        await Promise.all(inkadeInvalidations.spaceChanged(queryClient, space.id));
        return { space, mutationId: null };
      }

      const replicaStore = syncCtx.replicaStore;
      const spaceId = vars.spaceId ?? createClientDeterministicId(ID_PREFIXES.space);
      const existingEntity = replicaStore
        ? await replicaStore.getEntity<Space>("space", spaceId)
        : null;
      const existingSpace =
        existingEntity && isPlainRecord(existingEntity.data) ? existingEntity.data : null;
      const nowIso = new Date().toISOString();

      let optimisticSpace: Space;
      if (existingSpace) {
        const patch = vars.input;
        optimisticSpace = {
          ...existingSpace,
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.parentId !== undefined ? { parentId: patch.parentId } : {}),
          ...(patch.slug !== undefined ? { slug: patch.slug } : {}),
          ...(patch.icon !== undefined ? { icon: patch.icon ?? undefined } : {}),
          ...(patch.color !== undefined ? { color: patch.color ?? undefined } : {}),
          ...(patch.defaultKind !== undefined
            ? { defaultKind: patch.defaultKind ?? undefined }
            : {}),
          ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
          updatedAt: nowIso,
        };
      } else {
        const createInput = vars.input as CreateSpaceInput;
        const workspaceId = await resolveWorkspaceId(replicaStore, queryClient);
        const currentSpaces = replicaStore
          ? await readReplicaSpaces(replicaStore, { includeArchived: true })
          : [];
        const name = createInput.name ?? "";
        optimisticSpace = {
          id: spaceId,
          workspaceId,
          parentId: createInput.parentId ?? null,
          slug: createInput.slug ?? slugifyTitle(name || "space"),
          name,
          ...(createInput.icon !== undefined ? { icon: createInput.icon } : {}),
          ...(createInput.color !== undefined ? { color: createInput.color } : {}),
          ...(createInput.defaultKind !== undefined
            ? { defaultKind: createInput.defaultKind }
            : {}),
          sortOrder: createInput.sortOrder ?? currentSpaces.length,
          archivedAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
      }

      if (replicaStore) {
        await replicaStore.applyEntriesMonotonic([
          buildReplicaEntityRecord("space", spaceId, optimisticSpace, {
            existing: existingEntity,
            spaceId,
            documentId: null,
            version: null,
            updatedAt: nowIso,
          }),
        ]);
        await syncSpaceCaches(replicaStore);
      }
      queryClient.setQueryData(inkadeQueryKeys.space(spaceId), optimisticSpace);

      const record = await syncCtx.engine.enqueueMutation({
        kind: "space.upsert",
        entityId: spaceId,
        input: vars.input,
      });

      return { space: optimisticSpace, mutationId: record.mutationId };
    },
  });

  const archive = useMutation({
    networkMode: "always",
    mutationFn: async (
      vars: LocalFirstArchiveSpaceInput,
    ): Promise<{ readonly space: Space | null; readonly mutationId: string | null }> => {
      const archived = vars.archived ?? true;
      if (!syncCtx?.engine) {
        const client = requireInkadeClient(sdkCtx?.client ?? null);
        const space = await client.spaces.archive(vars.spaceId);
        await Promise.all(inkadeInvalidations.spaceChanged(queryClient, vars.spaceId));
        return { space, mutationId: null };
      }

      const replicaStore = syncCtx.replicaStore;
      const existingEntity = replicaStore
        ? await replicaStore.getEntity<Space>("space", vars.spaceId)
        : null;
      const existingSpace =
        existingEntity && isPlainRecord(existingEntity.data) ? existingEntity.data : null;
      const nowIso = new Date().toISOString();

      let updatedSpace: Space | null = existingSpace;
      if (existingSpace) {
        updatedSpace = {
          ...existingSpace,
          archivedAt: archived ? nowIso : null,
          updatedAt: nowIso,
        };
        if (replicaStore) {
          await replicaStore.applyEntriesMonotonic([
            buildReplicaEntityRecord("space", vars.spaceId, updatedSpace, {
              existing: existingEntity,
              spaceId: vars.spaceId,
              documentId: null,
              version: null,
              updatedAt: nowIso,
            }),
          ]);
          await syncSpaceCaches(replicaStore);
        }
        queryClient.setQueryData(inkadeQueryKeys.space(vars.spaceId), updatedSpace);
      }

      const record = await syncCtx.engine.enqueueMutation({
        kind: "space.archive",
        entityId: vars.spaceId,
        archived,
      });

      return { space: updatedSpace, mutationId: record.mutationId };
    },
  });

  const remove = useMutation({
    networkMode: "always",
    mutationFn: async (
      vars: LocalFirstDeleteSpaceInput,
    ): Promise<{ readonly mutationId: string | null }> => {
      if (!syncCtx?.engine) {
        throw new Error("Direct space deletion requires an active SyncEngine instance");
      }

      const replicaStore = syncCtx.replicaStore;
      if (replicaStore) {
        await replicaStore.deleteByRoot("space", vars.spaceId);
        await syncSpaceCaches(replicaStore);
        await hydrateDocumentListsFromReplica(queryClient, replicaStore);
      }
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.space(vars.spaceId) });

      const record = await syncCtx.engine.enqueueMutation({
        kind: "space.delete",
        entityId: vars.spaceId,
      });

      return { mutationId: record.mutationId };
    },
  });

  return { upsert, archive, remove };
}
