import {
  asAttachmentId,
  CORE_ENTITY_TYPES,
  isPrefixedId,
  resolveSyncOpMetadata,
  SYNC_OP_NAMES,
} from "@inkade/core/pure";
import type { AttachmentId, SyncMutationOp } from "@inkade/core";

let cachedTextEncoder: TextEncoder | null = null;

function getLazyTextEncoder(): TextEncoder | null {
  if (cachedTextEncoder) return cachedTextEncoder;
  if (typeof TextEncoder === "undefined") return null;
  cachedTextEncoder = new TextEncoder();
  return cachedTextEncoder;
}

/**
 * Computes UTF-8 byte length locally so background bundles do not pull the full `@inkade/sync-engine` barrel.
 */
export function clipperUtf8ByteLength(text: string): number {
  const encoder = getLazyTextEncoder();
  if (encoder) return encoder.encode(text).byteLength;
  let total = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      total += 1;
    } else if (code < 0x800) {
      total += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        total += 4;
        i += 1;
      } else {
        total += 3;
      }
    } else {
      total += 3;
    }
  }
  return total;
}

const ATTACHMENT_URL_PATTERN = /\/api\/v1\/attachments\/(att_[A-Za-z0-9_-]+)\/download/g;

/**
 * Extracts deduplicated canonical `att_...` IDs referenced via `/api/v1/attachments/<id>/download` URLs.
 */
export function extractClipperReferencedAttachmentIds(markdown: string): AttachmentId[] {
  if (!markdown) return [];
  const found = new Set<AttachmentId>();
  ATTACHMENT_URL_PATTERN.lastIndex = 0;
  let match = ATTACHMENT_URL_PATTERN.exec(markdown);
  while (match !== null) {
    const rawId = match[1];
    if (rawId && isPrefixedId("att", rawId)) {
      found.add(asAttachmentId(rawId));
    }
    match = ATTACHMENT_URL_PATTERN.exec(markdown);
  }
  return [...found];
}

function getOpPrimaryEntityId(op: SyncMutationOp): string {
  return op.op === SYNC_OP_NAMES.byKey.ProsePatch ? op.documentId : op.entityId;
}

function deriveUpsertPartitionKey(op: Extract<SyncMutationOp, { op: "object.upsert" }>): string {
  switch (op.entityType) {
    case CORE_ENTITY_TYPES.byKey.Document:
      return op.payload.dailyDate ? `daily:${op.payload.dailyDate}` : `doc:${op.entityId}`;
    case CORE_ENTITY_TYPES.byKey.ProjectMilestone:
      return `prj:${op.payload.projectId}`;
    case CORE_ENTITY_TYPES.byKey.DocumentAsset:
      return `doc:${op.payload.documentId}`;
    default:
      return `${op.entityType}:${op.entityId}`;
  }
}

function deriveLifecyclePartitionKey(
  op: Extract<SyncMutationOp, { op: "object.lifecycle" }>,
): string {
  if (op.entityType === CORE_ENTITY_TYPES.byKey.ProjectMilestone) {
    return op.transitionParams?.projectId ? `prj:${op.transitionParams.projectId}` : `mls:${op.entityId}`;
  }
  if (op.entityType === CORE_ENTITY_TYPES.byKey.DocumentAsset) {
    return op.transitionParams?.documentId ? `doc:${op.transitionParams.documentId}` : `ast:${op.entityId}`;
  }
  return `${op.entityType}:${op.entityId}`;
}

function deriveRelationPartitionKey(
  op: Extract<SyncMutationOp, { op: "relation.mutate" }>,
): string {
  if (op.relation === CORE_ENTITY_TYPES.byKey.EntityTag) {
    return `${op.targetType}:${op.targetId}:tag:${op.tagKey}`;
  }
  if (op.relation === CORE_ENTITY_TYPES.byKey.ObjectBlob) {
    return `${op.targetType}:${op.targetId}:att:${op.blobId}`;
  }
  return `${op.relation}:${op.entityId}`;
}

/**
 * Derives aggregate-root partition keys identically to `@inkade/sync-engine` `derivePartitionKey`.
 */
export function deriveClipperPartitionKey(op: SyncMutationOp): string {
  const metadata = resolveSyncOpMetadata(op);
  if (metadata.staticPartitionKey !== undefined) return metadata.staticPartitionKey;

  const prefix = metadata.entityIdPartitionPrefix;
  if (prefix !== undefined) return `${prefix}:${getOpPrimaryEntityId(op)}`;

  switch (op.op) {
    case SYNC_OP_NAMES.byKey.ObjectUpsert:
      return deriveUpsertPartitionKey(op);
    case SYNC_OP_NAMES.byKey.ObjectLifecycle:
      return deriveLifecyclePartitionKey(op);
    case SYNC_OP_NAMES.byKey.RelationMutate:
      return deriveRelationPartitionKey(op);
    case SYNC_OP_NAMES.byKey.DailyAppend:
      return `daily:${op.date}`;
    default:
      return `${metadata.entityType}:${getOpPrimaryEntityId(op)}`;
  }
}
