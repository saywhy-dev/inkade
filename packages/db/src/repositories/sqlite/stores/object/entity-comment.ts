import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { asEntityCommentId, asSpaceId, COMMENT_AUTHOR_TYPES, COMMENT_STATUS_FILTERS, COMMENT_STATUSES, CONTENT_TRUST_TIERS, CORE_ENTITY_TYPES, createId, ID_PREFIXES, InkadeError, type ActorType, type CommentStatus, type ContentTrustTier, type EntityCommentId, type EntityCommentListItem, type EntityCommentRecord, type EntityCommentThread, type EntityRef, type InboxFeedCommentReplyItem, type OpenEntityType, type PaginatedEntityCommentsResponse, type SyncChangelogOp, type UpdateEntityCommentInput, type WakeEventId, type WorkspaceId } from "@inkade/core";
import { adeThreadBindings, entityComments, objects } from "../../../../schema/sqlite.ts";
import type { CreateEntityCommentRepoInput, ListEntityCommentsOptions, ListInboxCommentRepliesOptions } from "../object.store.ts";
import type { SyncChangeRecordInput } from "../sync-audit/types.ts";
import { nowIso, syncToPromise, toSqlLikePattern, type SqliteRepoContext } from "../../helpers/common.ts";
import { mapEntityCommentRow } from "../../mappers/entities.ts";
import { buildSqlEntityScopePushdown, type EntityScopePushdownFilter } from "../../scope-pushdown.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";

type CommentSqliteRow = typeof entityComments.$inferSelect & { readonly targetTitle: string | null };

const COMMENT_SELECT_WITH_TITLE = `
  ec.id, ec.workspace_id AS workspaceId, ec.space_id AS spaceId,
  ec.target_type AS targetType, ec.target_id AS targetId, ec.parent_id AS parentId,
  ec.anchor_kind AS anchorKind, ec.color, ec.anchor_json AS anchorJson,
  ec.body_markdown AS bodyMarkdown, ec.status, ec.trust_tier AS trustTier,
  ec.author_type AS authorType, ec.author_id AS authorId, ec.author_name AS authorName,
  ec.binding_id AS bindingId, ec.wake_event_id AS wakeEventId,
  ec.sent_to_agent_at AS sentToAgentAt, ec.resolved_at AS resolvedAt,
  ec.resolved_by_type AS resolvedByType, ec.version,
  ec.created_at AS createdAt, ec.updated_at AS updatedAt, ec.deleted_at AS deletedAt,
  COALESCE(d.title, t.title, p.name, o.content_text, er.title, ec.target_id) AS targetTitle`;

const COMMENT_TITLE_JOINS = `
  INNER JOIN objects er ON er.type_id = ec.target_type AND er.id = ec.target_id
  LEFT JOIN documents d ON ec.target_type = 'document' AND d.id = ec.target_id
  LEFT JOIN tasks t ON ec.target_type = 'task' AND t.id = ec.target_id
  LEFT JOIN projects p ON ec.target_type = 'project' AND p.id = ec.target_id
  LEFT JOIN outline_nodes o ON ec.target_type = 'outline_node' AND o.id = ec.target_id
  LEFT JOIN documents od ON ec.target_type = 'outline_node' AND od.id = o.document_id`;

function appendCommentTargetTagFilter(
  whereClauses: string[],
  params: Array<string | number>,
  tags: readonly string[],
): void {
  const placeholders = tags.map(() => "?").join(", ");
  whereClauses.push(
    `EXISTS (SELECT 1 FROM entity_tags et WHERE et.workspace_id = ec.workspace_id AND et.entity_type = ec.target_type AND et.entity_id = ec.target_id AND et.deleted_at IS NULL AND et.tag_key IN (${placeholders}))`,
  );
  params.push(...tags);
}

