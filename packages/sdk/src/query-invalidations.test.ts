import { describe, expect, test } from "bun:test";
import { asDocumentId } from "@inkade/core";
import { inkadeInvalidations, type InvalidationSink } from "./query-invalidations.ts";
import { inkadeQueryKeys } from "./query-keys.ts";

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
});
