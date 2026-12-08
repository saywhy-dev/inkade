import type {
  BatchOutlineNodesResult,
  DocumentId,
  DocumentRecord,
  OutlineBatchOperation,
} from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";

export const KEEPALIVE_MAX_BYTES = 60_000;
const MAX_KEEPALIVE_OUTLINE_OPS = 450;
const utf8Encoder = new TextEncoder();

export type KeepaliveDispatchResult<T> =
  | { readonly dispatched: true; readonly promise: Promise<T> }
  | { readonly dispatched: false; readonly oversized: boolean };

/** Dispatches an article content update with `keepalive: true` when within keepalive limits. */
export function dispatchKeepaliveDocumentUpdate(
  client: InkadeClient,
  input: {
    readonly documentId: DocumentId;
    readonly contentMarkdown: string;
    readonly expectedVersion?: number | undefined;
  },
): KeepaliveDispatchResult<DocumentRecord> {
  const payload = {
    contentMarkdown: input.contentMarkdown,
    ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
  };
  if (utf8Encoder.encode(JSON.stringify(payload)).byteLength > KEEPALIVE_MAX_BYTES) {
    return { dispatched: false, oversized: true };
  }
  const promise = client.documents.update(input.documentId, payload, { keepalive: true });
  return { dispatched: true, promise };
}

/** Dispatches an outline batch request with `keepalive: true` synchronously before teardown. */
export function dispatchKeepaliveOutlineBatch(
  client: InkadeClient,
  input: {
    readonly documentId: DocumentId;
    readonly operations: readonly OutlineBatchOperation[];
  },
): KeepaliveDispatchResult<BatchOutlineNodesResult> {
  if (input.operations.length === 0) {
    return { dispatched: false, oversized: false };
  }
  const operations = [...input.operations];
  const byteSize = utf8Encoder.encode(
    JSON.stringify({ documentId: input.documentId, operations }),
  ).byteLength;
  if (operations.length > MAX_KEEPALIVE_OUTLINE_OPS || byteSize > KEEPALIVE_MAX_BYTES) {
    return { dispatched: false, oversized: true };
  }
  const promise = client.outlineNodes.batch(
    { documentId: input.documentId, operations },
    { keepalive: true },
  );
  return { dispatched: true, promise };
}
