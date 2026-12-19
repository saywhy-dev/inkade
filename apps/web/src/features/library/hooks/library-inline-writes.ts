import type { DocumentId, DocumentRecord, DocumentSummary } from "@inkade/core";
import type { QueryClient } from "@tanstack/react-query";
import { enqueueLibraryDocumentWrite } from "./library-doc-write-queue.ts";
import {
  applyPropertyChanges,
  readFreshestLibrarySnapshot,
  readFreshestLibraryVersion,
  writeCachedLibraryDocumentUpdate,
  writeCachedLibrarySnapshot,
} from "./library-inline-snapshots.ts";
import {
  buildPropertiesPatch,
  getFollowUpMetaMutationId,
  recordFollowUpMetaMutation,
} from "../../shared/mutation-helpers.ts";

export type LocalFirstPropertiesPatch = (input: {
  readonly documentId: DocumentId;
  readonly propertiesPatch: Record<string, unknown>;
  readonly expectedVersion?: number | undefined;
  readonly followUpMutationId?: string | null | undefined;
}) => Promise<{ readonly document: DocumentRecord | null; readonly mutationId?: string | null | undefined }>;

type InlineWriteBaseline = Pick<DocumentSummary, "properties" | "tags"> & {
  readonly version?: number | undefined;
};

/**
 * Inline property write for one Library row.
 *
 * The payload is always rebased on the freshest React Query snapshot and per-document writes are
 * serialised, so two rapid cell clicks compose (`{A,B}`) instead of the second reverting the
 * first. Writes go directly through `useLocalFirstPatchDocumentMeta` (atomic Outbox+Replica when
 * SyncEngine is mounted, online REST with 409 convergence when degraded).
 */
export function writeLibraryPropertiesInline({
  docId,
  changes,
  queryClient,
  localPatchMeta,
  fallback,
}: {
  readonly docId: DocumentId;
  readonly changes: Readonly<Record<string, unknown>>;
  readonly queryClient: QueryClient;
  readonly localPatchMeta: LocalFirstPropertiesPatch;
  readonly fallback: InlineWriteBaseline;
}): Promise<DocumentRecord | null> {
  const base = readFreshestLibrarySnapshot(queryClient, docId, fallback);
  writeCachedLibrarySnapshot(queryClient, docId, {
    properties: applyPropertyChanges(base.properties, changes),
    tags: base.tags,
  });

  return enqueueLibraryDocumentWrite(docId, async ({ isLatestQueuedWrite }) => {
    const fresh = readFreshestLibrarySnapshot(queryClient, docId, fallback);
    const expectedVersion = readFreshestLibraryVersion(queryClient, docId, fallback.version);
    const merged = applyPropertyChanges(fresh.properties, changes);
    const properties = Object.keys(merged).length > 0 ? merged : null;
    const propertiesPatch = buildPropertiesPatch(fresh.properties, properties);
    const followUpMutationId = getFollowUpMetaMutationId(queryClient, docId, expectedVersion);
    const result = await localPatchMeta({
      documentId: docId,
      propertiesPatch,
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      ...(followUpMutationId ? { followUpMutationId } : {}),
    });
    recordFollowUpMetaMutation(queryClient, docId, expectedVersion, result);
    const updated = result.document;
    if (updated) {
      writeCachedLibraryDocumentUpdate(queryClient, updated, {
        versionOnly: !isLatestQueuedWrite(),
      });
    }
    return updated;
  });
}
