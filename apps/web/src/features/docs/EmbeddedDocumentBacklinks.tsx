import type {
  DocumentId,
  DocumentRecord,
  DocumentSummary,
  OutlineNodeId,
  RelatedDocumentHit,
  Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeBacklinks,
  useInkadeRelatedDocuments,
  useInkadeUnlinkedMentions,
  usePendingCreateEntity,
} from "@inkade/sdk/react";
import {
  Badge,
  Button,
  cn,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DocumentKindIcon,
} from "@inkade/ui";
import { ChevronRightIcon, Link2Icon, SidebarRightIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { BacklinksPanel } from "./BacklinksPanel.tsx";
import { useLinkMentionMutation } from "./useLinkMentionMutation.ts";

export interface EmbeddedDocumentBacklinksProps {
  readonly doc: DocumentRecord;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly spaces: readonly Space[];
  readonly isReadOnly: boolean;
  readonly onNavigate: (sourceDocumentId: DocumentId, sourceNodeId: OutlineNodeId | null) => void;
}

function EmbeddedRelatedDocsList({
  relatedDocs,
  onNavigate,
}: {
  readonly relatedDocs: readonly RelatedDocumentHit[];
  readonly onNavigate: (sourceDocumentId: DocumentId, sourceNodeId: OutlineNodeId | null) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (relatedDocs.length === 0) return null;

  return (
    <div className="mt-3 border-t border-border/40 pt-3" data-testid="embedded-related-docs">
      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
        <SparklesIcon className="size-3.5" />
        <span>{t("inspector.relatedDocsTitle")}</span>
      </div>
      <div className="flex flex-col gap-1">
        {relatedDocs.map((hit) => (
          <div className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs hover:bg-muted/50" key={hit.documentId}>
            <button
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-foreground hover:underline"
              onClick={() => onNavigate(hit.documentId, null)}
              type="button"
            >
              <DocumentKindIcon className="shrink-0 text-muted-foreground" kind={hit.kind} size="xs" />
              <span className="min-w-0 truncate font-medium">{hit.title || t("common.untitled")}</span>
              <Badge className="shrink-0" size="sm" variant="secondary">
                {Math.round(hit.similarity * 100)}%
              </Badge>
            </button>
            <Button
              aria-label={t("document.openInSidePeek")}
              data-testid={`embedded-related-side-peek-${hit.documentId}`}
              onClick={() => useWorkspaceShellStore.getState().openSidePeek(hit.documentId)}
              size="icon-xs"
              title={t("document.openInSidePeek")}
              type="button"
              variant="ghost"
            >
              <SidebarRightIcon className="size-3.5" />
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Compact collapsed-by-default backlinks disclosure under document content so the canvas stays
 * calm while full relation exploration remains available in both disclosure and Inspector.
 */
export function EmbeddedDocumentBacklinks({
  doc,
  workspaceDocs,
  spaces,
  isReadOnly,
  onNavigate,
}: EmbeddedDocumentBacklinksProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);
  const [peekOnClick, setPeekOnClick] = useState(false);
  const pendingCreate = usePendingCreateEntity(doc.id);
  // Collapsed disclosure is on-demand: nothing is fetched until the reader opens it, and nothing
  // is fetched at all while the document is only a local optimistic create.
  const canLoadRelations = open && !pendingCreate;
  const backlinksQuery = useInkadeBacklinks(canLoadRelations ? doc.id : undefined);
  const unlinkedMentionsQuery = useInkadeUnlinkedMentions(
    canLoadRelations && !isReadOnly ? doc.id : undefined,
  );
  const relatedQuery = useInkadeRelatedDocuments(canLoadRelations ? doc.id : undefined, 8);
  const { linkingMentionKey, handleLinkMention } = useLinkMentionMutation({
    doc,
    docId: doc.id,
  });

  const links = useMemo(() => backlinksQuery.data ?? [], [backlinksQuery.data]);
  const mentions = unlinkedMentionsQuery.data ?? [];
  const distinctRelatedDocs = useMemo(() => {
    const relatedDocs = relatedQuery.data ?? [];
    const linkedIds = new Set(links.filter((item) => item.srcType === "document").map((item) => item.srcId));
    return relatedDocs.filter((hit) => !linkedIds.has(hit.documentId));
  }, [links, relatedQuery.data]);
  const totalCount = links.length + mentions.length + distinctRelatedDocs.length;

  const handleBacklinkNavigate = (sourceDocumentId: DocumentId, sourceNodeId: OutlineNodeId | null) => {
    if (peekOnClick) {
      useWorkspaceShellStore.getState().openSidePeek(sourceDocumentId);
      return;
    }
    onNavigate(sourceDocumentId, sourceNodeId);
  };

  return (
    <Collapsible onOpenChange={setOpen} open={open}>
      <section
        className="mt-8 border-t border-border/50 pt-4"
        data-testid="embedded-document-backlinks"
      >
        <CollapsibleTrigger
          render={
            <button
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
              type="button"
            />
          }
        >
          <ChevronRightIcon className={cn("size-3.5 transition-transform", open && "rotate-90")} />
          <Link2Icon className="size-3.5" />
          <span>{t("reader.graphLinksTab")}</span>
          <span className="font-mono text-[11px] tabular-nums">{totalCount}</span>
        </CollapsibleTrigger>
        <CollapsibleContent className="pt-3">
          {links.length > 0 && (
            <div className="mb-2 flex justify-end">
              <Button
                aria-pressed={peekOnClick}
                className="gap-1 text-xs"
                data-testid="backlinks-side-peek-toggle"
                onClick={() => setPeekOnClick((prev) => !prev)}
                size="xs"
                type="button"
                variant={peekOnClick ? "secondary" : "ghost"}
              >
                <SidebarRightIcon className="size-3.5" />
                <span>{t("document.openInSidePeek")}</span>
              </Button>
            </div>
          )}
          <BacklinksPanel
            linkingMentionKey={linkingMentionKey}
            links={links}
            onLinkMention={isReadOnly ? undefined : handleLinkMention}
            onNavigate={handleBacklinkNavigate}
            sourceDocuments={workspaceDocs}
            spaces={spaces}
            unlinkedMentions={mentions}
            variant="embedded"
          />
          <EmbeddedRelatedDocsList onNavigate={onNavigate} relatedDocs={distinctRelatedDocs} />
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}
