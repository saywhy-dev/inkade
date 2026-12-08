import { useMutation, useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type {
  DocumentId,
  DocumentRecord,
  DocumentTriagePatch,
  SpaceId,
  UpdateDocumentInput,
} from "@inkade/core";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import type { InkadeMutationOptions } from "../mutations/mutation-helpers.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import { requireInkadeClient } from "../replica/replica-fallback.ts";
import { buildReplicaEntityRecord, readReplicaDocument } from "../replica/replica-readers.ts";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  applyOptimisticDocToCaches,
  mergeDocumentProperties,
  mergeDocumentTags,
  mergeDocumentTriage,
} from "./sync-hook-helpers.ts";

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

export interface LocalFirstTrashRestoreDocumentInput {
  readonly documentId: DocumentId;
  readonly action: "trash" | "restore";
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
    ...(vars.spaceId !== undefined ? { spaceId: vars.spaceId } : {}),
    ...(vars.pinned !== undefined ? { pinned: vars.pinned } : {}),
    ...(nextTags !== undefined ? { tags: nextTags } : {}),
    ...(nextProperties !== undefined ? { properties: nextProperties } : {}),
    ...(vars.triagePatch !== undefined ? { triage: vars.triagePatch } : {}),
    ...(vars.syncBacklinks !== undefined ? { syncBacklinks: vars.syncBacklinks } : {}),
  };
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
      ? {
          triage: mergeDocumentTriage(existingDoc.triage, vars.triagePatch),
          unreadAgentUpdate: vars.triagePatch.markedUnread ?? existingDoc.unreadAgentUpdate,
        }
      : {}),
    updatedAt: nowIso,
  };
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
        const updated = await requireInkadeClient(sdkCtx?.client ?? null).documents.update(
          vars.documentId,
          buildDirectMetaUpdateInput(vars, existingDoc),
        );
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
      const updatedDoc = applyOptimisticMetaPatch(existingDoc, vars, nowIso);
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
          ...(vars.propertiesPatch !== undefined ? { propertiesPatch: vars.propertiesPatch } : {}),
          ...(vars.triagePatch !== undefined ? { triagePatch: vars.triagePatch } : {}),
          ...(vars.syncBacklinks !== undefined ? { syncBacklinks: vars.syncBacklinks } : {}),
        },
      });
      return { document: updatedDoc, mutationId: record.mutationId };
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
        ? { ...existingDoc, trashedAt: vars.action === "trash" ? nowIso : null, updatedAt: nowIso }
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