function applyCommentScopePushdown(
  whereClauses: string[],
  params: Array<string | number>,
  options: EntityScopePushdownFilter,
): boolean {
  if (options.tagAllowlist !== undefined && options.tagAllowlist.length === 0) return false;
  if (options.tags !== undefined && options.tags.length === 0) return false;
  const scopeOk = buildSqlEntityScopePushdown(
    whereClauses,
    params,
    ["entity_comment"],
    {
      spaceId: options.spaceId,
      spaceIds: options.spaceIds,
      allowedEntityTypes: options.allowedEntityTypes,
      allowedTrustTiers: options.allowedTrustTiers,
    },
    {
      workspaceIdExpr: "ec.workspace_id",
      entityIdExpr: "ec.target_id",
      spaceIdCol: "ec.space_id",
      fixedEntityType: CORE_ENTITY_TYPES.byKey.EntityComment,
      trustTierCol: "ec.trust_tier",
    },
  );
  if (!scopeOk) return false;
  // `custom:*` targets carry trust/visibility on `objects`, not on `entity_comments`.
  const targetOk = buildSqlEntityScopePushdown(
    whereClauses,
    params,
    ["*"],
    { spaceId: options.spaceId, spaceIds: options.spaceIds, allowedTrustTiers: options.allowedTrustTiers, includeSystem: options.includeSystem },
    { workspaceIdExpr: "ec.workspace_id", entityIdExpr: "ec.target_id", spaceIdCol: "ec.space_id", entityTypeCol: "ec.target_type", trustTierCol: "er.trust_tier", visibilityCol: "er.visibility" },
  );
  if (!targetOk) return false;
  if (options.tag) appendCommentTargetTagFilter(whereClauses, params, [options.tag]);
  if (options.tags) appendCommentTargetTagFilter(whereClauses, params, options.tags);
  if (options.tagAllowlist) appendCommentTargetTagFilter(whereClauses, params, options.tagAllowlist);
  return true;
}

function buildInboxCommentReplyWhere(
  workspaceId: WorkspaceId,
  options: ListInboxCommentRepliesOptions,
): { readonly whereClauses: string[]; readonly params: Array<string | number> } | null {
  const whereClauses: string[] = ["ec.workspace_id = ?", "ec.deleted_at IS NULL", "er.trashed_at IS NULL"];
  if (!options.includeSystem) {
    whereClauses.push("(d.id IS NULL OR d.visibility = 'user')", "(od.id IS NULL OR od.visibility = 'user')", "er.visibility = 'user'");
  }
  if (options.includeRead === false) {
    whereClauses.push("ec.status != 'resolved'");
  }
  const params: Array<string | number> = [workspaceId];
  if (options.viewerUserId) {
    // Matches `isSelfAuthoredInboxComment` SSOT in `@inkade/core`: excludes self-authored
    // owner/collaborator notes while preserving agent replies, other members' replies, and
    // legacy rows with missing author_id (explicit NULL check avoids SQL 3-valued NOT NULL).
    whereClauses.push("(ec.author_type = 'agent' OR ec.author_id IS NULL OR ec.author_id != ?)");
    params.push(options.viewerUserId);
  }
  if (!applyCommentScopePushdown(whereClauses, params, options)) return null;
  if (options.before) {
    whereClauses.push("(ec.updated_at < ? OR (ec.updated_at = ? AND ec.id < ?))");
    params.push(options.before.updatedAt, options.before.updatedAt, options.before.id);
  }
  return { whereClauses, params };
}
function toSyncScopeRootType(entityType: OpenEntityType): OpenEntityType | null {
  return entityType === CORE_ENTITY_TYPES.byKey.EntityPropertyIndex ? null : entityType;
}

function defaultTrustTierForAuthor(authorType: EntityCommentRecord["authorType"]): ContentTrustTier {
  if (authorType === COMMENT_AUTHOR_TYPES.byKey.Agent) return CONTENT_TRUST_TIERS.byKey.AgentAuthored;
  return authorType === COMMENT_AUTHOR_TYPES.byKey.Collaborator ? "collaborator_input" : "owner_authored";
}

function toCommentSyncEntry(row: typeof entityComments.$inferSelect, op: SyncChangelogOp, ts: string): SyncChangeRecordInput | null {
  const scopeRootType = toSyncScopeRootType(row.targetType);
  if (!scopeRootType) return null;
  return { entityType: CORE_ENTITY_TYPES.byKey.EntityComment, entityId: row.id, op, scopeRootType, scopeRootId: row.targetId, spaceId: asSpaceId(row.spaceId), entitySubtype: row.anchorKind, occurredAt: ts };
}

