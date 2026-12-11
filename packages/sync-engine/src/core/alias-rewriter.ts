import {
  asDocumentId,
  asHighlightId,
  asOutlineNodeId,
  asSavedViewId,
  asSpaceId,
  asTemplateId,
  type DocumentId,
  type HighlightId,
  type OutlineNodeId,
  type SavedViewId,
  type SpaceId,
  type SyncEntityType,
  type SyncMutationOp,
  type SyncOutlineBatchOperation,
  type TemplateId,
} from "@inkade/core";
import type { ClientAliasMapping } from "../types/index.ts";

export function buildAliasMap(aliases: readonly ClientAliasMapping[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of aliases) {
    map.set(entry.clientEntityId, entry.canonicalEntityId);
  }
  return map;
}

function resolveAliasedString(aliases: ReadonlyMap<string, string>, raw: string): string {
  let current = raw;
  const visited = new Set<string>();
  while (aliases.has(current) && !visited.has(current)) {
    visited.add(current);
    const next = aliases.get(current);
    if (next === undefined) break;
    current = next;
  }
  return current;
}

function resolveOptionalString(
  aliases: ReadonlyMap<string, string>,
  raw: string | null | undefined,
): string | null | undefined {
  return raw !== undefined && raw !== null ? resolveAliasedString(aliases, raw) : raw;
}

function resolveDocId(aliases: ReadonlyMap<string, string>, id: DocumentId): DocumentId {
  const resolved = resolveAliasedString(aliases, id);
  return resolved === id ? id : asDocumentId(resolved);
}

function resolveSpaceId(aliases: ReadonlyMap<string, string>, id: SpaceId): SpaceId {
  const resolved = resolveAliasedString(aliases, id);
  return resolved === id ? id : asSpaceId(resolved);
}

function resolveOutlineNodeId(
  aliases: ReadonlyMap<string, string>,
  id: OutlineNodeId,
): OutlineNodeId {
  const resolved = resolveAliasedString(aliases, id);
  return resolved === id ? id : asOutlineNodeId(resolved);
}

function resolveHighlightId(
  aliases: ReadonlyMap<string, string>,
  id: HighlightId,
): HighlightId {
  const resolved = resolveAliasedString(aliases, id);
  return resolved === id ? id : asHighlightId(resolved);
}

function resolveTemplateId(aliases: ReadonlyMap<string, string>, id: TemplateId): TemplateId {
  const resolved = resolveAliasedString(aliases, id);
  return resolved === id ? id : asTemplateId(resolved);
}

function resolveSavedViewId(aliases: ReadonlyMap<string, string>, id: SavedViewId): SavedViewId {
  const resolved = resolveAliasedString(aliases, id);
  return resolved === id ? id : asSavedViewId(resolved);
}

function rewriteOutlineSubOp(
  subOp: SyncOutlineBatchOperation,
  aliases: ReadonlyMap<string, string>,
): SyncOutlineBatchOperation {
  const nextDocId = subOp.documentId !== undefined ? resolveDocId(aliases, subOp.documentId) : undefined;
  switch (subOp.op) {
    case "create": {
      const nextId = subOp.id !== undefined ? resolveOutlineNodeId(aliases, subOp.id) : undefined;
      const nextParent = resolveOptionalString(aliases, subOp.parentNodeId);
      const nextAfter = resolveOptionalString(aliases, subOp.afterNodeId);
      const nextBefore = resolveOptionalString(aliases, subOp.beforeNodeId);
      const nextMirror = resolveOptionalString(aliases, subOp.mirrorOfNodeId);
      return {
        ...subOp,
        ...(nextDocId !== undefined ? { documentId: nextDocId } : {}),
        ...(nextId !== undefined ? { id: nextId } : {}),
        parentNodeId: nextParent ?? null,
        ...(nextAfter !== undefined ? { afterNodeId: nextAfter } : {}),
        ...(nextBefore !== undefined ? { beforeNodeId: nextBefore } : {}),
        ...(nextMirror !== undefined ? { mirrorOfNodeId: nextMirror } : {}),
      };
    }
    case "update": {
      const nextMirror = resolveOptionalString(aliases, subOp.mirrorOfNodeId);
      const nextRolledOver =
        subOp.rolledOverToDocId !== undefined && subOp.rolledOverToDocId !== null
          ? resolveDocId(aliases, subOp.rolledOverToDocId)
          : subOp.rolledOverToDocId;
      return {
        ...subOp,
        ...(nextDocId !== undefined ? { documentId: nextDocId } : {}),
        nodeId: resolveOutlineNodeId(aliases, subOp.nodeId),
        ...(nextMirror !== undefined ? { mirrorOfNodeId: nextMirror } : {}),
        ...(nextRolledOver !== undefined ? { rolledOverToDocId: nextRolledOver } : {}),
      };
    }
    case "move": {
      const nextParent =
        subOp.parentNodeId !== null ? resolveAliasedString(aliases, subOp.parentNodeId) : null;
      const nextAfter = resolveOptionalString(aliases, subOp.afterNodeId);
      const nextBefore = resolveOptionalString(aliases, subOp.beforeNodeId);
      return {
        ...subOp,
        ...(nextDocId !== undefined ? { documentId: nextDocId } : {}),
        nodeId: resolveOutlineNodeId(aliases, subOp.nodeId),
        parentNodeId: nextParent,
        ...(nextAfter !== undefined ? { afterNodeId: nextAfter } : {}),
        ...(nextBefore !== undefined ? { beforeNodeId: nextBefore } : {}),
      };
    }
    case "delete":
      return {
        ...subOp,
        ...(nextDocId !== undefined ? { documentId: nextDocId } : {}),
        nodeId: resolveOutlineNodeId(aliases, subOp.nodeId),
      };
  }
}

