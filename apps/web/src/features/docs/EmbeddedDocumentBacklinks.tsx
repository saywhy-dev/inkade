import type { DocumentId, DocumentRecord, DocumentSummary, OutlineNodeId, Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeBacklinks, useInkadeUnlinkedMentions } from "@inkade/sdk/react";
import { cn, Collapsible, CollapsibleContent, CollapsibleTrigger } from "@inkade/ui";
import { ChevronRightIcon, Link2Icon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { BacklinksPanel } from "./BacklinksPanel.tsx";
import { useLinkMentionMutation } from "./useLinkMentionMutation.ts";

export interface EmbeddedDocumentBacklinksProps {
  readonly doc: DocumentRecord;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly spaces: readonly Space[];
  readonly isReadOnly: boolean;
  readonly onNavigate: (sourceDocumentId: DocumentId, sourceNodeId: OutlineNodeId | null) => void;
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
  const backlinksQuery = useInkadeBacklinks(doc.id);
  const unlinkedMentionsQuery = useInkadeUnlinkedMentions(isReadOnly ? undefined : doc.id);
  const { linkingMentionKey, handleLinkMention } = useLinkMentionMutation({
    doc,
    docId: doc.id,
  });

  const links = backlinksQuery.data ?? [];
  const mentions = unlinkedMentionsQuery.data ?? [];
  const totalCount = links.length + mentions.length;
  if (totalCount === 0) {
    return null;
  }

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
          <BacklinksPanel
            linkingMentionKey={linkingMentionKey}
            links={links}
            onLinkMention={isReadOnly ? undefined : handleLinkMention}
            onNavigate={onNavigate}
            sourceDocuments={workspaceDocs}
            spaces={spaces}
            unlinkedMentions={mentions}
            variant="embedded"
          />
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}
