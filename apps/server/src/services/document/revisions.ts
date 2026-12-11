import {
  buildCompactDiffPreview,
  computeRevisionDiff,
  InkadeError,
  type DocumentId,
  type DocumentRecord,
  type DocumentRevision,
  type RevisionDiffResult,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { publishDocumentEntityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  isWorkspaceOwnerPrincipal,
  rethrowAsResourceNotFound,
} from "../scope-guard.ts";
import { getDocumentOp, resolveUpdatedTrustTier } from "./trust-and-props.ts";
import type { DocumentServiceDeps } from "./types.ts";

/**
 * Lists a document's newest revisions.
 *
 * The repo always applies a SQL LIMIT (`DEFAULT_REVISIONS_LIMIT` = 50, clamped to
 * `MAX_REVISIONS_LIMIT` = 200) and writes prune history to the newest
 * `MAX_RETAINED_REVISIONS_PER_DOCUMENT` (default 200, configurable via
 * `INKADE_MAX_RETAINED_REVISIONS`, or `0` to disable pruning) revisions per document, bounding both
 * storage and response payload size. Any retained version outside the default 50-row page can be
 * fetched individually via `getRevision(version)` / the diff endpoint; pruned versions beyond the
 * active retention window return `404 NOT_FOUND`.
 */
export async function listRevisionsOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
): Promise<readonly DocumentRevision[]> {
  await getDocumentOp(deps, principal, documentId);
  return deps.repos.revisionRepo.listRevisions(documentId);
}

export async function getRevisionDiffOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  fromVersion: number,
  toVersion: number,
): Promise<{
  readonly documentId: DocumentId;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly diff: RevisionDiffResult;
}> {
  const doc = await getDocumentOp(deps, principal, documentId);
  const [fromRev, toRev] = await Promise.all([
    deps.repos.revisionRepo.getRevision(documentId, fromVersion),
    deps.repos.revisionRepo.getRevision(documentId, toVersion),
  ]);
  const fromMarkdown = fromRev?.contentMarkdown;
  if (fromMarkdown === undefined) {
    throw new InkadeError(
      "NOT_FOUND",
      `Revision v${fromVersion} not found for document "${documentId}"`,
    );
  }
  // Metadata-only updates advance `doc.version` without writing a duplicate content revision;
  // when diffing up to the document's live version, fall back to its canonical contentMarkdown.
  const toMarkdown = toRev?.contentMarkdown ?? (toVersion === doc.version ? doc.contentMarkdown : undefined);
  if (toMarkdown === undefined) {
    throw new InkadeError(
      "NOT_FOUND",
      `Revision v${toVersion} not found for document "${documentId}"`,
    );
  }
  return {
    documentId,
    fromVersion,
    toVersion,
    diff: computeRevisionDiff(fromMarkdown, toMarkdown, {
      filename: `${doc.slug}.md`,
    }),
  };
}

export async function restoreRevisionOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  targetVersion: number,
  ctx?: ExecutionContext,
): Promise<DocumentRecord> {
  const current = await deps.repos.documentRepo.getDocumentById(principal.workspaceId, documentId);
  if (!current) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
  }
  if (current.trashedAt !== null) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${documentId}" is in trash and must be restored before restoring revisions`,
    );
  }
  const allSpaces = await getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId);
  try {
    assertScope(
      principal.scope,
      "write",
      { entityType: "document", spaceId: current.spaceId, tags: current.tags },
      allSpaces,
    );
  } catch (err) {
    rethrowAsResourceNotFound(err, `Document "${documentId}" not found`);
  }

  const rev = await deps.repos.revisionRepo.getRevision(documentId, targetVersion);
  if (!rev) {
    throw new InkadeError(
      "NOT_FOUND",
      `Revision v${targetVersion} not found for document "${documentId}"`,
    );
  }

  const beforeRev = await deps.repos.revisionRepo.getLatestRevision(documentId);
  let updated: DocumentRecord;
  if (current.kind === "outline") {
    if (!deps.restoreOutlineRevisionSnapshot) {
      throw new InkadeError("INTERNAL_ERROR", "Outline revision restore handler is not configured");
    }
    updated = (
      await deps.restoreOutlineRevisionSnapshot(
        principal,
        documentId,
        rev.id,
        `Restored to revision v${targetVersion}`,
        { suppressSse: ctx?.suppressSse },
      )
    ).document;
  } else {
    updated = await deps.repos.documentRepo.updateDocument(
      principal.workspaceId,
      documentId,
      {
        contentMarkdown: rev.contentMarkdown,
        changeSummary: `Restored to revision v${targetVersion}`,
      },
      {
        actorType: principal.actorType,
        actorId: principal.actorId,
        trustTier: resolveUpdatedTrustTier(current, principal.actorType, {
          isWorkspaceOwner: isWorkspaceOwnerPrincipal(principal),
        }),
      },
    );
  }

  if (updated.version !== current.version && !ctx?.suppressAudit) {
    const afterRev = await deps.repos.revisionRepo.getRevision(updated.id, updated.version);
    await deps.auditService?.captureOrRecord(
      principal,
      {
        spaceId: updated.spaceId,
        documentId: updated.id,
        beforeRevisionId: beforeRev?.id ?? null,
        afterRevisionId: afterRev?.id ?? null,
        diffPreview: buildCompactDiffPreview(current.contentMarkdown, updated.contentMarkdown),
        reversible: Boolean(beforeRev && afterRev),
        irreversibleReason:
          beforeRev && afterRev ? null : "Missing before/after revision snapshot",
        summary: `Restored "${updated.title}" to revision v${targetVersion}`,
        fallbackAction: "document.restore_revision",
        fallbackResource: `document:${updated.id}`,
      },
      ctx,
    );
  }

  if (current.kind !== "outline" && !ctx?.suppressSse) {
    publishDocumentEntityChanged(deps.sseHub, principal, updated, {
      entity: "document",
      action: "updated",
      entityId: updated.id,
    });
    deps.onDocumentChanged?.(principal.workspaceId, updated.id);
  }

  return updated;
}
