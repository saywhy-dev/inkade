import { useMutation, useQueryClient, type QueryClient, type UseMutationResult } from "@tanstack/react-query";
import {
  asSpaceId,
  createClientDeterministicId,
  extractExcerpt,
  ID_PREFIXES,
  isPlainRecord,
  markdownToPlainText,
  type CreateOutlineNodeInput,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type OutlineNodeId,
  type SpaceId,
  type SyncDailyAppendInput,
} from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { DailyOutlineResponse } from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import type { InkadeMutationOptions } from "../mutations/mutation-helpers.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import { requireInkadeClient } from "../replica/replica-fallback.ts";
import {
  buildReplicaEntityRecord,
  readReplicaDocument,
  readReplicaOutlineNodes,
  readReplicaSpaces,
} from "../replica/replica-readers.ts";
import { registerDailyPlaceholder } from "../replica/daily-placeholder-tracker.ts";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  compareOrderKeyAndId,
  computeSiblingOrderKey,
  resolveWorkspaceId,
} from "./sync-hook-helpers.ts";

export interface LocalFirstDailyAppendInput {
  readonly date: string;
  readonly input: SyncDailyAppendInput;
  readonly nodeId?: OutlineNodeId | undefined;
  readonly documentId?: DocumentId | undefined;
}

export interface LocalFirstDailyAppendResult {
  readonly node: OutlineNode;
  readonly documentId: DocumentId | null;
  readonly placeholderDocumentId?: DocumentId | undefined;
  readonly mutationId: string | null;
}

function buildDirectDailyNodeInput(
  documentId: DocumentId,
  input: SyncDailyAppendInput,
): CreateOutlineNodeInput {
  return {
    documentId,
    parentNodeId: input.parentNodeId ?? null,
    contentMarkdown: input.contentMarkdown,
    ...(input.noteMarkdown !== undefined ? { noteMarkdown: input.noteMarkdown } : {}),
    ...(input.checked !== undefined ? { checked: input.checked } : {}),
    ...(input.collapsed !== undefined ? { collapsed: input.collapsed } : {}),
    ...(input.orderKey !== undefined ? { orderKey: input.orderKey } : {}),
    ...(input.embeddedEntity !== undefined ? { embeddedEntity: input.embeddedEntity } : {}),
  };
}

async function resolveDailyTargetDoc(
  replicaStore: LocalReplicaStore | null,
  queryClient: QueryClient,
  date: string,
  explicitDocId?: DocumentId,
): Promise<DocumentRecord | null> {
  if (replicaStore) {
    if (explicitDocId) {
      const direct = await readReplicaDocument(replicaStore, explicitDocId);
      if (
        direct &&
        direct.dailyDate === date &&
        direct.trashedAt === null &&
        direct.kind === "outline"
      ) {
        return direct;
      }
    }
    const allDocs = await replicaStore.listEntities<DocumentRecord>("document");
    for (const entity of allDocs) {
      if (
        isPlainRecord(entity.data) &&
        entity.data.dailyDate === date &&
        entity.data.trashedAt === null &&
        entity.data.kind === "outline"
      ) {
        return readReplicaDocument(replicaStore, entity.data.id);
      }
    }
  }
  const cachedDoc =
    queryClient.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(date))?.document ??
    null;
  return cachedDoc && cachedDoc.dailyDate === date && cachedDoc.trashedAt === null && cachedDoc.kind === "outline"
    ? cachedDoc
    : null;
}

async function resolveDailySpaceId(replicaStore: LocalReplicaStore): Promise<SpaceId> {
  const spaces = await readReplicaSpaces(replicaStore);
  const preferred =
    spaces.find((s) => s.slug === "daily") ??
    spaces.find((s) => s.defaultKind === "outline") ??
    spaces[0];
  return preferred?.id ?? asSpaceId("spc_daily");
}

function buildOptimisticDailyNode(params: {
  readonly nodeId: OutlineNodeId;
  readonly documentId: DocumentId;
  readonly parentNodeId: OutlineNodeId | null;
  readonly orderKey: string;
  readonly input: SyncDailyAppendInput;
  readonly nowIso: string;
}): OutlineNode {
  const { nodeId, documentId, parentNodeId, orderKey, input, nowIso } = params;
  return {
    id: nodeId,
    documentId,
    parentNodeId,
    orderKey,
    contentMarkdown: input.contentMarkdown,
    contentText: markdownToPlainText(input.contentMarkdown),
    ...(input.noteMarkdown !== undefined
      ? {
          noteMarkdown: input.noteMarkdown,
          noteText: input.noteMarkdown ? markdownToPlainText(input.noteMarkdown) : "",
        }
      : {}),
    checked: input.checked ?? null,
    collapsed: input.collapsed ?? false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    ...(input.embeddedEntity !== undefined ? { embeddedEntity: input.embeddedEntity } : {}),
    createdAt: nowIso,
    updatedAt: nowIso,
    deletedAt: null,
  };
}

