import { InkadeError } from "@inkade/core";
import type {
  BatchTriageDocumentsInput,
  BatchTriageDocumentsResponse,
  CreateDocumentInput,
  DocumentId,
  DocumentRecord,
  DocumentRevision,
  DocumentSummary,
  EntityLinkRecord,
  HandoffDocumentInput,
  HandoffDocumentResponse,
  OutlineNodeId,
  PaginatedDocumentListResponse,
  ParsedMarkdownDocument,
  PatchDocumentSectionInput,
  PropertySchemaValidationResult,
  RevisionDiffResult,
  ScaffoldDocumentInput,
  SpaceId,
  UpdateDocumentInput,
  WorkspaceId,
} from "@inkade/core";
import type { ListDocumentsOptions, ListRevisionsOptions } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import {
  prepareDocumentUpdateWrite,
  type PreparedDocumentUpdate,
} from "../application/pre-write-guards.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import {
  batchTriageDocumentsOp,
  commitBatchTriageDocumentsOp,
  prepareBatchTriageDocumentsOp,
  type PreparedBatchTriageDocuments,
} from "./document/batch-triage.ts";
import { createDocumentInternalOp, scaffoldDocumentOp } from "./document/create.ts";
import {
  cleanupPurgedResourcesAfterCommitOp,
  hardDeleteDocumentOp,
  markAgentUpdateReadOp,
  purgeDocumentWithinTxOp,
  restoreDocumentOp,
  trashDocumentOp,
} from "./document/lifecycle.ts";
import { linkDocumentTargetOp, listBacklinksOp, promoteOutlineSubtreeToArticleOp } from "./document/links-and-promote.ts";
import { handoffDocumentOp } from "./document/handoff.ts";
import {
  patchDocumentSectionOp,
  preparePatchDocumentSectionOp,
  type PreparedPatchSection,
} from "./document/patch-section.ts";
import {
  getRevisionDiffOp,
  listRevisionsOp,
  listRevisionsPageOp,
  prepareRestoreRevisionOp,
  restoreRevisionOp,
  type PreparedRestoreRevision,
  type RestoreRevisionOptions,
} from "./document/revisions.ts";
import {
  attestOwnerDocumentOp,
  getDocumentOp,
  getSchemaValidationHintsOp,
  listDocumentsOp,
  listDocumentsPageOp,
} from "./document/trust-and-props.ts";
import type {
  AttestOwnerDocumentInput,
  CreateOutlineNodeFn,
  DocumentCleanupDeps,
  DocumentServiceDeps,
  DocumentServiceKernel,
  PromoteOutlineSubtreeInput,
  PromoteOutlineSubtreeResult,
  PurgedDocumentResources,
  RestoreOutlineRevisionSnapshotFn,
} from "./document/types.ts";
import { buildScopeFilter, getAllWorkspaceSpaces } from "./scope-guard.ts";
import { updateDocumentOp, type VerifiedParsedDocument } from "./document/update.ts";
import type { LargeDocWorkerService } from "./large-doc-worker.ts";
import type { WakeService } from "./wake-service.ts";

export type {
  AttestOwnerDocumentInput,
  DocumentServiceKernel,
  PreparedBatchTriageDocuments,
  PreparedDocumentUpdate,
  PreparedPatchSection,
  PreparedRestoreRevision,
  PromoteOutlineSubtreeInput,
  PromoteOutlineSubtreeResult,
  PurgedDocumentResources,
  RestoreOutlineRevisionSnapshotFn,
  VerifiedParsedDocument,
};

export class DocumentService {
  private readonly deps: DocumentServiceDeps;

  constructor(
    kernel: DocumentServiceKernel,
    sseHub: SseHub,
    onDocumentChanged?: (workspaceId: WorkspaceId, documentId: DocumentId) => void,
    auditService?: AuditService,
    restoreOutlineRevisionSnapshot?: RestoreOutlineRevisionSnapshotFn,
    wakeService?: WakeService,
    cleanupDeps?: DocumentCleanupDeps,
    createOutlineNode?: CreateOutlineNodeFn,
    largeDocWorker?: LargeDocWorkerService,
  ) {
    this.deps = { kernel, sseHub, onDocumentChanged, auditService, restoreOutlineRevisionSnapshot, wakeService, cleanupDeps, createOutlineNode, largeDocWorker };
  }

  getSchemaValidationHints(principal: Principal, spaceId: SpaceId, properties: Readonly<Record<string, unknown>> | null | undefined): Promise<PropertySchemaValidationResult | null> {
    return getSchemaValidationHintsOp(this.deps, principal, spaceId, properties);
  }

  listDocuments(principal: Principal, options?: ListDocumentsOptions & { readonly q?: string | undefined }): Promise<readonly DocumentSummary[]> {
    return listDocumentsOp(this.deps, principal, options);
  }

