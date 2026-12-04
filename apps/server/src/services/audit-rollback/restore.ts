import {
  buildCompactDiffPreview,
  type DocumentRecord,
  type RevisionId,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import type { AuditRollbackServiceDeps, RestoredDocumentOutcome } from "./contracts.ts";

/**
 * Rewinds exactly one document to `targetRevision` inside the caller's transaction and returns
 * the before/after revision ids plus the diff the rollback audit entry records. Outline documents
 * go through the outline snapshot restore (so node identities survive); every other kind goes
 * through the markdown revision restore.
 */
export async function restoreOneDocumentInTx(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  input: {
    readonly doc: DocumentRecord;
    readonly targetRevision: { readonly id: RevisionId; readonly version: number };
    readonly changeSummary: string;
    readonly suppressedCtx: ExecutionContext | undefined;
    readonly markAgentUpdateRead: boolean;
  },
): Promise<RestoredDocumentOutcome> {
  if (input.doc.kind === "outline") {
    const res = await deps.outlineService.restoreRevisionSnapshot(
      principal,
      input.doc.id,
      input.targetRevision.id,
      input.changeSummary,
      { suppressSse: true },
    );
    const restoredDoc = await settleAgentUpdateRead(
      deps,
      principal,
      res.document,
      input.markAgentUpdateRead,
    );
    return {
      restoredDoc,
      restoredNodes: res.nodes,
      beforeRevId: res.beforeRevision?.id ?? null,
      afterRevId: res.afterRevision.id,
      diffPreview: buildCompactDiffPreview(
        res.beforeRevision?.contentMarkdown ?? "",
        res.afterRevision.contentMarkdown,
      ),
    };
  }

  const preRevision = await deps.revisionLinkRepo.getLatestRevision(input.doc.id);
  const preMarkdown = input.doc.contentMarkdown;
  const restored = await deps.documentService.restoreRevision(
    principal,
    input.doc.id,
    input.targetRevision.version,
    input.suppressedCtx,
  );
  const postRevision = await deps.revisionLinkRepo.getRevision(input.doc.id, restored.version);
  const restoredDoc = await settleAgentUpdateRead(
    deps,
    principal,
    restored,
    input.markAgentUpdateRead,
  );
  return {
    restoredDoc,
    restoredNodes: undefined,
    beforeRevId: preRevision?.id ?? null,
    afterRevId: postRevision?.id ?? null,
    diffPreview: buildCompactDiffPreview(preMarkdown, restored.contentMarkdown),
  };
}

/** Batch rollbacks also clear the unread agent-update flag so the restored doc reads as human-final. */
async function settleAgentUpdateRead(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  doc: DocumentRecord,
  markRead: boolean,
): Promise<DocumentRecord> {
  if (!markRead || !doc.unreadAgentUpdate) return doc;
  return deps.documentRepo.markDocumentAgentUpdateRead(principal.workspaceId, doc.id);
}
