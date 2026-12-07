import type {
  ActorType,
  AdeThreadBinding,
  AttachmentRecord,
  DocumentId,
  DocumentRecord,
  DocumentRevision,
  OutlineNodeId,
  RelatedDocumentHit,
  ShareLink,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import { saveBlob } from "@inkade/ui";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { useOptionalWebSyncContext } from "../../sync/index.ts";
import type { DispatchAdeTarget } from "../../shell/DispatchAdeDialog.tsx";
import { computeDocumentReadingStats } from "../../shell/daily-studio.ts";
import {
  openBindingInHostOrTab,
  useReadOnlyMode,
  useShellEnvironment,
} from "../../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../../shell/navigation.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";
import type { InspectorFocusSubTarget, InspectorPrimaryTab } from "../../shell/route-meta.ts";
import { filterActiveShareLinks } from "../share/ShareLinkRow.tsx";
import { EMPTY_DOCS } from "../types.ts";
import { buildOutboundRelations, type ShareExpiryPreset } from "./helpers.ts";
import type { InspectorActivityFilter } from "./InspectorActivityThreadsTab.tsx";
import { useDocumentInspectorQueries } from "./useDocumentInspectorQueries.ts";
import { useInspectorMutations } from "./useInspectorMutations.ts";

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
  const webSync = useOptionalWebSyncContext();
  const navigation = useAppNavigation();
  const environment = useShellEnvironment();
  const isReadOnly = useReadOnlyMode(readonlyProp);

  const [internalTab, setInternalTab] = useState<InspectorPrimaryTab>("properties");
  const activeTab = controlledTab ?? internalTab;
  const setActiveTab = (next: InspectorPrimaryTab): void => {
    setInternalTab(next);
    onActiveTabChange?.(next);
  };

  const [activityFilter, setActivityFilter] = useState<InspectorActivityFilter>("all");
  const [selectedRevision, setSelectedRevision] = useState<DocumentRevision | null>(null);
  const [backlinksView, setBacklinksView] = useState<"links" | "graph">("links");
  const [graphDepth, setGraphDepth] = useState<1 | 2>(2);
  const [linkingMentionKey, setLinkingMentionKey] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareExpiry, setShareExpiry] = useState<ShareExpiryPreset>("7d");
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const [dispatchTarget, setDispatchTarget] = useState<DispatchAdeTarget | null>(null);

  const actorLabels: Readonly<Record<ActorType, string>> = {
    human: t("common.actorHuman"),
    agent: t("common.actorAgent"),
    system: t("common.actorSystem"),
  };

  useEffect(() => {
    setSelectedRevision(null);
  }, [documentId]);

  useEffect(() => {
    if (!focusSubTarget) return;
    if (focusSubTarget === "share") {
      setShareOpen(true);
    } else if (focusSubTarget === "revisions") {
      setActivityFilter("revisions");
    } else if (focusSubTarget === "all") {
      setActivityFilter("all");
    }
  }, [focusSubTarget, focusSeq]);

  const {
    doc,
    docId,
    spacesQuery,
    spaceSchemaQuery,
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
  } = useDocumentInspectorQueries({
    open,
    documentId,
    fallbackDoc,
    activeTab,
    backlinksView,
    graphDepth,
    selectedRevision,
  });

  const {
    updatePropsMutation,
    updateTagsMutation,
    moveSpaceMutation,
    markReadMutation,
    unbindMutation,
    restoreMutation,
    linkMentionMutation,
    createShareMutation,
    revokeShareMutation,
  } = useInspectorMutations({
    doc,
    docId,
    graphDepth,
    shareExpiry,
    setLinkingMentionKey,
    setSelectedRevision,
  });

  const handleOpenBinding = (binding: AdeThreadBinding): void => {
    openBindingInHostOrTab(binding);
  };

  const bindings = bindingsQuery.data ?? [];
  const filteredBindings = selectedNodeId
    ? bindings.filter((b) => b.nodeId === selectedNodeId)
    : bindings;

  const hasActivityAttention = useMemo(
    () =>
      Boolean(doc?.unreadAgentUpdate) ||
      filteredBindings.some(
        (b) =>
          b.status === "running" ||
          b.status === "waiting_input" ||
          b.status === "failed" ||
          b.unreadResult,
      ),
    [doc?.unreadAgentUpdate, filteredBindings],
  );
  const hasUrgentActivity = filteredBindings.some(
    (b) => b.status === "waiting_input" || b.status === "failed",
  );

  const activeShareLinks = useMemo<readonly ShareLink[]>(
    () => filterActiveShareLinks(shareLinksQuery.data),
    [shareLinksQuery.data],
  );

  const handleOpenRelatedDoc = (hit: RelatedDocumentHit): void => {
    const matched = (allDocsQuery.data ?? []).find((item) => item.id === hit.documentId);
    if (matched?.kind === "outline" && matched.dailyDate) {
      navigation.openDaily(matched.dailyDate);
      return;
    }
    navigation.openDocument(hit.documentId);
  };

  const handleNavigateDoc = (targetDocumentId: DocumentId, sourceNodeId?: OutlineNodeId | null): void => {
    const matched = (allDocsQuery.data ?? []).find((item) => item.id === targetDocumentId);
    if (matched?.kind === "outline" && matched.dailyDate) {
      navigation.openDaily(
        matched.dailyDate,
        sourceNodeId ? { nodeId: sourceNodeId } : undefined,
      );
      return;
    }
    navigation.openDocument(
      targetDocumentId,
      sourceNodeId ? { nodeId: sourceNodeId } : undefined,
    );
  };

  const connectionConfig = client.getConnectionConfig();
  const baseUrl = environment.documentBaseUrl ?? connectionConfig.baseUrl ?? "";

  const handleAttachmentClick = async (event: React.MouseEvent<HTMLAnchorElement>, att: AttachmentRecord): Promise<void> => {
    if (onDownloadAttachment) { onDownloadAttachment(event, att); return; }
    if (!connectionConfig.token && !webSync?.attachmentResolver) return;
    event.preventDefault();
    try {
      if (webSync?.attachmentResolver) {
        const resolved = await webSync.attachmentResolver.resolve(att.id);
        if (resolved.status === "ready") {
          try {
            const res = await fetch(resolved.url);
            if (res.ok) {
              saveBlob(await res.blob(), att.filename);
              return;
            }
          } finally {
            resolved.release();
          }
        }
      }
      if (!connectionConfig.token) {
        inkadeNotifier.error(t("inspector.downloadAttachmentFailed"));
        return;
      }
      const bytes = await client.attachments.download(att.id);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      saveBlob(new Blob([copy], { type: att.mimeType || "application/octet-stream" }), att.filename);
    } catch (err) {
      inkadeNotifier.error(t("inspector.downloadAttachmentFailed"), err);
    }
  };

  const readingStats = useMemo(() => computeDocumentReadingStats(doc?.contentMarkdown ?? ""), [doc?.contentMarkdown]);
  const schemaFields = useMemo(() => spaceSchemaQuery.data?.fields ?? [], [spaceSchemaQuery.data?.fields]);
  const allDocs = useMemo(() => allDocsQuery.data ?? EMPTY_DOCS, [allDocsQuery.data]);
  const backlinks = backlinksQuery.data ?? [];
  const relatedDocs = relatedQuery.data ?? [];
  const docAttachments = attachmentsQuery.data ?? [];
  const outboundRelations = useMemo(
    () => (doc ? buildOutboundRelations(doc, allDocs, schemaFields) : []),
    [allDocs, doc, schemaFields],
  );
  const relationCount = backlinks.length + outboundRelations.length;

  return {
    navigation, isReadOnly, activeTab, setActiveTab, activityFilter, setActivityFilter,
    selectedRevision, setSelectedRevision, backlinksView, setBacklinksView, graphDepth, setGraphDepth,
    linkingMentionKey, setLinkingMentionKey, shareOpen, setShareOpen, shareExpiry, setShareExpiry,
    attachmentsOpen, setAttachmentsOpen, dispatchTarget, setDispatchTarget, actorLabels,
    doc, spacesQuery, bindingsQuery, backlinksQuery, unlinkedMentionsQuery, graphQuery, relatedQuery,
    attachmentsQuery, revisionsQuery, auditLogsQuery, diffQuery,
    updatePropsMutation, updateTagsMutation, moveSpaceMutation, markReadMutation, unbindMutation,
    restoreMutation, linkMentionMutation, createShareMutation, revokeShareMutation,
    handleOpenBinding, filteredBindings, hasActivityAttention, hasUrgentActivity, activeShareLinks,
    handleOpenRelatedDoc, handleNavigateDoc, baseUrl, handleAttachmentClick, readingStats,
    schemaFields, allDocs, backlinks, outboundRelations, relatedDocs, docAttachments, relationCount,
  };
}
