import { useMutation, useQueryClient, type QueryClient, type UseMutationResult } from "@tanstack/react-query";
import {
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  markdownToPlainText,
  type CreateOutlineNodeInput,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type OutlineNodeId,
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
} from "../replica/replica-readers.ts";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import { compareOrderKeyAndId, computeSiblingOrderKey } from "./sync-hook-helpers.ts";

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
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    ...(input.scheduledDate !== undefined ? { scheduledDate: input.scheduledDate } : {}),
    ...(input.scheduledSlot !== undefined ? { scheduledSlot: input.scheduledSlot } : {}),
    ...(input.scheduledStartMin !== undefined ? { scheduledStartMin: input.scheduledStartMin } : {}),
    ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
    ...(input.durationMin !== undefined ? { durationMin: input.durationMin } : {}),
    ...(input.recurrenceRule !== undefined ? { recurrenceRule: input.recurrenceRule } : {}),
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
      if (direct) return direct;
    } else {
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
  }
  return (
    queryClient.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(date))?.document ??
    null
  );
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
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    ...(input.scheduledDate !== undefined ? { scheduledDate: input.scheduledDate } : {}),
    ...(input.scheduledSlot !== undefined ? { scheduledSlot: input.scheduledSlot } : {}),
    ...(input.scheduledStartMin !== undefined ? { scheduledStartMin: input.scheduledStartMin } : {}),
    ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
    ...(input.durationMin !== undefined ? { durationMin: input.durationMin } : {}),
    ...(input.recurrenceRule !== undefined ? { recurrenceRule: input.recurrenceRule } : {}),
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
      const resolvedDocId = targetDoc?.id ?? vars.documentId ?? null;
      const existingNodes =
        resolvedDocId && replicaStore
          ? await readReplicaOutlineNodes(replicaStore, resolvedDocId)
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
          return doc ? { document: doc, nodes: nextNodes, created: prev?.created ?? false } : prev;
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
