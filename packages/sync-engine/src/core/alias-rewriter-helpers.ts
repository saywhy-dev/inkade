import {
  asAttachmentId,
  asDocumentAssetId,
  asDocumentId,
  asOutlineNodeId,
  asPdfAnnotationId,
  asSpaceId,
  CORE_ENTITY_TYPES,
  SYNC_OP_NAMES,
  type DailyAppendOp,
  type EntityRef,
  type ObjectLifecycleOp,
  type ObjectPatchOp,
  type ObjectUpsertOp,
  type OpenEntityType,
  type OutlineBatchOp,
  type ProsePatchOp,
  type SyncMutationOp,
  type SyncOutlineBatchOperation,
} from "@inkade/core";
import type { ClientAliasMapping } from "../types/index.ts";

export function buildAliasMap(aliases: readonly ClientAliasMapping[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of aliases) {
    map.set(entry.clientEntityId, entry.canonicalEntityId);
  }
  return map;
}

export function resolveAliasedString(aliases: ReadonlyMap<string, string>, raw: string): string {
  let current = raw;
  const visited = new Set<string>();
  while (aliases.has(current)) {
    if (visited.has(current)) break;
    visited.add(current);
    const next = aliases.get(current);
    if (next === undefined) break;
    current = next;
  }
  return current;
}

export function resolveOptionalString(
  aliases: ReadonlyMap<string, string>,
  raw: string | null | undefined,
): string | null | undefined {
  return raw !== undefined && raw !== null ? resolveAliasedString(aliases, raw) : raw;
}

export function resolveTypedId<T extends string>(
  aliases: ReadonlyMap<string, string>,
  id: T,
  coerce: (raw: string) => T,
): T {
  const resolved = resolveAliasedString(aliases, id);
  return resolved === id ? id : coerce(resolved);
}

export function resolveOptionalTypedId<T extends string>(
  aliases: ReadonlyMap<string, string>,
  id: T | null | undefined,
  coerce: (raw: string) => T,
): T | null | undefined {
  if (id === undefined || id === null) return id;
  return resolveTypedId(aliases, id, coerce);
}

/**
 * Resolves a client-generated temporary ID inside a polymorphic `(entityType, entityId)` pair
 * into its server-assigned canonical ID when present in `aliases`.
 */
export function resolveEntityRefAlias(
  aliases: ReadonlyMap<string, string>,
  _entityType: OpenEntityType,
  entityId: string,
): string {
  return resolveAliasedString(aliases, entityId);
}

function rewriteEmbeddedEntity(
  aliases: ReadonlyMap<string, string>,
  ref: EntityRef | null | undefined,
): EntityRef | null | undefined {
  if (!ref) return ref;
  const resolved = resolveEntityRefAlias(aliases, ref.entityType, ref.entityId);
  return resolved === ref.entityId ? ref : { ...ref, entityId: resolved };
}

export function rewriteAnchorWithNodeId<T extends object>(
  aliases: ReadonlyMap<string, string>,
  anchor: T | null | undefined,
): T | null | undefined {
  if (!anchor || typeof anchor !== "object" || !("nodeId" in anchor)) return anchor;
  const rawNodeId = (anchor as { readonly nodeId?: unknown }).nodeId;
  if (typeof rawNodeId !== "string") return anchor;
  const resolved = resolveAliasedString(aliases, rawNodeId);
  return resolved === rawNodeId ? anchor : { ...anchor, nodeId: asOutlineNodeId(resolved) };
}

function rewriteOutlineSubOp(
  subOp: SyncOutlineBatchOperation,
  aliases: ReadonlyMap<string, string>,
): SyncOutlineBatchOperation {
  const nextDocId = subOp.documentId !== undefined
    ? resolveTypedId(aliases, subOp.documentId, asDocumentId)
    : undefined;
  switch (subOp.op) {
    case "create": {
      const nextId = subOp.id !== undefined ? resolveTypedId(aliases, subOp.id, asOutlineNodeId) : undefined;
      return {
        ...subOp,
        ...(nextDocId !== undefined ? { documentId: nextDocId } : {}),
        ...(nextId !== undefined ? { id: nextId } : {}),
        parentNodeId: resolveOptionalString(aliases, subOp.parentNodeId) ?? null,
        ...(subOp.afterNodeId !== undefined ? { afterNodeId: resolveOptionalString(aliases, subOp.afterNodeId) } : {}),
        ...(subOp.beforeNodeId !== undefined ? { beforeNodeId: resolveOptionalString(aliases, subOp.beforeNodeId) } : {}),
        ...(subOp.mirrorOfNodeId !== undefined ? { mirrorOfNodeId: resolveOptionalString(aliases, subOp.mirrorOfNodeId) } : {}),
        ...(subOp.embeddedEntity !== undefined
          ? { embeddedEntity: rewriteEmbeddedEntity(aliases, subOp.embeddedEntity) ?? null }
          : {}),
      };
    }
    case "update":
      return {
        ...subOp,
        ...(nextDocId !== undefined ? { documentId: nextDocId } : {}),
        nodeId: resolveTypedId(aliases, subOp.nodeId, asOutlineNodeId),
        ...(subOp.mirrorOfNodeId !== undefined ? { mirrorOfNodeId: resolveOptionalString(aliases, subOp.mirrorOfNodeId) } : {}),
        ...(subOp.rolledOverToDocId !== undefined
          ? { rolledOverToDocId: resolveOptionalTypedId(aliases, subOp.rolledOverToDocId, asDocumentId) }
          : {}),
        ...(subOp.embeddedEntity !== undefined
          ? { embeddedEntity: rewriteEmbeddedEntity(aliases, subOp.embeddedEntity) ?? null }
          : {}),
      };
    case "move":
      return {
        ...subOp,
        ...(nextDocId !== undefined ? { documentId: nextDocId } : {}),
        nodeId: resolveTypedId(aliases, subOp.nodeId, asOutlineNodeId),
        parentNodeId: subOp.parentNodeId !== null ? resolveAliasedString(aliases, subOp.parentNodeId) : null,
        ...(subOp.afterNodeId !== undefined ? { afterNodeId: resolveOptionalString(aliases, subOp.afterNodeId) } : {}),
        ...(subOp.beforeNodeId !== undefined ? { beforeNodeId: resolveOptionalString(aliases, subOp.beforeNodeId) } : {}),
      };
    case "delete":
      return {
        ...subOp,
        ...(nextDocId !== undefined ? { documentId: nextDocId } : {}),
        nodeId: resolveTypedId(aliases, subOp.nodeId, asOutlineNodeId),
      };
  }
}

