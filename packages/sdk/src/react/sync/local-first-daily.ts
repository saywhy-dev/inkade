import { useMutation, useQueryClient, type QueryClient, type UseMutationResult } from "@tanstack/react-query";
import type {
  CreateOutlineNodeInput,
  DocumentId,
  DocumentRecord,
  OutlineNode,
  OutlineNodeId,
  SpaceId,
  SyncDailyAppendInput,
} from "@inkade/core";
import {
  asSpaceId,
  createClientDeterministicId,
  DOCUMENT_KINDS,
  stripMarkdownToExcerpt,
  ID_PREFIXES,
  isPlainRecord,
  stripMarkdownToPlainText,
  ACTOR_TYPES,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
} from "@inkade/core/pure";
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
  pushQueuedState,
  removeQueuedState,
  resolveWorkspaceId,
  rollbackQuerySnapshots,
  shiftQueuedState,
  type QuerySnapshotEntry,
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
        direct.kind === DOCUMENT_KINDS.byKey.Outline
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
        entity.data.kind === DOCUMENT_KINDS.byKey.Outline
      ) {
        return readReplicaDocument(replicaStore, entity.data.id);
      }
    }
  }
  const cachedDoc =
    queryClient.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(date))?.document ??
    null;
  return cachedDoc && cachedDoc.dailyDate === date && cachedDoc.trashedAt === null && cachedDoc.kind === DOCUMENT_KINDS.byKey.Outline
    ? cachedDoc
    : null;
}

async function resolveDailySpaceId(replicaStore: LocalReplicaStore): Promise<SpaceId> {
  const spaces = await readReplicaSpaces(replicaStore);
  const preferred =
    spaces.find((s) => s.slug === "daily") ??
    spaces.find((s) => s.defaultKind === DOCUMENT_KINDS.byKey.Outline) ??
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
    contentText: stripMarkdownToPlainText(input.contentMarkdown),
    noteMarkdown: input.noteMarkdown !== undefined ? input.noteMarkdown : "",
    noteText: input.noteMarkdown ? stripMarkdownToPlainText(input.noteMarkdown) : "",
    checked: input.checked ?? null,
    collapsed: input.collapsed ?? false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: input.embeddedEntity ?? null,
    createdAt: nowIso,
    updatedAt: nowIso,
    deletedAt: null,
  };
}

interface DailyAppendSharedState {
  readonly nodeId: OutlineNodeId;
  readonly placeholderId: DocumentId;
  readonly nowIso: string;
}

const dailyAppendSharedMap = new WeakMap<
  LocalFirstDailyAppendInput,
  DailyAppendSharedState[]
