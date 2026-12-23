import type { AttachmentRecord, DocumentId, DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  ScrollArea,
  Tabs,
} from "@inkade/ui";
import { BotIcon } from "@inkade/ui/icons";
import type React from "react";
import { buildPublicShareUrl } from "../../lib/public-urls.ts";
import { InboxTriageQuickNoteSection } from "../inbox/InboxTriageQuickNoteSection.tsx";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import { dispatchOrOpenThreadDialog } from "../shell/embed-host-bridge.ts";
import type { InspectorFocusSubTarget, InspectorPrimaryTab } from "../shell/route-meta.ts";
import { InspectorActivityThreadsTab } from "./inspector/InspectorActivityThreadsTab.tsx";
import { InspectorAnnotationsTab } from "./inspector/InspectorAnnotationsTab.tsx";
import { InspectorAttachmentsAndShareSection } from "./inspector/InspectorAttachmentsAndShareSection.tsx";
import { InspectorDocumentInfoSection } from "./inspector/InspectorCorePropertiesSection.tsx";
import { InspectorOutlineTab } from "./inspector/InspectorOutlineTab.tsx";
import { InspectorRelationsTab } from "./inspector/InspectorRelationsTab.tsx";
import { InspectorShellHeader, InspectorTabBar } from "./inspector/InspectorShellHeader.tsx";
import { useDocumentInspectorData } from "./inspector/useDocumentInspectorData.ts";
import { CORE_ENTITY_TYPES } from "@inkade/core";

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
  readonly containerRef?: { readonly current: HTMLElement | null } | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly onDispatchAde?: ((doc: DocumentRecord) => void) | undefined;
  readonly onDownloadAttachment?:
    | ((event: React.MouseEvent<HTMLAnchorElement>, att: AttachmentRecord) => void)
    | undefined;
}

function InspectorActivityTabPanel({
  doc,
  data,
  onDispatchAde,
}: {
  readonly doc: DocumentRecord;
  readonly data: ReturnType<typeof useDocumentInspectorData>;
  readonly onDispatchAde?: ((doc: DocumentRecord) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const hasRetentionNoteSurface =
    Boolean(doc.triage?.noteMarkdown?.trim()) || doc.triage?.archived === true;
  const handleDispatch = !data.isReadOnly
    ? () => {
        if (onDispatchAde) { onDispatchAde(doc); return; }
        dispatchOrOpenThreadDialog(
          {
            target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id },
            spaceId: doc.spaceId,
            title: doc.title,
            excerpt: doc.excerpt || doc.contentText.slice(0, 240),
          },
          data.setDispatchTarget,
        );
      }
    : undefined;

  return (
    <InspectorActivityThreadsTab
      activityFilter={data.activityFilter}
      actorLabels={data.actorLabels}
      auditLogs={data.auditLogsQuery.data ?? []}
      auditPending={data.auditLogsQuery.isPending}
      bindings={data.filteredBindings}
      bindingsError={data.bindingsQuery.isError}
      bindingsPending={data.bindingsQuery.isPending}
      docVersion={doc.version}
      footerSlot={
        <>
          {hasRetentionNoteSurface ? (
            <div className="border-t border-border/60 pt-3.5" data-inspector-section="retention-note">
              <InboxTriageQuickNoteSection
                allDocs={data.allDocs}
                doc={doc}
                fullDoc={doc}
                key={doc.id}
                onSaveTriageNote={
                  data.isReadOnly
                    ? undefined
                    : async (targetDoc, noteMarkdown) => {
                        await data.saveTriageNoteMutation.mutateAsync({
                          docId: targetDoc.id,
                          noteMarkdown,
                        });
                      }
                }
                pending={data.saveTriageNoteMutation.isPending}
                spaces={data.spacesQuery.data ?? []}
                titleLabel={t("inbox.retentionNoteTitle")}
              />
            </div>
          ) : null}
          <InspectorDocumentInfoSection doc={doc} readingStats={data.readingStats} />
          <InspectorAttachmentsAndShareSection
            activeShareLinks={data.activeShareLinks}
            attachmentBaseUrl={data.baseUrl}
            attachments={data.docAttachments}
            attachmentsOpen={data.attachmentsOpen}
            attachmentsPending={data.attachmentsQuery.isPending}
            buildShareUrl={(token) => buildPublicShareUrl(data.baseUrl, token)}
            creatingShare={data.createShareMutation.isPending}
            isReadOnly={data.isReadOnly}
            onAttachmentsOpenChange={data.setAttachmentsOpen}
            onCreateShare={() => data.createShareMutation.mutate()}
            onDownloadAttachment={(event, att) => void data.handleAttachmentClick(event, att)}
            onRevokeShare={(shareLinkId) => data.revokeShareMutation.mutateAsync(shareLinkId)}
            onShareExpiryChange={data.setShareExpiry}
            onShareOpenChange={data.setShareOpen}
            shareExpiry={data.shareExpiry}
            shareLinks={data.shareLinks}
            shareOpen={data.shareOpen}
          />
        </>
      }
      isReadOnly={data.isReadOnly}
      onChangeActivityFilter={data.setActivityFilter}
      onDispatchAde={handleDispatch}
      onMarkRead={(bindingId) => data.markReadMutation.mutate(bindingId)}
      onOpenInAde={data.handleOpenBinding}
      onOpenInCanvas={data.handleOpenInCanvas}
      onRetryBindings={() => void data.bindingsQuery.refetch()}
      onRetryTimeline={() => {
        void data.revisionsQuery.refetch();
        void data.auditLogsQuery.refetch();
      }}
      onUnbind={(bindingId) => data.unbindMutation.mutate(bindingId)}
      revisions={data.revisionsQuery.data ?? []}
      revisionsError={data.revisionsQuery.isError}
      revisionsPending={data.revisionsQuery.isPending}
    />
  );
}

function InspectorTabPanelBody({
  doc,
  data,
  containerRef,
  onDispatchAde,
}: {
  readonly doc: DocumentRecord;
  readonly data: ReturnType<typeof useDocumentInspectorData>;
  readonly containerRef?: { readonly current: HTMLElement | null } | undefined;
  readonly onDispatchAde?: ((doc: DocumentRecord) => void) | undefined;
}): React.ReactElement | null {
  if (data.activeTab === "outline") {
    return <InspectorOutlineTab containerRef={containerRef} doc={doc} />;
  }
  if (data.activeTab === "annotations") {
    return (
      <InspectorAnnotationsTab
        annotations={data.annotations}
        bindings={data.filteredBindings}
        containerRef={containerRef}
        doc={doc}
        isReadOnly={data.isReadOnly}
        onAskFromComment={(comment) => {
          const quote = comment.anchor?.quote ?? "";
          dispatchOrOpenThreadDialog(
            {
              target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id },
              spaceId: doc.spaceId,
              title: doc.title,
              selectionAnchor: { quote },
              excerpt: quote,
            },
            data.setDispatchTarget,
          );
        }}
        onOpenBinding={data.handleOpenBinding}
      />
    );
  }
  if (data.activeTab === "relations") {
    return (
      <InspectorRelationsTab
        activeDocumentId={doc.id}
        activeDocTags={doc.tags}
        allDocs={data.allDocs}
        backlinks={data.backlinks}
        backlinksError={data.backlinksQuery.isError}
        backlinksPending={data.backlinksQuery.isPending}
        backlinksView={data.backlinksView}
        graphData={data.graphQuery.data}
        graphDepth={data.graphDepth}
        graphError={data.graphQuery.isError}
        graphPending={data.graphQuery.isPending}
        linkingMentionKey={data.linkingMentionKey}
        onChangeBacklinksView={data.setBacklinksView}
        onChangeGraphDepth={data.setGraphDepth}
        onLinkMention={(mention) => {
          data.setLinkingMentionKey(`${mention.documentId}:${mention.nodeId ?? "doc"}`);
          data.linkMentionMutation.mutate(mention);
        }}
        onNavigateDoc={data.handleNavigateDoc}
        onOpenRelatedDoc={data.handleOpenRelatedDoc}
        onRetryBacklinks={() => void data.backlinksQuery.refetch()}
        onRetryGraph={() => void data.graphQuery.refetch()}
        onSelectGraphDoc={(targetDocId) => data.navigation.openDocument(targetDocId)}
        outboundRelations={data.outboundRelations}
        relatedDocs={data.relatedDocs}
        relatedPending={data.relatedQuery.isPending}
        spaces={data.spacesQuery.data ?? []}
        unlinkedMentions={data.unlinkedMentionsQuery.data ?? []}
      />
    );
  }
  return <InspectorActivityTabPanel data={data} doc={doc} onDispatchAde={onDispatchAde} />;
}

