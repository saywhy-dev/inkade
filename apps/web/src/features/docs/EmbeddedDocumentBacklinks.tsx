import type {
  DocumentId,
  DocumentRecord,
  DocumentSummary,
  EntityLinkRecord,
  OutlineNodeId,
  RelatedDocumentHit,
  Space,
  UnlinkedMentionItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeBacklinks,
  useInkadeRelatedDocuments,
  useInkadeUnlinkedMentions,
  usePendingCreateEntity,
} from "@inkade/client-runtime";
import {
  Button,
  cn,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Skeleton,
} from "@inkade/ui";
import { ChevronRightIcon, Link2Icon, SidebarRightIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import {
  BacklinksPanel,
  type BacklinkSourceNodeSummary,
  resolveBacklinkSourceDocumentId,
  useBacklinkSourceNodeMap,
} from "./BacklinksPanel.tsx";
import { useWorkspaceTagColorResolver } from "./DocumentTagComboPicker.tsx";
import { RelatedNotesInlineList, useRelatedNotesTitle } from "./related-notes.tsx";
import { useLinkMentionMutation } from "./useLinkMentionMutation.ts";

export interface EmbeddedDocumentBacklinksProps {
  readonly doc: DocumentRecord;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly spaces: readonly Space[];
  readonly isReadOnly: boolean;
  /** When set, backlinks / mentions / related notes outside this allowlist are hidden. */
  readonly scopeDocumentIds?: ReadonlySet<DocumentId> | undefined;
  readonly onExpandedChange?: ((expanded: boolean) => void) | undefined;
  readonly onNavigate: (sourceDocumentId: DocumentId, sourceNodeId: OutlineNodeId | null) => void;
}

const INLINE_RELATED_LIMIT = 3;

interface EmbeddedRelationsData {
  readonly links: readonly EntityLinkRecord[];
  readonly mentions: readonly UnlinkedMentionItem[];
  readonly backlinkDocumentIds: ReadonlySet<DocumentId>;
  readonly orderedRelatedDocs: readonly RelatedDocumentHit[];
  readonly totalCount: number;
  readonly isLoading: boolean;
  readonly linkingMentionKey: string | null;
  readonly handleLinkMention: (mention: UnlinkedMentionItem) => void;
}

function backlinkIdsOf(
  links: readonly EntityLinkRecord[],
  nodeMap: ReadonlyMap<OutlineNodeId, BacklinkSourceNodeSummary>,
): ReadonlySet<DocumentId> {
  const ids = new Set<DocumentId>();
  for (const item of links) {
    const resolved = resolveBacklinkSourceDocumentId(item, nodeMap);
    if (resolved) ids.add(resolved);
  }
  return ids;
}

/**
 * Backlinks first: an explicit [[double link]] is the strongest, most explainable relation, and it
 * stays visible even when the retrieval index has no score for that note yet.
 */
function mergeBacklinksAndRelated(params: {
  readonly links: readonly EntityLinkRecord[];
  readonly nodeMap: ReadonlyMap<OutlineNodeId, BacklinkSourceNodeSummary>;
  readonly relatedDocs: readonly RelatedDocumentHit[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly doc: DocumentRecord;
}): readonly RelatedDocumentHit[] {
  const relatedById = new Map(params.relatedDocs.map((hit) => [hit.documentId, hit]));
  const seenBacklinkDocs = new Set<DocumentId>();
  const fromBacklinks: RelatedDocumentHit[] = [];
  for (const link of params.links) {
    const documentId = resolveBacklinkSourceDocumentId(link, params.nodeMap);
    if (!documentId || seenBacklinkDocs.has(documentId)) continue;
    seenBacklinkDocs.add(documentId);
    const known = relatedById.get(documentId);
    if (known) {
      fromBacklinks.push(known);
      continue;
    }
    const summary = params.workspaceDocs.find((item) => item.id === documentId);
    fromBacklinks.push({
      documentId,
      spaceId: summary?.spaceId ?? params.doc.spaceId,
      kind: summary?.kind ?? "article",
      title: summary?.title ?? "",
      excerpt: summary?.excerpt ?? "",
      tags: summary?.tags ?? [],
      similarity: 0,
      updatedAt: summary?.updatedAt ?? params.doc.updatedAt,
    });
  }
  const orderedIds = new Set(fromBacklinks.map((hit) => hit.documentId));
  return [...fromBacklinks, ...params.relatedDocs.filter((hit) => !orderedIds.has(hit.documentId))];
}

function useEmbeddedRelations({
  doc,
  scopeDocumentIds,
  workspaceDocs,
  isReadOnly,
}: {
  readonly doc: DocumentRecord;
  readonly scopeDocumentIds?: ReadonlySet<DocumentId> | undefined;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly isReadOnly: boolean;
}): EmbeddedRelationsData {
  const pendingCreate = usePendingCreateEntity(doc.id);
  // Relations are part of the reading surface now, so they load with the document itself.
  const canLoadRelations = !pendingCreate;
  const backlinksQuery = useInkadeBacklinks(canLoadRelations ? doc.id : undefined);
  const unlinkedMentionsQuery = useInkadeUnlinkedMentions(
    canLoadRelations && !isReadOnly ? doc.id : undefined,
  );
  const relatedQuery = useInkadeRelatedDocuments(canLoadRelations ? doc.id : undefined, 8);
  const { linkingMentionKey, handleLinkMention } = useLinkMentionMutation({ doc, docId: doc.id });

  const rawLinks = useMemo(() => backlinksQuery.data ?? [], [backlinksQuery.data]);
  const backlinkNodeMap = useBacklinkSourceNodeMap(rawLinks);
  const links = useMemo(() => {
    if (!scopeDocumentIds) return rawLinks;
    return rawLinks.filter((link) => {
      const resolved = resolveBacklinkSourceDocumentId(link, backlinkNodeMap);
      return resolved === null || scopeDocumentIds.has(resolved);
    });
  }, [backlinkNodeMap, rawLinks, scopeDocumentIds]);
  const backlinkDocumentIds = useMemo(
    () => backlinkIdsOf(links, backlinkNodeMap),
    [backlinkNodeMap, links],
  );
  const relatedDocs = useMemo(() => {
    const all = relatedQuery.data ?? [];
    if (!scopeDocumentIds) return all;
    return all.filter((hit) => scopeDocumentIds.has(hit.documentId));
  }, [relatedQuery.data, scopeDocumentIds]);
  const orderedRelatedDocs = useMemo(
    () =>
      mergeBacklinksAndRelated({
        links,
        nodeMap: backlinkNodeMap,
        relatedDocs,
        workspaceDocs,
        doc,
      }),
    [backlinkNodeMap, doc, links, relatedDocs, workspaceDocs],
  );
  const mentions = useMemo(() => {
    const all = unlinkedMentionsQuery.data ?? [];
    if (!scopeDocumentIds) return all;
    return all.filter((mention) => scopeDocumentIds.has(mention.documentId));
  }, [scopeDocumentIds, unlinkedMentionsQuery.data]);

  return {
    links,
    mentions,
    backlinkDocumentIds,
    orderedRelatedDocs,
    totalCount: links.length + mentions.length + orderedRelatedDocs.length,
    isLoading: backlinksQuery.isPending && backlinksQuery.data === undefined,
    linkingMentionKey,
    handleLinkMention,
  };
}

function EmbeddedRelatedDocsSkeleton(): React.ReactElement {
  return (
    <div aria-busy="true" className="flex flex-col gap-1">
      {[0, 1].map((idx) => (
        <Skeleton className="h-7 w-full rounded-md" key={idx} />
      ))}
    </div>
  );
}

function EmbeddedRelationsHeader({
  expanded,
  backlinkCount,
  relatedCount,
  totalCount,
  canExpand,
  peekOnClick,
  showPeekToggle,
  onTogglePeek,
}: {
  readonly expanded: boolean;
  readonly backlinkCount: number;
  readonly relatedCount: number;
  readonly totalCount: number;
  readonly canExpand: boolean;
  readonly peekOnClick: boolean;
  readonly showPeekToggle: boolean;
  readonly onTogglePeek: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const relatedTitle = useRelatedNotesTitle();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <Link2Icon className="size-3.5 text-muted-foreground" />
          <span>{relatedTitle}</span>
        </span>
        {totalCount > 0 ? (
          <span
            className="font-mono text-[11px] text-muted-foreground tabular-nums"
            data-testid="embedded-relations-summary"
          >
            {t("inspector.relatedInlineSummary", {
              backlinks: backlinkCount,
              related: relatedCount,
            })}
          </span>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {showPeekToggle ? (
          <Button
            aria-pressed={peekOnClick}
            className="gap-1 text-xs"
            data-testid="backlinks-side-peek-toggle"
            onClick={onTogglePeek}
            size="xs"
            type="button"
            variant={peekOnClick ? "secondary" : "ghost"}
          >
            <SidebarRightIcon className="size-3.5" />
            <span>{t("document.openInSidePeek")}</span>
          </Button>
        ) : null}
        {canExpand || expanded ? (
          <CollapsibleTrigger
            render={
              <button
                aria-label={t("inspector.relatedInlineToggleAria")}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                data-testid="embedded-relations-toggle"
                type="button"
              />
            }
          >
            <span>{t("inspector.relatedInlineToggleAria")}</span>
            <ChevronRightIcon className={cn("size-3.5 transition-transform", expanded && "rotate-90")} />
          </CollapsibleTrigger>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Default-visible "what else touches this note" block: backlinks, unlinked mentions and related
 * notes surface immediately with an explicit reason per row ("backlink", "same tag", "similar
 * keywords") instead of hiding three disclosures deep behind an unexplained percentage.
 */
export function EmbeddedDocumentBacklinks({
  doc,
  scopeDocumentIds,
  workspaceDocs,
  spaces,
  isReadOnly,
  onExpandedChange,
  onNavigate,
}: EmbeddedDocumentBacklinksProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const resolveTagColor = useWorkspaceTagColorResolver();
  const [expanded, setExpanded] = useState(false);
  const handleExpandedChange = (nextExpanded: boolean): void => {
    setExpanded(nextExpanded);
    onExpandedChange?.(nextExpanded);
  };
  const [peekOnClick, setPeekOnClick] = useState(false);
  const { links, mentions, backlinkDocumentIds, orderedRelatedDocs, totalCount, isLoading, linkingMentionKey, handleLinkMention } =
    useEmbeddedRelations({ doc, scopeDocumentIds, workspaceDocs, isReadOnly });
  const canExpand =
    orderedRelatedDocs.length > INLINE_RELATED_LIMIT || links.length > 0 || mentions.length > 0;

  const handleBacklinkNavigate = (sourceDocumentId: DocumentId, sourceNodeId: OutlineNodeId | null) => {
    if (peekOnClick) {
      navigation.openSidePeek(sourceDocumentId);
      return;
    }
    onNavigate(sourceDocumentId, sourceNodeId);
  };

  return (
    <Collapsible onOpenChange={handleExpandedChange} open={expanded}>
      <section className="mt-8 border-t border-border/50 pt-4" data-testid="embedded-document-backlinks">
        <EmbeddedRelationsHeader
          backlinkCount={links.length}
          canExpand={canExpand}
          expanded={expanded}
          onTogglePeek={() => setPeekOnClick((prev) => !prev)}
          peekOnClick={peekOnClick}
          relatedCount={orderedRelatedDocs.length}
          showPeekToggle={links.length > 0 || orderedRelatedDocs.length > 0}
          totalCount={totalCount}
        />

        <div className="mt-2">
          {isLoading ? (
            <EmbeddedRelatedDocsSkeleton />
          ) : totalCount === 0 ? (
            <p className="text-xs text-muted-foreground" data-testid="embedded-relations-empty">
              {t("inspector.relatedInlineEmpty")}
            </p>
          ) : (
            <RelatedNotesInlineList
              activeDocumentId={doc.id}
              activeTags={doc.tags}
              backlinkDocumentIds={backlinkDocumentIds}
              limit={expanded ? orderedRelatedDocs.length : INLINE_RELATED_LIMIT}
              onOpen={(documentId) => handleBacklinkNavigate(documentId, null)}
              relatedDocs={orderedRelatedDocs}
              testIdPrefix="embedded-related-inline"
            />
          )}
        </div>

        {links.length > 0 || mentions.length > 0 ? (
          <CollapsibleContent className="pt-3">
            <BacklinksPanel
              linkingMentionKey={linkingMentionKey}
              links={links}
              onLinkMention={isReadOnly ? undefined : handleLinkMention}
              onNavigate={handleBacklinkNavigate}
              resolveTagColor={resolveTagColor}
              sourceDocuments={workspaceDocs}
              spaces={spaces}
              unlinkedMentions={mentions}
              variant="embedded"
            />
          </CollapsibleContent>
        ) : null}
      </section>
    </Collapsible>
  );
}