function rewriteSavedViewUpsertOp(
  op: Extract<SyncMutationOp, { kind: "saved_view.upsert" }>,
  aliases: ReadonlyMap<string, string>,
): Extract<SyncMutationOp, { kind: "saved_view.upsert" }> {
  const filter = op.input.filter;
  const nextTaskFilter = filter?.taskFilter
    ? {
        ...filter.taskFilter,
        ...(filter.taskFilter.spaceId !== undefined
          ? { spaceId: resolveSpaceId(aliases, filter.taskFilter.spaceId) }
          : {}),
      }
    : undefined;
  const nextFilter = filter
    ? {
        ...filter,
        ...(filter.spaceId !== undefined ? { spaceId: resolveSpaceId(aliases, filter.spaceId) } : {}),
        ...(nextTaskFilter !== undefined ? { taskFilter: nextTaskFilter } : {}),
      }
    : undefined;
  return {
    ...op,
    entityId: resolveSavedViewId(aliases, op.entityId),
    input: {
      ...op.input,
      ...(nextFilter !== undefined ? { filter: nextFilter } : {}),
    },
  };
}

function rewriteDocumentOrDailyOp(
  op: Extract<
    SyncMutationOp,
    {
      kind:
        | "document.create"
        | "document.update_content"
        | "document.trash"
        | "document.restore"
        | "markdown_task.patch"
        | "document.patch_meta"
        | "outline.batch"
        | "daily.append";
    }
  >,
  aliases: ReadonlyMap<string, string>,
): SyncMutationOp {
  switch (op.kind) {
    case "document.create":
      return {
        ...op,
        entityId: resolveDocId(aliases, op.entityId),
        input: { ...op.input, spaceId: resolveSpaceId(aliases, op.input.spaceId) },
      };
    case "document.update_content":
    case "document.trash":
    case "document.restore":
    case "markdown_task.patch":
      return { ...op, entityId: resolveDocId(aliases, op.entityId) };
    case "document.patch_meta":
      return {
        ...op,
        entityId: resolveDocId(aliases, op.entityId),
        patch: {
          ...op.patch,
          ...(op.patch.spaceId !== undefined
            ? { spaceId: resolveSpaceId(aliases, op.patch.spaceId) }
            : {}),
        },
      };
    case "outline.batch":
      return {
        ...op,
        entityId: resolveDocId(aliases, op.entityId),
        operations: op.operations.map((subOp) => rewriteOutlineSubOp(subOp, aliases)),
      };
    case "daily.append": {
      const nextParentNodeId =
        op.input.parentNodeId !== undefined && op.input.parentNodeId !== null
          ? resolveOutlineNodeId(aliases, op.input.parentNodeId)
          : op.input.parentNodeId;
      return {
        ...op,
        entityId: resolveAliasedString(aliases, op.entityId),
        nodeId: resolveOutlineNodeId(aliases, op.nodeId),
        input: {
          ...op.input,
          ...(op.input.parentNodeId !== undefined ? { parentNodeId: nextParentNodeId ?? null } : {}),
        },
      };
    }
  }
}