function DocumentInspectorPanelContent({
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
  containerRef,
  onClose,
  onDispatchAde,
  onDownloadAttachment,
}: DocumentInspectorPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const data = useDocumentInspectorData({
    documentId, fallbackDoc, selectedNodeId, activeTab: controlledTab, onActiveTabChange,
    focusSubTarget, focusSeq, open, readonly: readonlyProp, onDownloadAttachment,
  });

  const { doc } = data;
  return (
    <div className="flex h-full flex-col bg-sidebar text-foreground" data-slot="app-inspector">
      <InspectorShellHeader isDrawer={isDrawer} onClose={onClose} />
      {!doc ? (
        <Empty className="py-8" density="compact">
          <EmptyHeader>
            <EmptyMedia variant="icon"><BotIcon /></EmptyMedia>
            <EmptyTitle>{t("inspector.emptyTitle")}</EmptyTitle>
            <EmptyDescription>{t("inspector.emptyDesc")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Tabs className="flex min-h-0 flex-1 flex-col gap-0" onValueChange={(val) => data.setActiveTab(val as InspectorPrimaryTab)} value={data.activeTab}>
          <InspectorTabBar
            annotationCount={data.annotationCount}
            annotationMessageCount={data.annotationMessageCount}
            hasActivityAttention={data.hasActivityAttention}
            hasUrgentActivity={data.hasUrgentActivity}
            relationCount={data.relationCount}
          />
          <ScrollArea className="min-h-0 flex-1" contentClassName="block w-full min-w-0" lockAxis="x" scrollFade>
            <div className="min-w-0 overflow-x-hidden p-3.5">
              <InspectorTabPanelBody containerRef={containerRef} data={data} doc={doc} onDispatchAde={onDispatchAde} />
            </div>
          </ScrollArea>
        </Tabs>
      )}
      <DispatchAdeDialog onClose={() => data.setDispatchTarget(null)} target={data.dispatchTarget} />
    </div>
  );
}

/**
 * Orthogonal 4-tab Document Inspector (`大纲` · `批注与讨论` · `关系` · `动态与信息`)
 * shared across AppShell right rail and drawer chrome.
 */
export function DocumentInspectorPanel(props: DocumentInspectorPanelProps): React.ReactElement {
  return <DocumentInspectorPanelContent key={props.documentId ?? "none"} {...props} />;
}
