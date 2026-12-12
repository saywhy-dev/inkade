import type { DocumentId, DocumentRecord, DocumentSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Kbd } from "@inkade/ui";
import { ArchiveIcon, ExternalLinkIcon, FileTextIcon, SendIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import { InboxDetailShell } from "./InboxDetailShell.tsx";
import type { UnifiedInboxItem } from "./types.ts";

interface InboxClipDetailViewProps {
  readonly item: Extract<UnifiedInboxItem, { kind: "clip" }>;
  readonly fullDoc: DocumentRecord | null;
  readonly convertPending: boolean;
  readonly archiveOutPending: boolean;
  readonly trashPending: boolean;
  readonly backButton: React.ReactNode;
  readonly metaControls: React.ReactNode;
  readonly moveToSpaceMenu: React.ReactNode;
  readonly quickEditButton: React.ReactNode;
  readonly openFullDocButton: React.ReactNode;
  readonly quickNoteSection: React.ReactNode;
  readonly bodySection: React.ReactNode;
  readonly onConvertToArticle: (doc: DocumentSummary) => void;
  readonly onDispatchTarget: (target: DispatchAdeTarget) => void;
  readonly onArchiveOut: (doc: DocumentSummary) => void;
  readonly onTrash: (docId: DocumentId) => void;
}

function InboxClipHeaderActions(props: InboxClipDetailViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const doc = props.item.doc;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {props.backButton}
      {props.moveToSpaceMenu}
      {props.quickEditButton}
      <Button
        aria-label={t("inbox.convertToArticle")}
        loading={props.convertPending}
        onClick={() => props.onConvertToArticle(doc)}
        size="xs"
        title={t("inbox.convertToArticle")}
        variant="secondary"
      >
        <FileTextIcon />
        <span className="hidden lg:inline">{t("inbox.convertToArticle")}</span>
        <Kbd className="hidden 2xl:inline-flex">A</Kbd>
      </Button>
      <Button
        aria-label={t("inbox.dispatchAde")}
        onClick={() =>
          props.onDispatchTarget({
            target: { entityType: "document", entityId: doc.id },
            spaceId: doc.spaceId,
            title: doc.title,
            excerpt: doc.excerpt || props.fullDoc?.contentText.slice(0, 260) || "",
          })
        }
        size="xs"
        title={t("inbox.dispatchAde")}
        variant="ghost"
      >
        <SendIcon />
        <span className="hidden 2xl:inline">{t("inbox.dispatchAde")}</span>
        <Kbd className="hidden 2xl:inline-flex">D</Kbd>
      </Button>
      <Button
        aria-label={t("inbox.archiveOut")}
        loading={props.archiveOutPending}
        onClick={() => props.onArchiveOut(doc)}
        size="xs"
        title={t("inbox.archiveOut")}
        variant="ghost"
      >
        <ArchiveIcon />
        <span className="hidden 2xl:inline">{t("inbox.archiveOut")}</span>
        <Kbd className="hidden 2xl:inline-flex">E</Kbd>
      </Button>
      {props.metaControls}
      <Button
        aria-label={t("inbox.trashAria")}
        loading={props.trashPending}
        onClick={() => props.onTrash(doc.id)}
        size="xs"
        variant="ghost"
      >
        <TrashIcon className="text-muted-foreground hover:text-destructive-text" />
        <Kbd className="hidden 2xl:inline-flex">⌫</Kbd>
      </Button>
    </div>
  );
}

export function InboxClipDetailView(props: InboxClipDetailViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const doc = props.item.doc;

  return (
    <InboxDetailShell
      headerClassName="py-2 sm:py-2"
      headerLeft={<InboxClipHeaderActions {...props} />}
      headerRight={
        <div className="flex shrink-0 items-center gap-1.5">
          {doc.sourceUrl && (
            <Button
              aria-label={t("inbox.sourceOriginal")}
              nativeButton={false}
              render={<a href={doc.sourceUrl} rel="noreferrer noopener" target="_blank" />}
              size="xs"
              title={t("inbox.sourceOriginal")}
              variant="ghost"
            >
              <ExternalLinkIcon />
              <span className="hidden 2xl:inline">{t("inbox.sourceOriginal")}</span>
            </Button>
          )}
          {props.openFullDocButton}
        </div>
      }
    >
      {props.quickNoteSection}
      {props.bodySection}
    </InboxDetailShell>
  );
}
