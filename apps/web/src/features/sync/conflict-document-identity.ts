import {
  asSpaceId,
  computeRevisionDiff,
  DOCUMENT_KINDS,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type DocumentSummary,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { readReplicaDocument } from "@inkade/client-runtime";
import type { LocalReplicaStore, OutboxMutationRecord, SyncConflictDetail } from "@inkade/sync-engine";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import type { ConflictDiffSummary, ConflictDocumentIdentity } from "./types.ts";

/** Document facts that stay readable to humans; `null` means the replica/cache had no record. */
export interface ConflictDocumentSource {
  readonly entityId: string;
  readonly title: string | null;
  readonly kind: DocumentKind | null;
  readonly spaceId: SpaceId | null;
}

interface ConflictIdentityTarget {
  readonly mutationId: string;
  readonly entityId: DocumentId;
  readonly detail: SyncConflictDetail;
}

function asDocumentKind(value: unknown): DocumentKind | null {
  return typeof value === "string" && (DOCUMENT_KINDS.values as readonly string[]).includes(value)
    ? (value as DocumentKind)
    : null;
}

function asSpaceIdOrNull(value: unknown): SpaceId | null {
  return typeof value === "string" && value.trim().length > 0 ? asSpaceId(value) : null;
}

function readTitle(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Normalizes a replica entity payload or a cached React Query document into readable facts.
 * Returns `null` when nothing human-usable exists, so the drawer shows an explicit untitled
 * fallback instead of leaking a raw `doc_*` identifier.
 */
function readConflictDocumentSource(
  data: unknown,
  entityId: string,
  replicaSpaceId: SpaceId | null = null,
): ConflictDocumentSource | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  const title = readTitle(record.title);
  const kind = asDocumentKind(record.kind);
  if (!title && !kind) return null;
  return {
    entityId,
    title,
    kind,
    spaceId: asSpaceIdOrNull(record.spaceId) ?? replicaSpaceId,
  };
}

/**
 * Compact, human-readable difference between the offline draft and the server revision:
 * changed section count plus line-level additions/deletions (never raw IDs).
 */
function summarizeConflictDiff(
  detail: Pick<SyncConflictDetail, "localContentMarkdown" | "serverContentMarkdown">,
): ConflictDiffSummary {
  const diff = computeRevisionDiff(detail.serverContentMarkdown, detail.localContentMarkdown, {
    context: 1,
  });
  return {
    additions: diff.additions,
    deletions: diff.deletions,
    changedSections: diff.hunks.length,
  };
}

function selectConflictTargets(
  conflicts: readonly OutboxMutationRecord[],
): readonly ConflictIdentityTarget[] {
  const targets: ConflictIdentityTarget[] = [];
  for (const conflict of conflicts) {
    if (conflict.status !== "conflict" || !conflict.conflictDetail) continue;
    targets.push({
      mutationId: conflict.mutationId,
      entityId: conflict.conflictDetail.entityId,
      detail: conflict.conflictDetail,
    });
  }
  return targets;
}

function collectConflictEntityIds(
  conflicts: readonly OutboxMutationRecord[],
): readonly DocumentId[] {
  return [...new Set(selectConflictTargets(conflicts).map((target) => target.entityId))];
}

/**
 * Joins conflict records with replica documents and the workspace space list. Identity is keyed
 * by `mutationId` so two conflicts on the same document each keep their own diff summary, and
 * same-titled documents stay distinguishable by space name.
 */
function buildConflictDocumentIdentities(params: {
  readonly conflicts: readonly OutboxMutationRecord[];
  readonly documents: Readonly<Record<string, ConflictDocumentSource | null>>;
  readonly spaces: readonly Space[];
}): Readonly<Record<string, ConflictDocumentIdentity>> {
  const spaceNames = new Map<string, string>();
  for (const space of params.spaces) spaceNames.set(space.id, space.name);

  const identities: Record<string, ConflictDocumentIdentity> = {};
  for (const target of selectConflictTargets(params.conflicts)) {
    const document = params.documents[target.entityId] ?? null;
    const spaceId = document?.spaceId ?? null;
    identities[target.mutationId] = {
      mutationId: target.mutationId,
      entityId: target.entityId,
      title: document?.title ?? null,
      kind: document?.kind ?? null,
      spaceId,
      spaceName: spaceId ? (spaceNames.get(spaceId) ?? null) : null,
      diff: summarizeConflictDiff(target.detail),
    };
  }
  return identities;
}

function readCachedDocument(
  queryClient: QueryClient,
  entityId: DocumentId,
): ConflictDocumentSource | null {
  const detail = queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(entityId));
  if (detail) return readConflictDocumentSource(detail, entityId, detail.spaceId);

  const listCaches = queryClient.getQueriesData<readonly DocumentSummary[]>({
    queryKey: inkadeQueryKeys.documentsPrefix(),
  });
  for (const [, rows] of listCaches) {
    const match = rows?.find((row) => row.id === entityId);
    if (match) return readConflictDocumentSource(match, entityId, match.spaceId);
  }
  return null;
}

async function readConflictDocuments(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore | null,
  entityIds: readonly DocumentId[],
): Promise<Readonly<Record<string, ConflictDocumentSource | null>>> {
  const entries = await Promise.all(
    entityIds.map(async (entityId) => {
      const replicaDocument = replicaStore
        ? await readReplicaDocument(replicaStore, entityId)
        : null;
      if (replicaDocument) {
        return [entityId, readConflictDocumentSource(replicaDocument, entityId, replicaDocument.spaceId)] as const;
      }
      return [entityId, readCachedDocument(queryClient, entityId)] as const;
    }),
  );
  return Object.fromEntries(entries);
}

/**
 * Resolves readable document identity for every pending conflict from the offline replica first,
 * then falls back to the React Query cache for documents not pulled into the replica yet.
 */
export function useConflictDocumentIdentities(
  replicaStore: LocalReplicaStore | null,
  conflicts: readonly OutboxMutationRecord[],
  spaces: readonly Space[],
): Readonly<Record<string, ConflictDocumentIdentity>> {
  const queryClient = useQueryClient();
  const entityIds = useMemo(() => collectConflictEntityIds(conflicts), [conflicts]);
  const { data } = useQuery({
    queryKey: inkadeQueryKeys.syncConflictDocuments(entityIds),
    enabled: entityIds.length > 0,
    staleTime: 30_000,
    queryFn: () => readConflictDocuments(queryClient, replicaStore, entityIds),
  });

  return useMemo(
    () => buildConflictDocumentIdentities({ conflicts, documents: data ?? {}, spaces }),
    [conflicts, data, spaces],
  );
}