type DocOrAssetOp = ObjectUpsertOp | ObjectPatchOp | ObjectLifecycleOp;

export type DocOrOutlineOp =
  | ProsePatchOp
  | OutlineBatchOp
  | DailyAppendOp
  | Extract<DocOrAssetOp, { readonly entityType: "document" }>
  | Extract<DocOrAssetOp, { readonly entityType: "document_asset" }>;

function rewriteDocumentAssetUpsert(
  op: Extract<SyncMutationOp, { op: "object.upsert" }> & { readonly entityType: "document_asset" },
  aliases: ReadonlyMap<string, string>,
): SyncMutationOp {
  return {
    ...op,
    entityId: resolveTypedId(aliases, op.entityId, asDocumentAssetId),
    payload: {
      ...op.payload,
      annotationId: resolveTypedId(aliases, op.payload.annotationId, asPdfAnnotationId),
      documentId: resolveTypedId(aliases, op.payload.documentId, asDocumentId),
      ...(op.payload.noteNodeId !== undefined && op.payload.noteNodeId !== null
        ? { noteNodeId: resolveTypedId(aliases, op.payload.noteNodeId, asOutlineNodeId) }
        : {}),
    },
  };
}

export function rewriteDocOrOutlineOp(op: DocOrOutlineOp, aliases: ReadonlyMap<string, string>): SyncMutationOp {
  switch (op.op) {
    case SYNC_OP_NAMES.byKey.ObjectUpsert:
      if (op.entityType === CORE_ENTITY_TYPES.byKey.DocumentAsset) {
        return rewriteDocumentAssetUpsert(op, aliases);
      }
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asDocumentId),
        payload: {
          ...op.payload,
          spaceId: resolveTypedId(aliases, op.payload.spaceId, asSpaceId),
          ...(op.payload.referencedAttachmentIds !== undefined
            ? {
                referencedAttachmentIds: op.payload.referencedAttachmentIds.map((id) =>
                  resolveTypedId(aliases, id, asAttachmentId),
                ),
              }
            : {}),
        },
      };
    case SYNC_OP_NAMES.byKey.ObjectPatch:
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asDocumentId),
        patch: {
          ...op.patch,
          ...(op.patch.spaceId !== undefined
            ? { spaceId: resolveTypedId(aliases, op.patch.spaceId, asSpaceId) }
            : {}),
        },
      };
    case SYNC_OP_NAMES.byKey.ObjectLifecycle:
      if (op.entityType === CORE_ENTITY_TYPES.byKey.DocumentAsset) {
        const tp = op.transitionParams;
        return {
          ...op,
          entityId: resolveTypedId(aliases, op.entityId, asDocumentAssetId),
          ...(tp
            ? {
                transitionParams: {
                  ...tp,
                  ...(tp.documentId !== undefined
                    ? { documentId: resolveTypedId(aliases, tp.documentId, asDocumentId) }
                    : {}),
                  ...(tp.annotationId !== undefined
                    ? { annotationId: resolveTypedId(aliases, tp.annotationId, asPdfAnnotationId) }
                    : {}),
                },
              }
            : {}),
        };
      }
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asDocumentId) };
    case SYNC_OP_NAMES.byKey.ProsePatch:
      return {
        ...op,
        documentId: resolveTypedId(aliases, op.documentId, asDocumentId),
        referencedAttachmentIds: op.referencedAttachmentIds.map((id) =>
          resolveTypedId(aliases, id, asAttachmentId),
        ),
      };
    case SYNC_OP_NAMES.byKey.OutlineBatch:
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asDocumentId),
        operations: op.operations.map((subOp) => rewriteOutlineSubOp(subOp, aliases)),
      };
    case SYNC_OP_NAMES.byKey.DailyAppend:
      return {
        ...op,
        entityId: resolveAliasedString(aliases, op.entityId),
        nodeId: resolveTypedId(aliases, op.nodeId, asOutlineNodeId),
        input: {
          ...op.input,
          ...(op.input.parentNodeId !== undefined
            ? { parentNodeId: resolveOptionalTypedId(aliases, op.input.parentNodeId, asOutlineNodeId) ?? null }
            : {}),
          ...(op.input.embeddedEntity !== undefined
            ? { embeddedEntity: rewriteEmbeddedEntity(aliases, op.input.embeddedEntity) ?? null }
            : {}),
        },
      };
  }
}
