import {
  InkadeError,
  isInkadeError,
  type AuditBatchId,
  type AuditLogRecord,
  type BatchRollbackConflict,
  type DocumentId,
  type RevisionId,
  type Space,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import type {
  AuditRollbackServiceDeps,
  BatchDocRollbackContext,
  BatchRollbackPlan,
} from "./contracts.ts";
import { assertScope, getAllWorkspaceSpaces } from "../scope-guard.ts";
import { loadWriteAuthorizedDocument } from "./access.ts";
import { computeDocumentCascade } from "./ledger.ts";

export type BatchRollbackPlanResult =
  | { readonly kind: "already-reversed"; readonly skippedAlreadyReversedCount: number }
  | {
      readonly kind: "conflicts";
      readonly skippedAlreadyReversedCount: number;
      readonly conflicts: readonly BatchRollbackConflict[];
    }
  | { readonly kind: "ready"; readonly plan: BatchRollbackPlan };

const IMPORT_CREATE_ACTIONS = new Set([
  "import.document.create",
  "briefing.document.create",
  "maintenance.document.create",
]);

function isCreatedImportEntry(entry: AuditLogRecord): boolean {
  return IMPORT_CREATE_ACTIONS.has(entry.action) && entry.beforeRevisionId == null;
}

/**
 * Turns one batch's audit entries into an executable rollback plan: which documents get rewound or
 * purged, which space entries get undone, and which documents have later human edits (the conflict
 * radar reported instead of overwriting them). Loading and scope checks happen here, outside the
 * transaction.
 */
export async function planBatchRollback(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  batchId: AuditBatchId,
  force: boolean,
): Promise<BatchRollbackPlanResult> {
  const batchEntries = await deps.auditRepo.listAuditLogsByBatch(principal.workspaceId, batchId);
  if (batchEntries.length === 0) {
    throw new InkadeError("NOT_FOUND", `Audit batch "${batchId}" not found`);
  }
  const reversibleEntries = batchEntries.filter(isReversibleDocumentEntry);
  const reversibleSpaceEntries = batchEntries.filter(isReversibleSpaceEntry);
  const skippedAlreadyReversedCount = batchEntries.filter(
    (e) => e.reversedByAuditId != null,
  ).length;

  if (reversibleEntries.length === 0 && reversibleSpaceEntries.length === 0) {
    if (skippedAlreadyReversedCount > 0) {
      return { kind: "already-reversed", skippedAlreadyReversedCount };
    }
    throw new InkadeError(
      "CONFLICT",
      `Audit batch "${batchId}" has no reversible document mutations`,
    );
  }

  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  authorizeSpaceRollbackEntries(principal, reversibleSpaceEntries, allSpaces);
  const entriesByDoc = new Map<DocumentId, AuditLogRecord[]>();
  for (const entry of reversibleEntries) {
    if (!entry.documentId) continue;
    const list = entriesByDoc.get(entry.documentId);
    if (list) list.push(entry);
    else entriesByDoc.set(entry.documentId, [entry]);
  }

  const contexts: BatchDocRollbackContext[] = [];
  const conflicts: BatchRollbackConflict[] = [];
  for (const [docId, docBatchEntries] of entriesByDoc.entries()) {
    const resolved = await resolveDocRollbackContext(
      deps,
      principal,
      batchId,
      docId,
      docBatchEntries,
      allSpaces,
      force,
    );
    if (!resolved) continue;
    if (resolved.conflict) {
      conflicts.push(resolved.conflict);
      continue;
    }
    if (resolved.context) contexts.push(resolved.context);
  }

  if (conflicts.length > 0 && !force) {
    return { kind: "conflicts", skippedAlreadyReversedCount, conflicts };
  }

  return {
    kind: "ready",
    plan: {
      batchId,
      contexts,
      reversibleSpaceEntries,
      conflicts,
      skippedAlreadyReversedCount,
    },
  };
}

function isReversibleDocumentEntry(entry: AuditLogRecord): boolean {
  return (
    entry.decision === "allowed" &&
    entry.reversible === true &&
    entry.documentId != null &&
    entry.reversedByAuditId == null &&
    entry.action !== "audit.rollback" &&
    entry.action !== "audit.batch_rollback" &&
    (entry.beforeRevisionId != null || isCreatedImportEntry(entry))
  );
}

const REVERSIBLE_SPACE_ACTIONS = new Set([
  "import.space.create",
  "import.schema.update",
]);

function isReversibleSpaceEntry(entry: AuditLogRecord): boolean {
  return (
    entry.decision === "allowed" &&
    entry.reversible === true &&
    entry.spaceId != null &&
    entry.reversedByAuditId == null &&
    REVERSIBLE_SPACE_ACTIONS.has(entry.action)
  );
}

function authorizeSpaceRollbackEntries(
  principal: Principal,
  entries: readonly AuditLogRecord[],
  allSpaces: readonly Space[],
): void {
  if (entries.length === 0) return;
  if (!principal.scope) {
    throw new InkadeError("FORBIDDEN", "Token scope is required to roll back space entries");
  }
  for (const entry of entries) {
    if (!entry.spaceId) {
      throw new InkadeError("FORBIDDEN", "Cannot authorize space rollback entry without spaceId");
    }
    if (entry.action === "import.space.create") {
      if (principal.scope.denyHardDelete) {
        throw new InkadeError(
          "HARD_DELETE_BLOCKED",
          "hard_delete is blocked by token policy",
        );
      }
      assertScope(
        principal.scope,
        "hard_delete",
        { spaceId: entry.spaceId, resourceType: "space" },
        allSpaces,
      );
    } else if (entry.action === "import.schema.update") {
      assertScope(
        principal.scope,
        "write",
        { spaceId: entry.spaceId, resourceType: "space" },
        allSpaces,
      );
    }
  }
}

/**
 * Authorizes the rollback of one document and reports how it must be undone: purge (created by the
 * batch), rewind (has a before-revision), or a conflict when later external edits exist.
 */
async function resolveDocRollbackContext(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  batchId: AuditBatchId,
  docId: DocumentId,
  docBatchEntries: readonly AuditLogRecord[],
  allSpaces: readonly Space[],
  force: boolean,
): Promise<{ context?: BatchDocRollbackContext; conflict?: BatchRollbackConflict } | null> {
  const earliestEntry = docBatchEntries[0];
  if (!earliestEntry) return null;
  const isCreatedImport = isCreatedImportEntry(earliestEntry);
  let doc;
  try {
    doc = await loadWriteAuthorizedDocument(deps, principal, docId, allSpaces);
  } catch (err) {
    if (isCreatedImport && isInkadeError(err) && err.code === "NOT_FOUND") {
      return null;
    }
    throw err;
  }
  if (isCreatedImport && principal.scope?.denyHardDelete) {
    throw new InkadeError("FORBIDDEN", "Token scope denies hard deleting imported documents");
  }
  if (!isCreatedImport && doc.trashedAt !== null) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${doc.id}" is trashed; restore it before rolling back batch "${batchId}"`,
    );
  }
  if (!isCreatedImport) {
    const beforeRevisionId = earliestEntry.beforeRevisionId;
    if (!beforeRevisionId) {
      throw new InkadeError(
        "NOT_FOUND",
        `Revision "${earliestEntry.beforeRevisionId}" not found for document "${doc.id}"`,
      );
    }
    const targetRev = await deps.revisionLinkRepo.getRevisionById(beforeRevisionId);
    if (!targetRev || targetRev.documentId !== doc.id) {
      throw new InkadeError(
        "NOT_FOUND",
        `Revision "${earliestEntry.beforeRevisionId}" not found for document "${doc.id}"`,
      );
    }
  }

  const cascade = await computeDocumentCascade(
    deps.auditRepo,
    principal.workspaceId,
    doc.id,
    earliestEntry,
    batchId,
    `Audit entry "${earliestEntry.id}" for batch "${batchId}" was not found in document ledger; refusing rollback`,
  );
  const externalLater = cascade.affectedEntries.filter(
    (entry) => entry.batchId !== batchId && entry.reversedByAuditId == null,
  );
  if (!force && externalLater.length > 0) {
    return {
      conflict: {
        documentId: doc.id,
        documentTitle: doc.title,
        conflictReason: `${externalLater.length} subsequent edit(s) occurred on "${doc.title}" after batch ${batchId}`,
        conflictingAuditIds: externalLater.map((e) => e.id),
        latestHumanEditAt: externalLater[externalLater.length - 1]?.createdAt ?? null,
      },
    };
  }

  return {
    context: {
      doc,
      earliestEntry,
      docBatchAuditIds: docBatchEntries.map((e) => e.id),
      docBatchAfterRevIds: docBatchEntries
        .map((e) => e.afterRevisionId)
        .filter((id): id is RevisionId => id != null),
      isCreatedImport,
    },
  };
}
