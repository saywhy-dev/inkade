import type {
  ActorType,
  AdeThreadBinding,
  AttachmentRecord,
  DocumentId,
  DocumentRecord,
  OutlineNodeId,
  RelatedDocumentHit,
  ShareLink,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { saveBlob } from "@inkade/ui";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { filterMarginaliaComments } from "@inkade/editor/core";
import { useWebSyncActions, type WebSyncActionsValue } from "../../sync/index.ts";
import { computeDocumentReadingStats } from "../../shell/daily-studio.ts";
import {
  openBindingInHostOrTab,
  useReadOnlyMode,
  useShellEnvironment,
} from "../../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../../shell/navigation.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { useWorkspaceShellStore } from "../../shell/workspace-shell-store.ts";
import type { InspectorFocusSubTarget, InspectorPrimaryTab } from "../../shell/route-meta.ts";
import { filterActiveShareLinks, filterVisibleShareLinks } from "../share/ShareLinkRow.tsx";
import { EMPTY_DOCS } from "../types.ts";
import { buildOutboundRelations, type ShareExpiryPreset } from "./helpers.ts";
import { useDocumentInspectorQueries } from "./useDocumentInspectorQueries.ts";
import { useInspectorAnnotationsData } from "./useInspectorAnnotationsData.ts";
import { useInspectorMutations } from "./useInspectorMutations.ts";
import { useInspectorTabAndFocusState } from "./useInspectorTabAndFocusState.ts";
import { ADE_THREAD_STATUSES, DOCUMENT_KINDS, PROPERTY_SCHEMA_SCOPE_TYPES } from "@inkade/core";

export interface UseDocumentInspectorDataOptions {
  readonly documentId: DocumentId | null;
  readonly fallbackDoc?: DocumentRecord | null | undefined;
  readonly selectedNodeId?: string | null | undefined;
  readonly activeTab?: InspectorPrimaryTab | undefined;
  readonly onActiveTabChange?: ((tab: InspectorPrimaryTab) => void) | undefined;
  readonly focusSubTarget?: InspectorFocusSubTarget | null | undefined;
  readonly focusSeq?: number | undefined;
  readonly open: boolean;
  readonly readonly?: boolean | undefined;
  readonly onDownloadAttachment?:
    | ((event: React.MouseEvent<HTMLAnchorElement>, att: AttachmentRecord) => void)
    | undefined;
}

async function downloadInspectorAttachment({
  att,
  client,
  webSync,
  errorMessage,
}: {
  readonly att: AttachmentRecord;
  readonly client: InkadeClient;
  readonly webSync: WebSyncActionsValue | null;
  readonly errorMessage: string;
}): Promise<void> {
  try {
    if (webSync?.attachmentResolver) {
      const resolved = await webSync.attachmentResolver.resolve(att.id);
      if (resolved.status === "ready") {
        const anchor = document.createElement("a");
        anchor.href = resolved.url;
        anchor.download = att.filename;
        anchor.rel = "noopener";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => resolved.release(), 1_000);
        return;
      }
    }
    const bytes = await client.attachments.download(att.id);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    saveBlob(new Blob([copy], { type: att.mimeType || "application/octet-stream" }), att.filename);
  } catch (err) {
    inkadeNotifier.error(errorMessage, err);
  }
}

