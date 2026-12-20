import {
  asActorId,
  asAuditBatchId,
  asAuditLogId,
  asDocumentId,
  asRevisionId,
  buildCompactDiffPreview,
  computeBoundCursorFingerprint,
  computeRevisionDiff,
  computeBoundCursorScopeHash,
  decodeBoundCursor,
  encodeBoundCursor,
  InkadeError,
  type ActorType,
  type BoundCursorSortEntry,
  type DocumentId,
  type DocumentRecord,
  type DocumentRevision,
  type DocumentRevisionSummary,
  type ExecutionMode,
  type PaginatedDocumentRevisionsResponse,
  type ParsedMarkdownDocument,
  type RevisionDiffResult,
  type RevisionId,
} from "@inkade/core";
import type { InkadeDbKernel, ListRevisionsOptions } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  buildScopeFilter,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  isWorkspaceOwnerPrincipal,
  loadAuthorizedDocument,
  rethrowAsResourceNotFound,
  resolvePrincipalActorKey,
} from "../scope-guard.ts";
import {
  prepareInlineBlobRefs,
  reconcileInlineBlobRefsInTx,
} from "../inline-blob-refs.ts";
import { getDocumentOp, resolveUpdatedTrustTier } from "./trust-and-props.ts";
import { publishDocumentChangeAfterCommit, type DocumentServiceDeps } from "./types.ts";
import { assertNewInlineTagsAllowed } from "./write-validation.ts";

export interface PreparedRestoreRevision {
  readonly revisionId: RevisionId;
  readonly version: number;
  readonly markdown: string;
  readonly parsed: ParsedMarkdownDocument;
}

export interface RestoreRevisionOptions {
  readonly expectedVersion?: number | undefined;
  readonly ctx?: ExecutionContext | undefined;
  readonly prepared?: PreparedRestoreRevision | undefined;
}

function isRestoreRevisionOptions(
  value: ExecutionContext | RestoreRevisionOptions,
): value is RestoreRevisionOptions {
  return "expectedVersion" in value || "ctx" in value || "prepared" in value;
}

/**
 * Lock-free preparation for `restore_revision`: parses target revision Markdown off the write lock
 * via `LargeDocWorkerService` for non-outline documents.
 */
export async function prepareRestoreRevisionOp(
  deps: Pick<DocumentServiceDeps, "kernel" | "largeDocWorker">,
  principal: Principal,
  documentId: DocumentId,
  targetVersion: number,
): Promise<PreparedRestoreRevision | undefined> {
  if (!deps.largeDocWorker) return undefined;
  const current = await deps.kernel.proseTree.getDocumentById(principal.workspaceId, documentId);
  if (!current || current.trashedAt !== null || current.kind === "outline") return undefined;
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  if (
    !hasScopeAccess(
      principal.scope,
      "write",
      {
        entityType: "document",
        spaceId: current.spaceId,
        tags: current.tags,
        trustTier: current.trustTier,
      },
      allSpaces,
    )
  ) {
    return undefined;
  }
  const rev = await deps.kernel.proseTree.getRevision(documentId, targetVersion);
  if (!rev) return undefined;
  const parsed = await deps.largeDocWorker.parseDocument(rev.contentMarkdown);
  return { revisionId: rev.id, version: rev.version, markdown: rev.contentMarkdown, parsed };
}

function resolveRestoreRevisionArgs(
  optionsOrCtx?: ExecutionContext | RestoreRevisionOptions,
): RestoreRevisionOptions {
  if (!optionsOrCtx) return {};
  return isRestoreRevisionOptions(optionsOrCtx) ? optionsOrCtx : { ctx: optionsOrCtx };
}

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
async function resolveRevisionScopeHash(
  kernel: Pick<InkadeDbKernel, "getCachedWorkspaceSpaces">,
  principal: Principal,
): Promise<string> {
  const allSpaces = await getAllWorkspaceSpaces(kernel, principal.workspaceId);
  const scopeFilter = buildScopeFilter(principal, allSpaces);
  return computeBoundCursorScopeHash({
    workspaceId: principal.workspaceId,
    spaceIds: scopeFilter.spaceIds,
    allowedEntityTypes: scopeFilter.allowedEntityTypes,
    tagAllowlist: scopeFilter.tagAllowlist,
    allowedTrustTiers: scopeFilter.allowedTrustTiers,
  });
}

export async function listRevisionsOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  options?: ListRevisionsOptions,
): Promise<readonly DocumentRevision[]> {
  await getDocumentOp(deps, principal, documentId);
  const scopeHash = options?.scopeHash ?? (await resolveRevisionScopeHash(deps.kernel, principal));
  return deps.kernel.proseTree.listRevisions(documentId, { ...options, scopeHash });
}

