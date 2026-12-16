import type { DocumentId, DocumentRecord, DocumentSummary } from "@inkade/core";
import type { QueryClient } from "@tanstack/react-query";
import { isDocumentVersionConflict } from "../../shell/document-version-guard.ts";
import { enqueueLibraryDocumentWrite } from "./library-doc-write-queue.ts";
import {
  applyPropertyChanges,
  readFreshestLibrarySnapshot,
  readFreshestLibraryVersion,
  writeCachedLibraryDocumentUpdate,
  writeCachedLibrarySnapshot,
} from "./library-inline-snapshots.ts";
import { buildPropertiesPatch, runOnlineWithLocalFirstFallback } from "../../shared/mutation-helpers.ts";

export type LocalFirstPropertiesPatch = (input: {
  readonly documentId: DocumentId;
  readonly propertiesPatch: Record<string, unknown>;
  readonly expectedVersion?: number | undefined;
}) => Promise<{ readonly document: DocumentRecord | null }>;

type InlineWriteBaseline = Pick<DocumentSummary, "properties" | "tags"> & {
  readonly version?: number | undefined;
};

/**
 * Inline property write for one Library row.
 *
 * Whole-map `properties` replaces are the REST contract, so the payload is always rebased on the
 * freshest React Query snapshot and per-document writes are serialised. Two rapid cell clicks
 * therefore compose (`{A,B}`) instead of the second one reverting the first.
 *
 * A `VERSION_CONFLICT` means another writer advanced the row between our snapshot and the write
 * (a peer tab, an agent, or a replica hydrate that landed late). Blind retries would clobber that
 * write, so the recovery refetches the authoritative record, rebases the same key-scoped change on
 * it, and retries exactly once with the fresh optimistic-lock token.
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
      get?: ((id: DocumentId) => Promise<DocumentRecord>) | undefined;
    };
  };
  readonly docId: DocumentId;
  readonly changes: Readonly<Record<string, unknown>>;
  readonly queryClient: QueryClient;
  readonly engine: Parameters<typeof runOnlineWithLocalFirstFallback>[0]["engine"];
  readonly localPatchMeta: LocalFirstPropertiesPatch;
  readonly fallback: InlineWriteBaseline;
}): Promise<DocumentRecord | null> {
  const base = readFreshestLibrarySnapshot(queryClient, docId, fallback);
  writeCachedLibrarySnapshot(queryClient, docId, {
    properties: applyPropertyChanges(base.properties, changes),
    tags: base.tags,
  });

  const writeOnce = (
    baseline: InlineWriteBaseline,
    isLatestQueuedWrite: () => boolean,
  ): Promise<DocumentRecord | null> => {
    const fresh = readFreshestLibrarySnapshot(queryClient, docId, baseline);
    const expectedVersion = readFreshestLibraryVersion(queryClient, docId, baseline.version);
    const merged = applyPropertyChanges(fresh.properties, changes);
    const properties = Object.keys(merged).length > 0 ? merged : null;
    return runOnlineWithLocalFirstFallback<DocumentRecord | null>({
      engine,
      runOnline: () =>
        client.documents.update(docId, {
          properties,
          ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        }),
      runLocalFirst: async () => {
        const propertiesPatch = buildPropertiesPatch(fresh.properties, properties);
        return (
          await localPatchMeta({
            documentId: docId,
            propertiesPatch,
            ...(expectedVersion !== undefined ? { expectedVersion } : {}),
          })
        ).document;
      },
    }).then((updated) => {
      if (updated) {
        writeCachedLibraryDocumentUpdate(queryClient, updated, {
          versionOnly: !isLatestQueuedWrite(),
        });
      }
      return updated;
    });
  };

  const rebaseAfterConflict = async (error: unknown): Promise<InlineWriteBaseline | null> => {
    if (!isDocumentVersionConflict(error) || !client.documents.get) return null;
    const latest = await client.documents.get(docId).catch(() => null);
    if (!latest) return null;
    writeCachedLibraryDocumentUpdate(queryClient, latest);
    return {
      properties: latest.properties ?? {},
      tags: latest.tags ?? [],
      version: latest.version,
    };
  };

  return enqueueLibraryDocumentWrite(docId, async ({ isLatestQueuedWrite }) => {
    try {
      return await writeOnce(fallback, isLatestQueuedWrite);
    } catch (error) {
      const rebased = await rebaseAfterConflict(error);
      if (rebased === null) throw error;
      return writeOnce(rebased, isLatestQueuedWrite);
    }
  });
}