export function createEntityCommentStore(ctx: SqliteRepoContext) {
  return {

    listComments(workspaceId: WorkspaceId, options: ListEntityCommentsOptions = {}): Promise<PaginatedEntityCommentsResponse> {
      return syncToPromise(() => {
        const whereClauses: string[] = ["ec.workspace_id = ?", "er.trashed_at IS NULL"];
        const params: Array<string | number> = [workspaceId];
        if (!options.includeDeleted) whereClauses.push("ec.deleted_at IS NULL");
        if (!options.includeSystem) {
          whereClauses.push("(d.id IS NULL OR d.visibility = 'user')", "(od.id IS NULL OR od.visibility = 'user')", "er.visibility = 'user'");
        }

        const eqFilters: Array<readonly [string, string | undefined]> = [
          ["ec.target_type = ?", options.targetType],
          ["ec.target_id = ?", options.targetId],
          ["ec.anchor_kind = ?", options.anchorKind],
          ["ec.color = ?", options.color],
          ["ec.status = ?", options.status && options.status !== COMMENT_STATUS_FILTERS.byKey.All ? options.status : undefined],
        ];
        for (const [sqlCond, val] of eqFilters) {
          if (val) {
            whereClauses.push(sqlCond);
            params.push(val);
          }
        }
        if (options.query?.trim()) {
          const pattern = toSqlLikePattern(options.query.trim());
        whereClauses.push(`(ec.body_markdown LIKE ? ESCAPE '\\' OR COALESCE(json_extract(ec.anchor_json, '$.quote'), '') LIKE ? ESCAPE '\\')`);
          params.push(pattern, pattern);
        }

        const scopeOk = applyCommentScopePushdown(whereClauses, params, {
          spaceId: options.spaceId,
          spaceIds: options.spaceIds,
          allowedEntityTypes: options.allowedEntityTypes,
          tagAllowlist: options.tagAllowlist,
          tag: options.tag,
          allowedTrustTiers: options.allowedTrustTiers,
          includeSystem: options.includeSystem,
        });
        if (!scopeOk) return { comments: [], total: 0, hasMore: false };

      const fromJoin = `FROM entity_comments ec ${COMMENT_TITLE_JOINS} WHERE ${whereClauses.join(" AND ")}`;
      const total = Number(ctx.sqlite.query<{ total: number }, Array<string | number>>(`SELECT COUNT(*) AS total ${fromJoin}`).get(...params)?.total ?? 0);
        if (total === 0) return { comments: [], total: 0, hasMore: false };

        const limit = Math.max(1, Math.min(options.limit ?? 50, 200));
        const offset = Math.max(0, options.offset ?? 0);
        const rows = ctx.sqlite
        .query<CommentSqliteRow, Array<string | number>>(`SELECT ${COMMENT_SELECT_WITH_TITLE} ${fromJoin} ORDER BY ec.created_at DESC, ec.id ASC LIMIT ? OFFSET ?`)
          .all(...params, limit, offset);
        const comments: EntityCommentListItem[] = rows.map((row) => ({ ...mapEntityCommentRow(row), targetTitle: row.targetTitle ?? row.targetId }));
        return { comments, total, hasMore: offset + comments.length < total };
      });
    },

    listCommentsByTarget(workspaceId: WorkspaceId, target: EntityRef, options?: { readonly includeDeleted?: boolean | undefined }): Promise<readonly EntityCommentRecord[]> {
      return syncToPromise(() => {
        const conds = [eq(entityComments.workspaceId, workspaceId), eq(entityComments.targetType, target.entityType), eq(entityComments.targetId, target.entityId)];
        if (!options?.includeDeleted) conds.push(isNull(entityComments.deletedAt));
        return ctx.db.select().from(entityComments).where(and(...conds)).orderBy(asc(entityComments.createdAt), asc(entityComments.id)).all().map(mapEntityCommentRow);
      });
    },

    listCommentThreads(workspaceId: WorkspaceId, target: EntityRef): Promise<readonly EntityCommentThread[]> {
      return syncToPromise(() => {
        const all = ctx.db
          .select()
          .from(entityComments)
          .where(and(eq(entityComments.workspaceId, workspaceId), eq(entityComments.targetType, target.entityType), eq(entityComments.targetId, target.entityId), isNull(entityComments.deletedAt)))
          .orderBy(asc(entityComments.createdAt), asc(entityComments.id))
          .all()
          .map(mapEntityCommentRow);

        const repliesByRoot = new Map<EntityCommentId, EntityCommentRecord[]>();
        const roots: EntityCommentRecord[] = [];
        for (const cmt of all) {
          if (cmt.parentId === null) roots.push(cmt);
          else {
            const list = repliesByRoot.get(cmt.parentId) ?? [];
            list.push(cmt);
            repliesByRoot.set(cmt.parentId, list);
          }
        }
        return roots.map((root) => ({ root, replies: repliesByRoot.get(root.id) ?? [] }));
      });
    },

    getCommentById(workspaceId: WorkspaceId, commentId: EntityCommentId): Promise<EntityCommentRecord | null> {
      return syncToPromise(() => {
        const row = ctx.db.select().from(entityComments).where(and(eq(entityComments.workspaceId, workspaceId), eq(entityComments.id, commentId))).get();
        return row ? mapEntityCommentRow(row) : null;
      });
    },

    createComment(workspaceId: WorkspaceId, input: CreateEntityCommentRepoInput): Promise<EntityCommentRecord> {
      return ctx.tx.runAtomic(() => {
        const root = ctx.db
          .select({ trashedAt: objects.trashedAt })
          .from(objects)
          .where(and(eq(objects.workspaceId, workspaceId), eq(objects.typeId, input.targetType), eq(objects.id, input.targetId)))
          .get();
      if (!root || root.trashedAt !== null) throw new InkadeError("NOT_FOUND", `Target entity ${input.targetType}:${input.targetId} not found`);

        if (input.parentId) {
          const parent = ctx.db
            .select({ id: entityComments.id })
            .from(entityComments)
            .where(and(eq(entityComments.workspaceId, workspaceId), eq(entityComments.id, input.parentId), eq(entityComments.targetType, input.targetType), eq(entityComments.targetId, input.targetId), isNull(entityComments.deletedAt)))
            .get();
        if (!parent) throw new InkadeError("NOT_FOUND", `Parent comment "${input.parentId}" not found`);
        }

        if (input.bindingId) {
          const binding = ctx.db.select({ id: adeThreadBindings.id }).from(adeThreadBindings).where(and(eq(adeThreadBindings.workspaceId, workspaceId), eq(adeThreadBindings.id, input.bindingId))).get();
        if (!binding) throw new InkadeError("NOT_FOUND", `Thread binding "${input.bindingId}" not found`);
        }

        const ts = nowIso();
        const row: typeof entityComments.$inferSelect = {
          id: input.id ?? createId(ID_PREFIXES.entityComment),
          workspaceId,
          spaceId: input.spaceId,
          targetType: input.targetType,
          targetId: input.targetId,
          parentId: input.parentId ?? null,
          anchorKind: input.anchorKind ?? "entity",
          color: input.color ?? "amber",
          anchorJson: input.anchor ? JSON.stringify(input.anchor) : null,
          bodyMarkdown: input.bodyMarkdown,
          status: COMMENT_STATUSES.byKey.Open,
          trustTier: input.trustTier ?? defaultTrustTierForAuthor(input.authorType),
          authorType: input.authorType,
          authorId: input.authorId ?? null,
          authorName: input.authorName,
          bindingId: input.bindingId ?? null,
          wakeEventId: null,
          sentToAgentAt: null,
          resolvedAt: null,
          resolvedByType: null,
          version: 1,
          createdAt: ts,
          updatedAt: ts,
          deletedAt: null,
        };
        ctx.db.insert(entityComments).values(row).run();
        emitCommentSync(ctx, workspaceId, [row], "put", ts);
        return mapEntityCommentRow(row);
      });
    },

    updateComment(
      workspaceId: WorkspaceId,
      commentId: EntityCommentId,
      input: UpdateEntityCommentInput,
      options?: { readonly resolvedByType?: ActorType | null | undefined },
    ): Promise<EntityCommentRecord> {
      return ctx.tx.runAtomic(() => {
        const existing = requireLiveComment(ctx, workspaceId, commentId, input.expectedVersion);
        const ts = nowIso();
        const nextResolvedByType =
          input.status === COMMENT_STATUSES.byKey.Open
            ? null
            : input.status === COMMENT_STATUSES.byKey.Resolved
              ? (options?.resolvedByType ?? existing.resolvedByType)
              : existing.resolvedByType;
        const updated = ctx.db
          .update(entityComments)
          .set({
            color: input.color ?? existing.color,
            anchorJson: input.anchor === undefined ? existing.anchorJson : input.anchor ? JSON.stringify(input.anchor) : null,
            bodyMarkdown: input.bodyMarkdown ?? existing.bodyMarkdown,
            status: input.status ?? existing.status,
            resolvedAt: input.status === COMMENT_STATUSES.byKey.Resolved ? (existing.resolvedAt ?? ts) : input.status === COMMENT_STATUSES.byKey.Open ? null : existing.resolvedAt,
            resolvedByType: nextResolvedByType,
            bindingId: input.bindingId !== undefined ? input.bindingId : existing.bindingId,
            version: existing.version + 1,
            updatedAt: ts,
          })
          .where(and(eq(entityComments.workspaceId, workspaceId), eq(entityComments.id, commentId), eq(entityComments.version, existing.version)))
          .returning()
          .get();
      if (!updated) throw new InkadeError("VERSION_CONFLICT", `Concurrent update on comment "${commentId}"`);
        emitCommentSync(ctx, workspaceId, [updated], "put", ts);
        return mapEntityCommentRow(updated);
      });
    },

    deleteComment(workspaceId: WorkspaceId, commentId: EntityCommentId): Promise<void> {
      return ctx.tx.runAtomic(() => {
        const existing = requireLiveComment(ctx, workspaceId, commentId);
        const ts = nowIso();
        const children = ctx.db
          .select()
          .from(entityComments)
          .where(and(eq(entityComments.workspaceId, workspaceId), eq(entityComments.parentId, commentId), isNull(entityComments.deletedAt)))
          .all();
        for (const item of [existing, ...children]) {
          ctx.db.update(entityComments).set({ deletedAt: ts, updatedAt: ts, version: item.version + 1 }).where(eq(entityComments.id, item.id)).run();
        }
        emitCommentSync(ctx, workspaceId, [existing, ...children], "del", ts);
      });
    },

    markCommentsSentToAgent(workspaceId: WorkspaceId, commentIds: readonly EntityCommentId[], wakeEventId: WakeEventId, sentAt: string): Promise<readonly EntityCommentRecord[]> {
      return ctx.tx.runAtomic(() => {
        if (commentIds.length === 0) return [];
        const rows = ctx.db
          .select()
          .from(entityComments)
          .where(and(eq(entityComments.workspaceId, workspaceId), inArray(entityComments.id, [...commentIds]), isNull(entityComments.deletedAt)))
          .all();
        if (rows.length === 0) return [];

        const ts = nowIso();
        const updatedRows = rows.map((row) =>
          ctx.db.update(entityComments).set({ wakeEventId, sentToAgentAt: sentAt, version: row.version + 1, updatedAt: ts }).where(eq(entityComments.id, row.id)).returning().get(),
        );
        emitCommentSync(ctx, workspaceId, updatedRows, "put", ts);
        return updatedRows.map(mapEntityCommentRow);
      });
    },

    updateCommentStatus(
      workspaceId: WorkspaceId,
      commentId: EntityCommentId,
      input: { readonly status: CommentStatus; readonly resolvedAt: string | null; readonly resolvedByType: ActorType | null; readonly expectedVersion?: number | undefined },
    ): Promise<EntityCommentRecord> {
      return ctx.tx.runAtomic(() => {
        const existing = requireLiveComment(ctx, workspaceId, commentId, input.expectedVersion);
        const ts = nowIso();
        const updated = ctx.db
          .update(entityComments)
          .set({ status: input.status, resolvedAt: input.resolvedAt, resolvedByType: input.resolvedByType, version: existing.version + 1, updatedAt: ts })
          .where(and(eq(entityComments.workspaceId, workspaceId), eq(entityComments.id, commentId), eq(entityComments.version, existing.version)))
          .returning()
          .get();
      if (!updated) throw new InkadeError("VERSION_CONFLICT", `Concurrent update on comment "${commentId}"`);
        emitCommentSync(ctx, workspaceId, [updated], "put", ts);
        return mapEntityCommentRow(updated);
      });
    },

    listInboxCommentReplies(workspaceId: WorkspaceId, options: ListInboxCommentRepliesOptions = {}): Promise<readonly InboxFeedCommentReplyItem[]> {
      return syncToPromise(() => {
        const built = buildInboxCommentReplyWhere(workspaceId, options);
        if (!built) return [];
        const limit = Math.max(1, Math.min(options.limit ?? 200, 1000));
        const rows = ctx.sqlite
          .query<CommentSqliteRow, Array<string | number>>(
          `SELECT ${COMMENT_SELECT_WITH_TITLE} FROM entity_comments ec ${COMMENT_TITLE_JOINS}
           WHERE ${built.whereClauses.join(" AND ")} ORDER BY ec.updated_at DESC, ec.id DESC LIMIT ?`,
          )
          .all(...built.params, limit);

        return rows.map((row): InboxFeedCommentReplyItem => {
          const mapped = mapEntityCommentRow(row);
          return {
            kind: "comment_reply",
            id: mapped.id,
            commentId: asEntityCommentId(mapped.id),
            parentId: mapped.parentId,
            targetType: mapped.targetType,
            targetId: mapped.targetId,
            targetTitle: row.targetTitle ?? mapped.targetId,
            spaceId: mapped.spaceId,
            anchorKind: mapped.anchorKind,
            quote: mapped.anchor?.quote ?? "",
            authorType: mapped.authorType,
            authorId: mapped.authorId,
            authorName: mapped.authorName,
            bodyMarkdown: mapped.bodyMarkdown,
            commentStatus: mapped.status,
            updatedAt: mapped.updatedAt,
            isRead: mapped.status === COMMENT_STATUSES.byKey.Resolved,
          };
        });
      });
    },

    countInboxCommentReplies(
      workspaceId: WorkspaceId,
      options: Omit<ListInboxCommentRepliesOptions, "limit" | "before"> = {},
    ): Promise<{ readonly total: number; readonly unread: number }> {
      return syncToPromise(() => {
        const built = buildInboxCommentReplyWhere(workspaceId, options);
        if (!built) return { total: 0, unread: 0 };
        const row = ctx.sqlite
          .query<{ total: number; unread: number }, Array<string | number>>(
          `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN ec.status != 'resolved' THEN 1 ELSE 0 END), 0) AS unread
           FROM entity_comments ec ${COMMENT_TITLE_JOINS}
           WHERE ${built.whereClauses.join(" AND ")}`,
          )
          .get(...built.params);
        return { total: Number(row?.total ?? 0), unread: Number(row?.unread ?? 0) };
      });
    }
  };
}


function requireLiveComment(ctx: SqliteRepoContext, workspaceId: WorkspaceId, commentId: EntityCommentId, expectedVersion?: number) {
  const existing = ctx.db
    .select()
    .from(entityComments)
    .where(and(eq(entityComments.workspaceId, workspaceId), eq(entityComments.id, commentId), isNull(entityComments.deletedAt)))
    .get();
  if (!existing) throw new InkadeError("NOT_FOUND", `Entity comment "${commentId}" not found`);
  if (expectedVersion !== undefined && existing.version !== expectedVersion) {
    throw new InkadeError("VERSION_CONFLICT", `Entity comment "${commentId}" version mismatch: expected ${expectedVersion}, got ${existing.version}`);
  }
  return existing;
}

function emitCommentSync(ctx: SqliteRepoContext, workspaceId: WorkspaceId, rows: readonly (typeof entityComments.$inferSelect)[], op: SyncChangelogOp, ts: string) {
  const entries = rows.map((r) => toCommentSyncEntry(r, op, ts)).filter((e): e is SyncChangeRecordInput => e !== null);
  if (entries.length > 0) recordSyncChangeSync(ctx.sqlite, workspaceId, entries, ts);
}
