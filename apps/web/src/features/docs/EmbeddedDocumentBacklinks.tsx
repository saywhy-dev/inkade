import type { DocumentId, DocumentRecord, DocumentSummary, OutlineNodeId, Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeBacklinks, useInkadeUnlinkedMentions } from "@inkade/sdk/react";
import { LinkMinimalistic2Icon } from "@solar-icons/react/linear/link-minimalistic-2";
import type React from "react";
import { BacklinksPanel } from "./BacklinksPanel.tsx";
import { useLinkMentionMutation } from "./useLinkMentionMutation.ts";

export interface EmbeddedDocumentBacklinksProps {
  readonly doc: DocumentRecord;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly spaces: readonly Space[];
  readonly isReadOnly: boolean;
  readonly onNavigate: (sourceDocumentId: DocumentId, sourceNodeId: OutlineNodeId | null) => void;
}

export function EmbeddedDocumentBacklinks({
  doc,
  workspaceDocs,
  spaces,
  isReadOnly,
  onNavigate,
}: EmbeddedDocumentBacklinksProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const backlinksQuery = useInkadeBacklinks(doc.id);
  const unlinkedMentionsQuery = useInkadeUnlinkedMentions(isReadOnly ? undefined : doc.id);
  const { linkingMentionKey, handleLinkMention } = useLinkMentionMutation({
    doc,
    docId: doc.id,
  });

  const links = backlinksQuery.data ?? [];
  const mentions = unlinkedMentionsQuery.data ?? [];
  if (links.length === 0 && mentions.length === 0) {
    return null;
  }

  return (
    <section
      className="mt-8 flex flex-col gap-3 border-t border-border/60 pt-6"
      data-testid="embedded-document-backlinks"
    >
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        <LinkMinimalistic2Icon className="size-3.5" />
        <span>{t("reader.graphLinksTab")}</span>
      </div>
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
    </section>
  );
}
