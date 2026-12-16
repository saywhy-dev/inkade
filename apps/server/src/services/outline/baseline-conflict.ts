import {
  InkadeError,
  evaluateOutlineBatchBaselines,
  type OutlineBatchConflict,
  type OutlineNode,
  type SyncOutlineBatchOperation,
  type SyncPushConflictDetail,
} from "@inkade/core";

/**
 * The single server-side guard used by both online `outline.batch` and offline `sync.push`.
 * It is called inside the write transaction after the authoritative node table has been loaded
 * and before any mutation is applied, so a conflict can never leave a partial write behind.
 */
export class OutlineBaselineConflictError extends InkadeError {
  readonly conflicts: readonly OutlineBatchConflict[];
  readonly detail: SyncPushConflictDetail;

  constructor(conflicts: readonly OutlineBatchConflict[]) {
    const first = conflicts[0]!;
    const fields = [...new Set(conflicts.flatMap((conflict) => conflict.fields.map((f) => f.field)))];
    const detail: SyncPushConflictDetail = {
      reason: `outline_${first.kind}`,
      baseVersion: first.baseVersion,
      serverVersion: first.serverVersion,
      ancestorMarkdown: first.baseContentMarkdown,
      serverMarkdown: first.serverContentMarkdown,
      localMarkdown: first.localContentMarkdown,
      ...(first.serverUpdatedAt ? { serverUpdatedAt: first.serverUpdatedAt } : {}),
      entityId: first.documentId,
      nodeId: first.nodeId,
      outline: first,
    };
    super(
      "CONFLICT",
      `Outline node ${first.nodeId} changed concurrently on ${fields.join(", ")} (server version ${first.serverVersion})`,
      { conflict: detail, conflicts },
    );
    this.name = "OutlineBaselineConflictError";
    this.conflicts = conflicts;
    this.detail = detail;
  }
}

export function assertOutlineBatchBaselines(
  documentId: OutlineBatchConflict["documentId"],
  operations: readonly SyncOutlineBatchOperation[],
  serverNodes: readonly OutlineNode[],
  serverVersion: number,
): void {
  const conflicts = evaluateOutlineBatchBaselines(
    documentId,
    operations,
    serverNodes,
    serverVersion,
  );
  if (conflicts.length > 0) {
    throw new OutlineBaselineConflictError(conflicts);
  }
}
