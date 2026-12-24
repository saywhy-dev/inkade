import { InkadeError } from "../errors.ts";
import { PROTOCOL_LITE_CLASS_A_ENTITY_TYPES } from "../protocol-lite.ts";
import type { SyncMutationOp } from "../types/sync-ops.ts";
import { utf8ByteLength } from "./utf8.ts";
import { SYNC_OP_NAMES } from "./op-metadata.ts";

/** Hard maximum number of mutations per Sync V3 push request (multi-op and atomic groups). */
export const SYNC_MAX_PUSH_BATCH_SIZE = 100 as const;
/** Hard maximum compact UTF-8 JSON size for a multi-mutation Sync V3 push request. */
export const SYNC_MAX_BATCH_BYTES = 512 * 1024;
/** Hard maximum raw HTTP JSON request size and single-mutation solo Sync V3 push wire cap. */
export const SYNC_JSON_BODY_MAX_BYTES = 3 * 1024 * 1024;
/** Document markdown UTF-8 size strictly above which push wire projection stages body as blob. */
export const SYNC_OVERSIZE_ENTITY_BYTES = 400 * 1024;
/** Maximum byte size per uploaded Sync blob chunk. */
export const SYNC_BLOB_CHUNK_MAX_BYTES = 384 * 1024;
/** Maximum assembled byte size of a single staged Sync blob. */
export const SYNC_BLOB_MAX_TOTAL_BYTES = 32 * 1024 * 1024;
/** Maximum number of chunks allowed for a single staged Sync blob. */
export const SYNC_BLOB_MAX_CHUNKS = 4096 as const;
/** Maximum concurrently staged Sync blobs per authenticated principal. */
export const SYNC_BLOB_MAX_BLOBS_PER_PRINCIPAL = 64 as const;
/** Maximum concurrently staged Sync blob bytes per authenticated principal. */
export const SYNC_BLOB_MAX_BYTES_PER_PRINCIPAL = 128 * 1024 * 1024;
/** Maximum expanded staged body bytes prepared across all members of one atomic push group. */
export const SYNC_MAX_GROUP_PREPARED_STAGED_BYTES = 32 * 1024 * 1024;

/** Hard domain bound for document title length in UTF-16 code units. */
export const DOCUMENT_TITLE_MAX_LENGTH = 300;
/** Hard domain bound for task title length in UTF-16 code units. */
export const TASK_TITLE_MAX_LENGTH = 1000;

/**
 * Hard domain bound for document Markdown in UTF-16 code units.
 * Larger payloads belong in chunked sync blobs, bounded additionally by {@link DOCUMENT_CONTENT_MARKDOWN_MAX_UTF8_BYTES}.
 */
export const DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH = 2 * 1024 * 1024;
/** Hard domain bound for document Markdown in UTF-8 bytes (3× UTF-16 cap: full 6 MiB CJK/emoji room). */
export const DOCUMENT_CONTENT_MARKDOWN_MAX_UTF8_BYTES =
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH * 3;
/** Maximum raw HTTP JSON body for document write endpoints (max Markdown UTF-8 + envelope headroom). */
export const DOCUMENT_WRITE_JSON_MAX_BYTES =
  DOCUMENT_CONTENT_MARKDOWN_MAX_UTF8_BYTES + 256 * 1024;

/** Shared hard maximum number of operations in a single outline batch (REST and Sync V3). */
export const OUTLINE_BATCH_MAX_OPS = 500 as const;

/** Maximum character length of a trimmed Sync mutation `groupId`. */
export const SYNC_GROUP_ID_MAX_LENGTH = 128 as const;

/** Fixed-length 64-char hex digest placeholder for exact zero-hash wire sizing. */
export const SYNC_PLACEHOLDER_SHA256 = "0".repeat(64);

/** Group IDs are opaque: trimming would merge two independently authored transactions. */
export function isValidSyncGroupId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= SYNC_GROUP_ID_MAX_LENGTH &&
    value.trim() === value;
}

export function assertValidSyncGroupId(
  groupId: unknown,
  label = "groupId",
): string | undefined {
  if (groupId === undefined) return undefined;
  if (!isValidSyncGroupId(groupId)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `${label} must be a non-empty trimmed string of at most ${SYNC_GROUP_ID_MAX_LENGTH} characters`,
    );
  }
  return groupId;
}

