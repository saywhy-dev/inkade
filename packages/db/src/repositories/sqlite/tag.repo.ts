import { and, count, eq, sql } from "drizzle-orm";
import {
  tagMatchesHierarchyFilter,
  type WorkspaceId,
  type WorkspaceTagEntry,
  type WorkspaceTagMeta,
} from "@inkade/core";
import { documentTags, documents, workspaceTags } from "../../schema/sqlite.ts";
import type { SyncChangeRecordInput } from "../ports/sync.port.ts";
import type {
  TagRepo,
  WorkspaceTagDeleteResult,
  WorkspaceTagMetaPatchInput,
  WorkspaceTagMutationResult,
} from "../ports/tag.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers.ts";
import { mapWorkspaceTagRow } from "./mappers/index.ts";
import {
  buildDrizzleDocumentScopeConditions,
  type DocumentScopePushdownFilter,
} from "./scope-pushdown.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";
import {
  rewriteDocumentTaskTagsSync,
  rewriteSavedViewsSync,
  rewriteTaggedDocumentsSync,
} from "./tag-doc-mutation.ts";

function tagAllowedByAllowlist(tagKey: string, allowlist?: readonly string[]): boolean {
  if (allowlist === undefined) return true;
  return allowlist.some((pattern) => tagMatchesHierarchyFilter(tagKey, pattern));
}

function defaultTagMeta(workspaceId: WorkspaceId, tagKey: string, ts: string): WorkspaceTagMeta {
  return {
    workspaceId,
    tagKey,
    displayName: tagKey,
    color: null,
    icon: null,
    description: "",
    createdAt: ts,
    updatedAt: ts,
  };
}

function resolveMergedTagRow(
  workspaceId: WorkspaceId,
  sourceTag: string,
  targetTag: string,
  ts: string,
  existingTarget: typeof workspaceTags.$inferSelect | undefined,
  existingSource: typeof workspaceTags.$inferSelect | undefined,
  metaPatch?: WorkspaceTagMetaPatchInput,
): typeof workspaceTags.$inferSelect {
  const sameTagDisplay = sourceTag === targetTag ? existingSource?.displayName : undefined;
  return {
    workspaceId,
    tagKey: targetTag,
    displayName: metaPatch?.displayName ?? existingTarget?.displayName ?? sameTagDisplay ?? targetTag,
    color: metaPatch?.color !== undefined ? metaPatch.color : (existingTarget?.color ?? existingSource?.color ?? null),
    icon: metaPatch?.icon !== undefined ? metaPatch.icon : (existingTarget?.icon ?? existingSource?.icon ?? null),
    description:
      metaPatch?.description !== undefined
        ? metaPatch.description
        : (existingTarget?.description ?? existingSource?.description ?? ""),
    createdAt: existingTarget?.createdAt ?? existingSource?.createdAt ?? ts,
    updatedAt: ts,
  };
}

