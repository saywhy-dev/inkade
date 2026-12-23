import type {
  DocumentId,
  DocumentSummary,
  EntityLinkRecord,
  OutlineNodeId,
  RelatedDocumentHit,
  Space,
  UnlinkedMentionItem,
} from "@inkade/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import type { useInkadeDocumentGraph } from "@inkade/client-runtime";
import {
  Badge,
  Button,
  cn,
  DocumentKindIcon,
  InlineCallout,
  SegmentedControl,
  SegmentedControlItem,
  Skeleton,
  TabsPanel,
} from "@inkade/ui";
import { Link2Icon, SparklesIcon, StructureIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import {
  BacklinksPanel,
  resolveBacklinkSourceDocumentId,
  useBacklinkSourceNodeMap,
} from "../BacklinksPanel.tsx";
import { useWorkspaceTagColorResolver } from "../DocumentTagComboPicker.tsx";
import {
  RelatedNoteReasonBadge,
  resolveRelatedNoteReason,
  useExternalEmbeddingConfigured,
  useRelatedNotesTitle,
} from "../related-notes.tsx";
import { LocalGraphPanel } from "../LocalGraphPanel.tsx";
import {
  InspectorOutboundRelationsSection,
  type OutboundRelationItem,
} from "./InspectorOutboundRelationsSection.tsx";

export type { OutboundRelationItem };

const EMPTY_DOC_TAGS: readonly string[] = [];

export function filterRelatedDocuments(
  relatedDocs: readonly RelatedDocumentHit[],
  activeDocTags: readonly string[],
  hideSameTag: boolean,
): readonly RelatedDocumentHit[] {
  if (!hideSameTag || activeDocTags.length === 0) return relatedDocs;
  const activeTagSet = new Set(activeDocTags.map((tag) => tag.trim().toLowerCase()).filter(Boolean));
  if (activeTagSet.size === 0) return relatedDocs;
  return relatedDocs.filter((item) => !item.tags.some((tag) => activeTagSet.has(tag.trim().toLowerCase())));
}

export interface InspectorRelationsTabProps {
  /** Current document, used to explain *why* each related note matched. */
  readonly activeDocumentId?: DocumentId | undefined;
  readonly outboundRelations: readonly OutboundRelationItem[];
  readonly backlinksView: "links" | "graph";
  readonly onChangeBacklinksView: (view: "links" | "graph") => void;
  readonly graphDepth: 1 | 2;
  readonly onChangeGraphDepth: (depth: 1 | 2) => void;
  readonly backlinksPending: boolean;
  readonly backlinksError: boolean;
  readonly onRetryBacklinks: () => void;
  readonly backlinks: readonly EntityLinkRecord[];
  readonly unlinkedMentions: readonly UnlinkedMentionItem[];
  readonly allDocs: readonly DocumentSummary[];
  readonly spaces: readonly Space[];
  readonly linkingMentionKey: string | null;
  readonly onLinkMention: (mention: UnlinkedMentionItem) => void;
  readonly onNavigateDoc: (targetDocumentId: DocumentId, sourceNodeId?: OutlineNodeId | null) => void;
  readonly graphPending: boolean;
  readonly graphError?: boolean | undefined;
  readonly onRetryGraph?: (() => void) | undefined;
  readonly graphData: ReturnType<typeof useInkadeDocumentGraph>["data"];
  readonly onSelectGraphDoc: (targetDocId: DocumentId) => void;
  readonly relatedPending: boolean;
  readonly relatedDocs: readonly RelatedDocumentHit[];
  readonly activeDocTags?: readonly string[] | undefined;
  readonly onOpenRelatedDoc: (hit: RelatedDocumentHit) => void;
}

function InspectorRelatedDocsSection({
  activeDocumentId,
  activeDocTags,
  backlinkDocumentIds,
  hideSameTag,
  onToggleHideSameTag,
  relatedPending,
  visibleRelatedDocs,
  onOpenRelatedDoc,
}: {
  readonly activeDocumentId: DocumentId | undefined;
  readonly activeDocTags: readonly string[];
  readonly backlinkDocumentIds: ReadonlySet<DocumentId>;
  readonly hideSameTag: boolean;
  readonly onToggleHideSameTag: () => void;
  readonly relatedPending: boolean;
  readonly visibleRelatedDocs: readonly RelatedDocumentHit[];
  readonly onOpenRelatedDoc: (hit: RelatedDocumentHit) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const relatedTitle = useRelatedNotesTitle();
  const semanticEnabled = useExternalEmbeddingConfigured();
  return (
    <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          <SparklesIcon className="size-3.5 text-muted-foreground" />
          <span>{relatedTitle}</span>
        </span>
        <div className="flex items-center gap-1.5">
          {activeDocTags.length > 0 && (
            <button
              aria-pressed={hideSameTag}
              className={cn(
                "cursor-pointer rounded-md border px-1.5 py-0.5 text-[11px] font-medium transition-colors",
                hideSameTag
                  ? "border-primary/40 bg-brand-subtle text-brand-subtle-foreground"
                  : "border-border/70 bg-transparent text-muted-foreground hover:text-foreground",
              )}
              data-testid="inspector-hide-same-tag-toggle"
              onClick={onToggleHideSameTag}
              type="button"
            >
              {t("mobile.doc.hideSameTag")}
            </button>
          )}
          {visibleRelatedDocs.length > 0 && <Badge size="sm" variant="secondary">{visibleRelatedDocs.length}</Badge>}
        </div>
      </div>

      {relatedPending ? (
        <div aria-busy="true" className="flex flex-col gap-2">
          {[0, 1].map((idx) => (
            <div className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-card p-2.5" key={idx}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <Skeleton className="size-3.5 shrink-0 rounded-sm" />
                  <Skeleton className="h-3.5 w-32" />
                </div>
                <Skeleton className="h-4 w-10 shrink-0 rounded-sm" />
              </div>
              <Skeleton className="h-3 w-5/6" />
            </div>
          ))}
        </div>
      ) : visibleRelatedDocs.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("inspector.relatedDocsEmpty")}</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {visibleRelatedDocs.map((item) => {
            const reason = resolveRelatedNoteReason({
              hit: item,
              activeDocumentId: activeDocumentId ?? item.documentId,
              activeTags: activeDocTags,
              backlinkDocumentIds,
              semanticEnabled,
            });
            return (
              <button
                className="flex w-full cursor-pointer flex-col gap-1 rounded-lg border border-border/70 bg-card p-2.5 text-left text-card-foreground transition-colors hover:border-ring/40 hover:bg-accent/40"
                key={item.documentId}
                onClick={() => onOpenRelatedDoc(item)}
                type="button"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <DocumentKindIcon kind={item.kind} size="xs" />
                    <span className="truncate text-xs font-semibold text-foreground">{item.title.trim() || t("common.untitled")}</span>
                  </div>
                  <span className="shrink-0">
                    <RelatedNoteReasonBadge reason={reason} />
                  </span>
                </div>
                {item.excerpt && (
                  <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                    <InkadeInlineMarkdown interactive={false} text={item.excerpt} />
                  </p>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function InspectorRelationsGraphView({
  graphPending,
  graphError,
  onRetryGraph,
  graphData,
  graphDepth,
  spaces,
  onChangeGraphDepth,
  onSelectGraphDoc,
}: {
  readonly graphPending: boolean;
  readonly graphError?: boolean | undefined;
  readonly onRetryGraph?: (() => void) | undefined;
  readonly graphData: ReturnType<typeof useInkadeDocumentGraph>["data"];
  readonly graphDepth: 1 | 2;
  readonly spaces: readonly Space[];
  readonly onChangeGraphDepth: (depth: 1 | 2) => void;
  readonly onSelectGraphDoc: (targetDocId: DocumentId) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (graphPending) {
    return (
      <div aria-busy="true" className="flex h-64 flex-col justify-between rounded-lg border border-border/70 bg-card p-3">
        <div className="flex items-center justify-between gap-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-6 w-20 rounded-md" />
        </div>
        <div className="flex flex-1 items-center justify-center gap-6">
          <Skeleton className="size-5 rounded-full" />
          <Skeleton className="h-0.5 w-8" />
          <Skeleton className="size-8 rounded-full" />
          <Skeleton className="h-0.5 w-8" />
          <Skeleton className="size-5 rounded-full" />
        </div>
        <Skeleton className="h-3 w-32" />
      </div>
    );
  }
  if (graphError) {
    return (
      <InlineCallout
        actions={
          onRetryGraph ? (
            <Button onClick={onRetryGraph} size="xs" variant="outline">
              {t("common.retry")}
            </Button>
          ) : undefined
        }
        role="alert"
        tone="danger"
      >
        {t("inspector.loadFailed")}
      </InlineCallout>
    );
  }
  if (!graphData) return null;
  return (
    <LocalGraphPanel depth={graphDepth} graph={graphData} onDepthChange={onChangeGraphDepth} onSelectDocument={onSelectGraphDoc} spaces={spaces} />
  );
}

/** Tab 2 of the Document Inspector: outbound relations, backlinks, unlinked mentions, semantic related docs, and local graph. */
export function InspectorRelationsTab({
  activeDocumentId, outboundRelations, backlinksView, onChangeBacklinksView, graphDepth, onChangeGraphDepth,
  backlinksPending, backlinksError, onRetryBacklinks, backlinks, unlinkedMentions,
  allDocs, spaces, linkingMentionKey, onLinkMention, onNavigateDoc,
  graphPending, graphError, onRetryGraph, graphData, onSelectGraphDoc, relatedPending, relatedDocs,
  activeDocTags = EMPTY_DOC_TAGS, onOpenRelatedDoc,
}: InspectorRelationsTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const resolveTagColor = useWorkspaceTagColorResolver();
  const [hideSameTag, setHideSameTag] = useState(false);
  const backlinkNodeMap = useBacklinkSourceNodeMap(backlinks);
  const backlinkDocumentIds = useMemo(() => {
    const ids = new Set<DocumentId>();
    for (const link of backlinks) {
      const resolved = resolveBacklinkSourceDocumentId(link, backlinkNodeMap);
      if (resolved) ids.add(resolved);
    }
    return ids;
  }, [backlinkNodeMap, backlinks]);

  const visibleRelatedDocs = useMemo(
    () => filterRelatedDocuments(relatedDocs, activeDocTags, hideSameTag),
    [activeDocTags, hideSameTag, relatedDocs],
  );

  return (
    <TabsPanel className="flex flex-col gap-3" value="relations">
      <SegmentedControl className="w-full" size="sm">
        <SegmentedControlItem className="flex-1" onClick={() => onChangeBacklinksView("links")} pressed={backlinksView === "links"}>
          <Link2Icon />
          {t("reader.graphLinksTab")}
        </SegmentedControlItem>
        <SegmentedControlItem className="flex-1" onClick={() => onChangeBacklinksView("graph")} pressed={backlinksView === "graph"}>
          <StructureIcon />
          {t("reader.graphViewTab")}
        </SegmentedControlItem>
      </SegmentedControl>

      {backlinksView === "links" ? (
        <div className="flex flex-col gap-3" data-inspector-section="backlinks">
          <InspectorOutboundRelationsSection onNavigateDoc={onNavigateDoc} outboundRelations={outboundRelations} />

          <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t("reader.graphLinksTab")}</span>
              {backlinks.length > 0 && <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{backlinks.length}</span>}
            </div>
            {backlinksPending ? (
              <div aria-busy="true" className="flex flex-col gap-2">
                {[0, 1].map((idx) => (
                  <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-card p-2.5" key={idx}>
                    <div className="flex items-center gap-2"><Skeleton className="size-3.5 shrink-0 rounded-sm" /><Skeleton className="h-3.5 w-36" /></div>
                    <Skeleton className="h-3 w-full" />
                  </div>
                ))}
              </div>
            ) : backlinksError ? (
              <InlineCallout
                actions={
                  <Button onClick={onRetryBacklinks} size="xs" variant="outline">{t("common.retry")}</Button>
                }
                role="alert"
                tone="danger"
              >
                {t("inspector.loadFailed")}
              </InlineCallout>
            ) : (
              <BacklinksPanel
                linkingMentionKey={linkingMentionKey}
                links={backlinks}
                onLinkMention={onLinkMention}
                onNavigate={(sourceDocId, sourceNodeId) => onNavigateDoc(sourceDocId, sourceNodeId)}
                resolveTagColor={resolveTagColor}
                sourceDocuments={allDocs}
                spaces={spaces}
                unlinkedMentions={unlinkedMentions}
              />
            )}
          </div>

          <InspectorRelatedDocsSection
            activeDocumentId={activeDocumentId}
            activeDocTags={activeDocTags}
            backlinkDocumentIds={backlinkDocumentIds}
            hideSameTag={hideSameTag}
            onOpenRelatedDoc={onOpenRelatedDoc}
            onToggleHideSameTag={() => setHideSameTag((prev) => !prev)}
            relatedPending={relatedPending}
            visibleRelatedDocs={visibleRelatedDocs}
          />
        </div>
      ) : (
        <InspectorRelationsGraphView
          graphData={graphData}
          graphDepth={graphDepth}
          graphError={graphError}
          graphPending={graphPending}
          onChangeGraphDepth={onChangeGraphDepth}
          onRetryGraph={onRetryGraph}
          onSelectGraphDoc={onSelectGraphDoc}
          spaces={spaces}
        />
      )}
    </TabsPanel>
  );
}