/** Local-first daily outline append hook updating replica & daily/outline caches optimistically. */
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
        const created = await client.outlineNodes.create(
          buildDirectDailyNodeInput(daily.document.id, vars.input),
        );
        await Promise.all(inkadeInvalidations.outlineChanged(queryClient, daily.document.id));
        return { node: created, documentId: daily.document.id, mutationId: null };
      }

      const replicaStore = syncCtx.replicaStore;
      const nodeId = vars.nodeId ?? createClientDeterministicId(ID_PREFIXES.outlineNode);
      const nowIso = new Date().toISOString();
      const targetDoc = await resolveDailyTargetDoc(
        replicaStore,
        queryClient,
        vars.date,
        vars.documentId,
      );
      let placeholderDoc: DocumentRecord | null = null;
      if (!targetDoc && replicaStore) {
        const [workspaceId, spaceId] = await Promise.all([
          resolveWorkspaceId(replicaStore, queryClient),
          resolveDailySpaceId(replicaStore),
        ]);
        const placeholderId = createClientDeterministicId(ID_PREFIXES.document);
        placeholderDoc = {
          id: placeholderId,
          workspaceId,
          spaceId,
          kind: "outline",
          visibility: "user",
          trustTier: "owner_authored",
          ownerAttestedAt: null,
          ownerAttestedBy: null,
          ownerAttestedHash: null,
          title: vars.date,
          slug: vars.date,
          dailyDate: vars.date,
          excerpt: extractExcerpt(vars.input.contentMarkdown),
          tags: [],
          version: 1,
          pinned: false,
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          trashedAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          contentMarkdown: "",
          contentText: "",
        };
      }
      const effectiveDoc = targetDoc ?? placeholderDoc;
      const resolvedDocId = effectiveDoc?.id ?? null;
      const existingNodes =
        targetDoc && replicaStore
          ? await readReplicaOutlineNodes(replicaStore, targetDoc.id)
          : (queryClient.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(vars.date))
              ?.nodes ?? []);

      const parentNodeId = vars.input.parentNodeId ?? null;
      const orderKey = computeSiblingOrderKey(
        new Map(existingNodes.map((n) => [n.id, n])),
        parentNodeId,
        null,
        null,
        vars.input.orderKey,
      );
      const optimisticNode = buildOptimisticDailyNode({
        nodeId,
        documentId: resolvedDocId ?? createClientDeterministicId(ID_PREFIXES.document),
        parentNodeId,
        orderKey,
        input: vars.input,
        nowIso,
      });

      const record = await syncCtx.engine.enqueueMutation({
        op: "daily.append",
        entityId: targetDoc?.id ?? `daily:${vars.date}`,
        date: vars.date,
        nodeId,
        input: vars.input,
      });

      const nextNodes = [...existingNodes, optimisticNode].sort(compareOrderKeyAndId);
      if (replicaStore && effectiveDoc && resolvedDocId) {
        const entries = [
          ...(placeholderDoc
            ? [
                buildReplicaEntityRecord("document", placeholderDoc.id, placeholderDoc, {
                  spaceId: placeholderDoc.spaceId,
                  scopeRootType: "document" as const,
                  scopeRootId: placeholderDoc.id,
                  version: placeholderDoc.version,
                  updatedAt: nowIso,
                }),
              ]
            : []),
          buildReplicaEntityRecord("outline_node", nodeId, optimisticNode, {
            spaceId: effectiveDoc.spaceId,
            scopeRootType: "document",
            scopeRootId: resolvedDocId,
            version: null,
            updatedAt: nowIso,
          }),
        ];
        await replicaStore.applyEntriesMonotonic(entries);
      }
      if (resolvedDocId) {
        queryClient.setQueryData(inkadeQueryKeys.outlineNodes(resolvedDocId), nextNodes);
      }
      if (placeholderDoc) {
        registerDailyPlaceholder(queryClient, placeholderDoc.id, vars.date);
        queryClient.setQueryData(inkadeQueryKeys.document(placeholderDoc.id), placeholderDoc);
      }
      queryClient.setQueryData<DailyOutlineResponse | undefined>(
        inkadeQueryKeys.dailyOutline(vars.date),
        (prev) => {
          const doc = effectiveDoc ?? prev?.document;
          return doc ? { document: doc, nodes: nextNodes, created: Boolean(placeholderDoc) || (prev?.created ?? false) } : prev;
        },
      );

      return {
        node: optimisticNode,
        documentId: resolvedDocId,
        ...(placeholderDoc ? { placeholderDocumentId: placeholderDoc.id } : {}),
        mutationId: record.mutationId,
      };
    },
  });
}
