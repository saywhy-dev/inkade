import { DOCUMENT_KINDS, type DocumentId } from "@inkade/core";
import {
  inkadeInvalidations,
  inkadeQueryKeys,
  type InvalidationOptions,
  type InvalidationSink,
} from "@inkade/sdk";

export interface WebInvalidationClient extends InvalidationSink {
  invalidateQueries(
    filters?: {
      readonly queryKey?: readonly unknown[];
      readonly refetchType?: "all" | "none";
    },
    options?: InvalidationOptions,
  ): unknown;
}

/**
 * Single query-invalidation entrypoint for `apps/web/src`.
 * Domain-wide invalidations delegate to `@inkade/sdk`'s `inkadeInvalidations`;
 * scoped helpers below prevent redundant refetch storms on narrow updates.
 */
export function invalidateQueryKey(
  sink: InvalidationSink,
  queryKey: readonly unknown[],
  options?: InvalidationOptions,
): unknown {
  return options
    ? sink.invalidateQueries({ queryKey }, options)
    : sink.invalidateQueries({ queryKey });
}

export function invalidateQueryKeys(
  sink: InvalidationSink,
  keys: readonly (readonly unknown[])[],
  options?: InvalidationOptions,
): readonly unknown[] {
  return keys.map((queryKey) => invalidateQueryKey(sink, queryKey, options));
}

/** Full cache reset used only on workspace/server switches or completed migrations. */
export async function invalidateAllWorkspaceCaches(
  sink: WebInvalidationClient,
  options?: { readonly inkadeOnly?: boolean | undefined },
): Promise<void> {
  await (options?.inkadeOnly
    ? sink.invalidateQueries({ queryKey: inkadeQueryKeys.all })
    : sink.invalidateQueries());
}

export function invalidateSessionCaches(
  sink: InvalidationSink,
  scope: {
    readonly boot?: boolean | undefined;
    readonly bootstrap?: boolean | undefined;
    readonly whoami?: boolean | undefined;
  },
): readonly unknown[] {
  return invalidateQueryKeys(sink, [
    ...(scope.boot ? [inkadeQueryKeys.sessionBoot()] : []),
    ...(scope.bootstrap ? [inkadeQueryKeys.bootstrap()] : []),
    ...(scope.whoami ? [inkadeQueryKeys.whoami()] : []),
  ]);
}

export function invalidateScopeRules(sink: InvalidationSink): readonly unknown[] {
  return [invalidateQueryKey(sink, inkadeQueryKeys.scopeRules())];
}

export function invalidateSearchIndexMaintenance(sink: InvalidationSink): readonly unknown[] {
  return invalidateQueryKeys(sink, [
    inkadeQueryKeys.searchIndexStatus(),
    inkadeQueryKeys.storageBuckets(),
  ]);
}

export function invalidateOrphanAttachmentCleanup(sink: InvalidationSink): readonly unknown[] {
  return [
    ...inkadeInvalidations.attachmentBound(sink),
    invalidateQueryKey(sink, inkadeQueryKeys.storageBuckets()),
  ];
}

export function invalidateDailyOutlineScope(
  sink: InvalidationSink,
  date: string,
  options: {
    readonly outlineDocId?: DocumentId | null | undefined;
    readonly includeSummary?: boolean | undefined;
    readonly includeOutlineDocuments?: boolean | undefined;
  } = {},
): readonly unknown[] {
  return invalidateQueryKeys(sink, [
    inkadeQueryKeys.dailyOutline(date),
    ...(options.outlineDocId ? [inkadeQueryKeys.outlineNodes(options.outlineDocId)] : []),
    ...(options.includeOutlineDocuments ? [inkadeQueryKeys.documents({ kind: DOCUMENT_KINDS.byKey.Outline })] : []),
    ...(options.includeSummary ? [inkadeQueryKeys.workspaceSummary()] : []),
  ]);
}

export function invalidateDocumentRevisionCaches(
  sink: InvalidationSink,
  options: {
    readonly documentId?: DocumentId | null | undefined;
    readonly includeDocument?: boolean | undefined;
    readonly includeDocuments?: boolean | undefined;
    readonly includeOutlineNodes?: boolean | undefined;
    readonly includeBacklinks?: boolean | undefined;
    readonly includeGraph?: boolean | undefined;
    readonly includeAuditBatches?: boolean | undefined;
    readonly includeSummary?: boolean | undefined;
  },
): readonly unknown[] {
  const { documentId, includeDocument = true } = options;
  return invalidateQueryKeys(sink, [
    ...(documentId && includeDocument ? [inkadeQueryKeys.document(documentId)] : []),
    ...(documentId ? [inkadeQueryKeys.revisions(documentId)] : []),
    ...(documentId && options.includeOutlineNodes ? [inkadeQueryKeys.outlineNodes(documentId)] : []),
    ...(documentId && options.includeBacklinks ? [inkadeQueryKeys.backlinks(documentId)] : []),
    ...(documentId && options.includeGraph ? [inkadeQueryKeys.documentGraph(documentId, 2)] : []),
    ...(options.includeDocuments ? [inkadeQueryKeys.documentsPrefix()] : []),
    ...(options.includeAuditBatches ? [inkadeQueryKeys.auditBatchesPrefix()] : []),
    ...(options.includeSummary ? [inkadeQueryKeys.workspaceSummary()] : []),
  ]);
}

export function invalidatePdfAnnotationCaches(
  sink: InvalidationSink,
  documentId: DocumentId,
): readonly unknown[] {
  return invalidateQueryKeys(sink, [
    inkadeQueryKeys.pdfAssetByDocument(documentId),
    inkadeQueryKeys.outlineNodes(documentId),
  ]);
}

export function invalidateInboxTriageCaches(
  sink: InvalidationSink,
  docId?: DocumentId,
): readonly unknown[] {
  return [
    ...invalidateQueryKeys(sink, [
      inkadeQueryKeys.documentsPrefix(),
      ...(docId ? [inkadeQueryKeys.document(docId), inkadeQueryKeys.revisions(docId)] : []),
      inkadeQueryKeys.threadBindingsPrefix(),
      inkadeQueryKeys.auditBatchesPrefix(),
      inkadeQueryKeys.workspaceSummary(),
    ]),
    ...inkadeInvalidations.briefingChanged(sink),
  ];
}
