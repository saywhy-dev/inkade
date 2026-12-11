import type { DocumentId, DocumentRecord, DocumentRevision } from "@inkade/core";
import {
  useInkadeAttachments,
  useInkadeAuditLogs,
  useInkadeBacklinks,
  useInkadeDocument,
  useInkadeDocumentGraph,
  useInkadeDocuments,
  useInkadePropertySchemas,
  useInkadeRelatedDocuments,
  useInkadeRevisionDiff,
  useInkadeRevisions,
  useInkadeShareLinks,
  useInkadeSpaces,
  useInkadeThreadBindings,
  useInkadeUnlinkedMentions,
} from "@inkade/sdk/react";
import type { InspectorPrimaryTab } from "../../shell/route-meta.ts";

export function useDocumentInspectorQueries(options: {
  readonly open: boolean;
  readonly documentId: DocumentId | null;
  readonly fallbackDoc: DocumentRecord | null;
  readonly activeTab: InspectorPrimaryTab;
  readonly backlinksView: "links" | "graph";
  readonly graphDepth: 1 | 2;
  readonly selectedRevision: DocumentRevision | null;
}) {
  const { open, documentId, fallbackDoc, activeTab, backlinksView, graphDepth, selectedRevision } = options;

  const liveDocQuery = useInkadeDocument(open && documentId ? documentId : undefined);
  const doc = liveDocQuery.data ?? fallbackDoc ?? null;
  const docId = doc?.id ?? documentId ?? null;

  const spacesQuery = useInkadeSpaces({ enabled: Boolean(open && doc) });
  const spaceSchemasQuery = useInkadePropertySchemas(
    doc?.spaceId ? { entityType: "document", scopeType: "space", scopeId: doc.spaceId } : {},
    { enabled: Boolean(open && doc?.spaceId) },
  );
  const bindingsQuery = useInkadeThreadBindings(
    docId ? { targetType: "document", targetId: docId } : {},
    { enabled: Boolean(open && docId) },
  );
  const backlinksQuery = useInkadeBacklinks(open ? (docId ?? undefined) : undefined);
  const unlinkedMentionsQuery = useInkadeUnlinkedMentions(
    open && activeTab === "relations" && backlinksView === "links" ? (docId ?? undefined) : undefined,
  );
  const graphQuery = useInkadeDocumentGraph(
    open && activeTab === "relations" && backlinksView === "graph" ? (docId ?? undefined) : undefined,
    graphDepth,
  );
  const allDocsQuery = useInkadeDocuments({ limit: 300 }, { enabled: Boolean(open && docId) });
  const relatedQuery = useInkadeRelatedDocuments(open && activeTab === "relations" ? (docId ?? undefined) : undefined, 8);
  const attachmentsQuery = useInkadeAttachments(
    docId ? { entityType: "document", entityId: docId } : {},
    { enabled: Boolean(open && docId) },
  );
  const revisionsQuery = useInkadeRevisions(open && activeTab === "activity" ? (docId ?? undefined) : undefined);
  const auditLogsQuery = useInkadeAuditLogs(
    docId ? { entityType: "document", entityId: docId, limit: 100 } : {},
    { enabled: Boolean(open && docId && activeTab === "activity") },
  );
  const shareLinksQuery = useInkadeShareLinks(docId ?? undefined, { enabled: Boolean(open && docId) });
  const diffQuery = useInkadeRevisionDiff(docId ?? undefined, selectedRevision?.version, doc?.version, {
    enabled: Boolean(open && docId && doc && selectedRevision && selectedRevision.version !== doc.version),
  });

  return {
    doc,
    docId,
    spacesQuery,
    spaceSchemasQuery,
    bindingsQuery,
    backlinksQuery,
    unlinkedMentionsQuery,
    graphQuery,
    allDocsQuery,
    relatedQuery,
    attachmentsQuery,
    revisionsQuery,
    auditLogsQuery,
    shareLinksQuery,
    diffQuery,
  };
}
