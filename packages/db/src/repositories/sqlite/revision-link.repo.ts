import { and, desc, eq, inArray } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  outlineSnapshotSchema,
  parseJsonWithSchema,
  type ActorType,
  type AuditLogId,
  type CreateDocumentHighlightInput,
  type DocumentHighlight,
  type DocumentId,
  type DocumentLink,
  type DocumentRevision,
  type HighlightComment,
  type HighlightCommentId,
  type HighlightId,
  type HighlightStatus,
  type InboxFeedHighlightReplyItem,
  type RevisionId,
  type UpdateDocumentHighlightInput,
  type WakeEventId,
  type WorkspaceHighlightsPageResponse,
  type WorkspaceId,
} from "@inkade/core";
import { documentRevisions } from "../../schema/sqlite.ts";
import {
  DEFAULT_REVISIONS_LIMIT,
  MAX_REVISIONS_LIMIT,
  type CreateHighlightCommentRecordInput,
  type CreateRevisionRecordInput,
  type ListRevisionsOptions,
  type ListWorkspaceHighlightsRepoOptions,
  type RecordOutlinePostMutationRevisionInput,
  type RevisionLinkRepo,
  type RevisionWithOutlineSnapshot,
  type WorkspaceDocumentLinkEdge,
} from "../ports/revision-link.port.ts";
import { nowIso, syncOutgoingLinksSync, syncToPromise, type SqliteRepoContext } from "./helpers.ts";
import {
  createHighlightCommentSync,
  deleteHighlightCommentSync,
  listDocumentHighlightCommentsSync,
  listHighlightCommentsSync,
  listInboxHighlightRepliesSync,
  markHighlightCommentsSentToAgentSync,
  updateHighlightStatusSync,
} from "./highlight-comments.ts";
import type { DocumentScopePushdownFilter } from "./scope-pushdown.ts";
import {
  createDocumentHighlightSync,
  deleteDocumentHighlightSync,
  getDocumentHighlightByIdSync,
  listDocumentHighlightsSync,
  listWorkspaceHighlightsSync,
  updateDocumentHighlightSync,
} from "./highlights.ts";
import {
  listBacklinksSync,
  listIncomingLinkSourceDocIdsSync,
  listOutgoingLinksSync,
  listWorkspaceDocumentLinksSync,
} from "./links.ts";
import { mapRevisionRow } from "./mappers/index.ts";
import {
  ensureOutlineBaselineRevisionSync,
  recordOutlinePostMutationRevisionSync,
} from "./revision-helpers.ts";

