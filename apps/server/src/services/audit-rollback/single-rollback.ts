import {
  InkadeError,
  isInkadeError,
  type AuditLogId,
  type AuditLogRecord,
  type RevisionId,
} from "@inkade/core";
import {
  withSuppressedAudit,
  type ExecutionContext,
} from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import { assertAdminPrincipal, assertScope, getAllWorkspaceSpaces, type AuthorizedDocument } from "../scope-guard.ts";
import { loadWriteAuthorizedDocument } from "./access.ts";
import { recordRollbackAuditAndMarkReversed } from "./audit-stamp.ts";
import type { AuditRollbackServiceDeps, RestoredDocumentOutcome } from "./contracts.ts";
import { restoreOneDocumentInTx } from "./restore.ts";

export interface SingleRollbackTarget {
  readonly record: AuditLogRecord;
  readonly doc: AuthorizedDocument<"write">;
  readonly targetRevision: { readonly id: RevisionId; readonly version: number };
}

/**
 * Validates one audit entry for rollback and returns its authorized document plus target revision:
 * scope/admin gate, reversibility, trashed state, and the before-revision ownership check.
 */
export async function resolveSingleRollbackTarget(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  auditLogId: AuditLogId,
): Promise<SingleRollbackTarget> {
  const record = await deps.auditRepo.getAuditLogById(principal.workspaceId, auditLogId);
  if (!record) {
    throw new InkadeError("NOT_FOUND", `Audit log "${auditLogId}" not found`);
  }

  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  let doc: AuthorizedDocument<"write"> | null = null;

  if (record.documentId) {
    try {
      doc = await loadWriteAuthorizedDocument(deps, principal, record.documentId, allSpaces);
      if (record.spaceId && record.spaceId !== doc.spaceId) {
        assertScope(
          principal.scope,
          "write",
          { spaceId: record.spaceId, resourceType: "space" },
          allSpaces,
        );
      }
    } catch (err) {
      if (isInkadeError(err) && err.code === "NOT_FOUND") {
        if (record.spaceId) {
          assertScope(
            principal.scope,
            "write",
            { spaceId: record.spaceId, resourceType: "space" },
            allSpaces,
          );
        } else {
          assertAdminPrincipal(principal, allSpaces);
        }
      } else {
        throw err;
      }
    }
  } else {
    assertAdminPrincipal(principal, allSpaces);
  }

  if (!record.reversible) {
    throw new InkadeError(
      "CONFLICT",
      record.irreversibleReason ?? `Audit log "${auditLogId}" is not reversible`,
    );
  }
  if (!record.beforeRevisionId || !record.documentId) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Audit log "${auditLogId}" has no beforeRevisionId to restore`,
    );
  }
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document "${record.documentId}" not found`);
  }
  if (doc.trashedAt !== null) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${doc.id}" is trashed; restore it from trash before rolling back revisions`,
    );
  }

  const targetRevision = await deps.revisionLinkRepo.getRevisionById(record.beforeRevisionId);
  if (!targetRevision || targetRevision.documentId !== doc.id) {
    throw new InkadeError(
      "NOT_FOUND",
      `Revision "${record.beforeRevisionId}" not found for document "${doc.id}"`,
    );
  }

  return { record, doc, targetRevision };
}

/**
 * Rewinds the target document and stamps the `audit.rollback` entry in one transaction.
 * The caller resolves the ledger cascade first (it decides which later edits are reported).
 */
export async function runSingleRollbackTx(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  target: SingleRollbackTarget,
  ctx: ExecutionContext | undefined,
): Promise<RestoredDocumentOutcome & { readonly rollbackAuditLog: AuditLogRecord }> {
  const { record, doc, targetRevision } = target;
  const suppressedCtx = withSuppressedAudit(ctx, { suppressSse: true });
  return deps.tx.runInTx(async () => {
    const outcome = await restoreOneDocumentInTx(deps, principal, {
      doc,
      targetRevision,
      changeSummary: `Rolled back "${record.action}" (${record.id}) to v${targetRevision.version}`,
      suppressedCtx,
      markAgentUpdateRead: false,
    });
    const rollbackAuditLog = await recordRollbackAuditAndMarkReversed(deps, principal, ctx, {
      event: {
        action: "audit.rollback",
        resource: `audit:${record.id}`,
        spaceId: outcome.restoredDoc.spaceId,
        documentId: outcome.restoredDoc.id,
        summary: `Rolled back "${record.action}" to revision v${targetRevision.version}`,
        beforeRevisionId: outcome.beforeRevId,
        afterRevisionId: outcome.afterRevId,
        diffPreview: outcome.diffPreview,
        reversible: Boolean(outcome.beforeRevId && outcome.afterRevId),
      },
      reversedAuditIds: [record.id],
      reversedRevisionIds: record.afterRevisionId ? [record.afterRevisionId] : [],
    });
    return { ...outcome, rollbackAuditLog };
  });
}
