import type { DocumentId } from "@inkade/core";

const TRASH_OPERATION_BATCH_SIZE = 10;

export interface TrashBulkRestoreErrorDetails {
  readonly restoredCount: number;
  readonly failedDocumentIds: readonly DocumentId[];
  readonly firstError: unknown;
}

export class TrashBulkRestoreError extends Error {
  readonly restoredCount: number;
  readonly failedDocumentIds: readonly DocumentId[];
  readonly firstError: unknown;

  constructor(details: TrashBulkRestoreErrorDetails) {
    super("TRASH_BULK_RESTORE_PARTIAL_FAILURE");
    this.name = "TrashBulkRestoreError";
    this.restoredCount = details.restoredCount;
    this.failedDocumentIds = details.failedDocumentIds;
    this.firstError = details.firstError;
  }
}

export async function restoreTrashDocumentsInBatches(params: {
  readonly documentIds: readonly DocumentId[];
  readonly restoreOne: (documentId: DocumentId) => Promise<unknown>;
  readonly onRestored: (documentId: DocumentId) => void;
  readonly batchSize?: number | undefined;
}): Promise<number> {
  const batchSize = Math.max(1, params.batchSize ?? TRASH_OPERATION_BATCH_SIZE);
  let restoredCount = 0;
  const failedDocumentIds: DocumentId[] = [];
  let firstError: unknown = null;

  for (let index = 0; index < params.documentIds.length; index += batchSize) {
    const batch = params.documentIds.slice(index, index + batchSize);
    const settled = await Promise.allSettled(
      batch.map((documentId) => params.restoreOne(documentId)),
    );
    settled.forEach((result, offset) => {
      const documentId = batch[offset];
      if (!documentId) return;
      if (result.status === "fulfilled") {
        restoredCount += 1;
        params.onRestored(documentId);
        return;
      }
      failedDocumentIds.push(documentId);
      if (firstError === null) firstError = result.reason;
    });
  }

  if (failedDocumentIds.length > 0) {
    throw new TrashBulkRestoreError({ restoredCount, failedDocumentIds, firstError });
  }
  return restoredCount;
}