export class SqliteTagRepo implements TagRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listTags(
    workspaceId: WorkspaceId,
    filter?: DocumentScopePushdownFilter,
  ): Promise<readonly WorkspaceTagEntry[]> {
    return syncToPromise(() => {
      const conds = buildDrizzleDocumentScopeConditions(workspaceId, filter, {
        allowedVisibilities: ["user"],
      });
      if (!conds) return [];

      const countRows = this.ctx.db
        .select({ tag: documentTags.tag, docCount: count(documentTags.documentId) })
        .from(documentTags)
        .innerJoin(documents, eq(documentTags.documentId, documents.id))
        .where(and(...conds))
        .groupBy(documentTags.tag)
        .all();

      const countsByTag = new Map<string, number>();
      for (const row of countRows) {
        if (tagAllowedByAllowlist(row.tag, filter?.tagAllowlist)) {
          countsByTag.set(row.tag, Number(row.docCount));
        }
      }

      const metaRows = this.ctx.db
        .select()
        .from(workspaceTags)
        .where(eq(workspaceTags.workspaceId, workspaceId))
        .all();
      const metaByTag = new Map<string, WorkspaceTagMeta>(
        metaRows.map((row) => [row.tagKey, mapWorkspaceTagRow(row)]),
      );

      const restrictedBySpaceOrKind =
        filter?.spaceIds !== undefined ||
        filter?.spaceId !== undefined ||
        filter?.allowedKinds !== undefined ||
        filter?.kind !== undefined;

      const entries: WorkspaceTagEntry[] = [];
      const seen = new Set<string>();
      const fallbackTs = nowIso();

      for (const [tagKey, docCount] of countsByTag.entries()) {
        seen.add(tagKey);
        const meta = metaByTag.get(tagKey) ?? defaultTagMeta(workspaceId, tagKey, fallbackTs);
        entries.push({ ...meta, count: docCount });
      }

      if (!restrictedBySpaceOrKind) {
        for (const [tagKey, meta] of metaByTag.entries()) {
          if (seen.has(tagKey) || !tagAllowedByAllowlist(tagKey, filter?.tagAllowlist)) continue;
          seen.add(tagKey);
          entries.push({ ...meta, count: 0 });
        }
      }

      entries.sort((a, b) => b.count - a.count || a.tagKey.localeCompare(b.tagKey));
      return entries;
    });
  }

  getTagMeta(workspaceId: WorkspaceId, tagKey: string): Promise<WorkspaceTagMeta | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(workspaceTags)
        .where(and(eq(workspaceTags.workspaceId, workspaceId), eq(workspaceTags.tagKey, tagKey)))
        .get();
      return row ? mapWorkspaceTagRow(row) : null;
    });
  }

  upsertTagMeta(
    workspaceId: WorkspaceId,
    tagKey: string,
    input: WorkspaceTagMetaPatchInput,
  ): Promise<WorkspaceTagMeta> {
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const existing = this.ctx.db
        .select()
        .from(workspaceTags)
        .where(and(eq(workspaceTags.workspaceId, workspaceId), eq(workspaceTags.tagKey, tagKey)))
        .get();

      const row = resolveMergedTagRow(workspaceId, tagKey, tagKey, ts, existing, existing, input);
      this.ctx.db
        .insert(workspaceTags)
        .values(row)
        .onConflictDoUpdate({
          target: [workspaceTags.workspaceId, workspaceTags.tagKey],
          set: {
            displayName: row.displayName,
            color: row.color,
            icon: row.icon,
            description: row.description,
            updatedAt: ts,
          },
        })
        .run();

      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        { entityType: "workspace_tag", entityId: tagKey, op: "put", occurredAt: ts },
      ]);
      return mapWorkspaceTagRow(row);
    });
  }

  countOutOfScopeTaggedDocuments(
    workspaceId: WorkspaceId,
    tagKey: string,
    filter: DocumentScopePushdownFilter,
  ): Promise<number> {
    return syncToPromise(() => {
      const totalRow = this.ctx.db
        .select({ docCount: count(documentTags.documentId) })
        .from(documentTags)
        .innerJoin(documents, eq(documentTags.documentId, documents.id))
        .where(
          and(
            eq(documents.workspaceId, workspaceId),
            eq(documents.visibility, "user"),
            eq(documentTags.tag, tagKey),
          ),
        )
        .get();
      const totalCount = Number(totalRow?.docCount ?? 0);
      if (totalCount === 0) return 0;

      const scopedConds = buildDrizzleDocumentScopeConditions(
        workspaceId,
        { ...filter, includeTrashed: true },
        { allowedVisibilities: ["user"], extraConditions: [eq(documentTags.tag, tagKey)] },
      );
      if (!scopedConds) return totalCount;

      const allowedRow = this.ctx.db
        .select({ docCount: count(documentTags.documentId) })
        .from(documentTags)
        .innerJoin(documents, eq(documentTags.documentId, documents.id))
        .where(and(...scopedConds))
        .get();
      return Math.max(0, totalCount - Number(allowedRow?.docCount ?? 0));
    });
  }

  renameOrMergeTag(
    workspaceId: WorkspaceId,
    sourceTag: string,
    targetTag: string,
    metaPatch?: WorkspaceTagMetaPatchInput,
  ): Promise<WorkspaceTagMutationResult> {
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const syncEntries: SyncChangeRecordInput[] = [];
      const existingSource = this.ctx.db
        .select()
        .from(workspaceTags)
        .where(and(eq(workspaceTags.workspaceId, workspaceId), eq(workspaceTags.tagKey, sourceTag)))
        .get();
      const existingTarget =
        targetTag === sourceTag
          ? existingSource
          : this.ctx.db
              .select()
              .from(workspaceTags)
              .where(and(eq(workspaceTags.workspaceId, workspaceId), eq(workspaceTags.tagKey, targetTag)))
              .get();

      const targetRow = resolveMergedTagRow(
        workspaceId,
        sourceTag,
        targetTag,
        ts,
        existingTarget,
        existingSource,
        metaPatch,
      );
      this.ctx.db
        .insert(workspaceTags)
        .values(targetRow)
        .onConflictDoUpdate({
          target: [workspaceTags.workspaceId, workspaceTags.tagKey],
          set: {
            displayName: targetRow.displayName,
            color: targetRow.color,
            icon: targetRow.icon,
            description: targetRow.description,
            updatedAt: ts,
          },
        })
        .run();

      if (targetTag !== sourceTag && existingSource) {
        this.ctx.db
          .delete(workspaceTags)
          .where(and(eq(workspaceTags.workspaceId, workspaceId), eq(workspaceTags.tagKey, sourceTag)))
          .run();
        syncEntries.push({ entityType: "workspace_tag", entityId: sourceTag, op: "del", occurredAt: ts });
      }
      syncEntries.push({ entityType: "workspace_tag", entityId: targetTag, op: "put", occurredAt: ts });

      const affectedDocumentIds =
        targetTag !== sourceTag
          ? rewriteTaggedDocumentsSync(this.ctx, workspaceId, sourceTag, targetTag, ts, syncEntries)
          : [];
      if (targetTag !== sourceTag) {
        rewriteDocumentTaskTagsSync(this.ctx, workspaceId, sourceTag, targetTag, ts);
      }
      const updatedSavedViewIds =
        targetTag !== sourceTag
          ? rewriteSavedViewsSync(this.ctx, workspaceId, sourceTag, targetTag, ts, syncEntries)
          : [];

      recordSyncChangeSync(this.ctx.sqlite, workspaceId, syncEntries);
      const countRow = this.ctx.db
        .select({ docCount: count(documentTags.documentId) })
        .from(documentTags)
        .innerJoin(documents, eq(documentTags.documentId, documents.id))
        .where(
          and(
            eq(documents.workspaceId, workspaceId),
            eq(documents.visibility, "user"),
            sql`${documents.trashedAt} IS NULL`,
            eq(documentTags.tag, targetTag),
          ),
        )
        .get();

      return {
        tag: { ...mapWorkspaceTagRow(targetRow), count: Number(countRow?.docCount ?? 0) },
        affectedDocumentIds,
        updatedSavedViewIds,
      };
    });
  }

  deleteTag(workspaceId: WorkspaceId, tagKey: string): Promise<WorkspaceTagDeleteResult> {
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const syncEntries: SyncChangeRecordInput[] = [];
      const existingMeta = this.ctx.db
        .select({ tagKey: workspaceTags.tagKey })
        .from(workspaceTags)
        .where(and(eq(workspaceTags.workspaceId, workspaceId), eq(workspaceTags.tagKey, tagKey)))
        .get();

      if (existingMeta) {
        this.ctx.db
          .delete(workspaceTags)
          .where(and(eq(workspaceTags.workspaceId, workspaceId), eq(workspaceTags.tagKey, tagKey)))
          .run();
        syncEntries.push({ entityType: "workspace_tag", entityId: tagKey, op: "del", occurredAt: ts });
      }

      const affectedDocumentIds = rewriteTaggedDocumentsSync(
        this.ctx,
        workspaceId,
        tagKey,
        null,
        ts,
        syncEntries,
      );
      const taskChanged = rewriteDocumentTaskTagsSync(this.ctx, workspaceId, tagKey, null, ts);
      const updatedSavedViewIds = rewriteSavedViewsSync(
        this.ctx,
        workspaceId,
        tagKey,
        null,
        ts,
        syncEntries,
      );
      if (syncEntries.length > 0) {
        recordSyncChangeSync(this.ctx.sqlite, workspaceId, syncEntries);
      }

      return {
        deleted:
          Boolean(existingMeta) ||
          affectedDocumentIds.length > 0 ||
          taskChanged ||
          updatedSavedViewIds.length > 0,
        affectedDocumentIds,
        updatedSavedViewIds,
      };
    });
  }
}
