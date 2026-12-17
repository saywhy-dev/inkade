import { useMutation, useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import {
  createClientDeterministicId,
  deduplicateTags,
  extractExcerpt,
  ID_PREFIXES,
  markdownToPlainText,
  sha256Hex,
  slugifyTitle,
  type AttachmentId,
  type CreateDocumentInput,
  type DocumentId,
  type DocumentRecord,
} from "@inkade/core";
import { extractReferencedAttachmentIds } from "@inkade/sync-engine";
import type { DailyOutlineResponse } from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import type { InkadeMutationOptions } from "../mutations/mutation-helpers.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import { requireInkadeClient } from "../replica/replica-fallback.ts";
import { buildReplicaEntityRecord, readReplicaDocument } from "../replica/replica-readers.ts";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import { applyOptimisticDocToCaches, resolveWorkspaceId } from "./sync-hook-helpers.ts";
import { markPendingCreate } from "./pending-create.ts";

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
}

export interface LocalFirstSaveDocumentContentResult {
  readonly document: DocumentRecord | null;
  readonly contentSha256: string;
  readonly referencedAttachmentIds: readonly AttachmentId[];
  readonly mutationId: string | null;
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
    mutationFn: async (vars): Promise<LocalFirstCreateDocumentResult> => {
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
      const docId = explicitId ?? createClientDeterministicId(ID_PREFIXES.document);
      const workspaceId = await resolveWorkspaceId(replicaStore, queryClient);
      const nowIso = new Date().toISOString();
      const contentMarkdown = docInput.contentMarkdown ?? "";
      const dailyDate = docInput.dailyDate ?? null;
      const title = docInput.title ?? "";
      const mergedRefs = [
        ...new Set([...(explicitRefs ?? []), ...extractReferencedAttachmentIds(contentMarkdown)]),
      ];

      const optimisticDoc: DocumentRecord = {
        id: docId,
        workspaceId,
        spaceId: docInput.spaceId,
        kind: docInput.kind,
        visibility: "user",
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        title,
        slug: docInput.slug ?? slugifyTitle(title || "untitled"),
        dailyDate,
        excerpt: extractExcerpt(contentMarkdown),
        tags: deduplicateTags(docInput.tags ?? []),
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
        contentText: markdownToPlainText(contentMarkdown),
      };

      if (replicaStore) {
        await replicaStore.applyEntriesMonotonic([
          buildReplicaEntityRecord("document", docId, optimisticDoc, {
            spaceId: optimisticDoc.spaceId,
            scopeRootType: "document",
            scopeRootId: docId,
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

      const { contentMarkdown: _ignoredContent, ...documentMeta } = docInput;
      const record = await syncCtx.engine.enqueueMutation({
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: {
          ...documentMeta,
          contentMarkdown,
          ...(mergedRefs.length > 0 ? { referencedAttachmentIds: mergedRefs } : {}),
        },
      });
      // Navigate immediately: the document page must know this id is only locally optimistic
      // until the create mutation settles remotely, so its secondary queries stay gated.
      markPendingCreate(docId);
      return { document: optimisticDoc, mutationId: record.mutationId };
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
    mutationFn: async (vars): Promise<LocalFirstSaveDocumentContentResult> => {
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
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(vars.documentId)) ??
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
              scopeRootType: "document",
              scopeRootId: updatedDoc.id,
              version: updatedDoc.version,
              updatedAt: nowIso,
            }),
          ]);
        }
        await applyOptimisticDocToCaches(queryClient, updatedDoc, replicaStore);
      }

      if (vars.immediate) {
        const record = await syncCtx.engine.enqueueMutation({
          op: "prose.patch",
          documentId: vars.documentId,
          baseVersion,
          baseContentSha256,
          contentMarkdown: vars.contentMarkdown,
          contentSha256,
          referencedAttachmentIds,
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
        baseContentSha256,
        contentMarkdown: vars.contentMarkdown,
        ...(referencedAttachmentIds.length > 0 ? { referencedAttachmentIds } : {}),
      });
      return { document: updatedDoc, contentSha256, referencedAttachmentIds, mutationId: null };
    },
  });
}
