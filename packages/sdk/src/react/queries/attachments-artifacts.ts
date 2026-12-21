import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  AttachmentId,
  AttachmentRecord,
  DocumentArtifact,
  DocumentArtifactId,
  DocumentArtifactSummary,
  DocumentId,
  OpenEntityType,
  SandboxRuntimeConfigStatus,
} from "@inkade/core";
import {
  CORE_ENTITY_TYPES,
  isPlainRecord,
  SYNC_OP_NAMES,
} from "@inkade/core/pure";
import type { InkadeClient } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeClient, useOptionalInkadeSdkContext } from "../provider.tsx";
import { readReplicaAttachments, parseStoredEntity } from "../replica/replica-readers.ts";
import { executeReplicaFirstQuery, requireInkadeClient } from "../replica/replica-fallback.ts";
import { useOptionalSyncEngine, type SyncEngineContextValue } from "../sync-provider.tsx";
import { applyBaseOptions, nullableIdQuery, type BaseQueryOptions } from "./query-helpers.ts";

export const attachmentsArtifactsQueryOptions = {
  attachments: (
    client: InkadeClient,
    filter: {
      readonly entityType?: OpenEntityType | undefined;
      readonly entityId?: string | undefined;
      readonly orphanOnly?: boolean | undefined;
    } = {},
  ) =>
    queryOptions({
      queryKey: inkadeQueryKeys.attachments({
        ...(filter.entityType !== undefined ? { entityType: filter.entityType } : {}),
        ...(filter.entityId !== undefined ? { entityId: filter.entityId } : {}),
        ...(filter.orphanOnly !== undefined ? { orphanOnly: filter.orphanOnly } : {}),
      }),
      queryFn: () => client.attachments.list(filter),
    }),

  artifactRuntimeConfig: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.artifactRuntimeConfig(),
      queryFn: () => client.artifacts.getRuntimeConfig(),
    }),

  artifacts: (client: InkadeClient, documentId: DocumentId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.artifacts(documentId),
      queryFn: () => client.artifacts.list(documentId),
    }),

  artifact: (client: InkadeClient, artifactId: DocumentArtifactId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.artifact(artifactId),
      queryFn: () => client.artifacts.get(artifactId),
    }),
};

function findCachedAttachmentById(
  queryClient: QueryClient,
  attachmentId: AttachmentId,
): AttachmentRecord | undefined {
  for (const q of queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.attachmentsPrefix() })) {
    const data = q.state.data;
    if (!Array.isArray(data)) continue;
    for (const item of data) {
      if (isPlainRecord(item) && item.id === attachmentId) {
        const attachment = parseStoredEntity("attachment_meta", item);
        if (attachment) return attachment;
      }
    }
  }
  return undefined;
}

async function mergePendingOutboxAttachments(
  remote: readonly AttachmentRecord[],
  filter: {
    readonly entityType?: OpenEntityType | undefined;
    readonly entityId?: string | undefined;
    readonly orphanOnly?: boolean | undefined;
  },
  syncCtx: SyncEngineContextValue | null,
  queryClient: QueryClient,
): Promise<readonly AttachmentRecord[]> {
  if (!filter.entityType || !filter.entityId || !syncCtx?.outboxStore) return remote;
  const pending = await syncCtx.outboxStore.listMutations({ status: ["pending", "in_flight"] });
  if (pending.length === 0) return remote;

  const toAdd = new Set<AttachmentId>();
  const toRemove = new Set<AttachmentId>();
  for (const mutation of pending) {
    const op = mutation.op;
    if (
      op.op === SYNC_OP_NAMES.byKey.RelationMutate &&
      op.relation === CORE_ENTITY_TYPES.byKey.ObjectBlob &&
      op.targetType === filter.entityType &&
      op.targetId === filter.entityId
    ) {
      if (op.action === "bind") {
        toAdd.add(op.blobId);
        toRemove.delete(op.blobId);
      } else {
        toAdd.delete(op.blobId);
        toRemove.add(op.blobId);
      }
    }
  }
  if (toAdd.size === 0 && toRemove.size === 0) return remote;

  const merged = remote.filter((att) => !toRemove.has(att.id));
  const presentIds = new Set(merged.map((att) => att.id));
  for (const attId of toAdd) {
    if (presentIds.has(attId)) continue;
    const replicaEntity = syncCtx.replicaStore
      ? await syncCtx.replicaStore.getEntity("attachment_meta", attId)
      : null;
    const candidate =
      (replicaEntity ? parseStoredEntity("attachment_meta", replicaEntity.data) : null) ??
      findCachedAttachmentById(queryClient, attId);
    if (candidate) {
      merged.push(candidate);
      presentIds.add(candidate.id);
    }
  }
  return merged;
}

export function useInkadeAttachments(
  filter: {
    readonly entityType?: OpenEntityType | undefined;
    readonly entityId?: string | undefined;
    readonly orphanOnly?: boolean | undefined;
  } = {},
  options?: BaseQueryOptions,
): UseQueryResult<readonly AttachmentRecord[]> {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }
  const normalizedFilter = {
    ...(filter.entityType !== undefined ? { entityType: filter.entityType } : {}),
    ...(filter.entityId !== undefined ? { entityId: filter.entityId } : {}),
    ...(filter.orphanOnly !== undefined ? { orphanOnly: filter.orphanOnly } : {}),
  };
  return useQuery({
    queryKey: inkadeQueryKeys.attachments(normalizedFilter),
    queryFn: () =>
      executeReplicaFirstQuery({
        syncCtx,
        entityType: "attachment_meta",
        fetchRemote: async () => {
          const remote = await requireInkadeClient(client).attachments.list(filter);
          return mergePendingOutboxAttachments(remote, normalizedFilter, syncCtx, queryClient);
        },
        readReplica: (replicaStore) => readReplicaAttachments(replicaStore, normalizedFilter),
      }),
    ...applyBaseOptions(options),
  });
}

export function useInkadeArtifactRuntimeConfig(
  options?: BaseQueryOptions,
): UseQueryResult<SandboxRuntimeConfigStatus> {
  const client = useInkadeClient();
  return useQuery({
    ...attachmentsArtifactsQueryOptions.artifactRuntimeConfig(client),
    ...applyBaseOptions(options),
  });
}

export function useInkadeDocumentArtifacts(
  documentId: DocumentId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<readonly DocumentArtifactSummary[]> {
  const client = useInkadeClient();
  return useQuery<readonly DocumentArtifactSummary[]>(
    nullableIdQuery<readonly DocumentArtifactSummary[], DocumentId>(
      documentId,
      inkadeQueryKeys.artifactsPrefix(),
      "documentId is required",
      (id) => attachmentsArtifactsQueryOptions.artifacts(client, id),
      options,
    ),
  );
}

export function useInkadeDocumentArtifact(
  artifactId: DocumentArtifactId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<DocumentArtifact> {
  const client = useInkadeClient();
  return useQuery<DocumentArtifact>(
    nullableIdQuery<DocumentArtifact, DocumentArtifactId>(
      artifactId,
      inkadeQueryKeys.artifactPrefix(),
      "artifactId is required",
      (id) => attachmentsArtifactsQueryOptions.artifact(client, id),
      options,
    ),
  );
}
