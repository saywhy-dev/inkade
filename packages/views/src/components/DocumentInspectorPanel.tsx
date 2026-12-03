import type {
  ActorType,
  AdeThreadBinding,
  AttachmentRecord,
  DocumentId,
  DocumentRecord,
  DocumentRevision,
  RelatedDocumentHit,
  ShareLink,
  ShareLinkId,
  SpaceId,
  ThreadBindingId,
  UnlinkedMentionItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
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
import {
  Button,
  cn,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  ScrollArea,
  Tabs,
  TabsList,
  TabsTab,
} from "@inkade/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BotIcon } from "@solar-icons/react/linear/bot";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { PanelRightCloseIcon } from "@solar-icons/react/linear/panel-right-close";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import {
  dispatchOrOpenThreadDialog,
  type InspectorFocusSubTarget,
  type InspectorOpenTarget,
  type InspectorPrimaryTab,
  openBindingInHostOrTab,
  useInkadeViewsContext,
} from "../context.tsx";
import { DispatchAdeDialog, type DispatchAdeTarget } from "./DispatchAdeDialog.tsx";
import { computeDocumentReadingStats } from "../lib/daily-studio.ts";
import {
  buildPublicShareUrl,
  computeExpiryIso,
  insertWikilinkOnce,
  type ShareExpiryPreset,
} from "./inspector/helpers.ts";
import {
  type InspectorActivityFilter,
  InspectorActivityThreadsTab,
} from "./inspector/InspectorActivityThreadsTab.tsx";
import { InspectorPropertiesTab } from "./inspector/InspectorPropertiesTab.tsx";
import { InspectorRelationsTab } from "./inspector/InspectorRelationsTab.tsx";

export interface DocumentInspectorPanelProps {
  readonly documentId: DocumentId | null;
  readonly fallbackDoc?: DocumentRecord | null | undefined;
  readonly selectedNodeId?: string | null | undefined;
  readonly activeTab?: InspectorPrimaryTab | undefined;
  readonly onActiveTabChange?: ((tab: InspectorPrimaryTab) => void) | undefined;
  readonly focusSubTarget?: InspectorFocusSubTarget | null | undefined;
  readonly focusSeq?: number | undefined;
  readonly open?: boolean | undefined;
  readonly isDrawer?: boolean | undefined;
  readonly readonly?: boolean | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly onDispatchAde?: ((doc: DocumentRecord) => void) | undefined;
  readonly onDownloadAttachment?:
    | ((event: React.MouseEvent<HTMLAnchorElement>, att: AttachmentRecord) => void)
    | undefined;
}

export function mapInspectorOpenTarget(target: InspectorOpenTarget): {
  readonly tab: InspectorPrimaryTab;
  readonly subTarget: InspectorFocusSubTarget | null;
} {
  switch (target) {
    case "properties":
    case "info":
      return { tab: "properties", subTarget: null };
    case "share":
      return { tab: "properties", subTarget: "share" };
    case "backlinks":
    case "relations":
      return { tab: "relations", subTarget: null };
    case "threads":
      return { tab: "activity", subTarget: "threads" };
    case "revisions":
      return { tab: "activity", subTarget: "revisions" };
    case "activity":
      return { tab: "activity", subTarget: "all" };
  }
}

/**
 * Unified 3-tab Document Inspector (`属性` · `关联 N` · `动态 •`) shared across AppShell right rail
 * and standalone Mode B/C embedded drawer fallbacks.
 */