  listDocumentsPage(principal: Principal, options?: ListDocumentsOptions & { readonly q?: string | undefined }): Promise<PaginatedDocumentListResponse> {
    return listDocumentsPageOp(this.deps, principal, options);
  }

  getDocument(principal: Principal, documentId: DocumentId): Promise<DocumentRecord> {
    return getDocumentOp(this.deps, principal, documentId);
  }

  /**
   * Exact, scope-pushed active slug lookup inside one workspace (and optional space).
   * Returns at most 2 records so callers can distinguish 0 / 1 / ambiguous matches cleanly.
   */
  async findActiveDocumentsBySlug(
    principal: Principal,
    slug: string,
    spaceId?: SpaceId,
  ): Promise<readonly DocumentRecord[]> {
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    const scopeFilter = buildScopeFilter(principal, allSpaces);
    if (scopeFilter.isEmpty) {
      return [];
    }
    return this.deps.kernel.proseTree.findActiveDocumentsBySlug(principal.workspaceId, slug, {
      ...(spaceId !== undefined ? { spaceId } : {}),
      scopeFilter,
      limit: 2,
    });
  }

  createDocument(
    principal: Principal,
    input: CreateDocumentInput,
    ctx?: ExecutionContext,
    parsedDocument?: ParsedMarkdownDocument,
  ): Promise<DocumentRecord> {
    return createDocumentInternalOp(
      this.deps,
      principal,
      input,
      parsedDocument !== undefined ? { parsedDocument } : undefined,
      ctx,
    );
  }

  attestOwnerDocument(
    principal: Principal,
    documentId: DocumentId,
    input?: AttestOwnerDocumentInput,
    ctx?: ExecutionContext,
  ): Promise<DocumentRecord> {
    return attestOwnerDocumentOp(this.deps, principal, documentId, input, ctx);
  }

  scaffoldDocument(principal: Principal, rawInput: ScaffoldDocumentInput, ctx?: ExecutionContext): Promise<DocumentRecord> {
    return scaffoldDocumentOp(this.deps, principal, rawInput, ctx);
  }

  async prepareUpdateDocument(
    principal: Principal,
    documentId: DocumentId,
    input: UpdateDocumentInput,
    preparedMarkdown?: VerifiedParsedDocument,
  ): Promise<PreparedDocumentUpdate> {
    if (
      input.contentMarkdown !== undefined &&
      preparedMarkdown !== undefined &&
      preparedMarkdown.markdown !== input.contentMarkdown
    ) {
      throw new InkadeError(
        "INTERNAL_ERROR",
        "Prepared parsedDocument does not match input.contentMarkdown",
      );
    }
    const current = await this.deps.kernel.proseTree.getDocumentById(
      principal.workspaceId,
      documentId,
    );
    if (!current) {
      throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
    }
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    return prepareDocumentUpdateWrite(
      this.deps.kernel,
      principal,
      current,
      {
        ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
        ...(input.tags !== undefined ? { tags: input.tags } : {}),
        ...(input.contentMarkdown !== undefined
          ? { contentMarkdown: input.contentMarkdown }
          : {}),
        ...(input.properties !== undefined ? { properties: input.properties } : {}),
        ...(input.sourceUrl !== undefined ? { sourceUrl: input.sourceUrl } : {}),
        ...(input.sourceMeta !== undefined ? { sourceMeta: input.sourceMeta } : {}),
        ...(preparedMarkdown !== undefined ? { parsedMarkdown: preparedMarkdown } : {}),
      },
      allSpaces,
    );
  }

  async updateDocument(
    principal: Principal,
    documentId: DocumentId,
    input: UpdateDocumentInput,
    ctx?: ExecutionContext,
    preparedMarkdown?: VerifiedParsedDocument,
    preparedUpdate?: PreparedDocumentUpdate,
  ): Promise<DocumentRecord> {
    const resolvedPrepared =
      preparedUpdate ??
      (await this.prepareUpdateDocument(principal, documentId, input, preparedMarkdown));
    return updateDocumentOp(
      this.deps,
      principal,
      documentId,
      input,
      resolvedPrepared,
      ctx,
    );
  }

  prepareBatchTriageDocuments(principal: Principal, input: BatchTriageDocumentsInput): Promise<PreparedBatchTriageDocuments> {
    return prepareBatchTriageDocumentsOp(this.deps, principal, input);
  }

  commitBatchTriageDocuments(principal: Principal, prepared: PreparedBatchTriageDocuments, ctx?: ExecutionContext): Promise<BatchTriageDocumentsResponse> {
    return commitBatchTriageDocumentsOp(this.deps, principal, prepared, ctx);
  }

  batchTriageDocuments(principal: Principal, input: BatchTriageDocumentsInput, ctx?: ExecutionContext): Promise<BatchTriageDocumentsResponse> {
    return batchTriageDocumentsOp(this.deps, principal, input, ctx);
  }

