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
  WorkspaceId,
} from "@inkade/core";
import type { OutlineRevisionRestoreResult, WorkspaceOutlineNodeMatch } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import {
  batchMutateOp,
  restoreRevisionSnapshotOp,
  rolloverUncheckedNodesOp,
} from "./outline/batch.ts";
import { getDailyOutlineOp, getOrCreateDailyOutlineOp } from "./outline/daily.ts";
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
} from "./outline/node-ops.ts";
import type {
  DailyOutlineResult,
  OutlineServiceDeps,
  OutlineServiceRepos,
} from "./outline/types.ts";
import type { WakeService } from "./wake-service.ts";

export type { DailyOutlineResult, OutlineServiceRepos };

export class OutlineService {
  private readonly deps: OutlineServiceDeps;

  constructor(
    repos: OutlineServiceRepos,
    sseHub: SseHub,
    onDocumentChanged?: (workspaceId: WorkspaceId, documentId: DocumentId) => void,
    auditService?: AuditService,
    wakeService?: WakeService,
  ) {
    this.deps = { repos, sseHub, onDocumentChanged, auditService, wakeService };
  }

  async getDailyOutline(
    principal: Principal,
    dailyDate: string,
  ): Promise<DailyOutlineResult> {
    return getDailyOutlineOp(this.deps, principal, dailyDate);
  }

  async getOrCreateDailyOutline(
    principal: Principal,
    dailyDate: string,
    ctx?: ExecutionContext,
  ): Promise<DailyOutlineResult> {
    return getOrCreateDailyOutlineOp(this.deps, principal, dailyDate, undefined, ctx);
  }

  async listNodes(principal: Principal, documentId: DocumentId): Promise<readonly OutlineNode[]> {
    return listNodesOp(this.deps, principal, documentId);
  }

  async createNode(
    principal: Principal,
    input: CreateOutlineNodeInput,
    ctx?: ExecutionContext,
  ): Promise<OutlineNode> {
    return createNodeOp(this.deps, principal, input, ctx);
  }

  async createMirrorNode(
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

  async searchWorkspaceNodes(
    principal: Principal,
    query: string,
    limit = 20,
  ): Promise<readonly WorkspaceOutlineNodeMatch[]> {
    return searchWorkspaceNodesOp(this.deps, principal, query, limit);
  }

  async updateNode(
    principal: Principal,
    nodeId: OutlineNodeId,
    input: UpdateOutlineNodeInput,
    documentIdHint?: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<OutlineNode> {
    const result = await updateNodeWithResultOp(
      this.deps,
      principal,
      nodeId,
      input,
      documentIdHint,
      ctx,
    );
    return result.node;
  }

  async updateNodeWithResult(
    principal: Principal,
    nodeId: OutlineNodeId,
    input: UpdateOutlineNodeInput,
    documentIdHint?: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<UpdateOutlineNodeResult> {
    return updateNodeWithResultOp(this.deps, principal, nodeId, input, documentIdHint, ctx);
  }

  async moveNode(
    principal: Principal,
    nodeId: OutlineNodeId,
    input: MoveOutlineNodeInput,
    documentIdHint?: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<OutlineNode> {
    return moveNodeOp(this.deps, principal, nodeId, input, documentIdHint, ctx);
  }

  async softDeleteNode(
    principal: Principal,
    nodeId: OutlineNodeId,
    documentIdHint?: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<readonly OutlineNode[]> {
    return softDeleteNodeOp(this.deps, principal, nodeId, documentIdHint, ctx);
  }

  async rolloverUncheckedNodes(
    principal: Principal,
    fromDocumentId: DocumentId,
    toDocumentId: DocumentId,
  ): Promise<readonly OutlineNode[]> {
    return rolloverUncheckedNodesOp(this.deps, principal, fromDocumentId, toDocumentId);
  }

  async batchMutate(
    principal: Principal,
    input: BatchOutlineNodesInput | BatchOutlineNodesRequestInput,
    ctx?: ExecutionContext,
  ): Promise<BatchOutlineNodesResult> {
    return batchMutateOp(this.deps, principal, input, ctx);
  }

  async restoreRevisionSnapshot(
    principal: Principal,
    documentId: DocumentId,
    targetRevisionId: RevisionId,
    changeSummary?: string,
    options?: { readonly suppressSse?: boolean | undefined },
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