export class SqliteRevisionLinkRepo implements RevisionLinkRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listRevisions(
    documentId: string,
    options?: ListRevisionsOptions,
  ): Promise<readonly DocumentRevision[]> {
    const limit = Math.min(
      Math.max(options?.limit ?? DEFAULT_REVISIONS_LIMIT, 1),
      MAX_REVISIONS_LIMIT,
    );
    const offset = Math.max(options?.offset ?? 0, 0);
    return syncToPromise(() =>
      this.ctx.db
        .select()
        .from(documentRevisions)
        .where(eq(documentRevisions.documentId, documentId))
        .orderBy(desc(documentRevisions.version))
        .limit(limit)
        .offset(offset)
        .all()
        .map(mapRevisionRow),
    );
  }

  getRevision(documentId: string, version: number): Promise<DocumentRevision | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(documentRevisions)
        .where(
          and(
            eq(documentRevisions.documentId, documentId),
            eq(documentRevisions.version, version),
          ),
        )
        .get();
      return row ? mapRevisionRow(row) : null;
    });
  }

  getRevisionById(revisionId: string): Promise<RevisionWithOutlineSnapshot | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(documentRevisions)
        .where(eq(documentRevisions.id, revisionId))
        .get();
      if (!row) return null;
      const outlineSnapshot = parseJsonWithSchema(
        row.outlineSnapshotJson,
        outlineSnapshotSchema.nullable(),
        null,
      );
      return { ...mapRevisionRow(row), outlineSnapshot };
    });
  }

  getLatestRevision(documentId: string): Promise<DocumentRevision | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(documentRevisions)
        .where(eq(documentRevisions.documentId, documentId))
        .orderBy(desc(documentRevisions.version))
        .limit(1)
        .get();
      return row ? mapRevisionRow(row) : null;
    });
  }

  createRevision(input: CreateRevisionRecordInput): Promise<DocumentRevision> {
    return this.ctx.tx.runAtomic(() => {
      const row: typeof documentRevisions.$inferSelect = {
        id: input.id ?? createId(ID_PREFIXES.revision),
        documentId: input.documentId,
        version: input.version,
        contentMarkdown: input.contentMarkdown,
        outlineSnapshotJson: input.outlineSnapshotJson ?? null,
        changeSummary: input.changeSummary ?? null,
        actorType: input.actorType,
        actorId: input.actorId ?? null,
        batchId: input.batchId ?? null,
        executionMode: input.executionMode ?? "autonomous",
        reversedByAuditId: input.reversedByAuditId ?? null,
        createdAt: input.createdAt ?? nowIso(),
      };
      this.ctx.db.insert(documentRevisions).values(row).run();
      return mapRevisionRow(row);
    });
  }

  markRevisionsReversed(
    revisionIds: readonly (RevisionId | string)[],
    reversedByAuditId: AuditLogId | string,
  ): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      if (revisionIds.length === 0) return;
      this.ctx.db
        .update(documentRevisions)
        .set({ reversedByAuditId })
        .where(inArray(documentRevisions.id, [...revisionIds]))
        .run();
    });
  }

  ensureOutlineBaselineRevision(
    doc: { readonly id: string; readonly version: number; readonly createdAt: string },
    ts?: string,
  ): Promise<void> {
    return this.ctx.tx.runAtomic(() =>
      ensureOutlineBaselineRevisionSync(this.ctx.db, doc, ts ?? nowIso()),
    );
  }

  recordOutlinePostMutationRevision(
    input: RecordOutlinePostMutationRevisionInput,
  ): Promise<DocumentRevision> {
    return this.ctx.tx.runAtomic(() => {
      const saved = recordOutlinePostMutationRevisionSync(this.ctx.db, {
        documentId: input.documentId,
        currentVersion: input.currentVersion,
        actorType: input.actorType,
        actorId: input.actorId ?? null,
        changeSummary: input.changeSummary,
        batchId: input.batchId,
        executionMode: input.executionMode,
        ts: input.ts ?? nowIso(),
        updateLastEditedBy: input.updateLastEditedBy,
      });
      return mapRevisionRow(saved);
    });
  }

  listBacklinks(workspaceId: string, documentId: string): Promise<readonly DocumentLink[]> {
    return syncToPromise(() => listBacklinksSync(this.ctx, workspaceId, documentId));
  }

  listOutgoingLinks(workspaceId: string, documentId: string): Promise<readonly DocumentLink[]> {
    return syncToPromise(() => listOutgoingLinksSync(this.ctx, workspaceId, documentId));
  }

  listIncomingLinkSourceDocIds(
    workspaceId: string,
    renamedDocId: string,
    oldTitle: string,
  ): Promise<readonly DocumentId[]> {
    return syncToPromise(() =>
      listIncomingLinkSourceDocIdsSync(this.ctx, workspaceId, renamedDocId, oldTitle),
    );
  }

  syncOutgoingLinks(
    workspaceId: string,
    sourceDocumentId: string,
    sourceNodeId: string | null,
    markdown: string,
  ): Promise<void> {
    return this.ctx.tx.runAtomic(() =>
      syncOutgoingLinksSync(
        this.ctx.sqlite,
        this.ctx.db,
        workspaceId,
        sourceDocumentId,
        sourceNodeId,
        markdown,
      ),
    );
  }

  listDocumentHighlights(
    workspaceId: string,
    documentId: string,
  ): Promise<readonly DocumentHighlight[]> {
    return syncToPromise(() => listDocumentHighlightsSync(this.ctx, workspaceId, documentId));
  }

  listWorkspaceHighlights(
    workspaceId: string,
    options?: ListWorkspaceHighlightsRepoOptions,
  ): Promise<WorkspaceHighlightsPageResponse> {
    return syncToPromise(() => listWorkspaceHighlightsSync(this.ctx, workspaceId, options));
  }

  getDocumentHighlightById(
    workspaceId: string,
    highlightId: HighlightId | string,
  ): Promise<DocumentHighlight | null> {
    return syncToPromise(() => getDocumentHighlightByIdSync(this.ctx, workspaceId, highlightId));
  }

  createDocumentHighlight(
    workspaceId: string,
    documentId: string,
    input: CreateDocumentHighlightInput,
    options?: { readonly id?: string | undefined },
  ): Promise<DocumentHighlight> {
    return this.ctx.tx.runAtomic(() =>
      createDocumentHighlightSync(this.ctx, workspaceId, documentId, input, options),
    );
  }

  updateDocumentHighlight(
    workspaceId: string,
    highlightId: HighlightId | string,
    input: UpdateDocumentHighlightInput,
  ): Promise<DocumentHighlight> {
    return this.ctx.tx.runAtomic(() =>
      updateDocumentHighlightSync(this.ctx, workspaceId, highlightId, input),
    );
  }

  deleteDocumentHighlight(workspaceId: string, highlightId: HighlightId | string): Promise<void> {
    return this.ctx.tx.runAtomic(() =>
      deleteDocumentHighlightSync(this.ctx, workspaceId, highlightId),
    );
  }

  listHighlightComments(
    workspaceId: string,
    highlightId: HighlightId | string,
  ): Promise<readonly HighlightComment[]> {
    return syncToPromise(() => listHighlightCommentsSync(this.ctx, workspaceId, highlightId));
  }

  listDocumentHighlightComments(
    workspaceId: string,
    documentId: string,
  ): Promise<readonly HighlightComment[]> {
    return syncToPromise(() =>
      listDocumentHighlightCommentsSync(this.ctx, workspaceId, documentId),
    );
  }

  createHighlightComment(
    workspaceId: string,
    input: CreateHighlightCommentRecordInput,
  ): Promise<HighlightComment> {
    return this.ctx.tx.runAtomic(() => createHighlightCommentSync(this.ctx, workspaceId, input));
  }

  deleteHighlightComment(
    workspaceId: string,
    commentId: HighlightCommentId | string,
  ): Promise<void> {
    return this.ctx.tx.runAtomic(() =>
      deleteHighlightCommentSync(this.ctx, workspaceId, commentId),
    );
  }

  markHighlightCommentsSentToAgent(
    workspaceId: string,
    commentIds: readonly (HighlightCommentId | string)[],
    wakeEventId: WakeEventId | string,
    sentAt: string,
  ): Promise<readonly HighlightComment[]> {
    return this.ctx.tx.runAtomic(() =>
      markHighlightCommentsSentToAgentSync(this.ctx, workspaceId, commentIds, wakeEventId, sentAt),
    );
  }

  updateHighlightStatus(
    workspaceId: string,
    highlightId: HighlightId | string,
    input: {
      readonly status: HighlightStatus;
      readonly resolvedAt: string | null;
      readonly resolvedByType: ActorType | null;
    },
  ): Promise<DocumentHighlight> {
    return this.ctx.tx.runAtomic(() =>
      updateHighlightStatusSync(this.ctx, workspaceId, highlightId, input),
    );
  }

  listWorkspaceDocumentLinks(workspaceId: string): Promise<readonly WorkspaceDocumentLinkEdge[]> {
    return syncToPromise(() => listWorkspaceDocumentLinksSync(this.ctx, workspaceId));
  }

  listInboxHighlightReplies(
    workspaceId: WorkspaceId,
    options?: DocumentScopePushdownFilter & { readonly limit?: number | undefined },
  ): Promise<readonly InboxFeedHighlightReplyItem[]> {
    return syncToPromise(() => listInboxHighlightRepliesSync(this.ctx, workspaceId, options));
  }
}