/**
 * Rewrites entity IDs inside any `SyncMutationOp` using a `clientEntityId -> canonicalEntityId` map.
 */
export function rewriteOpWithAliases(
  op: SyncMutationOp,
  aliases: ReadonlyMap<string, string>,
): SyncMutationOp {
  if (aliases.size === 0) return op;

  switch (op.kind) {
    case "document.create":
    case "document.update_content":
    case "document.trash":
    case "document.restore":
    case "markdown_task.patch":
    case "document.patch_meta":
    case "outline.batch":
    case "daily.append":
      return rewriteDocumentOrDailyOp(op, aliases);
    case "highlight.create":
    case "highlight.patch":
    case "highlight.delete":
      return {
        ...op,
        entityId: resolveHighlightId(aliases, op.entityId),
        documentId: resolveDocId(aliases, op.documentId),
      };
    case "highlight_comment.create":
    case "highlight_comment.delete":
      return {
        ...op,
        highlightId: resolveHighlightId(aliases, op.highlightId),
        documentId: resolveDocId(aliases, op.documentId),
      };
    case "space.upsert": {
      const nextParentId =
        op.input.parentId !== undefined && op.input.parentId !== null
          ? resolveSpaceId(aliases, op.input.parentId)
          : op.input.parentId;
      return {
        ...op,
        entityId: resolveSpaceId(aliases, op.entityId),
        input: {
          ...op.input,
          ...(op.input.parentId !== undefined ? { parentId: nextParentId ?? null } : {}),
        },
      };
    }
    case "space.archive":
    case "space.delete":
      return { ...op, entityId: resolveSpaceId(aliases, op.entityId) };
    case "space_property_schema.upsert":
      return {
        ...op,
        ...(op.spaceId !== undefined ? { spaceId: resolveSpaceId(aliases, op.spaceId) } : {}),
        ...(op.templateId !== undefined
          ? { templateId: resolveTemplateId(aliases, op.templateId) }
          : {}),
      };
    case "document_template.upsert":
    case "document_template.delete":
      return { ...op, entityId: resolveTemplateId(aliases, op.entityId) };
    case "saved_view.upsert":
      return rewriteSavedViewUpsertOp(op, aliases);
    case "saved_view.delete":
      return { ...op, entityId: resolveSavedViewId(aliases, op.entityId) };
    case "preferences.patch":
      return op;
    case "pdf_annotation.upsert":
      return {
        ...op,
        documentId: resolveDocId(aliases, op.documentId),
        ...(op.noteNodeId !== undefined
          ? { noteNodeId: resolveOutlineNodeId(aliases, op.noteNodeId) }
          : {}),
      };
    case "pdf_annotation.delete":
      return { ...op, documentId: resolveDocId(aliases, op.documentId) };
    case "tag.upsert_meta":
      return op;
    case "attachment.bind_document":
      return { ...op, documentId: resolveDocId(aliases, op.documentId) };
  }
}

/**
 * Maps a `SyncMutationOp` variant to its canonical `SyncEntityType`.
 */
export function inferSyncEntityTypeFromOp(op: SyncMutationOp): SyncEntityType {
  switch (op.kind) {
    case "document.create":
    case "document.update_content":
    case "document.patch_meta":
    case "document.trash":
    case "document.restore":
    case "markdown_task.patch":
    case "outline.batch":
    case "daily.append":
      return "document";
    case "highlight.create":
    case "highlight.patch":
    case "highlight.delete":
      return "document_highlight";
    case "highlight_comment.create":
    case "highlight_comment.delete":
      return "highlight_comment";
    case "space.upsert":
    case "space.archive":
    case "space.delete":
      return "space";
    case "space_property_schema.upsert":
      return "space_property_schema";
    case "document_template.upsert":
    case "document_template.delete":
      return "document_template";
    case "saved_view.upsert":
    case "saved_view.delete":
      return "saved_view";
    case "preferences.patch":
      return "user_preferences";
    case "pdf_annotation.upsert":
    case "pdf_annotation.delete":
      return "document_asset";
    case "tag.upsert_meta":
      return "workspace_tag";
    case "attachment.bind_document":
      return "attachment_meta";
  }
}
