import type { DocumentId, DocumentRecord, DocumentSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Kbd } from "@inkade/ui";
import { ArchiveIcon } from "@solar-icons/react/linear/archive";
import { FileTextIcon } from "@solar-icons/react/linear/file-text";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import { InboxDetailShell } from "./InboxDetailShell.tsx";
import type { UnifiedInboxItem } from "./types.ts";

export function InboxClipDetailView({
  item,
  fullDoc,
  convertPending,
  archiveOutPending,
  trashPending,
  backButton,
  metaControls,
  moveToSpaceMenu,
  quickEditButton,
  openFullDocButton,
  quickNoteSection,
  bodySection,
  onConvertToArticle,
  onDispatchTarget,
  onArchiveOut,
  onTrash,
}: {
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
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const doc = item.doc;

  return (
    <InboxDetailShell
      headerClassName="py-2 sm:py-2"
      headerLeft={
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {backButton}
          {moveToSpaceMenu}
          {quickEditButton}
          <Button
            aria-label={t("inbox.convertToArticle")}
            loading={convertPending}
            onClick={() => onConvertToArticle(doc)}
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
              onDispatchTarget({
                documentId: doc.id,
                documentTitle: doc.title,
                excerpt: doc.excerpt || fullDoc?.contentText.slice(0, 260) || "",
              })
            }
            size="xs"
            title={t("inbox.dispatchAde")}
            variant="ghost"
          >
            <PlaneIcon />
            <span className="hidden 2xl:inline">{t("inbox.dispatchAde")}</span>
            <Kbd className="hidden 2xl:inline-flex">D</Kbd>
          </Button>
          <Button
            aria-label={t("inbox.archiveOut")}
            loading={archiveOutPending}
            onClick={() => onArchiveOut(doc)}
            size="xs"
            title={t("inbox.archiveOut")}
            variant="ghost"
          >
            <ArchiveIcon />
            <span className="hidden 2xl:inline">{t("inbox.archiveOut")}</span>
            <Kbd className="hidden 2xl:inline-flex">E</Kbd>
          </Button>
          {metaControls}
          <Button
            aria-label={t("inbox.trashAria")}
            loading={trashPending}
            onClick={() => onTrash(doc.id)}
            size="xs"
            variant="ghost"
          >
            <TrashBinMinimalisticIcon className="text-muted-foreground hover:text-destructive-text" />
            <Kbd className="hidden 2xl:inline-flex">⌫</Kbd>
          </Button>
        </div>
      }
      headerRight={
        <div className="flex shrink-0 items-center gap-1.5">
          {doc.sourceUrl && (
            <Button
              aria-label={t("inbox.sourceOriginal")}
              render={<a href={doc.sourceUrl} rel="noreferrer noopener" target="_blank" />}
              size="xs"
              title={t("inbox.sourceOriginal")}
              variant="ghost"
            >
              <SquareTopDownIcon />
              <span className="hidden 2xl:inline">{t("inbox.sourceOriginal")}</span>
            </Button>
          )}
          {openFullDocButton}
        </div>
      }
    >
      {quickNoteSection}
      {bodySection}
    </InboxDetailShell>
  );
}
