import type { DocumentId, DocumentRecord } from "@inkade/core";
import {
  useInkadeAttachments,
  useInkadeAuditLogs,
  useInkadeBacklinks,
  useInkadeDocument,
  useInkadeDocumentGraph,
  useInkadeDocuments,
  useInkadePropertySchemas,
  useInkadeRelatedDocuments,
  useInkadeRevisions,
  useInkadeShareLinks,
  useInkadeSpaces,
  useInkadeUnlinkedMentions,
  usePendingCreateEntity,
} from "@inkade/client-runtime";
import { useWorkspaceThreadBindings } from "../../../lib/useWorkspaceThreadBindings.ts";
import type { InspectorPrimaryTab } from "../../shell/route-meta.ts";
import {
  buildInspectorQueryPlan,
  resolveInspectorDoc,
  resolveInspectorDocId,
  resolveInspectorLiveDocId,
} from "./inspector-query-plan.ts";

export function useDocumentInspectorQueries(options: {
  readonly open: boolean;
  readonly documentId: DocumentId | null;
  readonly fallbackDoc: DocumentRecord | null;
  readonly activeTab: InspectorPrimaryTab;
  readonly backlinksView: "links" | "graph";
  readonly graphDepth: 1 | 2;
  readonly shareOpen?: boolean | undefined;
}) {
  const { open, documentId, fallbackDoc, activeTab, backlinksView, graphDepth, shareOpen = false } = options;

  const liveDocQuery = useInkadeDocument(resolveInspectorLiveDocId(open, documentId));
  const doc = resolveInspectorDoc(liveDocQuery.data, fallbackDoc);
  const docId = resolveInspectorDocId(doc, documentId);
  const pendingCreate = usePendingCreateEntity(docId ?? undefined);
  const plan = buildInspectorQueryPlan({
    open,
    doc,
    docId,
    activeTab,
    backlinksView,
    shareOpen,
    pendingCreate,
  });

  const spacesQuery = useInkadeSpaces({ enabled: plan.spacesEnabled });
  const spaceSchemasQuery = useInkadePropertySchemas(plan.spaceSchemasParams, {
    enabled: plan.spaceSchemasEnabled,
  });
  const bindingsQuery = useWorkspaceThreadBindings(plan.bindingsParams, {
    enabled: plan.bindingsEnabled,
  });
  const backlinksQuery = useInkadeBacklinks(plan.backlinksDocId);
  const unlinkedMentionsQuery = useInkadeUnlinkedMentions(plan.unlinkedMentionsDocId);
  const graphQuery = useInkadeDocumentGraph(plan.graphDocId, graphDepth);
  const allDocsQuery = useInkadeDocuments({ limit: 300 }, { enabled: plan.allDocsEnabled });
  const relatedQuery = useInkadeRelatedDocuments(plan.relatedDocId, 8);
  const attachmentsQuery = useInkadeAttachments(plan.attachmentsParams, {
    enabled: plan.attachmentsEnabled,
  });
  const revisionsQuery = useInkadeRevisions(plan.revisionsDocId);
  const auditLogsQuery = useInkadeAuditLogs(plan.auditLogsParams, {
    enabled: plan.auditLogsEnabled,
  });
  const shareLinksQuery = useInkadeShareLinks(plan.shareLinksDocId, {
    enabled: plan.shareLinksEnabled,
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
  };
}
