import type { LocalReplicaStore } from "@inkade/sync-engine";
import { useMutation, useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type {
  DocumentId,
  DocumentRecord,
  DocumentStatus,
  DocumentTriagePatch,
  SpaceId,
  UpdateDocumentInput,
} from "@inkade/core";
import type { InkadeClient } from "../../client.ts";
import { isInkadeApiError } from "../../errors.ts";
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

function isVersionConflict(error: unknown): boolean {
  return isInkadeApiError(error) && (error.status === 409 || error.code === "VERSION_CONFLICT");
}

async function convergeToAuthoritativeDocument(
  client: InkadeClient,
  queryClient: ReturnType<typeof useQueryClient>,
  replicaStore: LocalReplicaStore | null,
  documentId: DocumentId,
): Promise<void> {
  const latest = await client.documents.get(documentId).catch(() => null);
  if (!latest) return;
  queryClient.setQueryData(inkadeQueryKeys.document(latest.id), latest);
  if (replicaStore) {
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("document", latest.id, latest, {
        spaceId: latest.spaceId,
        scopeRootType: "document",
        scopeRootId: latest.id,
        version: latest.version,
        updatedAt: latest.updatedAt,
      }),
    ]);
  }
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
        const client = requireInkadeClient(sdkCtx?.client ?? null);
        try {
          const updated = await client.documents.update(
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
        } catch (error) {
          if (isVersionConflict(error)) {
            // Converge to the server's truth instead of keeping a speculative local value; the
            // caller's onError still surfaces the conflict to the user.
            await convergeToAuthoritativeDocument(client, queryClient, null, vars.documentId);
          }
          throw error;
        }
      }

      const nowIso = new Date().toISOString();
      const updatedDoc = applyOptimisticMetaPatch(existingDoc, vars, nowIso);
      let record: Awaited<ReturnType<typeof syncCtx.engine.enqueueMutation>>;
      try {
        record = await syncCtx.engine.enqueueMutation({
          op: "object.patch",
          entityType: "document",
          entityId: vars.documentId,
          ...(vars.expectedVersion !== undefined ? { expectedVersion: vars.expectedVersion } : {}),
          patch: {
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
          },
        });
      } catch (error) {
        if (isVersionConflict(error)) {
          // Stale optimistic lock: restore the authoritative server document (and replica) so a
          // conflicted metadata patch never leaves speculative title/tags/properties in place.
          const client = sdkCtx?.client ?? null;
          if (client) {
            await convergeToAuthoritativeDocument(client, queryClient, replicaStore, vars.documentId);
          }
        }
        throw error;
      }

      if (updatedDoc) {
        try {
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
        } catch (replicaErr) {
          if (replicaStore) {
            if (existingEntity) {
              await replicaStore.applyEntriesMonotonic([existingEntity]).catch(() => undefined);
            } else {
              await replicaStore.deleteEntity("document", vars.documentId).catch(() => undefined);
            }
          }
          if (existingDoc) {
            queryClient.setQueryData(inkadeQueryKeys.document(vars.documentId), existingDoc);
          }
          throw replicaErr;
        }
      }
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

      const record = await syncCtx.engine.enqueueMutation({
        op: "object.lifecycle",
        entityType: "document",
        entityId: vars.documentId,
        transition: vars.action,
      });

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
      await Promise.all(
        inkadeInvalidations.documentChanged(queryClient, {
          documentId: vars.documentId,
          kind: updatedDoc?.kind ?? existingDoc?.kind,
        }),
      );
      return { document: updatedDoc, mutationId: record.mutationId };
    },
  });
}