export type DocumentMarkdownBudgetResult =
  | { readonly ok: true; readonly utf16Length: number; readonly utf8Bytes: number }
  | {
      readonly ok: false;
      readonly reason: "utf16_length_exceeded";
      readonly utf16Length: number;
      readonly utf8Bytes?: number | undefined;
      readonly maxUtf16Length: number;
      readonly maxUtf8Bytes: number;
    }
  | {
      readonly ok: false;
      readonly reason: "utf8_bytes_exceeded";
      readonly utf16Length: number;
      readonly utf8Bytes: number;
      readonly maxUtf16Length: number;
      readonly maxUtf8Bytes: number;
    };

/**
 * Formats a human-readable validation error message for a failed document Markdown budget check.
 */
export function formatDocumentMarkdownBudgetError(
  check: Exclude<DocumentMarkdownBudgetResult, { readonly ok: true }>,
  label = "Document contentMarkdown",
): string {
  return check.reason === "utf16_length_exceeded"
    ? `${label} length (${check.utf16Length}) exceeds maximum ${check.maxUtf16Length} UTF-16 code units`
    : `${label} size (${check.utf8Bytes} bytes) exceeds maximum ${check.maxUtf8Bytes} UTF-8 bytes`;
}

/**
 * Validates article/clip/daily Markdown body length against both UTF-16 code-unit and UTF-8 byte
 * domain limits without penalizing valid multibyte CJK or emoji content.
 */
export function validateDocumentContentMarkdownBudget(
  markdown: string,
): DocumentMarkdownBudgetResult {
  const utf16Length = markdown.length;
  if (utf16Length > DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH) {
    return {
      ok: false,
      reason: "utf16_length_exceeded",
      utf16Length,
      maxUtf16Length: DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
      maxUtf8Bytes: DOCUMENT_CONTENT_MARKDOWN_MAX_UTF8_BYTES,
    };
  }
  const utf8Bytes = utf8ByteLength(markdown);
  if (utf8Bytes > DOCUMENT_CONTENT_MARKDOWN_MAX_UTF8_BYTES) {
    return {
      ok: false,
      reason: "utf8_bytes_exceeded",
      utf16Length,
      utf8Bytes,
      maxUtf16Length: DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
      maxUtf8Bytes: DOCUMENT_CONTENT_MARKDOWN_MAX_UTF8_BYTES,
    };
  }
  return { ok: true, utf16Length, utf8Bytes };
}

/**
 * Throws `InkadeError("VALIDATION_ERROR")` if `markdown` exceeds the document Markdown domain budget.
 */
export function assertDocumentContentMarkdownBudget(
  markdown: string,
  label = "Document contentMarkdown",
): void {
  const check = validateDocumentContentMarkdownBudget(markdown);
  if (check.ok) return;
  throw new InkadeError("VALIDATION_ERROR", formatDocumentMarkdownBudgetError(check, label), {
    reason: check.reason,
    utf16Length: check.utf16Length,
    ...(check.utf8Bytes !== undefined ? { utf8Bytes: check.utf8Bytes } : {}),
    maxUtf16Length: check.maxUtf16Length,
    maxUtf8Bytes: check.maxUtf8Bytes,
  });
}

/**
 * Hard compact JSON UTF-8 wire budget for a Sync V3 push request: solo pushes keep the ordinary
 * 3 MiB JSON exception while multi-mutation requests (including atomic groups) cap at 512 KiB.
 */
export function getSyncPushHardByteLimit(mutationCount: number): number {
  return mutationCount <= 1 ? SYNC_JSON_BODY_MAX_BYTES : SYNC_MAX_BATCH_BYTES;
}

/**
 * Byte length of compact JSON envelope `{ clientId, protocolVersion?, mutations: [] }`.
 * Adding `k >= 1` serialized envelopes of byte sizes `b_0..b_{k-1}` yields the exact total
 * `base + sum(b_i) + (k - 1)` without re-stringifying the entire batch.
 */
export function measureSyncPushHeaderBaseBytes(
  clientId: string,
  protocolVersion?: number,
): number {
  const envelope =
    protocolVersion !== undefined
      ? { clientId, protocolVersion, mutations: [] }
      : { clientId, mutations: [] };
  return utf8ByteLength(JSON.stringify(envelope));
}

