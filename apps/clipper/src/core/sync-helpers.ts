import {
  asAttachmentId,
  isPrefixedId,
  type AttachmentId,
  type SyncMutationOp,
} from "@inkade/core";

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

const STATIC_PARTITION_KEYS: Partial<Record<SyncMutationOp["kind"], string>> = {
  "space.upsert": "topo:spaces",
  "space.archive": "topo:spaces",
  "space.delete": "topo:spaces",
  "preferences.patch": "prefs:self",
};

const ENTITY_ID_PARTITION_PREFIX: Partial<Record<SyncMutationOp["kind"], string>> = {
  "document.update_content": "doc",
  "document.patch_meta": "doc",
  "document.trash": "doc",
  "document.restore": "doc",
  "outline.batch": "doc",
  "workflow_state.upsert": "wf",
  "workflow_state.delete": "wf",
  "project.create": "prj",
  "project.update": "prj",
  "project.delete": "prj",
  "task.create": "tsk",
  "task.update": "tsk",
  "task.delete": "tsk",
  "entity_comment.create": "cmt",
  "entity_comment.update": "cmt",
  "entity_comment.delete": "cmt",
  "entity_link.create": "lnk",
  "entity_link.update": "lnk",
  "entity_link.delete": "lnk",
  "entity_property_schema.upsert": "eps",
  "entity_property_schema.delete": "eps",
  "document_template.upsert": "tpl",
  "document_template.delete": "tpl",
  "saved_view.upsert": "view",
  "saved_view.delete": "view",
  "tag.upsert_meta": "tag",
};

/**
 * Derives aggregate-root partition keys identically to `@inkade/sync-engine` `derivePartitionKey`.
 */
export function deriveClipperPartitionKey(op: SyncMutationOp): string {
  const staticKey = STATIC_PARTITION_KEYS[op.kind];
  if (staticKey !== undefined) return staticKey;

  const prefix = ENTITY_ID_PARTITION_PREFIX[op.kind];
  if (prefix !== undefined) return `${prefix}:${op.entityId}`;

  switch (op.kind) {
    case "document.create": {
      const dailyDate = op.dailyDate ?? op.input.dailyDate;
      return dailyDate ? `daily:${dailyDate}` : `doc:${op.entityId}`;
    }
    case "pdf_annotation.upsert":
    case "pdf_annotation.delete":
      return `doc:${op.documentId}`;
    case "daily.append":
      return `daily:${op.date}`;
    case "project_milestone.upsert":
    case "project_milestone.delete":
      return `prj:${op.projectId}`;
    case "tag.attach":
    case "tag.detach":
      return `${op.targetType}:${op.targetId}:tag:${op.tagKey}`;
    case "attachment.bind_entity":
    case "attachment.unbind_entity":
      return `${op.targetType}:${op.targetId}:att:${op.attachmentId}`;
    default:
      return `${op.kind}:${op.entityId}`;
  }
}
