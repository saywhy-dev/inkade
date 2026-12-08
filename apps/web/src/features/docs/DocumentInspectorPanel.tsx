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
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import { dispatchOrOpenThreadDialog } from "../shell/embed-host-bridge.ts";
import type { InspectorFocusSubTarget, InspectorPrimaryTab } from "../shell/route-meta.ts";
import { buildPublicShareUrl } from "../../lib/public-urls.ts";
import { InspectorActivityThreadsTab } from "./inspector/InspectorActivityThreadsTab.tsx";
import { InspectorPropertiesTab } from "./inspector/InspectorPropertiesTab.tsx";
import { InspectorRelationsTab } from "./inspector/InspectorRelationsTab.tsx";
import { InspectorShellHeader, InspectorTabBar } from "./inspector/InspectorShellHeader.tsx";
import { useDocumentInspectorData } from "./inspector/useDocumentInspectorData.ts";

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

/**
 * Unified 3-tab Document Inspector (`属性` · `关联 N` · `动态 •`) shared across AppShell right rail
 * and drawer chrome.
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
  const data = useDocumentInspectorData({
    documentId,
    fallbackDoc,
    selectedNodeId,
    activeTab: controlledTab,
    onActiveTabChange,
    focusSubTarget,
    focusSeq,
    open,
    readonly: readonlyProp,
    onDownloadAttachment,
  });

  const { doc } = data;

  return (
    <div className="flex h-full flex-col bg-sidebar text-foreground" data-slot="app-inspector">
      <InspectorShellHeader isDrawer={isDrawer} onClose={onClose} />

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
          onValueChange={(val) => data.setActiveTab(val as InspectorPrimaryTab)}
          value={data.activeTab}
        >
          <InspectorTabBar
            hasActivityAttention={data.hasActivityAttention}
            hasUrgentActivity={data.hasUrgentActivity}
            relationCount={data.relationCount}
          />

          <ScrollArea className="min-h-0 flex-1" contentClassName="block w-full min-w-0" scrollFade>
            <div className="min-w-0 overflow-x-hidden p-3.5">
              {data.activeTab === "properties" ? (
                <InspectorPropertiesTab
                  activeShareLinks={data.activeShareLinks}
                  attachmentBaseUrl={data.baseUrl}
                  attachments={data.docAttachments}
                  attachmentsOpen={data.attachmentsOpen}
                  attachmentsPending={data.attachmentsQuery.isPending}
                  buildShareUrl={(token) => buildPublicShareUrl(data.baseUrl, token)}
                  creatingShare={data.createShareMutation.isPending}
                  doc={doc}
                  isReadOnly={data.isReadOnly}
                  onAttachmentsOpenChange={data.setAttachmentsOpen}
                  onChangeSpace={(spaceId) => data.moveSpaceMutation.mutate(spaceId)}
                  onCreateShare={() => data.createShareMutation.mutate()}
                  onDownloadAttachment={(event, att) => void data.handleAttachmentClick(event, att)}
                  onOpenDocument={(targetId) => data.navigation.openDocument(targetId)}
                  onRevokeShare={(shareLinkId) => data.revokeShareMutation.mutate(shareLinkId)}
                  onShareExpiryChange={data.setShareExpiry}
                  onShareOpenChange={data.setShareOpen}
                  onUpdateProps={(next) => data.updatePropsMutation.mutate(next)}
                  onUpdateTags={(nextTags) => data.updateTagsMutation.mutate(nextTags)}
                  readingStats={data.readingStats}
                  schemaFields={data.schemaFields}
                  shareExpiry={data.shareExpiry}
                  shareOpen={data.shareOpen}
                  spaces={data.spacesQuery.data ?? []}
                  workspaceDocs={data.allDocs}
                />
              ) : null}

              {data.activeTab === "relations" ? (
                <InspectorRelationsTab
                  activeDocTags={doc.tags}
                  allDocs={data.allDocs}
                  backlinks={data.backlinks}
                  backlinksError={data.backlinksQuery.isError}
                  backlinksPending={data.backlinksQuery.isPending}
                  backlinksView={data.backlinksView}
                  graphData={data.graphQuery.data}
                  graphDepth={data.graphDepth}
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
                  onSelectGraphDoc={(targetDocId) => data.navigation.openDocument(targetDocId)}
                  outboundRelations={data.outboundRelations}
                  relatedDocs={data.relatedDocs}
                  relatedPending={data.relatedQuery.isPending}
                  spaces={data.spacesQuery.data ?? []}
                  unlinkedMentions={data.unlinkedMentionsQuery.data ?? []}
                />
              ) : null}

              {data.activeTab === "activity" ? (
                <InspectorActivityThreadsTab
                  activityFilter={data.activityFilter}
                  actorLabels={data.actorLabels}
                  auditLogs={data.auditLogsQuery.data ?? []}
                  auditPending={data.auditLogsQuery.isPending}
                  bindings={data.filteredBindings}
                  bindingsError={data.bindingsQuery.isError}
                  bindingsPending={data.bindingsQuery.isPending}
                  diffData={data.diffQuery.data}
                  diffPending={data.diffQuery.isPending}
                  docVersion={doc.version}
                  isReadOnly={data.isReadOnly}
                  onChangeActivityFilter={data.setActivityFilter}
                  onDispatchAde={
                    !data.isReadOnly
                      ? () => {
                          if (onDispatchAde) {
                            onDispatchAde(doc);
                            return;
                          }
                          dispatchOrOpenThreadDialog(
                            {
                              documentId: doc.id,
                              documentTitle: doc.title,
                              excerpt: doc.excerpt || doc.contentText.slice(0, 240),
                            },
                            data.setDispatchTarget,
                          );
                        }
                      : undefined
                  }
                  onMarkRead={(bindingId) => data.markReadMutation.mutate(bindingId)}
                  onOpenInAde={data.handleOpenBinding}
                  onRestoreRevision={(version) => data.restoreMutation.mutate(version)}
                  onRetryBindings={() => void data.bindingsQuery.refetch()}
                  onRetryTimeline={() => {
                    void data.revisionsQuery.refetch();
                    void data.auditLogsQuery.refetch();
                  }}
                  onSelectRevision={data.setSelectedRevision}
                  onUnbind={(bindingId) => data.unbindMutation.mutate(bindingId)}
                  restoring={data.restoreMutation.isPending}
                  revisions={data.revisionsQuery.data ?? []}
                  revisionsError={data.revisionsQuery.isError}
                  revisionsPending={data.revisionsQuery.isPending}
                  selectedRevision={data.selectedRevision}
                />
              ) : null}
            </div>
          </ScrollArea>
        </Tabs>
      )}
      <DispatchAdeDialog onClose={() => data.setDispatchTarget(null)} target={data.dispatchTarget} />
    </div>
  );
}