export function DocumentInspectorPanel({
  documentId,
  fallbackDoc = null,
  selectedNodeId = null,
  activeTab: controlledTab,
  onActiveTabChange,
  focusSubTarget = null,
  focusSeq = 0,
  open = true,
  isDrawer = false,
  readonly: readonlyProp,
  onClose,
  onDispatchAde,
  onDownloadAttachment,
}: DocumentInspectorPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const { navigation, hostActions, notifier, environment } = useInkadeViewsContext();
  const isReadOnly = readonlyProp ?? environment.readonly ?? false;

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

  const invalidateDocQueries = (updated: DocumentRecord): void => {
    queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
    void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
  };

  const updatePropsMutation = useMutation({
    mutationFn: (properties: Record<string, unknown> | null) => {
      if (!docId) throw new Error("Missing docId");
      return client.documents.update(docId, { properties });
    },
    onSuccess: (updated) => {
      invalidateDocQueries(updated);
    },
    onError: (err) => notifier.error(t("document.saveFailed"), err),
  });

  const updateTagsMutation = useMutation({
    mutationFn: (tags: readonly string[]) => {
      if (!docId) throw new Error("Missing docId");
      return client.documents.update(docId, { tags: [...tags] });
    },
    onSuccess: (updated) => {
      invalidateDocQueries(updated);
      notifier.success(t("document.tagsUpdated"));
    },
    onError: (err) => notifier.error(t("document.tagsUpdateFailed"), err),
  });

  const moveSpaceMutation = useMutation({
    mutationFn: (spaceId: SpaceId) => {
      if (!docId) throw new Error("Missing docId");
      return client.documents.update(docId, { spaceId });
    },
    onSuccess: (updated) => {
      invalidateDocQueries(updated);
      notifier.success(t("document.movedSpace"));
    },
    onError: (err) => notifier.error(t("document.moveSpaceFailed"), err),
  });

  const markReadMutation = useMutation({
    mutationFn: (bindingId: ThreadBindingId) =>
      client.threadBindings.update(bindingId, { unreadResult: false }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: [...inkadeQueryKeys.all, "thread-bindings"],
      });
    },
    onError: (err) => notifier.error(t("inspector.markReadFailed"), err),
  });

  const unbindMutation = useMutation({
    mutationFn: (bindingId: ThreadBindingId) => client.threadBindings.delete(bindingId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: [...inkadeQueryKeys.all, "thread-bindings"],
      });
      notifier.success(t("inspector.unboundThread"));
    },
    onError: (err) => notifier.error(t("inspector.unbindFailed"), err),
  });

  const restoreMutation = useMutation({
    mutationFn: (version: number) => {
      if (!docId) throw new Error("Missing docId");
      return client.documents.restoreRevision(docId, version);
    },
    onSuccess: (restored) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(restored.id) });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(restored.id) });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(restored.id) });
      if (doc?.dailyDate) {
        void queryClient.invalidateQueries({
          queryKey: inkadeQueryKeys.dailyOutline(doc.dailyDate),
        });
      }
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      setSelectedRevision(null);
      notifier.success(
        t("inspector.restoredToVersion", { version: restored.version }),
        t("inspector.restoredSnapshotDesc"),
      );
    },
    onError: (err) => notifier.error(t("inspector.restoreRevisionFailed"), err),
  });

  const linkMentionMutation = useMutation({
    mutationFn: async (mention: UnlinkedMentionItem) => {
      if (!doc) return;
      if (mention.nodeId) {
        const nodes = await client.outlineNodes.list(mention.documentId);
        const targetNode = nodes.find((n) => n.id === mention.nodeId);
        if (!targetNode) throw new Error(t("inspector.mentionSourceMissing"));
        const updatedText = insertWikilinkOnce(targetNode.contentMarkdown, doc.title);
        if (!updatedText) throw new Error(t("inspector.mentionTextMissing"));
        await client.outlineNodes.update(targetNode.id, { contentMarkdown: updatedText });
      } else {
        const sourceDoc = await client.documents.get(mention.documentId);
        const updatedMd = insertWikilinkOnce(sourceDoc.contentMarkdown, doc.title);
        if (!updatedMd) throw new Error(t("inspector.mentionTextMissing"));
        await client.documents.update(sourceDoc.id, {
          contentMarkdown: updatedMd,
          expectedVersion: sourceDoc.version,
        });
      }
    },
    onSuccess: () => {
      setLinkingMentionKey(null);
      if (docId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.backlinks(docId) });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.unlinkedMentions(docId) });
        void queryClient.invalidateQueries({
          queryKey: inkadeQueryKeys.documentGraph(docId, graphDepth),
        });
      }
      notifier.success(t("reader.linkedMentionToast"));
    },
    onError: (err) => {
      setLinkingMentionKey(null);
      notifier.error(t("reader.linkMentionFailed"), err);
    },
  });

  const createShareMutation = useMutation({
    mutationFn: () => {
      if (!docId) throw new Error("Missing docId");
      return client.shareLinks.create({
        documentId: docId,
        expiresAt: computeExpiryIso(shareExpiry),
      });
    },
    onSuccess: () => {
      if (docId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.shareLinks(docId) });
      }
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "share-links"] });
      notifier.success(t("inspector.shareLinkCreated"));
    },
    onError: (err) => notifier.error(t("inspector.shareLinkCreateFailed"), err),
  });

  const revokeShareMutation = useMutation({
    mutationFn: (shareLinkId: ShareLinkId) => client.shareLinks.revoke(shareLinkId),
    onSuccess: () => {
      if (docId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.shareLinks(docId) });
      }
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "share-links"] });
      notifier.success(t("inspector.shareLinkRevoked"));
    },
    onError: (err) => notifier.error(t("inspector.shareLinkRevokeFailed"), err),
  });

  const handleOpenBinding = (binding: AdeThreadBinding): void => {
    openBindingInHostOrTab(hostActions, environment, binding);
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
      navigation.openDaily(matched.dailyDate, sourceNodeId ? { nodeId: sourceNodeId as never } : undefined);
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
    if (!connectionConfig.token) {
      return;
    }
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
      notifier.error(t("inspector.downloadAttachmentFailed"), err);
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

  return (
    <div className="flex h-full flex-col bg-sidebar text-foreground" data-slot="app-inspector">
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 px-3.5">
        <p className="truncate text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t("inspector.title")}
        </p>
        {onClose && (
          <Button
            aria-label={t("inspector.closeAria")}
            onClick={onClose}
            size="icon-xs"
            variant="ghost"
          >
            {isDrawer ? <CloseIcon /> : <PanelRightCloseIcon />}
          </Button>
        )}
      </div>

      {!doc ? (
        <Empty className="py-8" density="compact">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <BotIcon />
            </EmptyMedia>
            <EmptyTitle>{t("inspector.emptyTitle")}</EmptyTitle>
            <EmptyDescription>{t("inspector.emptyDesc")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Tabs
          className="flex min-h-0 flex-1 flex-col gap-0"
          onValueChange={(val) => setActiveTab(val as InspectorPrimaryTab)}
          value={activeTab}
        >
          <div className="flex h-10 shrink-0 items-center border-b border-border/50 px-2.5">
            <TabsList className="h-full w-full" size="sm" variant="underline">
              <TabsTab
                className="gap-1 px-1.5"
                data-inspector-tab="properties"
                value="properties"
              >
                <span>{t("inspector.tabProperties")}</span>
              </TabsTab>
              <TabsTab
                className="gap-1 px-1.5"
                data-inspector-tab="relations"
                value="relations"
              >
                <span>{t("inspector.tabRelations")}</span>
                {relationCount > 0 && (
                  <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    {relationCount}
                  </span>
                )}
              </TabsTab>
              <TabsTab
                className="gap-1.5 px-1.5"
                data-inspector-tab="activity"
                value="activity"
              >
                <span>{t("inspector.tabActivity")}</span>
                {hasActivityAttention && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-1.5 rounded-full",
                      filteredBindings.some(
                        (b) => b.status === "waiting_input" || b.status === "failed",
                      )
                        ? "bg-amber-500"
                        : "bg-blue-500",
                    )}
                  />
                )}
              </TabsTab>
            </TabsList>
          </div>

          <ScrollArea className="min-h-0 flex-1" scrollFade>
            <div className="p-3.5">
              {activeTab === "properties" ? (
                <InspectorPropertiesTab
                  activeShareLinks={activeShareLinks}
                  attachmentBaseUrl={baseUrl}
                  attachments={docAttachments}
                  attachmentsOpen={attachmentsOpen}
                  attachmentsPending={attachmentsQuery.isPending}
                  buildShareUrl={(token) => buildPublicShareUrl(baseUrl, token)}
                  creatingShare={createShareMutation.isPending}
                  doc={doc}
                  isReadOnly={isReadOnly}
                  onAttachmentsOpenChange={setAttachmentsOpen}
                  onChangeSpace={(spaceId) => moveSpaceMutation.mutate(spaceId)}
                  onCreateShare={() => createShareMutation.mutate()}
                  onDownloadAttachment={(event, att) => void handleAttachmentClick(event, att)}
                  onOpenDocument={(targetId) => navigation.openDocument(targetId)}
                  onRevokeShare={(shareLinkId) => revokeShareMutation.mutate(shareLinkId)}
                  onShareExpiryChange={setShareExpiry}
                  onShareOpenChange={setShareOpen}
                  onUpdateProps={(next) => updatePropsMutation.mutate(next)}
                  onUpdateTags={(nextTags) => updateTagsMutation.mutate(nextTags)}
                  readingStats={readingStats}
                  schemaFields={schemaFields}
                  shareExpiry={shareExpiry}
                  shareOpen={shareOpen}
                  spaces={spacesQuery.data ?? []}
                  workspaceDocs={allDocs}
                />
              ) : null}

              {activeTab === "relations" ? (
                <InspectorRelationsTab
                  allDocs={allDocs}
                  backlinks={backlinks}
                  backlinksError={backlinksQuery.isError}
                  backlinksPending={backlinksQuery.isPending}
                  backlinksView={backlinksView}
                  doc={doc}
                  graphData={graphQuery.data}
                  graphDepth={graphDepth}
                  graphPending={graphQuery.isPending}
                  linkingMentionKey={linkingMentionKey}
                  onChangeBacklinksView={setBacklinksView}
                  onChangeGraphDepth={setGraphDepth}
                  onLinkMention={(mention) => {
                    setLinkingMentionKey(`${mention.documentId}:${mention.nodeId ?? "doc"}`);
                    linkMentionMutation.mutate(mention);
                  }}
                  onNavigateDoc={handleNavigateDoc}
                  onOpenRelatedDoc={handleOpenRelatedDoc}
                  onRetryBacklinks={() => void backlinksQuery.refetch()}
                  onSelectGraphDoc={(targetDocId) =>
                    navigation.openDocument(targetDocId as DocumentId)
                  }
                  relatedDocs={relatedDocs}
                  relatedPending={relatedQuery.isPending}
                  schemaFields={schemaFields}
                  spaces={spacesQuery.data ?? []}
                  unlinkedMentions={unlinkedMentionsQuery.data ?? []}
                />
              ) : null}

              {activeTab === "activity" ? (
                <InspectorActivityThreadsTab
                  activityFilter={activityFilter}
                  actorLabels={actorLabels}
                  auditLogs={auditLogsQuery.data ?? []}
                  auditPending={auditLogsQuery.isPending}
                  bindings={filteredBindings}
                  bindingsError={bindingsQuery.isError}
                  bindingsPending={bindingsQuery.isPending}
                  diffData={diffQuery.data}
                  diffPending={diffQuery.isPending}
                  docVersion={doc.version}
                  isReadOnly={isReadOnly}
                  onChangeActivityFilter={setActivityFilter}
                  onDispatchAde={
                    !isReadOnly
                      ? () => {
                          if (onDispatchAde) {
                            onDispatchAde(doc);
                            return;
                          }
                          dispatchOrOpenThreadDialog(
                            hostActions,
                            environment,
                            {
                              documentId: doc.id,
                              documentTitle: doc.title,
                              excerpt: doc.excerpt || doc.contentText.slice(0, 240),
                            },
                            setDispatchTarget,
                          );
                        }
                      : undefined
                  }
                  onMarkRead={(bindingId) => markReadMutation.mutate(bindingId)}
                  onOpenInAde={handleOpenBinding}
                  onRestoreRevision={(version) => restoreMutation.mutate(version)}
                  onRetryBindings={() => void bindingsQuery.refetch()}
                  onRetryTimeline={() => {
                    void revisionsQuery.refetch();
                    void auditLogsQuery.refetch();
                  }}
                  onSelectRevision={setSelectedRevision}
                  onUnbind={(bindingId) => unbindMutation.mutate(bindingId)}
                  restoring={restoreMutation.isPending}
                  revisions={revisionsQuery.data ?? []}
                  revisionsError={revisionsQuery.isError}
                  revisionsPending={revisionsQuery.isPending}
                  selectedRevision={selectedRevision}
                />
              ) : null}
            </div>
          </ScrollArea>
        </Tabs>
      )}
      <DispatchAdeDialog onClose={() => setDispatchTarget(null)} target={dispatchTarget} />
    </div>
  );
}
