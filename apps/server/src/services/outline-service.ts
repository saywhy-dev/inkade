import type {
  BatchOutlineNodesInput,
  BatchOutlineNodesRequestInput,
  BatchOutlineNodesResult,
  CreateMirrorNodeInput,
  CreateOutlineNodeInput,
  DocumentId,
  MoveOutlineNodeInput,
  OutlineNode,
  OutlineNodeId,
  RevisionId,
  UpdateOutlineNodeInput,
  UpdateOutlineNodeResult,
} from "@inkade/core";
import type { OutlineRevisionRestoreResult } from "./outline/tx-helpers.ts";
import type { DailyOutlineOptions } from "./outline/daily.ts";
import type {
  PaginatedWorkspaceOutlineNodeMatches,
  WorkspaceOutlineNodeMatch,
} from "./outline/types.ts";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import {
  batchMutateOp,
  restoreRevisionSnapshotOp,
  rolloverUncheckedNodesOp,
} from "./outline/batch.ts";
import {
  assertDailyOutlineWriteAccessOp,
  getDailyOutlineOp,
  getOrCreateDailyOutlineOp,
} from "./outline/daily.ts";
import {
  moveNodeOp,
  softDeleteNodeOp,
  updateNodeWithResultOp,
} from "./outline/mutations.ts";
import {
  createMirrorNodeOp,
  createNodeOp,
  listNodesOp,
  searchWorkspaceNodesOp,
  searchWorkspaceNodesPageOp,
} from "./outline/node-ops.ts";
import type {
  DailyOutlineResult,
  OutlineServiceDeps,
  OutlineServiceKernel,
} from "./outline/types.ts";

export type { DailyOutlineResult, OutlineServiceDeps, OutlineServiceKernel };

export interface OutlineServiceOptions {
  readonly auditService?: AuditService | undefined;
  readonly onDocumentChanged?:
    | ((workspaceId: Principal["workspaceId"], documentId: DocumentId) => void)
    | undefined;
  readonly onOutlineWriteWake?: OutlineServiceDeps["onOutlineWriteWake"] | undefined;
}

/**
 * Pure V2 structural outline service for bullet trees, embedded EntityRefs, mirrors, daily
 * journals, batch mutations, and revision snapshots — decoupled from legacy task-in-outline fields.
 */
export class OutlineService {
  private readonly deps: OutlineServiceDeps;

  constructor(
    kernel: OutlineServiceKernel,
    sseHub: SseHub,
    options?: OutlineServiceOptions,
  ) {
    this.deps = {
      kernel,
      sseHub,
      onDocumentChanged: options?.onDocumentChanged,
      onOutlineWriteWake: options?.onOutlineWriteWake,
      auditService: options?.auditService,
    };
  }

  getDailyOutline(principal: Principal, dailyDate: string): Promise<DailyOutlineResult> {
    return getDailyOutlineOp(this.deps, principal, dailyDate);
  }

  getOrCreateDailyOutline(
    principal: Principal,
    dailyDate: string,
    ctx?: ExecutionContext,
    options?: DailyOutlineOptions,
  ): Promise<DailyOutlineResult> {
    return getOrCreateDailyOutlineOp(this.deps, principal, dailyDate, undefined, ctx, options);
  }

  assertDailyWriteAccess(principal: Principal, dailyDate: string): Promise<void> {
    return assertDailyOutlineWriteAccessOp(this.deps, principal, dailyDate);
  }

  listNodes(principal: Principal, documentId: DocumentId): Promise<readonly OutlineNode[]> {
    return listNodesOp(this.deps, principal, documentId);
  }

  createNode(
    principal: Principal,
    input: CreateOutlineNodeInput,
    ctx?: ExecutionContext,
  ): Promise<OutlineNode> {
    return createNodeOp(this.deps, principal, input, ctx);
  }

  createMirrorNode(
    principal: Principal,
    sourceNodeId: OutlineNodeId,
    input: CreateMirrorNodeInput,
    ctx?: ExecutionContext,
  ): Promise<{
    readonly node: OutlineNode;
    readonly canonicalSourceNodeId: OutlineNodeId;
    readonly sourceDocumentId: DocumentId;
  }> {
    return createMirrorNodeOp(this.deps, principal, sourceNodeId, input, ctx);
  }

  searchWorkspaceNodes(
    principal: Principal,
    query: string,
    limit = 20,
  ): Promise<readonly WorkspaceOutlineNodeMatch[]> {
    return searchWorkspaceNodesOp(this.deps, principal, query, limit);
  }

  searchWorkspaceNodesPage(
    principal: Principal,
    query: string,
    options?: { readonly limit?: number | undefined; readonly cursor?: string | undefined },
  ): Promise<PaginatedWorkspaceOutlineNodeMatches> {
    return searchWorkspaceNodesPageOp(this.deps, principal, query, options);
  }

  async updateNode(
    principal: Principal,
    nodeId: OutlineNodeId,
    input: UpdateOutlineNodeInput,
    documentIdHint?: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<OutlineNode> {
    const res = await this.updateNodeWithResult(
      principal,
      nodeId,
      input,
      documentIdHint,
      ctx,
    );
    return res.node;
  }

  updateNodeWithResult(
    principal: Principal,
    nodeId: OutlineNodeId,
    input: UpdateOutlineNodeInput,
    documentIdHint?: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<UpdateOutlineNodeResult> {
    return updateNodeWithResultOp(
      this.deps,
      principal,
      nodeId,
      input,
      documentIdHint,
      ctx,
    );
  }

  moveNode(
    principal: Principal,
    nodeId: OutlineNodeId,
    input: MoveOutlineNodeInput,
    documentIdHint?: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<OutlineNode> {
    return moveNodeOp(this.deps, principal, nodeId, input, documentIdHint, ctx);
  }

  softDeleteNode(
    principal: Principal,
    nodeId: OutlineNodeId,
    documentIdHint?: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<readonly OutlineNode[]> {
    return softDeleteNodeOp(this.deps, principal, nodeId, documentIdHint, ctx);
  }

  rolloverUncheckedNodes(
    principal: Principal,
    fromDocumentId: DocumentId,
    toDocumentId: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<readonly OutlineNode[]> {
    return rolloverUncheckedNodesOp(
      this.deps,
      principal,
      fromDocumentId,
      toDocumentId,
      ctx,
    );
  }

  batchMutate(
    principal: Principal,
    input: BatchOutlineNodesInput | BatchOutlineNodesRequestInput,
    ctx?: ExecutionContext,
  ): Promise<BatchOutlineNodesResult> {
    return batchMutateOp(this.deps, principal, input, ctx);
  }

  restoreRevisionSnapshot(
    principal: Principal,
    documentId: DocumentId,
    targetRevisionId: RevisionId,
    changeSummary?: string,
    options?: {
      readonly suppressSse?: boolean | undefined;
      readonly expectedVersion?: number | undefined;
      readonly ctx?: ExecutionContext | undefined;
    },
  ): Promise<OutlineRevisionRestoreResult> {
    return restoreRevisionSnapshotOp(
      this.deps,
      principal,
      documentId,
      targetRevisionId,
      changeSummary,
      options,
    );
  }
}
