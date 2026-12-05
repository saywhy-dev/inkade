import type {
  DocumentId,
  DocumentLink,
  DocumentRecord,
  DocumentSummary,
  PropertyFieldDefinition,
  RelatedDocumentHit,
  Space,
  UnlinkedMentionItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { useInkadeDocumentGraph } from "@inkade/sdk/react";
import {
  Badge,
  Button,
  DocumentKindIcon,
  SegmentedControl,
  SegmentedControlItem,
  Skeleton,
  TabsPanel,
} from "@inkade/ui";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { BacklinksPanel } from "../BacklinksPanel.tsx";
import { LocalGraphPanel } from "../LocalGraphPanel.tsx";
import { ArrowRightUpIcon } from "@solar-icons/react/linear/arrow-right-up";
import { LinkMinimalistic2Icon } from "@solar-icons/react/linear/link-minimalistic-2";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { StructureIcon } from "@solar-icons/react/linear/structure";
import type React from "react";
import { useMemo } from "react";

export interface OutboundRelationItem {
  readonly key: string;
  readonly targetId: DocumentId;
  readonly title: string;
  readonly kind: DocumentSummary["kind"];
  readonly label?: string | undefined;
}

export interface InspectorRelationsTabProps {
  readonly doc: DocumentRecord;
  readonly schemaFields: readonly PropertyFieldDefinition[];
  readonly backlinksView: "links" | "graph";
  readonly onChangeBacklinksView: (view: "links" | "graph") => void;
  readonly graphDepth: 1 | 2;
  readonly onChangeGraphDepth: (depth: 1 | 2) => void;
  readonly backlinksPending: boolean;
  readonly backlinksError: boolean;
  readonly onRetryBacklinks: () => void;
  readonly backlinks: readonly DocumentLink[];
  readonly unlinkedMentions: readonly UnlinkedMentionItem[];
  readonly allDocs: readonly DocumentSummary[];
  readonly spaces: readonly Space[];
  readonly linkingMentionKey: string | null;
  readonly onLinkMention: (mention: UnlinkedMentionItem) => void;
  readonly onNavigateDoc: (targetDocumentId: string, sourceNodeId?: string | null) => void;
  readonly graphPending: boolean;
  readonly graphData: ReturnType<typeof useInkadeDocumentGraph>["data"];
  readonly onSelectGraphDoc: (targetDocId: string) => void;
  readonly relatedPending: boolean;
  readonly relatedDocs: readonly RelatedDocumentHit[];
  readonly onOpenRelatedDoc: (hit: RelatedDocumentHit) => void;
}

function extractWikilinkTargets(markdown: string): readonly string[] {
  if (!markdown) return [];
  const targets: string[] = [];
  const pattern = /\[\[([^[\]|#]+)(?:#[^[\]|]+)?(?:\|[^[\]]+)?\]\]/g;
  for (const match of markdown.matchAll(pattern)) {
    const raw = match[1]?.trim();
    if (raw) targets.push(raw);
  }
  return targets;
}

/** Tab 2 of the Document Inspector: outbound relations, backlinks, unlinked mentions, semantic related docs, and local graph. */
export function InspectorRelationsTab({
  doc,
  schemaFields,
  backlinksView,
  onChangeBacklinksView,
  graphDepth,
  onChangeGraphDepth,
  backlinksPending,
  backlinksError,
  onRetryBacklinks,
  backlinks,
  unlinkedMentions,
  allDocs,
  spaces,
  linkingMentionKey,
  onLinkMention,
  onNavigateDoc,
  graphPending,
  graphData,
  onSelectGraphDoc,
  relatedPending,
  relatedDocs,
  onOpenRelatedDoc,
}: InspectorRelationsTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const outboundRelations = useMemo<readonly OutboundRelationItem[]>(() => {
    const items: OutboundRelationItem[] = [];
    const seenDocIds = new Set<string>();
    const docById = new Map(allDocs.map((d) => [d.id, d]));

    for (const field of schemaFields) {
      if (field.type !== "relation_doc") continue;
      const rawVal = doc.properties?.[field.key];
      if (typeof rawVal !== "string" || !rawVal) continue;
      const matched = docById.get(rawVal as DocumentId);
      if (!matched || matched.id === doc.id) continue;
      const itemKey = `${field.key}:${matched.id}`;
      seenDocIds.add(matched.id);
      items.push({
        key: itemKey,
        targetId: matched.id,
        title: matched.title,
        kind: matched.kind,
        label: field.label,
      });
    }

    const wikilinkTargets = extractWikilinkTargets(doc.contentMarkdown);
    if (wikilinkTargets.length > 0) {
      const bySlugOrTitle = new Map<string, DocumentSummary>();
      for (const candidate of allDocs) {
        if (candidate.trashedAt !== null || candidate.id === doc.id) continue;
        bySlugOrTitle.set(candidate.slug.toLowerCase(), candidate);
        bySlugOrTitle.set(candidate.title.trim().toLowerCase(), candidate);
      }
      for (const target of wikilinkTargets) {
        const matched = bySlugOrTitle.get(target.toLowerCase());
        if (!matched || seenDocIds.has(matched.id)) continue;
        seenDocIds.add(matched.id);
        items.push({
          key: `wiki:${matched.id}`,
          targetId: matched.id,
          title: matched.title,
          kind: matched.kind,
        });
      }
    }

    return items;
  }, [allDocs, doc.contentMarkdown, doc.id, doc.properties, schemaFields]);

  return (
    <TabsPanel className="flex flex-col gap-3" value="relations">
      <SegmentedControl className="w-full" size="sm">
        <SegmentedControlItem
          className="flex-1"
          onClick={() => onChangeBacklinksView("links")}
          pressed={backlinksView === "links"}
        >
          <LinkMinimalistic2Icon />
          {t("reader.graphLinksTab")}
        </SegmentedControlItem>
        <SegmentedControlItem
          className="flex-1"
          onClick={() => onChangeBacklinksView("graph")}
          pressed={backlinksView === "graph"}
        >
          <StructureIcon />
          {t("reader.graphViewTab")}
        </SegmentedControlItem>
      </SegmentedControl>

      {backlinksView === "links" ? (
        <div className="flex flex-col gap-3" data-inspector-section="backlinks">
          {/* Outbound Relations */}
          <section className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                {t("inspector.outboundRelations")}
              </span>
              {outboundRelations.length > 0 && (
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {outboundRelations.length}
                </span>
              )}
            </div>
            {outboundRelations.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("inspector.noOutboundRelations")}</p>
            ) : (
              <div className="flex flex-col gap-1">
                {outboundRelations.map((item) => (
                  <button
                    className="group flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
                    key={item.key}
                    onClick={() => onNavigateDoc(item.targetId, null)}
                    type="button"
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                      <DocumentKindIcon kind={item.kind} size="xs" />
                      <span className="truncate font-medium text-foreground">
                        {item.title.trim() || t("common.untitled")}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      {item.label && (
                        <span className="truncate text-[11px] text-muted-foreground">
                          {item.label}
                        </span>
                      )}
                      <ArrowRightUpIcon className="size-3 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* Backlinks & Unlinked Mentions */}
          <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                {t("reader.graphLinksTab")}
              </span>
              {backlinks.length > 0 && (
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {backlinks.length}
                </span>
              )}
            </div>
            {backlinksPending ? (
              <div aria-busy="true" className="flex flex-col gap-2">
                {[0, 1].map((idx) => (
                  <div
                    className="flex flex-col gap-2 rounded-lg border border-border/70 bg-card p-2.5"
                    key={idx}
                  >
                    <div className="flex items-center gap-2">
                      <Skeleton className="size-3.5 shrink-0 rounded-sm" />
                      <Skeleton className="h-3.5 w-36" />
                    </div>
                    <Skeleton className="h-3 w-full" />
                  </div>
                ))}
              </div>
            ) : backlinksError ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs">
                <span className="text-destructive-text">{t("inspector.loadFailed")}</span>
                <Button onClick={onRetryBacklinks} size="xs" variant="outline">
                  {t("common.retry")}
                </Button>
              </div>
            ) : (
              <BacklinksPanel
                linkingMentionKey={linkingMentionKey}
                links={backlinks}
                onLinkMention={onLinkMention}
                onNavigate={(sourceDocId, sourceNodeId) =>
                  onNavigateDoc(sourceDocId, sourceNodeId)
                }
                sourceDocuments={allDocs}
                spaces={spaces}
                unlinkedMentions={unlinkedMentions}
              />
            )}
          </div>

          {/* Related via Semantic Embedding */}
          <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                <SparklesIcon className="size-3.5 text-muted-foreground" />
                <span>{t("inspector.relatedDocsTitle")}</span>
              </span>
              {relatedDocs.length > 0 && (
                <Badge size="sm" variant="secondary">
                  {relatedDocs.length}
                </Badge>
              )}
            </div>

            {relatedPending ? (
              <div aria-busy="true" className="flex flex-col gap-2">
                {[0, 1].map((idx) => (
                  <div
                    className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-card p-2.5"
                    key={idx}
                  >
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
            ) : relatedDocs.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("inspector.relatedDocsEmpty")}</p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {relatedDocs.map((item) => {
                  const similarityPercent = Math.round(
                    Math.max(0, Math.min(1, item.similarity)) * 100,
                  );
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
                          <span className="truncate text-xs font-semibold text-foreground">
                            {item.title.trim() || t("common.untitled")}
                          </span>
                        </div>
                        <Badge className="shrink-0 tabular-nums" size="sm" variant="info">
                          {t("inspector.relatedSimilarity", { percent: similarityPercent })}
                        </Badge>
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
        </div>
      ) : graphPending ? (
        <div
          aria-busy="true"
          className="flex h-64 flex-col justify-between rounded-lg border border-border/70 bg-card p-3"
        >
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
      ) : graphData ? (
        <LocalGraphPanel
          depth={graphDepth}
          graph={graphData}
          onDepthChange={onChangeGraphDepth}
          onSelectDocument={onSelectGraphDoc}
          spaces={spaces}
        />
      ) : null}
    </TabsPanel>
  );
}
