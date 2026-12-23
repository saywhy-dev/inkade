import { and, asc, eq, isNull } from "drizzle-orm";
import {
  asSpaceId,
  asWorkspaceId,
  createId,
  createOrderKeyBetween,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  extractInlineTags,
  ID_PREFIXES,
  InkadeError,
  isValidOrderKey,
  type ActorType,
  type AuditBatchId,
  type HumanAgentActorType,
  type EntityRef,
  type ExecutionMode,
  type OutlineNode,
  type OutlineNodeId,
  type ThreadBindingId,
  CORE_ENTITY_TYPES,
  SYNC_CHANGELOG_OPS,
} from "@inkade/core";
import { documents, outlineNodes } from "../../../../schema/sqlite.ts";
import { syncObjectRootTitleTrustSync, upsertObjectRootSync } from "../../helpers/objects-root.ts";
import {
  addEntityTagsSync,
  nowIso,
  syncOutgoingEntityLinksSync,
  upsertSearchIndexAndFtsSync,
  type SqliteRepoContext,
} from "../../helpers/index.ts";
import { mapOutlineNodeRow } from "../../mappers/documents.ts";
import { recordOutlinePostMutationRevisionSync } from "./revision-helpers.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";

export interface ResolveOrderKeyOptions {
  readonly excludeNodeId?: string | undefined;
  readonly afterNodeId?: string | null | undefined;
  readonly beforeNodeId?: string | null | undefined;
  readonly explicitOrderKey?: string | undefined;
}

export interface InsertOutlineNodeRowInput {
  readonly id?: OutlineNodeId | undefined;
  readonly documentId: string;
  readonly parentNodeId: string | null;
  readonly orderKey: string;
  readonly contentMarkdown: string;
  readonly contentText: string;
  readonly noteMarkdown: string;
  readonly noteText: string;
  readonly checked: boolean | null;
  readonly collapsed: boolean;
  readonly authorType: HumanAgentActorType;
  readonly authorId: string | null;
  readonly sourceBindingId: ThreadBindingId | string | null;
  readonly mirrorOfNodeId: string | null;
  readonly embeddedEntity?: EntityRef | null | undefined;
  readonly ts?: string | undefined;
}

export interface UpdateOutlineNodeRowPatch {
  readonly contentMarkdown?: string | undefined;
  readonly contentText?: string | undefined;
  readonly noteMarkdown?: string | undefined;
  readonly noteText?: string | undefined;
  readonly checked?: boolean | null | undefined;
  readonly collapsed?: boolean | undefined;
  readonly sourceBindingId?: ThreadBindingId | string | null | undefined;
  readonly mirrorOfNodeId?: string | null | undefined;
  readonly rolledOverToDocId?: string | null | undefined;
  readonly embeddedEntity?: EntityRef | null | undefined;
  readonly updatedAt: string;
}

export function syncOutlineNodeContentEffectsSync(
  ctx: SqliteRepoContext,
  params: {
    readonly workspaceId: string;
    readonly doc: typeof documents.$inferSelect;
    readonly nodeId: string;
    readonly contentMarkdown: string;
    readonly contentText: string;
    readonly noteMarkdown: string;
    readonly noteText: string;
  },
): void {
  const combined = [params.contentMarkdown, params.noteMarkdown].filter(Boolean).join("\n");
  upsertObjectRootSync(ctx.db, {
    workspaceId: asWorkspaceId(params.workspaceId),
    entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
    entityId: params.nodeId,
    spaceId: asSpaceId(params.doc.spaceId),
    trashedAt: params.doc.trashedAt,
  });
  syncOutgoingEntityLinksSync(ctx.sqlite, ctx.db, {
    workspaceId: params.workspaceId,
    srcType: CORE_ENTITY_TYPES.byKey.OutlineNode,
    srcId: params.nodeId,
    srcSpaceId: params.doc.spaceId,
    markdown: combined,
  });
  const tags = extractInlineTags(combined);
  if (tags.length > 0) {
    addEntityTagsSync(ctx, {
      workspaceId: params.workspaceId,
      spaceId: params.doc.spaceId,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: params.doc.id,
      tags,
    });
  }
  if (params.doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) return;
  upsertSearchIndexAndFtsSync(ctx.sqlite, {
    entityKey: `nod:${params.nodeId}`,
    workspaceId: params.workspaceId,
    entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
    entitySubtype: params.doc.kind,
    entityId: params.nodeId,
    scopeRootId: params.doc.id,
    spaceId: params.doc.spaceId,
    trustTier: params.doc.trustTier,
    trashedAt: params.doc.trashedAt,
    updatedAt: params.doc.updatedAt,
    title: params.doc.title,
    body: [params.contentText, params.noteText].filter(Boolean).join(" "),
  });
}

