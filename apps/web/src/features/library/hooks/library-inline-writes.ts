import type { DocumentId, DocumentRecord, DocumentSummary } from "@inkade/core";
import type { QueryClient } from "@tanstack/react-query";
import { enqueueLibraryDocumentWrite } from "./library-doc-write-queue.ts";
import {
  applyPropertyChanges,
  readFreshestLibrarySnapshot,
  writeCachedLibrarySnapshot,
} from "./library-inline-snapshots.ts";
import { buildLibraryPropertiesPatch, runLibraryWriteWithLocalFallback } from "./library-mutation-helpers.ts";
import { readFreshestLibraryVersion } from "./library-inline-snapshots.ts";

export type LocalFirstPropertiesPatch = (input: {
  readonly documentId: DocumentId;
  readonly propertiesPatch: Record<string, unknown>;
  readonly expectedVersion?: number | undefined;
}) => Promise<{ readonly document: DocumentRecord | null }>;

/**
 * Inline property write for one Library row.
 *
 * Whole-map `properties` replaces are the REST contract, so the payload is always rebased on the
 * freshest React Query snapshot and per-document writes are serialised. Two rapid cell clicks
 * therefore compose (`{A,B}`) instead of the second one reverting the first.
 */
export function writeLibraryPropertiesInline({
  client,
  docId,
  changes,
  queryClient,
  engine,
  localPatchMeta,
  fallback,
}: {
  readonly client: {
    documents: {
      update: (
        id: DocumentId,
        input: { properties: Record<string, unknown> | null; expectedVersion?: number },
      ) => Promise<DocumentRecord>;
    };
  };
  readonly docId: DocumentId;
  readonly changes: Readonly<Record<string, unknown>>;
  readonly queryClient: QueryClient;
  readonly engine: Parameters<typeof runLibraryWriteWithLocalFallback>[0]["engine"];
  readonly localPatchMeta: LocalFirstPropertiesPatch;
  readonly fallback: Pick<DocumentSummary, "properties" | "tags"> & { readonly version?: number | undefined };
}): Promise<DocumentRecord | null> {
  const expectedVersion = readFreshestLibraryVersion(queryClient, docId, fallback.version);
  const base = readFreshestLibrarySnapshot(queryClient, docId, fallback);
  writeCachedLibrarySnapshot(queryClient, docId, {
    properties: applyPropertyChanges(base.properties, changes),
    tags: base.tags,
  });
  return enqueueLibraryDocumentWrite(docId, () => {
    const fresh = readFreshestLibrarySnapshot(queryClient, docId, base);
    const merged = applyPropertyChanges(fresh.properties, changes);
    const properties = Object.keys(merged).length > 0 ? merged : null;
    return runLibraryWriteWithLocalFallback<DocumentRecord | null>({
      engine,
      runOnline: () =>
        client.documents.update(docId, {
          properties,
          ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        }),
      runLocalFirst: async () => {
        const propertiesPatch = buildLibraryPropertiesPatch(fresh.properties, properties);
        return (
          await localPatchMeta({
            documentId: docId,
            propertiesPatch,
            ...(expectedVersion !== undefined ? { expectedVersion } : {}),
          })
        ).document;
      },
    });
  });
}
