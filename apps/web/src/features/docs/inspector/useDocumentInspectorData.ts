import type {
  ActorType,
  AdeThreadBinding,
  AttachmentRecord,
  DocumentId,
  DocumentRecord,
  DocumentRevision,
  RelatedDocumentHit,
  ShareLink,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeAttachments,
  useInkadeAuditLogs,
  useInkadeBacklinks,
  useInkadeClient,
  useInkadeDocument,
  useInkadeDocumentGraph,
  useInkadeDocuments,
  useInkadeRelatedDocuments,
  useInkadeRevisionDiff,
  useInkadeRevisions,
  useInkadeShareLinks,
  useInkadeSpaces,
  useInkadeSpaceSchema,
  useInkadeThreadBindings,
  useInkadeUnlinkedMentions,
} from "@inkade/sdk/react";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import type { DispatchAdeTarget } from "../../shell/DispatchAdeDialog.tsx";
import { computeDocumentReadingStats } from "../../shell/daily-studio.ts";
import { openBindingInHostOrTab, useShellEnvironment } from "../../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../../shell/navigation.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";
import type { InspectorFocusSubTarget, InspectorPrimaryTab } from "../../shell/route-meta.ts";
import type { ShareExpiryPreset } from "./helpers.ts";
import type { InspectorActivityFilter } from "./InspectorActivityThreadsTab.tsx";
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
  const navigation = useAppNavigation();
  const environment = useShellEnvironment();
  const isReadOnly = readonlyProp ?? environment.readonly;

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

  const liveDocQuery = useInkadeDocument(open && documentId ? documentId : undefined);
  const doc = liveDocQuery.data ?? fallbackDoc ?? null;
  const docId = doc?.id ?? documentId ?? null;

  const spacesQuery = useInkadeSpaces({ enabled: Boolean(open && doc) });
  const spaceSchemaQuery = useInkadeSpaceSchema(open ? doc?.spaceId : undefined);
  const bindingsQuery = useInkadeThreadBindings(
    docId ? { documentId: docId } : {},
    { enabled: Boolean(open && docId) },
  );
  const backlinksQuery = useInkadeBacklinks(open ? (docId ?? undefined) : undefined);
  const unlinkedMentionsQuery = useInkadeUnlinkedMentions(
    open && activeTab === "relations" && backlinksView === "links"
      ? (docId ?? undefined)
      : undefined,
  );
  const graphQuery = useInkadeDocumentGraph(
    open && activeTab === "relations" && backlinksView === "graph"
      ? (docId ?? undefined)
      : undefined,
    graphDepth,
  );
  const allDocsQuery = useInkadeDocuments(
    { limit: 300 },
    { enabled: Boolean(open && docId) },
  );
  const relatedQuery = useInkadeRelatedDocuments(
    open && activeTab === "relations" ? (docId ?? undefined) : undefined,
    8,
  );
  const attachmentsQuery = useInkadeAttachments(
    docId ? { documentId: docId } : {},
    { enabled: Boolean(open && docId) },
  );
  const revisionsQuery = useInkadeRevisions(
    open && activeTab === "activity" ? (docId ?? undefined) : undefined,
  );
  const auditLogsQuery = useInkadeAuditLogs(
    docId ? { documentId: docId, limit: 100 } : {},
    { enabled: Boolean(open && docId && activeTab === "activity") },
  );
  const shareLinksQuery = useInkadeShareLinks(docId ?? undefined, {
    enabled: Boolean(open && docId),
  });
  const diffQuery = useInkadeRevisionDiff(
    docId ?? undefined,
    selectedRevision?.version,
    doc?.version,
    {
      enabled: Boolean(
        open &&
          docId &&
          doc &&
          selectedRevision &&
          selectedRevision.version !== doc.version,
      ),
    },
  );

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

  const activeShareLinks = useMemo<readonly ShareLink[]>(() => {
    const all = shareLinksQuery.data ?? [];
    const now = Date.now();
    return all.filter(
      (link) =>
        link.revokedAt === null &&
        (!link.expiresAt || new Date(link.expiresAt).getTime() > now),
    );
  }, [shareLinksQuery.data]);

  const handleOpenRelatedDoc = (hit: RelatedDocumentHit): void => {
    const matched = (allDocsQuery.data ?? []).find((item) => item.id === hit.documentId);
    if (matched?.kind === "outline" && matched.dailyDate) {
      navigation.openDaily(matched.dailyDate);
      return;
    }
    navigation.openDocument(hit.documentId);
  };

  const handleNavigateDoc = (targetDocumentId: string, sourceNodeId?: string | null): void => {
    const matched = (allDocsQuery.data ?? []).find((item) => item.id === targetDocumentId);
    if (matched?.kind === "outline" && matched.dailyDate) {
      navigation.openDaily(
        matched.dailyDate,
        sourceNodeId ? { nodeId: sourceNodeId as never } : undefined,
      );
      return;
    }
    navigation.openDocument(
      targetDocumentId as DocumentId,
      sourceNodeId ? { nodeId: sourceNodeId as never } : undefined,
    );
  };

  const connectionConfig = client.getConnectionConfig();
  const baseUrl = environment.documentBaseUrl ?? connectionConfig.baseUrl ?? "";

  const handleAttachmentClick = async (
    event: React.MouseEvent<HTMLAnchorElement>,
    att: AttachmentRecord,
  ): Promise<void> => {
    if (onDownloadAttachment) {
      onDownloadAttachment(event, att);
      return;
    }
    if (!connectionConfig.token) return;
    event.preventDefault();
    try {
      const bytes = await client.attachments.download(att.id);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy], { type: att.mimeType || "application/octet-stream" });
      const blobUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = blobUrl;
      anchor.download = att.filename;
      anchor.click();
      URL.revokeObjectURL(blobUrl);
    } catch (err) {
      inkadeNotifier.error(t("inspector.downloadAttachmentFailed"), err);
    }
  };

  const readingStats = useMemo(
    () => computeDocumentReadingStats(doc?.contentMarkdown ?? ""),
    [doc?.contentMarkdown],
  );
  const schemaFields = useMemo(
    () => spaceSchemaQuery.data?.fields ?? [],
    [spaceSchemaQuery.data?.fields],
  );
  const allDocs = allDocsQuery.data ?? [];
  const backlinks = backlinksQuery.data ?? [];
  const relatedDocs = relatedQuery.data ?? [];
  const docAttachments = attachmentsQuery.data ?? [];

  const outboundSchemaCount = useMemo(() => {
    if (!doc) return 0;
    let count = 0;
    for (const field of schemaFields) {
      if (field.type !== "relation_doc") continue;
      const val = doc.properties?.[field.key];
      if (typeof val === "string" && val) count += 1;
    }
    return count;
  }, [doc, schemaFields]);
  const relationCount = backlinks.length + outboundSchemaCount;

  return {
    navigation,
    isReadOnly,
    activeTab,
    setActiveTab,
    activityFilter,
    setActivityFilter,
    selectedRevision,
    setSelectedRevision,
    backlinksView,
    setBacklinksView,
    graphDepth,
    setGraphDepth,
    linkingMentionKey,
    setLinkingMentionKey,
    shareOpen,
    setShareOpen,
    shareExpiry,
    setShareExpiry,
    attachmentsOpen,
    setAttachmentsOpen,
    dispatchTarget,
    setDispatchTarget,
    actorLabels,
    doc,
    spacesQuery,
    bindingsQuery,
    backlinksQuery,
    unlinkedMentionsQuery,
    graphQuery,
    relatedQuery,
    attachmentsQuery,
    revisionsQuery,
    auditLogsQuery,
    diffQuery,
    updatePropsMutation,
    updateTagsMutation,
    moveSpaceMutation,
    markReadMutation,
    unbindMutation,
    restoreMutation,
    linkMentionMutation,
    createShareMutation,
    revokeShareMutation,
    handleOpenBinding,
    filteredBindings,
    hasActivityAttention,
    hasUrgentActivity,
    activeShareLinks,
    handleOpenRelatedDoc,
    handleNavigateDoc,
    baseUrl,
    handleAttachmentClick,
    readingStats,
    schemaFields,
    allDocs,
    backlinks,
    relatedDocs,
    docAttachments,
    relationCount,
  };
}