export function useDocumentInspectorData({
  documentId,
  fallbackDoc = null,
  selectedNodeId = null,
  activeTab: controlledTab,
  onActiveTabChange,
  focusSubTarget = null,
  focusSeq = 0,
  open,
  readonly: readonlyProp,
  onDownloadAttachment,
}: UseDocumentInspectorDataOptions) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const webSync = useWebSyncActions();
  const navigation = useAppNavigation();
  const environment = useShellEnvironment();
  const isReadOnly = useReadOnlyMode(readonlyProp);

  const [backlinksView, setBacklinksView] = useState<"links" | "graph">("links");
  const [graphDepth, setGraphDepth] = useState<1 | 2>(1);
  const [linkingMentionKey, setLinkingMentionKey] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareExpiry, setShareExpiry] = useState<ShareExpiryPreset>("7d");
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);

  const handleOpenShare = useCallback(() => setShareOpen(true), []);
  const tabState = useInspectorTabAndFocusState({
    documentId, controlledTab, onActiveTabChange, focusSubTarget, focusSeq, onOpenShare: handleOpenShare,
  });

  const actorLabels: Readonly<Record<ActorType, string>> = {
    human: t("common.actorHuman"),
    agent: t("common.actorAgent"),
    system: t("common.actorSystem"),
  };

  const queries = useDocumentInspectorQueries({
    open, documentId, fallbackDoc, activeTab: tabState.activeTab, backlinksView, graphDepth, shareOpen,
  });
  const annotations = useInspectorAnnotationsData({
    open,
    doc: queries.doc,
    documentId: queries.docId,
    spaceId: queries.doc?.spaceId,
    isReadOnly,
  });
  const mutations = useInspectorMutations({
    doc: queries.doc, docId: queries.docId, graphDepth, shareExpiry, setLinkingMentionKey,
  });

  const handleOpenInCanvas = useCallback((version: number): void => {
    if (!queries.docId) return;
    useWorkspaceShellStore.getState().requestDocumentReview(queries.docId, version);
  }, [queries.docId]);

  const handleOpenBinding = (binding: AdeThreadBinding): void => openBindingInHostOrTab(binding);
  const bindings = queries.bindingsQuery.data ?? [];
  const filteredBindings = selectedNodeId
    ? bindings.filter((b) => b.anchor?.["nodeId"] === selectedNodeId)
    : bindings;
  const hasActivityAttention = useMemo(
    () =>
      Boolean(queries.doc?.unreadAgentUpdate) ||
      filteredBindings.some((b) => b.status === ADE_THREAD_STATUSES.byKey.Running || b.status === ADE_THREAD_STATUSES.byKey.WaitingInput || b.status === ADE_THREAD_STATUSES.byKey.Failed || b.unreadResult),
    [queries.doc?.unreadAgentUpdate, filteredBindings],
  );
  const hasUrgentActivity = filteredBindings.some((b) => b.status === ADE_THREAD_STATUSES.byKey.WaitingInput || b.status === ADE_THREAD_STATUSES.byKey.Failed);
  const activeShareLinks = useMemo<readonly ShareLink[]>(() => filterActiveShareLinks(queries.shareLinksQuery.data), [queries.shareLinksQuery.data]);
  const shareLinks = useMemo<readonly ShareLink[]>(() => filterVisibleShareLinks(queries.shareLinksQuery.data), [queries.shareLinksQuery.data]);
  const allDocs = useMemo(() => queries.allDocsQuery.data ?? EMPTY_DOCS, [queries.allDocsQuery.data]);

  const handleNavigateDoc = (targetDocumentId: DocumentId, sourceNodeId?: OutlineNodeId | null): void => {
    const matched = allDocs.find((item) => item.id === targetDocumentId);
    const opts = sourceNodeId ? { nodeId: sourceNodeId } : undefined;
    if (matched?.kind === DOCUMENT_KINDS.byKey.Outline && matched.dailyDate) navigation.openDaily(matched.dailyDate, opts);
    else navigation.openDocument(targetDocumentId, opts);
  };
  const handleOpenRelatedDoc = (hit: RelatedDocumentHit): void => handleNavigateDoc(hit.documentId);

  const baseUrl = environment.documentBaseUrl ?? client.getConnectionConfig().baseUrl ?? "";
  const handleAttachmentClick = async (event: React.MouseEvent<HTMLAnchorElement>, att: AttachmentRecord): Promise<void> => {
    if (onDownloadAttachment) { onDownloadAttachment(event, att); return; }
    event.preventDefault();
    await downloadInspectorAttachment({ att, client, webSync, errorMessage: t("inspector.downloadAttachmentFailed") });
  };

  const readingStats = useMemo(() => computeDocumentReadingStats(queries.doc?.contentMarkdown ?? ""), [queries.doc?.contentMarkdown]);
  const schemaFields = useMemo(() => {
    const list = queries.spaceSchemasQuery.data ?? [];
    const matched = list.find(
      (s) => s.spaceId === queries.doc?.spaceId || (s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && s.scopeId === queries.doc?.spaceId),
    );
    return matched?.fields ?? [];
  }, [queries.doc?.spaceId, queries.spaceSchemasQuery.data]);
  const backlinks = queries.backlinksQuery.data ?? [];
  const relatedDocs = queries.relatedQuery.data ?? [];
  const docAttachments = queries.attachmentsQuery.data ?? [];
  const outboundRelations = useMemo(
    () => (queries.doc ? buildOutboundRelations(queries.doc, allDocs, schemaFields) : []),
    [allDocs, queries.doc, schemaFields],
  );

  const filteredAnnotationComments = useMemo(
    () => filterMarginaliaComments(annotations.comments, annotations.statusFilter),
    [annotations.comments, annotations.statusFilter],
  );
  const filteredAnnotationMessageCount =
    filteredAnnotationComments.length +
    filteredAnnotationComments.reduce(
      (sum, comment) =>
        sum +
        (annotations.repliesByCommentId[comment.id] ?? []).filter((r) => r.deletedAt === null)
          .length,
      0,
    );

  return {
    navigation, isReadOnly, ...tabState, backlinksView, setBacklinksView, graphDepth, setGraphDepth,
    linkingMentionKey, setLinkingMentionKey, shareOpen, setShareOpen, shareExpiry, setShareExpiry,
    attachmentsOpen, setAttachmentsOpen, actorLabels,
    doc: queries.doc, spacesQuery: queries.spacesQuery, bindingsQuery: queries.bindingsQuery,
    backlinksQuery: queries.backlinksQuery, unlinkedMentionsQuery: queries.unlinkedMentionsQuery,
    graphQuery: queries.graphQuery, relatedQuery: queries.relatedQuery, attachmentsQuery: queries.attachmentsQuery,
    revisionsQuery: queries.revisionsQuery, auditLogsQuery: queries.auditLogsQuery, handleOpenInCanvas,
    ...mutations, handleOpenBinding, filteredBindings, hasActivityAttention, hasUrgentActivity, activeShareLinks, shareLinks,
    handleOpenRelatedDoc, handleNavigateDoc, baseUrl, handleAttachmentClick, readingStats,
    schemaFields, allDocs, backlinks, outboundRelations, relatedDocs, docAttachments,
    annotations,
    annotationCount: filteredAnnotationComments.length,
    annotationMessageCount: filteredAnnotationMessageCount,
    relationCount: backlinks.length + outboundRelations.length,
  };
}
