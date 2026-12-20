import type {
  CreateOutlineNodeInput,
  DocumentId,
  DocumentRecord,
  OutlineNode,
  RevisionId,
  SpaceId,
  WorkspaceId,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import {
  publishDocumentEntityChanged,
  type EntityChange,
} from "../../realtime/entity-events.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { AuditService } from "../audit-service.ts";
import type { OutlineRevisionRestoreResult } from "../outline/tx-helpers.ts";
import type { LargeDocWorkerService } from "../large-doc-worker.ts";
import type { OramaIndexService } from "../orama-index-service.ts";
import type { WakeService } from "../wake-service.ts";

/**
 * The kernel slice the document service needs: prose-tree reads/writes and revisions, entity links
 * and property schemas, attachment companions, FTS/RAG side indexes, the space tree and one
 * transaction runner. Every member is always present on the kernel, so no capability is optional.
 */
export type DocumentServiceKernel = Pick<
  InkadeDbKernel,
  | "tx"
  | "proseTree"
  | "object"
  | "workspaceAuth"
  | "blob"
  | "work"
  | "searchRag"
  | "getCachedWorkspaceSpaces"
>;

export interface AttestOwnerDocumentInput {
  readonly expectedVersion?: number | undefined;
  readonly expectedContentHash?: string | undefined;
}

export interface PurgedDocumentResources {
  readonly workspaceId: WorkspaceId;
  readonly documentId: DocumentId;
  readonly storageKeys: readonly string[];
}

export type RestoreOutlineRevisionSnapshotFn = (
  principal: Principal,
  documentId: DocumentId,
  targetRevisionId: RevisionId,
  changeSummary?: string,
  options?: {
    readonly suppressSse?: boolean | undefined;
    readonly expectedVersion?: number | undefined;
    /** Outermost pipeline context; forwarded so the outline restore defers its effects too. */
    readonly ctx?: ExecutionContext | undefined;
  },
) => Promise<OutlineRevisionRestoreResult>;

export type CreateOutlineNodeFn = (
  principal: Principal,
  input: CreateOutlineNodeInput,
  ctx?: ExecutionContext,
) => Promise<OutlineNode>;

export interface PromoteOutlineSubtreeInput {
  readonly documentId?: DocumentId | undefined;
  readonly targetSpaceId: SpaceId;
  readonly title?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly keepLinkInNode?: boolean | undefined;
}

export interface PromoteOutlineSubtreeResult {
  readonly article: DocumentRecord;
  readonly updatedNode: OutlineNode | null;
}

export interface DocumentCleanupDeps {
  readonly oramaIndex?: OramaIndexService | undefined;
  readonly removeIndexedDocument?: ((workspaceId: WorkspaceId, documentId: DocumentId) => Promise<void>) | undefined;
  readonly deleteAttachmentBlobs?: ((keys: readonly string[]) => Promise<void>) | undefined;
}

export interface DocumentServiceDeps {
  readonly kernel: DocumentServiceKernel;
  readonly sseHub: SseHub;
  readonly onDocumentChanged?: ((workspaceId: WorkspaceId, documentId: DocumentId) => void) | undefined;
  readonly auditService?: AuditService | undefined;
  readonly restoreOutlineRevisionSnapshot?: RestoreOutlineRevisionSnapshotFn | undefined;
  readonly wakeService?: WakeService | undefined;
  readonly cleanupDeps?: DocumentCleanupDeps | undefined;
  readonly createOutlineNode?: CreateOutlineNodeFn | undefined;
  readonly largeDocWorker?: LargeDocWorkerService | undefined;
}

/**
 * Emits one document entity-change frame plus its semantic/vector reindex trigger.
 *
 * Inside a `CommandPipeline` (`ctx.postCommit` present) both effects are queued and fire only after
 * the outermost transaction commits, so a rolled-back write emits zero SSE frames and zero reindex
 * triggers. Direct service calls outside the pipeline keep the original synchronous behaviour.
 */
export function publishDocumentChangeAfterCommit(
  deps: Pick<DocumentServiceDeps, "sseHub" | "onDocumentChanged">,
  principal: Principal,
  doc: DocumentRecord,
  change: EntityChange,
  ctx?: ExecutionContext,
  options?: {
    readonly suppressSse?: boolean | undefined;
    readonly notifyDocumentChanged?: boolean | undefined;
  },
): void {
  const notifyDocumentChanged = options?.notifyDocumentChanged !== false;
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    if (options?.suppressSse !== true && ctx?.suppressSse !== true) {
      postCommit.enqueueSse(() => {
        publishDocumentEntityChanged(deps.sseHub, principal, doc, change);
      });
    }
    if (notifyDocumentChanged) {
      postCommit.enqueueDocumentIndex(principal.workspaceId, doc.id);
    }
    return;
  }
  if (options?.suppressSse !== true) {
    publishDocumentEntityChanged(deps.sseHub, principal, doc, change);
  }
  if (notifyDocumentChanged) {
    deps.onDocumentChanged?.(principal.workspaceId, doc.id);
  }
}
