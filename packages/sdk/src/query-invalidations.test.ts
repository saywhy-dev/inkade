import { describe, expect, test } from "bun:test";
import { asDocumentId, asEntityTagId, asWorkspaceId } from "@inkade/core";
import { MemoryReplicaStore } from "@inkade/sync-engine";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { inkadeInvalidations, type InvalidationSink } from "./query-invalidations.ts";
import { inkadeQueryKeys } from "./query-keys.ts";
import { invalidateOnlineDerivedCaches } from "./react/replica/replica-hydrate-invalidations.ts";
import { resolveDirtyDelta } from "./react/replica/synced-entity-registry.ts";
import { buildReplicaEntityRecord } from "./react/replica/replica-readers.ts";

describe("inkadeInvalidations Wave 1 expansion", () => {
  test("documentChanged & outlineChanged invalidate outlineNodes, graph, related, pdf, shares, artifacts, unlinked mentions, and tags", () => {
    const docId = asDocumentId("doc_inv_1");
    const docCalls: string[] = [];
    const docSink: InvalidationSink = {
      invalidateQueries: ({ queryKey }) => {
        docCalls.push(JSON.stringify(queryKey));
      },
    };

    inkadeInvalidations.documentChanged(docSink, { documentId: docId, kind: "outline" });
    for (const expectedKey of [
      inkadeQueryKeys.document(docId),
      inkadeQueryKeys.outlineNodes(docId),
      inkadeQueryKeys.relatedDocumentsPrefix(),
      inkadeQueryKeys.documentGraphPrefix(),
      inkadeQueryKeys.pdfAssetByDocument(docId),
      inkadeQueryKeys.shareLinksPrefix(),
      inkadeQueryKeys.artifacts(docId),
      inkadeQueryKeys.unlinkedMentionsPrefix(),
      inkadeQueryKeys.tags(),
      inkadeQueryKeys.entityTags("document", docId),
    ]) {
      expect(docCalls).toContain(JSON.stringify(expectedKey));
    }

    const outlineCalls: string[] = [];
    const outlineSink: InvalidationSink = {
      invalidateQueries: ({ queryKey }) => {
        outlineCalls.push(JSON.stringify(queryKey));
      },
    };
    inkadeInvalidations.outlineChanged(outlineSink, docId);
    for (const expectedKey of [
      inkadeQueryKeys.outlineNodes(docId),
      inkadeQueryKeys.document(docId),
      inkadeQueryKeys.revisions(docId),
      inkadeQueryKeys.backlinks(docId),
      inkadeQueryKeys.artifacts(docId),
      inkadeQueryKeys.relatedDocumentsPrefix(),
      inkadeQueryKeys.documentGraphPrefix(),
      inkadeQueryKeys.unlinkedMentionsPrefix(),
      inkadeQueryKeys.tags(),
      inkadeQueryKeys.searchPrefix(),
      inkadeQueryKeys.unifiedSearchPrefix(),
      inkadeQueryKeys.semanticSearchPrefix(),
    ]) {
      expect(outlineCalls).toContain(JSON.stringify(expectedKey));
    }
  });

  test("delta resolution & invalidation triggers tagsChanged on entity_tag changes", async () => {
    const replica = new MemoryReplicaStore("sdk_inv_tags");
    const qc = new QueryClient();
    const emptyDirty = await resolveDirtyDelta({
      delta: {},
      replicaStore: replica,
      hasOutlineOrDailyQueries: false,
    });
    expect(emptyDirty.dirtyTypes.has("entity_tag")).toBe(false);

    await replica.applyEntriesMonotonic([
      {
        ...buildReplicaEntityRecord(
          "entity_tag",
          "etg_1",
          {
            id: asEntityTagId("etg_1"),
            workspaceId: asWorkspaceId("ws_1"),
            spaceId: "spc_1",
            entityType: "document",
            entityId: "doc_1",
            tagKey: "mobile",
            createdAt: "2026-12-10T00:00:00.000Z",
            deletedAt: null,
          },
          { updatedAt: "2026-12-10T00:00:00.000Z" },
        ),
        syncSeq: 2,
      },
    ]);
    const tagDirty = await resolveDirtyDelta({
      delta: { upserts: [{ entityType: "entity_tag", entityId: "etg_1" }] },
      replicaStore: replica,
      hasOutlineOrDailyQueries: false,
    });
    expect(tagDirty.dirtyTypes.has("entity_tag")).toBe(true);

    // Mount active observers on tags & entityTags so Delta mode emits live invalidations cleanly
    const tagsObs = new QueryObserver(qc, { queryKey: inkadeQueryKeys.tags(), queryFn: () => [] });
    const unsubTags = tagsObs.subscribe(() => undefined);
    const entityTagsObs = new QueryObserver(qc, {
      queryKey: inkadeQueryKeys.entityTags("document", "doc_1"),
      queryFn: () => [],
    });
    const unsubEntityTags = entityTagsObs.subscribe(() => undefined);

    const invalidated: string[] = [];
    const origInvalidate = qc.invalidateQueries.bind(qc);
    qc.invalidateQueries = ((filters: { queryKey: readonly unknown[] }, opts?: unknown) => {
      invalidated.push(JSON.stringify(filters.queryKey));
      return origInvalidate(filters as Parameters<QueryClient["invalidateQueries"]>[0], opts as Parameters<QueryClient["invalidateQueries"]>[1]);
    }) as QueryClient["invalidateQueries"];

    invalidateOnlineDerivedCaches(qc, {
      hasBootstrap: true,
      hasPendingOutbox: false,
      replicaSteady: true,
      appliedDocumentIds: new Set(),
      dirty: tagDirty,
    });
    expect(invalidated).toContain(JSON.stringify(inkadeQueryKeys.tags()));
    expect(invalidated).toContain(JSON.stringify(inkadeQueryKeys.entityTagsPrefix()));
    unsubTags();
    unsubEntityTags();
    qc.clear();
  });
});