/**
 * Exact compact `JSON.stringify` UTF-8 byte length for a Sync V3 push request envelope.
 */
export function measureSyncPushRequestUtf8Bytes(request: {
  readonly clientId: string;
  readonly protocolVersion?: number | undefined;
  readonly mutations: readonly unknown[];
}): number {
  return utf8ByteLength(JSON.stringify(request));
}

export type SyncPushBudgetResult =
  | {
      readonly ok: true;
      readonly mutationCount: number;
      readonly wireBytes: number;
      readonly maxBytes: number;
    }
  | {
      readonly ok: false;
      readonly reason: "too_many_items" | "too_many_bytes";
      readonly mutationCount: number;
      readonly maxItems: number;
      readonly wireBytes: number;
      readonly maxBytes: number;
    };

/**
 * Evaluates a Sync V3 push request (or candidate unit) against hard item and compact wire-byte limits.
 */
export function evaluateSyncPushRequestBudget(input: {
  readonly mutationCount: number;
  readonly wireBytes: number;
}): SyncPushBudgetResult {
  const maxBytes = getSyncPushHardByteLimit(input.mutationCount);
  if (input.mutationCount > SYNC_MAX_PUSH_BATCH_SIZE) {
    return {
      ok: false,
      reason: "too_many_items",
      mutationCount: input.mutationCount,
      maxItems: SYNC_MAX_PUSH_BATCH_SIZE,
      wireBytes: input.wireBytes,
      maxBytes,
    };
  }
  if (input.wireBytes > maxBytes) {
    return {
      ok: false,
      reason: "too_many_bytes",
      mutationCount: input.mutationCount,
      maxItems: SYNC_MAX_PUSH_BATCH_SIZE,
      wireBytes: input.wireBytes,
      maxBytes,
    };
  }
  return {
    ok: true,
    mutationCount: input.mutationCount,
    wireBytes: input.wireBytes,
    maxBytes,
  };
}

export interface SyncOpWireProjection {
  readonly op: SyncMutationOp;
  readonly stagedMarkdown: string | null;
  readonly stagedUtf8Bytes: number;
}

/**
 * Single pure wire projection deciding whether a document upsert or `prose.patch` stages its
 * inline Markdown as a chunked Sync blob (raw UTF-8 strictly > 400 KiB).
 * Never mutates the caller's op; omits only inline `contentMarkdown` on the wire projection.
 */
export function projectSyncOpForWire(
  op: SyncMutationOp,
  resolveSha256?: (markdown: string, utf8Bytes: number) => string,
): SyncOpWireProjection {
  if (op.op === SYNC_OP_NAMES.byKey.ProsePatch && op.contentMarkdown !== undefined) {
    const rawBytes = utf8ByteLength(op.contentMarkdown);
    if (rawBytes > SYNC_OVERSIZE_ENTITY_BYTES) {
      const sha256 = resolveSha256
        ? resolveSha256(op.contentMarkdown, rawBytes)
        : SYNC_PLACEHOLDER_SHA256;
      return {
        op: {
          op: "prose.patch",
          documentId: op.documentId,
          baseVersion: op.baseVersion,
          baseContentSha256: op.baseContentSha256,
          contentBlobSha256: sha256,
          contentSha256: sha256,
          referencedAttachmentIds: op.referencedAttachmentIds,
        },
        stagedMarkdown: op.contentMarkdown,
        stagedUtf8Bytes: rawBytes,
      };
    }
    return { op, stagedMarkdown: null, stagedUtf8Bytes: 0 };
  }

  if (
    op.op === SYNC_OP_NAMES.byKey.ObjectUpsert &&
    op.entityType === PROTOCOL_LITE_CLASS_A_ENTITY_TYPES.byKey.Document &&
    op.payload.contentMarkdown !== undefined
  ) {
    const rawBytes = utf8ByteLength(op.payload.contentMarkdown);
    if (rawBytes > SYNC_OVERSIZE_ENTITY_BYTES) {
      const sha256 = resolveSha256
        ? resolveSha256(op.payload.contentMarkdown, rawBytes)
        : SYNC_PLACEHOLDER_SHA256;
      const { contentMarkdown: _omitted, ...restPayload } = op.payload;
      return {
        op: {
          ...op,
          payload: {
            ...restPayload,
            contentBlobSha256: sha256,
          },
        },
        stagedMarkdown: op.payload.contentMarkdown,
        stagedUtf8Bytes: rawBytes,
      };
    }
    return { op, stagedMarkdown: null, stagedUtf8Bytes: 0 };
  }

  return { op, stagedMarkdown: null, stagedUtf8Bytes: 0 };
}