export function collectOutlineSubtreeIdsSync(
  nodes: readonly (typeof outlineNodes.$inferSelect)[],
  rootId: string,
): string[] {
  const children = new Map<string, string[]>();
  for (const n of nodes) {
    if (!n.parentNodeId) continue;
    const list = children.get(n.parentNodeId) ?? [];
    list.push(n.id);
    children.set(n.parentNodeId, list);
  }
  const subtreeIds: string[] = [];
  const queue = [rootId];
  while (queue.length > 0) {
    const cur = queue.pop();
    if (!cur || subtreeIds.includes(cur)) continue;
    subtreeIds.push(cur);
    queue.push(...(children.get(cur) ?? []));
  }
  return subtreeIds;
}

export function requireActiveDocSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
): typeof documents.$inferSelect {
  const doc = ctx.db
    .select()
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
    .get();
  if (!doc || doc.trashedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
  }
  return doc;
}

export function requireActiveNodeSync(
  ctx: SqliteRepoContext,
  documentId: string,
  nodeId: string,
): typeof outlineNodes.$inferSelect {
  const row = ctx.db
    .select()
    .from(outlineNodes)
    .where(and(eq(outlineNodes.documentId, documentId), eq(outlineNodes.id, nodeId)))
    .get();
  if (!row || row.deletedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Outline node "${nodeId}" not found`);
  }
  return row;
}

export function assertOutlineCycleSync(
  ctx: SqliteRepoContext,
  documentId: string,
  nodeId: string,
  newParentId: string | null,
): void {
  if (newParentId === null) return;
  if (newParentId === nodeId) {
    throw new InkadeError("INVALID_PARENT_CYCLE", "An outline node cannot be its own parent");
  }
  const rows = ctx.db
    .select({
      id: outlineNodes.id,
      parentNodeId: outlineNodes.parentNodeId,
      deletedAt: outlineNodes.deletedAt,
    })
    .from(outlineNodes)
    .where(eq(outlineNodes.documentId, documentId))
    .all();
  const parentMap = new Map(rows.map((r) => [r.id, r]));
  const targetParent = parentMap.get(newParentId);
  if (!targetParent || targetParent.deletedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Parent outline node "${newParentId}" not found`);
  }
  const visited = new Set<string>([nodeId]);
  let cursor: string | null = newParentId;
  while (cursor !== null) {
    if (visited.has(cursor)) {
      throw new InkadeError(
        "INVALID_PARENT_CYCLE",
        `Moving node "${nodeId}" under "${newParentId}" creates a cycle`,
      );
    }
    visited.add(cursor);
    cursor = parentMap.get(cursor)?.parentNodeId ?? null;
  }
}