>();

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
    onMutate: (vars, mutCtx) => {
      if (!syncCtx?.engine) {
        return options?.onMutate?.(vars, mutCtx);
      }
      const nodeId = vars.nodeId ?? createClientDeterministicId(ID_PREFIXES.outlineNode);
      const placeholderId = createClientDeterministicId(ID_PREFIXES.document);
      const nowIso = new Date().toISOString();
      const shared: DailyAppendSharedState = { nodeId, placeholderId, nowIso };
      pushQueuedState(dailyAppendSharedMap, vars, shared);

      const dailyKey = inkadeQueryKeys.dailyOutline(vars.date);
      const cachedDaily = queryClient.getQueryData<DailyOutlineResponse>(dailyKey);
      const snapshots: QuerySnapshotEntry[] = [[dailyKey, cachedDaily]];

      // Graceful degradation: ONLY compute sibling orderKey & insert optimistically in `onMutate`
      // when `dailyOutline(date)` is already cached with its daily outline document. If uncached,
      // leave `dailyOutline(date)` untouched here so `mutationFn` reads replica safely without inventing
      // a bogus orderKey.
      const cachedDoc = cachedDaily?.document;
      if (
        cachedDaily &&
        cachedDoc &&
        cachedDoc.dailyDate === vars.date &&
        cachedDoc.trashedAt === null &&
        cachedDoc.kind === DOCUMENT_KINDS.byKey.Outline
      ) {
        const outlineKey = inkadeQueryKeys.outlineNodes(cachedDoc.id);
        const cachedOutline = queryClient.getQueryData<readonly OutlineNode[]>(outlineKey);
        snapshots.push([outlineKey, cachedOutline]);
        const baseNodes = (cachedOutline ?? cachedDaily.nodes).filter((n) => n.id !== nodeId);
        const parentNodeId = vars.input.parentNodeId ?? null;
        const orderKey = computeSiblingOrderKey(
          new Map(baseNodes.map((n) => [n.id, n])),
          parentNodeId,
          null,
          null,
          vars.input.orderKey,
        );
        const optimisticNode = buildOptimisticDailyNode({
          nodeId,
          documentId: cachedDoc.id,
          parentNodeId,
          orderKey,
          input: vars.input,
          nowIso,
        });
        const nextNodes = [...baseNodes, optimisticNode].sort(compareOrderKeyAndId);
        queryClient.setQueryData(outlineKey, nextNodes);
        queryClient.setQueryData<DailyOutlineResponse>(dailyKey, {
          ...cachedDaily,
          nodes: nextNodes,
        });
      }

      const userCtx = options?.onMutate?.(vars, mutCtx);
      return { snapshots, shared, userCtx };
    },
    mutationFn: async (vars): Promise<LocalFirstDailyAppendResult> => {
      const shared = shiftQueuedState(dailyAppendSharedMap, vars);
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
      const nodeId = shared?.nodeId ?? vars.nodeId ?? createClientDeterministicId(ID_PREFIXES.outlineNode);
      const nowIso = shared?.nowIso ?? new Date().toISOString();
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
        const placeholderId =
          shared?.placeholderId ?? createClientDeterministicId(ID_PREFIXES.document);
        placeholderDoc = {
          id: placeholderId,
          workspaceId,
          spaceId,
          kind: "outline",
          visibility: DOCUMENT_VISIBILITIES.byKey.User,
          trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
          ownerAttestedAt: null,
          ownerAttestedBy: null,
          ownerAttestedHash: null,
          triage: null,
          title: vars.date,
          icon: null,
          docStatus: null,
          slug: vars.date,
          dailyDate: vars.date,
          excerpt: stripMarkdownToExcerpt(vars.input.contentMarkdown),
          tags: [],
          sourceUrl: null,
          sourceMeta: null,
          properties: null,
          version: 1,
          pinned: false,
          unreadAgentUpdate: false,
          lastEditedByType: ACTOR_TYPES.byKey.Human,
          trashedAt: null,
          trashGeneration: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          contentMarkdown: "",
          contentText: "",
        };
      }
      const effectiveDoc = targetDoc ?? placeholderDoc;
      const resolvedDocId = effectiveDoc?.id ?? null;
      const rawExistingNodes =
        targetDoc && replicaStore
          ? await readReplicaOutlineNodes(replicaStore, targetDoc.id)
          : (queryClient.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(vars.date))
              ?.nodes ?? []);
      const existingNodes = rawExistingNodes.filter((n) => n.id !== nodeId);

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
      const entries =
        replicaStore && effectiveDoc && resolvedDocId
          ? [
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
                scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
                scopeRootId: resolvedDocId,
                version: null,
                updatedAt: nowIso,
              }),
            ]
          : [];

      const { record } = await syncCtx.engine.enqueueMutationWithProjection({
        op: {
          op: "daily.append",
          entityId: targetDoc?.id ?? `daily:${vars.date}`,
          date: vars.date,
          nodeId,
          input: vars.input,
        },
        ...(entries.length > 0 ? { projection: { puts: entries } } : {}),
      });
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
        | { readonly shared?: DailyAppendSharedState; readonly userCtx?: unknown }
        | undefined;
      removeQueuedState(dailyAppendSharedMap, vars, ctx?.shared);
      options?.onSettled?.(data, error, vars, ctx?.userCtx ?? context, mutCtx);
    },
  });
}