export async function listRevisionsPageOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  options?: ListRevisionsOptions,
): Promise<{
  readonly revisions: readonly DocumentRevision[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
}> {
  await getDocumentOp(deps, principal, documentId);
  const scopeHash = options?.scopeHash ?? (await resolveRevisionScopeHash(deps.kernel, principal));
  return deps.kernel.proseTree.listRevisionsPage(documentId, { ...options, scopeHash });
}

const REVISION_LIST_SORT: readonly BoundCursorSortEntry[] = [{ field: "version", dir: "desc" }];
const DEFAULT_REVISION_SUMMARY_LIMIT = 50;
const MAX_REVISION_SUMMARY_LIMIT = 200;

interface RawRevisionSummaryRow {
  readonly id: string;
  readonly document_id: string;
  readonly version: number;
  readonly content_chars: number;
  readonly change_summary: string | null;
  readonly actor_type: ActorType;
  readonly actor_id: string | null;
  readonly created_at: string;
  readonly batch_id: string | null;
  readonly execution_mode: ExecutionMode;
  readonly reversed_by_audit_id: string | null;
}

/**
 * Lists document revision summaries without reading full `content_markdown` or outline snapshot
 * payloads. Uses a bound keyset cursor (`version DESC`) and returns `total` from the same doc.
 */
export async function listRevisionSummariesPageOp(
  deps: { readonly kernel: Pick<InkadeDbKernel, "proseTree" | "getCachedWorkspaceSpaces" | "sqlite"> },
  principal: Principal,
  documentId: DocumentId,
  options?: { readonly limit?: number | undefined; readonly cursor?: string | undefined },
): Promise<PaginatedDocumentRevisionsResponse> {
  await loadAuthorizedDocument(deps.kernel, principal, documentId, "read", {
    allowTrashed: true,
  });
  const scopeHash = await resolveRevisionScopeHash(deps.kernel, principal);
  const fingerprint = computeBoundCursorFingerprint({
    domain: "revisions",
    documentId,
    scopeHash,
    sort: REVISION_LIST_SORT,
  });

  const limit = Math.min(
    Math.max(options?.limit ?? DEFAULT_REVISION_SUMMARY_LIMIT, 1),
    MAX_REVISION_SUMMARY_LIMIT,
  );
  const cursorPayload = options?.cursor
    ? decodeBoundCursor(options.cursor, {
        domain: "revisions",
        fingerprint,
        sort: REVISION_LIST_SORT,
        keyLength: 1,
      })
    : null;
  const afterVersion = cursorPayload?.key[0];
  if (
    cursorPayload &&
    (typeof afterVersion !== "number" || !Number.isInteger(afterVersion) || afterVersion < 1)
  ) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid revision cursor key");
  }

  const totalRow = deps.kernel.sqlite
    .query<{ readonly total: number }, [string]>(
      "SELECT COUNT(*) AS total FROM document_revisions WHERE document_id = ?",
    )
    .get(documentId);
  const total = Number(totalRow?.total ?? 0);

  const whereSql =
    typeof afterVersion === "number"
      ? "WHERE document_id = ? AND version < ?"
      : "WHERE document_id = ?";
  const params: Array<string | number> =
    typeof afterVersion === "number" ? [documentId, afterVersion, limit + 1] : [documentId, limit + 1];

  const rows = deps.kernel.sqlite
    .query<RawRevisionSummaryRow, Array<string | number>>(
      `SELECT id, document_id, version, length(content_markdown) AS content_chars,
              change_summary, actor_type, actor_id, created_at,
              batch_id, execution_mode, reversed_by_audit_id
       FROM document_revisions
       ${whereSql}
       ORDER BY version DESC
       LIMIT ?`,
    )
    .all(...params);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && lastRow
      ? encodeBoundCursor({
          domain: "revisions",
          fingerprint,
          sort: REVISION_LIST_SORT,
          key: [lastRow.version],
        })
      : null;

  const revisions: DocumentRevisionSummary[] = pageRows.map((row) => ({
    id: asRevisionId(row.id),
    documentId: asDocumentId(row.document_id),
    version: row.version,
    contentChars: Number(row.content_chars ?? 0),
    changeSummary: row.change_summary,
    actorType: row.actor_type,
    actorId: row.actor_id ? asActorId(row.actor_id) : null,
    createdAt: row.created_at,
    batchId: row.batch_id ? asAuditBatchId(row.batch_id) : null,
    executionMode: row.execution_mode,
    reversedByAuditId: row.reversed_by_audit_id ? asAuditLogId(row.reversed_by_audit_id) : null,
  }));

  return { revisions, total, hasMore, nextCursor };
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
    deps.kernel.proseTree.getRevision(documentId, fromVersion),
    deps.kernel.proseTree.getRevision(documentId, toVersion),
  ]);
  // Metadata-only updates advance `doc.version` without writing a duplicate content revision;
  // when diffing from or up to the document's live version, fall back to its canonical contentMarkdown.
  const fromMarkdown =
    fromRev?.contentMarkdown ?? (fromVersion === doc.version ? doc.contentMarkdown : undefined);
  if (fromMarkdown === undefined) {
    throw new InkadeError(
      "NOT_FOUND",
      `Revision v${fromVersion} not found for document "${documentId}"`,
    );
  }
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
  optionsOrCtx?: ExecutionContext | RestoreRevisionOptions,
): Promise<DocumentRecord> {
  const { expectedVersion, ctx, prepared } = resolveRestoreRevisionArgs(optionsOrCtx);
  const current = await deps.kernel.proseTree.getDocumentById(principal.workspaceId, documentId);
  if (!current) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
  }
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  try {
    assertScope(
      principal.scope,
      "write",
      {
        entityType: "document",
        spaceId: current.spaceId,
        tags: current.tags,
        trustTier: current.trustTier,
      },
      allSpaces,
    );
  } catch (err) {
    rethrowAsResourceNotFound(err, `Document "${documentId}" not found`);
  }
  if (current.trashedAt !== null) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${documentId}" is in trash and must be restored before restoring revisions`,
    );
  }
  if (expectedVersion !== undefined && current.version !== expectedVersion) {
    throw new InkadeError(
      "CONFLICT",
      `Document version mismatch: expected v${expectedVersion}, actual v${current.version}`,
      { expectedVersion, actualVersion: current.version },
    );
  }

  const rev = await deps.kernel.proseTree.getRevision(documentId, targetVersion);
  if (!rev) {
    throw new InkadeError(
      "NOT_FOUND",
      `Revision v${targetVersion} not found for document "${documentId}"`,
    );
  }

  const targetTrustTier = resolveUpdatedTrustTier(current, principal.actorType, {
    isWorkspaceOwner: isWorkspaceOwnerPrincipal(principal),
  });
  const revDetail =
    current.kind === "outline" ? await deps.kernel.proseTree.getRevisionById(rev.id) : null;
  const tagSegments =
    current.kind === "outline" && revDetail?.outlineSnapshot
      ? revDetail.outlineSnapshot.flatMap((node) => [
          node.contentMarkdown,
          node.noteMarkdown ?? undefined,
        ])
      : rev.contentMarkdown;
  const parsedRestored =
    current.kind !== "outline" &&
    prepared &&
    prepared.revisionId === rev.id &&
    prepared.markdown === rev.contentMarkdown
      ? prepared.parsed
      : undefined;
  assertNewInlineTagsAllowed(
    principal,
    current.spaceId,
    current.tags,
    tagSegments,
    allSpaces,
    {
      trustTier: targetTrustTier,
      ...(parsedRestored !== undefined ? { parsedInlineTags: parsedRestored.inlineTags } : {}),
    },
  );

  const beforeRev = await deps.kernel.proseTree.getLatestRevision(documentId);
  const preparedArticleRefs =
    current.kind === "outline"
      ? null
      : await prepareInlineBlobRefs(
          deps.kernel,
          principal,
          [rev.contentMarkdown],
          allSpaces,
          [],
          [current.contentMarkdown],
        );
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
        {
          suppressSse: ctx?.suppressSse,
          ...(expectedVersion !== undefined ? { expectedVersion } : {}),
          ctx,
        },
      )
    ).document;
  } else {
    updated = await deps.kernel.tx.runInTx(async () => {
      const restored = await deps.kernel.proseTree.updateDocument(
        principal.workspaceId,
        documentId,
        {
          contentMarkdown: rev.contentMarkdown,
          changeSummary: `Restored to revision v${targetVersion}`,
          ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        },
        {
          actorType: principal.actorType,
          actorId: principal.actorId,
          trustTier: targetTrustTier,
          ...(parsedRestored !== undefined ? { parsedDocument: parsedRestored } : {}),
        },
      );
      if (preparedArticleRefs) {
        await reconcileInlineBlobRefsInTx(deps.kernel, {
          workspaceId: principal.workspaceId,
          objectType: "document",
          objectId: restored.id,
          prepared: preparedArticleRefs,
          spaceId: restored.spaceId,
          callerActorKey: resolvePrincipalActorKey(principal),
        });
      }
      return restored;
    });
  }

  if (updated.version !== current.version && !ctx?.suppressAudit) {
    const afterRev = await deps.kernel.proseTree.getRevision(updated.id, updated.version);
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

  if (current.kind !== "outline") {
    publishDocumentChangeAfterCommit(
      deps,
      principal,
      updated,
      { entity: "document", action: "updated", entityId: updated.id },
      ctx,
      { suppressSse: ctx?.suppressSse },
    );
  }

  return updated;
}
