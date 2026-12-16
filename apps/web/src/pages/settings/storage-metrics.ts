import type { AttachmentId, AttachmentRecord } from "@inkade/core";

export interface StorageMetricsSummary {
  readonly totalCount: number;
  readonly totalBytes: number;
  readonly orphanCount: number;
  readonly orphanBytes: number;
}

export function buildStorageMetricsSummary(
  attachments: readonly AttachmentRecord[],
  orphanAttachmentIds: ReadonlySet<AttachmentId> = new Set(),
): StorageMetricsSummary {
  let totalBytes = 0;
  let orphanCount = 0;
  let orphanBytes = 0;

  for (const attachment of attachments) {
    const size = Number.isFinite(attachment.byteSize) ? attachment.byteSize : 0;
    totalBytes += size;
    if (orphanAttachmentIds.has(attachment.id)) {
      orphanCount += 1;
      orphanBytes += size;
    }
  }

  return {
    totalCount: attachments.length,
    totalBytes,
    orphanCount,
    orphanBytes,
  };
}
