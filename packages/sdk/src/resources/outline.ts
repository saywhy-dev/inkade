import type {
  BatchOutlineNodesRequestInput,
  BatchOutlineNodesResult,
  CreateMirrorNodeInput,
  CreateOutlineNodeInput,
  DocumentId,
  MoveOutlineNodeInput,
  OutlineNode,
  OutlineNodeId,
  UpdateOutlineNodeInput,
} from "@inkade/core";
import {
  BATCH_OUTLINE_NODES_ENDPOINT,
  CREATE_OUTLINE_NODE_ENDPOINT,
  DELETE_OUTLINE_NODE_ENDPOINT,
  LIST_DOCUMENT_NODES_ENDPOINT,
  MIRROR_OUTLINE_NODE_ENDPOINT,
  MOVE_OUTLINE_NODE_ENDPOINT,
  PROMOTE_OUTLINE_NODE_ENDPOINT,
  ROLLOVER_OUTLINE_NODES_ENDPOINT,
  SEARCH_OUTLINE_NODES_ENDPOINT,
  UPDATE_OUTLINE_NODE_ENDPOINT,
  type CreateMirrorNodeResponse as CoreCreateMirrorNodeResponse,
  type OutlineBatchRequestOptions as CoreOutlineBatchRequestOptions,
  type PromoteOutlineNodeInput as CorePromoteOutlineNodeInput,
  type PromoteOutlineNodeResponse as CorePromoteOutlineNodeResponse,
  type WorkspaceOutlineNodeMatchDto as CoreWorkspaceOutlineNodeMatchDto,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export type PromoteOutlineNodeInput = CorePromoteOutlineNodeInput;

export type PromoteOutlineNodeResponse = CorePromoteOutlineNodeResponse;

export type CreateMirrorNodeResponse = CoreCreateMirrorNodeResponse;

export type WorkspaceOutlineNodeMatchDto = CoreWorkspaceOutlineNodeMatchDto;

export type OutlineBatchRequestOptions = CoreOutlineBatchRequestOptions;

/**
 * `batchOutlineNodesInputSchema` hard-caps a batch at 500 operations server-side; stay well under it
 * so retries and boundary cases never trip the schema.
 */
export const MAX_OUTLINE_BATCH_OPS = 450;

/** What the server already committed before a later chunk failed (nothing is rolled back). */
export interface OutlineBatchPartialResult {
  readonly documentId: DocumentId | null;
  readonly tempIdMap: Readonly<Record<string, OutlineNodeId>>;
  readonly created: readonly OutlineNode[];
  readonly updated: readonly OutlineNode[];
  readonly moved: readonly OutlineNode[];
  readonly deletedIds: readonly OutlineNodeId[];
  readonly nodes: readonly OutlineNode[];
}

/** Thrown when a chunk of a chunked outline batch fails, carrying everything already committed. */
export class OutlineBatchChunkError extends Error {
  readonly partialResult: OutlineBatchPartialResult;
  readonly failedChunkIndex: number;
  readonly totalChunks: number;
  readonly operationCount: number;

  constructor(
    message: string,
    options: {
      readonly cause: unknown;
      readonly partialResult: OutlineBatchPartialResult;
      readonly failedChunkIndex: number;
      readonly totalChunks: number;
      readonly operationCount: number;
    },
  ) {
    super(message, { cause: options.cause });
    this.name = "OutlineBatchChunkError";
    this.partialResult = options.partialResult;
    this.failedChunkIndex = options.failedChunkIndex;
    this.totalChunks = options.totalChunks;
    this.operationCount = options.operationCount;
  }
}

const OUTLINE_BATCH_REF_FIELDS = [
  "nodeId",
  "parentNodeId",
  "afterNodeId",
  "beforeNodeId",
  "mirrorOfNodeId",
] as const;

function rewriteOutlineBatchOp(
  op: BatchOutlineNodesRequestInput["operations"][number],
  tempIdMap: Readonly<Record<string, OutlineNodeId>>,
): BatchOutlineNodesRequestInput["operations"][number] {
  const rewritten: Record<string, unknown> = { ...op };
  for (const key of OUTLINE_BATCH_REF_FIELDS) {
    const ref = rewritten[key];
    if (typeof ref === "string") {
      rewritten[key] = tempIdMap[ref] ?? ref;
    }
  }
  return rewritten as BatchOutlineNodesRequestInput["operations"][number];
}

function requestOutlineBatch(
  transport: InkadeHttpTransport,
  input: BatchOutlineNodesRequestInput,
  options?: OutlineBatchRequestOptions,
): Promise<BatchOutlineNodesResult> {
  return transport.requestContract(
    BATCH_OUTLINE_NODES_ENDPOINT,
    { body: input },
    options?.keepalive ? { keepalive: true } : undefined,
  );
}

async function executeOutlineBatch(
  transport: InkadeHttpTransport,
  input: BatchOutlineNodesRequestInput,
  options?: OutlineBatchRequestOptions,
): Promise<BatchOutlineNodesResult> {
  const operations = input.operations;
  if (operations.length <= MAX_OUTLINE_BATCH_OPS) {
    return requestOutlineBatch(transport, input, options);
  }

  const chunks: BatchOutlineNodesRequestInput["operations"][] = [];
  for (let i = 0; i < operations.length; i += MAX_OUTLINE_BATCH_OPS) {
    chunks.push(operations.slice(i, i + MAX_OUTLINE_BATCH_OPS));
  }

  const tempIdMap: Record<string, OutlineNodeId> = {};
  const created: OutlineNode[] = [];
  const updated: OutlineNode[] = [];
  const moved: OutlineNode[] = [];
  const deletedIds: OutlineNodeId[] = [];
  let documentId: DocumentId | null = null;
  let nodes: readonly OutlineNode[] = [];

  for (const [chunkIndex, chunk] of chunks.entries()) {
    const chunkInput: BatchOutlineNodesRequestInput = {
      ...(input.documentId !== undefined ? { documentId: input.documentId } : {}),
      operations: chunk.map((op) => rewriteOutlineBatchOp(op, tempIdMap)),
    };
    try {
      const result = await requestOutlineBatch(transport, chunkInput, options);
      documentId = result.documentId;
      Object.assign(tempIdMap, result.tempIdMap);
      created.push(...result.created);
      updated.push(...result.updated);
      moved.push(...result.moved);
      deletedIds.push(...result.deletedIds);
      nodes = result.nodes;
    } catch (error) {
      throw new OutlineBatchChunkError(
        `Outline batch chunk ${chunkIndex + 1}/${chunks.length} failed after ${chunkIndex * MAX_OUTLINE_BATCH_OPS} committed operations`,
        {
          cause: error,
          failedChunkIndex: chunkIndex,
          totalChunks: chunks.length,
          operationCount: operations.length,
          partialResult: { documentId, tempIdMap, created, updated, moved, deletedIds, nodes },
        },
      );
    }
  }

  if (!documentId) {
    throw new Error("Outline batch chunking completed without a document id");
  }

  return {
    documentId,
    tempIdMap,
    created,
    updated,
    moved,
    deletedIds,
    nodes,
  };
}

export interface OutlineNodesResource {
  list(documentId: DocumentId): Promise<readonly OutlineNode[]>;
  search(query: string, limit?: number): Promise<readonly WorkspaceOutlineNodeMatchDto[]>;
  batch(
    input: BatchOutlineNodesRequestInput,
    options?: OutlineBatchRequestOptions,
  ): Promise<BatchOutlineNodesResult>;
  create(input: CreateOutlineNodeInput): Promise<OutlineNode>;
  update(nodeId: OutlineNodeId, input: UpdateOutlineNodeInput): Promise<OutlineNode>;
  delete(nodeId: OutlineNodeId): Promise<readonly OutlineNode[]>;
  move(nodeId: OutlineNodeId, input: MoveOutlineNodeInput): Promise<OutlineNode>;
  rollover(fromDocumentId: DocumentId, toDocumentId: DocumentId): Promise<readonly OutlineNode[]>;
  promote(nodeId: OutlineNodeId, input: PromoteOutlineNodeInput): Promise<PromoteOutlineNodeResponse>;
  mirror(nodeId: OutlineNodeId, input: CreateMirrorNodeInput): Promise<CreateMirrorNodeResponse>;
}

export function createOutlineNodesResource(transport: InkadeHttpTransport): OutlineNodesResource {
  return {
    async list(documentId) {
      const res = await transport.requestContract(LIST_DOCUMENT_NODES_ENDPOINT, {
        params: { id: documentId },
      });
      return res.nodes;
    },

    async search(query, limit) {
      const res = await transport.requestContract(SEARCH_OUTLINE_NODES_ENDPOINT, {
        query: { q: query, limit },
      });
      return res.matches;
    },

    batch: (input, options) => executeOutlineBatch(transport, input, options),

    async create(input) {
      const res = await transport.requestContract(CREATE_OUTLINE_NODE_ENDPOINT, {
        body: {
          parentNodeId: null,
          checked: null,
          collapsed: false,
          authorType: "human",
          ...input,
        },
      });
      return res.node;
    },

    async update(nodeId, input) {
      const res = await transport.requestContract(UPDATE_OUTLINE_NODE_ENDPOINT, {
        params: { id: nodeId },
        body: input,
      });
      return res.node;
    },

    async delete(nodeId) {
      const res = await transport.requestContract(DELETE_OUTLINE_NODE_ENDPOINT, {
        params: { id: nodeId },
      });
      return res.deleted;
    },

    async move(nodeId, input) {
      const res = await transport.requestContract(MOVE_OUTLINE_NODE_ENDPOINT, {
        params: { id: nodeId },
        body: input,
      });
      return res.node;
    },

    async rollover(fromDocumentId, toDocumentId) {
      const res = await transport.requestContract(ROLLOVER_OUTLINE_NODES_ENDPOINT, {
        body: { fromDocumentId, toDocumentId },
      });
      return res.nodes;
    },

    promote(nodeId, input) {
      return transport.requestContract(PROMOTE_OUTLINE_NODE_ENDPOINT, {
        params: { id: nodeId },
        body: input,
      });
    },

    mirror(nodeId, input) {
      return transport.requestContract(MIRROR_OUTLINE_NODE_ENDPOINT, {
        params: { id: nodeId },
        body: input,
      });
    },
  };
}