export function resolveOutlineOrderKeySync(
  ctx: SqliteRepoContext,
  documentId: string,
  parentNodeId: string | null,
  options?: ResolveOrderKeyOptions,
): string {
  if (options?.explicitOrderKey) {
    if (!isValidOrderKey(options.explicitOrderKey)) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Invalid explicit orderKey "${options.explicitOrderKey}"`,
      );
    }
    return options.explicitOrderKey;
  }
  const siblings = ctx.db
    .select({ id: outlineNodes.id, orderKey: outlineNodes.orderKey })
    .from(outlineNodes)
    .where(
      and(
        eq(outlineNodes.documentId, documentId),
        isNull(outlineNodes.deletedAt),
        parentNodeId === null
          ? isNull(outlineNodes.parentNodeId)
          : eq(outlineNodes.parentNodeId, parentNodeId),
      ),
    )
    .orderBy(asc(outlineNodes.orderKey), asc(outlineNodes.id))
    .all()
    .filter((s) => s.id !== options?.excludeNodeId);

  const { afterNodeId, beforeNodeId } = options ?? {};
  if (afterNodeId && beforeNodeId) {
    const a = siblings.findIndex((s) => s.id === afterNodeId);
    const b = siblings.findIndex((s) => s.id === beforeNodeId);
    if (a < 0 || b < 0) {
      throw new InkadeError("NOT_FOUND", "Reference sibling node not found under parent");
    }
    return createOrderKeyBetween(siblings[a]?.orderKey ?? null, siblings[b]?.orderKey ?? null);
  }
  if (afterNodeId) {
    const idx = siblings.findIndex((s) => s.id === afterNodeId);
    if (idx < 0) throw new InkadeError("NOT_FOUND", `Reference sibling "${afterNodeId}" not found`);
    return createOrderKeyBetween(siblings[idx]?.orderKey ?? null, siblings[idx + 1]?.orderKey ?? null);
  }
  if (beforeNodeId) {
    const idx = siblings.findIndex((s) => s.id === beforeNodeId);
    if (idx < 0) throw new InkadeError("NOT_FOUND", `Reference sibling "${beforeNodeId}" not found`);
    return createOrderKeyBetween(
      idx > 0 ? (siblings[idx - 1]?.orderKey ?? null) : null,
      siblings[idx]?.orderKey ?? null,
    );
  }
  return createOrderKeyBetween(siblings.at(-1)?.orderKey ?? null, null);
}

export function insertOutlineNodeRowSync(
  ctx: SqliteRepoContext,
  input: InsertOutlineNodeRowInput,
): OutlineNode {
  const ts = input.ts ?? nowIso();
  const row: typeof outlineNodes.$inferSelect = {
    id: input.id ?? createId(ID_PREFIXES.outlineNode),
    documentId: input.documentId,
    parentNodeId: input.parentNodeId,
    orderKey: input.orderKey,
    contentMarkdown: input.contentMarkdown,
    contentText: input.contentText,
    noteMarkdown: input.noteMarkdown,
    noteText: input.noteText,
    checked: input.checked,
    collapsed: input.collapsed,
    authorType: input.authorType,
    authorId: input.authorId,
    sourceBindingId: input.sourceBindingId,
    mirrorOfNodeId: input.mirrorOfNodeId,
    rolledOverToDocId: null,
    embeddedEntityType: input.embeddedEntity?.entityType ?? null,
    embeddedEntityId: input.embeddedEntity?.entityId ?? null,
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
  };
  const docMeta = ctx.db
    .select({
      workspaceId: documents.workspaceId,
      spaceId: documents.spaceId,
      trashedAt: documents.trashedAt,
    })
    .from(documents)
    .where(eq(documents.id, input.documentId))
    .get();
  if (docMeta) {
    upsertObjectRootSync(ctx.db, {
      workspaceId: asWorkspaceId(docMeta.workspaceId),
      entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
      entityId: row.id,
      spaceId: asSpaceId(docMeta.spaceId),
      trashedAt: docMeta.trashedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  }
  ctx.db.insert(outlineNodes).values(row).run();
  return mapOutlineNodeRow(row);
}

export function updateOutlineNodeRowSync(
  ctx: SqliteRepoContext,
  documentId: string,
  nodeId: string,
  patch: UpdateOutlineNodeRowPatch,
): OutlineNode {
  const embeddedPatch =
    patch.embeddedEntity !== undefined
      ? {
          embeddedEntityType: patch.embeddedEntity?.entityType ?? null,
          embeddedEntityId: patch.embeddedEntity?.entityId ?? null,
        }
      : {};
  ctx.db
    .update(outlineNodes)
    .set({
      ...(patch.contentMarkdown !== undefined ? { contentMarkdown: patch.contentMarkdown } : {}),
      ...(patch.contentText !== undefined ? { contentText: patch.contentText } : {}),
      ...(patch.noteMarkdown !== undefined ? { noteMarkdown: patch.noteMarkdown } : {}),
      ...(patch.noteText !== undefined ? { noteText: patch.noteText } : {}),
      ...(patch.checked !== undefined ? { checked: patch.checked } : {}),
      ...(patch.collapsed !== undefined ? { collapsed: patch.collapsed } : {}),
      ...(patch.sourceBindingId !== undefined ? { sourceBindingId: patch.sourceBindingId } : {}),
      ...(patch.mirrorOfNodeId !== undefined ? { mirrorOfNodeId: patch.mirrorOfNodeId } : {}),
      ...(patch.rolledOverToDocId !== undefined ? { rolledOverToDocId: patch.rolledOverToDocId } : {}),
      ...embeddedPatch,
      updatedAt: patch.updatedAt,
    })
    .where(and(eq(outlineNodes.documentId, documentId), eq(outlineNodes.id, nodeId)))
    .run();
  return mapOutlineNodeRow(requireActiveNodeSync(ctx, documentId, nodeId));
}

export function recordOutlineOrTouchDocSync(
  ctx: SqliteRepoContext,
  doc: typeof documents.$inferSelect,
  actorType: ActorType,
  actorId: string | null,
  summary: string,
  ts: string,
  updateLastEditedBy = true,
  auditContext?: {
    readonly batchId?: AuditBatchId | null | undefined;
    readonly executionMode?: ExecutionMode | undefined;
  },
): void {
  if (doc.kind === DOCUMENT_KINDS.byKey.Outline) {
    recordOutlinePostMutationRevisionSync(ctx.db, {
      documentId: doc.id,
      currentVersion: doc.version,
      actorType,
      actorId,
      changeSummary: summary,
      batchId: auditContext?.batchId,
      executionMode: auditContext?.executionMode,
      ts,
      updateLastEditedBy,
    });
  } else {
    ctx.db.update(documents).set({ updatedAt: ts }).where(eq(documents.id, doc.id)).run();
    syncObjectRootTitleTrustSync(
      ctx.db,
      asWorkspaceId(doc.workspaceId),
      CORE_ENTITY_TYPES.byKey.Document,
      doc.id,
      {},
      ts,
    );
  }
  recordSyncChangeSync(ctx.sqlite, doc.workspaceId, [
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: doc.id,
      op: SYNC_CHANGELOG_OPS.byKey.Put,
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
      scopeRootId: doc.id,
      spaceId: asSpaceId(doc.spaceId),
      entitySubtype: doc.kind,
      visibility: doc.visibility,
      occurredAt: ts,
    },
  ]);
}