export interface StagedUploadBudgetUsage {
  readonly distinctBlobCount: number;
  readonly distinctTotalBytes: number;
  readonly expandedGroupBytes: number;
}

export type StagedUploadBudgetResult =
  | { readonly ok: true; readonly usage: StagedUploadBudgetUsage }
  | {
      readonly ok: false;
      readonly reason:
        | "staged_blob_too_large"
        | "too_many_staged_blobs"
        | "principal_staged_bytes_exceeded"
        | "group_expanded_bytes_exceeded";
      readonly usage: StagedUploadBudgetUsage;
    };

/**
 * Checks known local staged uploads against per-blob (32 MiB), per-request distinct slot/bytes
 * (64 / 128 MiB), and atomic-group expanded prepare bytes (32 MiB, without SHA deduplication).
 * When items carry `groupId`, each non-empty atomic group is accounted independently so multiple
 * independent items or separate legal groups in one POST never sum into a phantom group cap.
 */
export function evaluateStagedUploadBudget(input: {
  readonly items: readonly {
    readonly sha256: string;
    readonly byteLength: number;
    readonly groupId?: string | undefined;
  }[];
  readonly isAtomicGroup: boolean;
}): StagedUploadBudgetResult {
  const distinctBySha = new Map<string, number>();
  const expandedByGroup = new Map<string, number>();
  let expandedGroupBytes = 0;

  for (const item of input.items) {
    if (item.byteLength <= 0) continue;
    expandedGroupBytes += item.byteLength;
    if (typeof item.groupId === "string" && item.groupId.length > 0) {
      const prevGroupBytes = expandedByGroup.get(item.groupId);
      if (prevGroupBytes === undefined) {
        expandedByGroup.set(item.groupId, item.byteLength);
      } else {
        expandedByGroup.set(item.groupId, prevGroupBytes + item.byteLength);
      }
    }
    if (item.byteLength > SYNC_BLOB_MAX_TOTAL_BYTES) {
      return {
        ok: false,
        reason: "staged_blob_too_large",
        usage: {
          distinctBlobCount: Math.max(distinctBySha.size, 1),
          distinctTotalBytes: item.byteLength,
          expandedGroupBytes,
        },
      };
    }
    if (!distinctBySha.has(item.sha256)) {
      distinctBySha.set(item.sha256, item.byteLength);
    }
  }

  let distinctTotalBytes = 0;
  for (const bytes of distinctBySha.values()) {
    distinctTotalBytes += bytes;
  }
  const usage: StagedUploadBudgetUsage = {
    distinctBlobCount: distinctBySha.size,
    distinctTotalBytes,
    expandedGroupBytes,
  };

  if (usage.distinctBlobCount > SYNC_BLOB_MAX_BLOBS_PER_PRINCIPAL) {
    return { ok: false, reason: "too_many_staged_blobs", usage };
  }
  if (usage.distinctTotalBytes > SYNC_BLOB_MAX_BYTES_PER_PRINCIPAL) {
    return { ok: false, reason: "principal_staged_bytes_exceeded", usage };
  }
  if (
    input.isAtomicGroup &&
    expandedByGroup.size === 0 &&
    usage.expandedGroupBytes > SYNC_MAX_GROUP_PREPARED_STAGED_BYTES
  ) {
    return { ok: false, reason: "group_expanded_bytes_exceeded", usage };
  }
  for (const groupBytes of expandedByGroup.values()) {
    if (groupBytes > SYNC_MAX_GROUP_PREPARED_STAGED_BYTES) {
      return {
        ok: false,
        reason: "group_expanded_bytes_exceeded",
        usage: { ...usage, expandedGroupBytes: groupBytes },
      };
    }
  }
  return { ok: true, usage };
}