  preparePatchDocumentSection(
    principal: Principal,
    documentId: DocumentId,
    input: PatchDocumentSectionInput,
  ): Promise<PreparedPatchSection | undefined> {
    return preparePatchDocumentSectionOp(this.deps, principal, documentId, input);
  }

  patchDocumentSection(
    principal: Principal,
    documentId: DocumentId,
    input: PatchDocumentSectionInput,
    ctx?: ExecutionContext,
    prepared?: PreparedPatchSection,
  ): Promise<DocumentRecord> {
    return patchDocumentSectionOp(this.deps, principal, documentId, input, ctx, prepared);
  }

  trashDocument(principal: Principal, documentId: DocumentId, ctx?: ExecutionContext): Promise<DocumentRecord> {
    return trashDocumentOp(this.deps, principal, documentId, ctx);
  }

  restoreDocument(principal: Principal, documentId: DocumentId, ctx?: ExecutionContext): Promise<DocumentRecord> {
    return restoreDocumentOp(this.deps, principal, documentId, ctx);
  }

  purgeDocumentWithinTx(workspaceId: WorkspaceId, documentId: DocumentId): Promise<PurgedDocumentResources> {
    return purgeDocumentWithinTxOp(this.deps, workspaceId, documentId);
  }

  cleanupPurgedResourcesAfterCommit(purgedList: readonly PurgedDocumentResources[]): Promise<void> {
    return cleanupPurgedResourcesAfterCommitOp(this.deps, purgedList);
  }

  hardDeleteDocument(
    principal: Principal,
    documentId: DocumentId,
    expectedTrashGeneration: string,
    ctx?: ExecutionContext,
  ): Promise<void> {
    return hardDeleteDocumentOp(this.deps, principal, documentId, expectedTrashGeneration, ctx);
  }

  markAgentUpdateRead(principal: Principal, documentId: DocumentId, ctx?: ExecutionContext): Promise<DocumentRecord> {
    return markAgentUpdateReadOp(this.deps, principal, documentId, ctx);
  }

  listRevisions(
    principal: Principal,
    documentId: DocumentId,
    options?: ListRevisionsOptions,
  ): Promise<readonly DocumentRevision[]> {
    return listRevisionsOp(this.deps, principal, documentId, options);
  }

  listRevisionsPage(
    principal: Principal,
    documentId: DocumentId,
    options?: ListRevisionsOptions,
  ): Promise<{
    readonly revisions: readonly DocumentRevision[];
    readonly total: number;
    readonly hasMore: boolean;
    readonly nextCursor: string | null;
  }> {
    return listRevisionsPageOp(this.deps, principal, documentId, options);
  }

  getRevisionDiff(
    principal: Principal,
    documentId: DocumentId,
    fromVersion: number,
    toVersion: number,
  ): Promise<{ readonly documentId: DocumentId; readonly fromVersion: number; readonly toVersion: number; readonly diff: RevisionDiffResult }> {
    return getRevisionDiffOp(this.deps, principal, documentId, fromVersion, toVersion);
  }

  prepareRestoreRevision(
    principal: Principal,
    documentId: DocumentId,
    targetVersion: number,
  ): Promise<PreparedRestoreRevision | undefined> {
    return prepareRestoreRevisionOp(this.deps, principal, documentId, targetVersion);
  }

  restoreRevision(
    principal: Principal,
    documentId: DocumentId,
    targetVersion: number,
    optionsOrCtx?: ExecutionContext | RestoreRevisionOptions,
  ): Promise<DocumentRecord> {
    return restoreRevisionOp(this.deps, principal, documentId, targetVersion, optionsOrCtx);
  }

  listBacklinks(principal: Principal, documentId: DocumentId): Promise<readonly EntityLinkRecord[]> {
    return listBacklinksOp(this.deps, principal, documentId);
  }

  promoteOutlineSubtreeToArticle(
    principal: Principal,
    nodeId: OutlineNodeId,
    input: PromoteOutlineSubtreeInput,
    ctx?: ExecutionContext,
  ): Promise<PromoteOutlineSubtreeResult> {
    return promoteOutlineSubtreeToArticleOp(this.deps, principal, nodeId, input, ctx);
  }

  linkDocumentTarget(
    principal: Principal,
    sourceDocumentId: DocumentId,
    targetDocumentId: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<{ readonly document: DocumentRecord; readonly linked: boolean; readonly alreadyLinked: boolean; readonly createdNodeId: OutlineNodeId | null }> {
    return linkDocumentTargetOp(this.deps, principal, sourceDocumentId, targetDocumentId, ctx);
  }

  handoffDocument(
    principal: Principal,
    documentId: DocumentId,
    input: HandoffDocumentInput,
    ctx?: ExecutionContext,
  ): Promise<HandoffDocumentResponse> {
    return handoffDocumentOp(this.deps, principal, documentId, input, ctx);
  }
}
