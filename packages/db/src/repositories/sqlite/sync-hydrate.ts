import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  asDocumentId,
  asSpaceId,
  cloneDefaultUserPreferences,
  jsonRecordSchema,
  parseJsonWithSchema,
  parseUserPreferences,
  type SyncEntityType,
} from "@inkade/core";
import {
  adeThreadBindings,
  attachments,
  calendarEventsCache,
  contextPacks,
  documentArtifacts,
  documentAssets,
  documentHighlights,
  documents,
  documentTemplates,
  highlightComments,
  outlineNodes,
  savedViews,
  spacePropertySchemas,
  spaces,
  userPreferences,
  workspaces,
} from "../../schema/sqlite.ts";
import type { SyncHydratedEntityItem, SyncScopeFilter } from "../ports/sync.port.ts";
import {
  chunkIdsForInArray,
  loadTagsForDocumentsSync,
  loadTriageForDocumentsSync,
  type SqliteRepoContext,
} from "./helpers.ts";
import {
  mapAttachmentRow,
  mapCalendarEventCacheRow,
  mapContextPackRow,
  mapDocumentArtifactRow,
  mapDocumentAssetRow,
  mapDocumentRow,
  mapHighlightCommentRow,
  mapHighlightRow,
  mapOutlineNodeRow,
  mapSavedViewRow,
  mapSpacePropertySchemaRow,
  mapSpaceRow,
  mapTemplateRow,
  mapThreadBindingRow,
  mapWorkspaceRow,
} from "./mappers/index.ts";

function isDocAllowedByScope(
  doc: {
    readonly id: string;
    readonly spaceId: string;
    readonly kind: string;
    readonly visibility: string;
    readonly trashedAt: string | null;
  },
  tags: readonly string[],
  scope: SyncScopeFilter,
): boolean {
  if (doc.trashedAt !== null) return false;
  if (doc.visibility !== "user" && doc.visibility !== "tasks_inbox") return false;
  if (scope.allowedSpaceIds !== "*" && !scope.allowedSpaceIds.includes(asSpaceId(doc.spaceId))) {
    return false;
  }
  if (scope.allowedKinds !== undefined && !scope.allowedKinds.includes(doc.kind as never)) {
    return false;
  }
  if (scope.tagAllowlist !== undefined) {
    if (scope.tagAllowlist.length === 0) return false;
    if (!tags.some((t) => scope.tagAllowlist?.includes(t))) return false;
  }
  return true;
}

function loadAllowedDocMetaMap(
  ctx: SqliteRepoContext,
  workspaceId: string,
  docIds: readonly string[],
  scope: SyncScopeFilter,
): Map<string, { readonly spaceId: string }> {
  const uniqueIds = [...new Set(docIds)];
  const allowed = new Map<string, { readonly spaceId: string }>();
  if (uniqueIds.length === 0) return allowed;

  const docRows = chunkIdsForInArray(uniqueIds).flatMap((chunk) =>
    ctx.db
      .select({
        id: documents.id,
        spaceId: documents.spaceId,
        kind: documents.kind,
        visibility: documents.visibility,
        trashedAt: documents.trashedAt,
      })
      .from(documents)
      .where(and(eq(documents.workspaceId, workspaceId), inArray(documents.id, chunk)))
      .all(),
  );
  const tagsMap =
    scope.tagAllowlist !== undefined
      ? loadTagsForDocumentsSync(ctx.db, docRows.map((d) => d.id))
      : new Map<string, string[]>();

  for (const row of docRows) {
    if (isDocAllowedByScope(row, tagsMap.get(row.id) ?? [], scope)) {
      allowed.set(row.id, { spaceId: row.spaceId });
    }
  }
  return allowed;
}

/**
 * Hydrates sync entities for Pull responses while enforcing Server-Enforced Scope,
 * stripping server-only `extractedPagesJson` on `document_asset`, and isolating `user_preferences`.
 */
export function hydrateEntitiesForSyncSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  scope: SyncScopeFilter,
  items: readonly {
    readonly entityType: SyncEntityType;
    readonly entityId: string;
    readonly syncSeq: number;
  }[],
): SyncHydratedEntityItem[] {
  const byType = new Map<SyncEntityType, Map<string, number>>();
  for (const item of items) {
    const map = byType.get(item.entityType) ?? new Map<string, number>();
    map.set(item.entityId, item.syncSeq);
    byType.set(item.entityType, map);
  }

  const results: SyncHydratedEntityItem[] = [];

  // 1. workspace
  const wsMap = byType.get("workspace");
  if (wsMap?.has(workspaceId)) {
    const row = ctx.db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
    if (row) {
      results.push({
        entityType: "workspace",
        entityId: row.id,
        syncSeq: wsMap.get(workspaceId)!,
        spaceId: null,
        documentId: null,
        data: mapWorkspaceRow(row),
      });
    }
  }

  // 2. space
  const spaceMap = byType.get("space");
  if (spaceMap && spaceMap.size > 0) {
    const ids = [...spaceMap.keys()];
    for (const chunk of chunkIdsForInArray(ids)) {
      const rows = ctx.db
        .select()
        .from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), inArray(spaces.id, chunk)))
        .all();
      for (const row of rows) {
        if (
          scope.allowedSpaceIds !== "*" &&
          !scope.allowedSpaceIds.includes(asSpaceId(row.id))
        ) {
          continue;
        }
        results.push({
          entityType: "space",
          entityId: row.id,
          syncSeq: spaceMap.get(row.id)!,
          spaceId: asSpaceId(row.id),
          documentId: null,
          data: mapSpaceRow(row),
        });
      }
    }
  }

  // 3. document (embeds tags + triage, strict visibility & active filter)
  const docMap = byType.get("document");
  if (docMap && docMap.size > 0) {
    const ids = [...docMap.keys()];
    for (const chunk of chunkIdsForInArray(ids)) {
      const rows = ctx.db
        .select()
        .from(documents)
        .where(and(eq(documents.workspaceId, workspaceId), inArray(documents.id, chunk)))
        .all();
      const rowIds = rows.map((r) => r.id);
      const tagsMap = loadTagsForDocumentsSync(ctx.db, rowIds);
      const triageMap = loadTriageForDocumentsSync(ctx.db, rowIds);
      for (const row of rows) {
        const tags = tagsMap.get(row.id) ?? [];
        if (!isDocAllowedByScope(row, tags, scope)) continue;
        results.push({
          entityType: "document",
          entityId: row.id,
          syncSeq: docMap.get(row.id)!,
          spaceId: asSpaceId(row.spaceId),
          documentId: asDocumentId(row.id),
          data: mapDocumentRow(row, tags, triageMap.get(row.id)),
        });
      }
    }
  }

  // 4. outline_node
  const nodeMap = byType.get("outline_node");
  if (nodeMap && nodeMap.size > 0) {
    const rows = chunkIdsForInArray([...nodeMap.keys()]).flatMap((chunk) =>
      ctx.db
        .select()
        .from(outlineNodes)
        .where(and(inArray(outlineNodes.id, chunk), isNull(outlineNodes.deletedAt)))
        .all(),
    );
    const allowedDocs = loadAllowedDocMetaMap(
      ctx,
      workspaceId,
      rows.map((r) => r.documentId),
      scope,
    );
    for (const row of rows) {
      const docMeta = allowedDocs.get(row.documentId);
      if (!docMeta) continue;
      results.push({
        entityType: "outline_node",
        entityId: row.id,
        syncSeq: nodeMap.get(row.id)!,
        spaceId: asSpaceId(docMeta.spaceId),
        documentId: asDocumentId(row.documentId),
        data: mapOutlineNodeRow(row),
      });
    }
  }

  // 5. document_highlight
  const hlMap = byType.get("document_highlight");
  if (hlMap && hlMap.size > 0) {
    const rows = chunkIdsForInArray([...hlMap.keys()]).flatMap((chunk) =>
      ctx.db
        .select()
        .from(documentHighlights)
        .where(
          and(eq(documentHighlights.workspaceId, workspaceId), inArray(documentHighlights.id, chunk)),
        )
        .all(),
    );
    const allowedDocs = loadAllowedDocMetaMap(
      ctx,
      workspaceId,
      rows.map((r) => r.documentId),
      scope,
    );
    for (const row of rows) {
      const docMeta = allowedDocs.get(row.documentId);
      if (!docMeta) continue;
      results.push({
        entityType: "document_highlight",
        entityId: row.id,
        syncSeq: hlMap.get(row.id)!,
        spaceId: asSpaceId(docMeta.spaceId),
        documentId: asDocumentId(row.documentId),
        data: mapHighlightRow(row),
      });
    }
  }

  // 6. highlight_comment
  const cmtMap = byType.get("highlight_comment");
  if (cmtMap && cmtMap.size > 0) {
    const rows = chunkIdsForInArray([...cmtMap.keys()]).flatMap((chunk) =>
      ctx.db
        .select()
        .from(highlightComments)
        .where(
          and(eq(highlightComments.workspaceId, workspaceId), inArray(highlightComments.id, chunk)),
        )
        .all(),
    );
    const allowedDocs = loadAllowedDocMetaMap(
      ctx,
      workspaceId,
      rows.map((r) => r.documentId),
      scope,
    );
    for (const row of rows) {
      const docMeta = allowedDocs.get(row.documentId);
      if (!docMeta) continue;
      results.push({
        entityType: "highlight_comment",
        entityId: row.id,
        syncSeq: cmtMap.get(row.id)!,
        spaceId: asSpaceId(docMeta.spaceId),
        documentId: asDocumentId(row.documentId),
        data: mapHighlightCommentRow(row),
      });
    }
  }

  // 7. document_template
  const tplMap = byType.get("document_template");
  if (tplMap && tplMap.size > 0) {
    const rows = chunkIdsForInArray([...tplMap.keys()]).flatMap((chunk) =>
      ctx.db
        .select()
        .from(documentTemplates)
        .where(
          and(eq(documentTemplates.workspaceId, workspaceId), inArray(documentTemplates.id, chunk)),
        )
        .all(),
    );
    for (const row of rows) {
      if (scope.allowedKinds !== undefined && !scope.allowedKinds.includes(row.kind)) {
        continue;
      }
      results.push({
        entityType: "document_template",
        entityId: row.id,
        syncSeq: tplMap.get(row.id)!,
        spaceId: null,
        documentId: null,
        data: mapTemplateRow(row),
      });
    }
  }

  // 8. saved_view (hide views pinned to unauthorized spaceId or disallowed kind)
  const viewMap = byType.get("saved_view");
  if (viewMap && viewMap.size > 0) {
    const rows = chunkIdsForInArray([...viewMap.keys()]).flatMap((chunk) =>
      ctx.db
        .select()
        .from(savedViews)
        .where(and(eq(savedViews.workspaceId, workspaceId), inArray(savedViews.id, chunk)))
        .all(),
    );
    for (const row of rows) {
      const mapped = mapSavedViewRow(row);
      const filterSpaceId = mapped.filter.spaceId;
      if (
        filterSpaceId &&
        scope.allowedSpaceIds !== "*" &&
        !scope.allowedSpaceIds.includes(asSpaceId(filterSpaceId))
      ) {
        continue;
      }
      const filterKind = mapped.filter.kind;
      if (
        filterKind &&
        scope.allowedKinds !== undefined &&
        !scope.allowedKinds.includes(filterKind)
      ) {
        continue;
      }
      results.push({
        entityType: "saved_view",
        entityId: row.id,
        syncSeq: viewMap.get(row.id)!,
        spaceId: filterSpaceId ? asSpaceId(filterSpaceId) : null,
        documentId: null,
        data: mapped,
      });
    }
  }

  // 9. space_property_schema
  const spsMap = byType.get("space_property_schema");
  if (spsMap && spsMap.size > 0) {
    const rows = chunkIdsForInArray([...spsMap.keys()]).flatMap((chunk) =>
      ctx.db
        .select()
        .from(spacePropertySchemas)
        .where(
          and(
            eq(spacePropertySchemas.workspaceId, workspaceId),
            inArray(spacePropertySchemas.id, chunk),
          ),
        )
        .all(),
    );
    for (const row of rows) {
      if (
        row.spaceId !== null &&
        scope.allowedSpaceIds !== "*" &&
        !scope.allowedSpaceIds.includes(asSpaceId(row.spaceId))
      ) {
        continue;
      }
      results.push({
        entityType: "space_property_schema",
        entityId: row.id,
        syncSeq: spsMap.get(row.id)!,
        spaceId: row.spaceId ? asSpaceId(row.spaceId) : null,
        documentId: null,
        data: mapSpacePropertySchemaRow(row),
      });
    }
  }

  // 10. user_preferences (STRICT principalKey isolation — NEVER emit cross-principal preferences)
  const prefMap = byType.get("user_preferences");
  if (prefMap && prefMap.has(scope.principalKey)) {
    const row = ctx.db
      .select()
      .from(userPreferences)
      .where(
        and(
          eq(userPreferences.workspaceId, workspaceId),
          eq(userPreferences.principalKey, scope.principalKey),
        ),
      )
      .get();
    if (row) {
      const parsed = parseJsonWithSchema(row.prefsJson, jsonRecordSchema, null);
      const preferences = parsed ? parseUserPreferences(parsed) : cloneDefaultUserPreferences();
      results.push({
        entityType: "user_preferences",
        entityId: row.principalKey,
        syncSeq: prefMap.get(scope.principalKey)!,
        spaceId: null,
        documentId: null,
        data: {
          principalKey: row.principalKey,
          preferences,
          updatedAt: row.updatedAt,
        },
      });
    }
  }

  // 11. attachment_meta
  const attMap = byType.get("attachment_meta");
  if (attMap && attMap.size > 0) {
    const rows = chunkIdsForInArray([...attMap.keys()]).flatMap((chunk) =>
      ctx.db
        .select()
        .from(attachments)
        .where(and(eq(attachments.workspaceId, workspaceId), inArray(attachments.id, chunk)))
        .all(),
    );
    const docIds = rows.map((r) => r.documentId).filter((id): id is string => id !== null);
    const allowedDocs = loadAllowedDocMetaMap(ctx, workspaceId, docIds, scope);
    for (const row of rows) {
      if (row.documentId !== null) {
        const docMeta = allowedDocs.get(row.documentId);
        if (!docMeta) continue;
        results.push({
          entityType: "attachment_meta",
          entityId: row.id,
          syncSeq: attMap.get(row.id)!,
          spaceId: asSpaceId(docMeta.spaceId),
          documentId: asDocumentId(row.documentId),
          data: mapAttachmentRow(row),
        });
      } else if (scope.allowedSpaceIds === "*") {
        results.push({
          entityType: "attachment_meta",
          entityId: row.id,
          syncSeq: attMap.get(row.id)!,
          spaceId: null,
          documentId: null,
          data: mapAttachmentRow(row),
        });
      }
    }
  }

  // 12. document_asset (explicitly strips unbounded extractedPagesJson on sync)
  const assetMap = byType.get("document_asset");
  if (assetMap && assetMap.size > 0) {
    const rows = chunkIdsForInArray([...assetMap.keys()]).flatMap((chunk) =>
      ctx.db
        .select()
        .from(documentAssets)
        .where(and(eq(documentAssets.workspaceId, workspaceId), inArray(documentAssets.id, chunk)))
        .all(),
    );
    const docIds = rows
      .map((r) => r.companionDocumentId)
      .filter((id): id is string => id !== null);
    const allowedDocs = loadAllowedDocMetaMap(ctx, workspaceId, docIds, scope);
    const attIds = [...new Set(rows.map((r) => r.attachmentId))];
    const attLookup = new Map(
      chunkIdsForInArray(attIds)
        .flatMap((chunk) =>
          ctx.db.select().from(attachments).where(inArray(attachments.id, chunk)).all(),
        )
        .map((a) => [a.id, a]),
    );
    for (const row of rows) {
      const docMeta = row.companionDocumentId ? allowedDocs.get(row.companionDocumentId) : null;
      if (row.companionDocumentId && !docMeta) continue;
      if (!row.companionDocumentId && scope.allowedSpaceIds !== "*") continue;
      const mapped = mapDocumentAssetRow(row, attLookup.get(row.attachmentId) ?? null);
      const { extractedPages: _stripped, ...syncSafeAsset } = mapped;
      results.push({
        entityType: "document_asset",
        entityId: row.id,
        syncSeq: assetMap.get(row.id)!,
        spaceId: docMeta ? asSpaceId(docMeta.spaceId) : null,
        documentId: row.companionDocumentId ? asDocumentId(row.companionDocumentId) : null,
        data: syncSafeAsset,
      });
    }
  }

  // 13. document_artifact
  const artMap = byType.get("document_artifact");
  if (artMap && artMap.size > 0) {
    const rows = chunkIdsForInArray([...artMap.keys()]).flatMap((chunk) =>
      ctx.db
        .select()
        .from(documentArtifacts)
        .where(
          and(
            eq(documentArtifacts.workspaceId, workspaceId),
            inArray(documentArtifacts.id, chunk),
            isNull(documentArtifacts.deletedAt),
          ),
        )
        .all(),
    );
    const allowedDocs = loadAllowedDocMetaMap(
      ctx,
      workspaceId,
      rows.map((r) => r.documentId),
      scope,
    );
    for (const row of rows) {
      const docMeta = allowedDocs.get(row.documentId);
      if (!docMeta) continue;
      results.push({
        entityType: "document_artifact",
        entityId: row.id,
        syncSeq: artMap.get(row.id)!,
        spaceId: asSpaceId(docMeta.spaceId),
        documentId: asDocumentId(row.documentId),
        data: mapDocumentArtifactRow(row),
      });
    }
  }

  // 14. thread_binding
  const bndMap = byType.get("thread_binding");
  if (bndMap && bndMap.size > 0) {
    const rows = chunkIdsForInArray([...bndMap.keys()]).flatMap((chunk) =>
      ctx.db
        .select()
        .from(adeThreadBindings)
        .where(
          and(eq(adeThreadBindings.workspaceId, workspaceId), inArray(adeThreadBindings.id, chunk)),
        )
        .all(),
    );
    const allowedDocs = loadAllowedDocMetaMap(
      ctx,
      workspaceId,
      rows.map((r) => r.documentId),
      scope,
    );
    for (const row of rows) {
      const docMeta = allowedDocs.get(row.documentId);
      if (!docMeta) continue;
      results.push({
        entityType: "thread_binding",
        entityId: row.id,
        syncSeq: bndMap.get(row.id)!,
        spaceId: asSpaceId(docMeta.spaceId),
        documentId: asDocumentId(row.documentId),
        data: mapThreadBindingRow(row),
      });
    }
  }

  // 15. calendar_event (windowed to +/- 60 days around now)
  const calMap = byType.get("calendar_event");
  if (calMap && calMap.size > 0) {
    const nowMs = Date.now();
    const minIso = new Date(nowMs - 60 * 24 * 3600 * 1000).toISOString();
    const maxIso = new Date(nowMs + 60 * 24 * 3600 * 1000).toISOString();
    const rows = chunkIdsForInArray([...calMap.keys()]).flatMap((chunk) =>
      ctx.db
        .select()
        .from(calendarEventsCache)
        .where(
          and(
            eq(calendarEventsCache.workspaceId, workspaceId),
            inArray(calendarEventsCache.id, chunk),
          ),
        )
        .all(),
    );
    for (const row of rows) {
      if (row.endAt < minIso || row.startAt > maxIso) continue;
      results.push({
        entityType: "calendar_event",
        entityId: row.id,
        syncSeq: calMap.get(row.id)!,
        spaceId: null,
        documentId: null,
        data: mapCalendarEventCacheRow(row),
      });
    }
  }

  // 16. context_pack (scrub unauthorized pinnedDocIds / spaceIds from rules under restricted scopes)
  const packMap = byType.get("context_pack");
  if (packMap && packMap.size > 0) {
    const rows = chunkIdsForInArray([...packMap.keys()]).flatMap((chunk) =>
      ctx.db
        .select()
        .from(contextPacks)
        .where(and(eq(contextPacks.workspaceId, workspaceId), inArray(contextPacks.id, chunk)))
        .all(),
    );
    const mappedPacks = rows.map((row) => ({ row, mapped: mapContextPackRow(row) }));
    const isRestricted =
      scope.allowedSpaceIds !== "*" ||
      scope.allowedKinds !== undefined ||
      scope.tagAllowlist !== undefined;
    const allPinnedIds = isRestricted
      ? mappedPacks.flatMap(({ mapped }) => mapped.rules.pinnedDocIds ?? [])
      : [];
    const allowedPinned =
      allPinnedIds.length > 0 ? loadAllowedDocMetaMap(ctx, workspaceId, allPinnedIds, scope) : null;

    for (const { row, mapped } of mappedPacks) {
      const sanitized = isRestricted
        ? {
            ...mapped,
            rules: {
              ...mapped.rules,
              ...(mapped.rules.spaceIds
                ? {
                    spaceIds:
                      scope.allowedSpaceIds === "*"
                        ? mapped.rules.spaceIds
                        : mapped.rules.spaceIds.filter((sid) =>
                            scope.allowedSpaceIds.includes(sid),
                          ),
                  }
                : {}),
              ...(mapped.rules.pinnedDocIds
                ? {
                    pinnedDocIds: mapped.rules.pinnedDocIds.filter(
                      (did) => allowedPinned?.has(did) ?? false,
                    ),
                  }
                : {}),
            },
          }
        : mapped;
      results.push({
        entityType: "context_pack",
        entityId: row.id,
        syncSeq: packMap.get(row.id)!,
        spaceId: null,
        documentId: null,
        data: sanitized,
      });
    }
  }

  return results;
}
