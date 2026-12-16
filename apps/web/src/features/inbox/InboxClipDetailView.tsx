import type { DocumentId, DocumentRecord, DocumentSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Kbd } from "@inkade/ui";
import {
  ArchiveIcon,
  ExternalLinkIcon,
  FileTextIcon,
  SendIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type React from "react";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import type { EntityActionSpec } from "../shell/entity-actions.ts";
import { EntityMoreActionsMenu } from "../shell/EntityContextMenu.tsx";
import { getWorkspaceShortcutChord } from "../shell/workspace-shortcuts-registry.ts";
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
    <div className="flex min-w-0 items-center gap-1.5">
      {props.backButton}
      {props.metaControls}
      {props.moveToSpaceMenu}
      {props.quickEditButton}
      <Button
        aria-label={t("inbox.archiveOut")}
        loading={props.archiveOutPending}
        onClick={() => props.onArchiveOut(doc)}
        size="xs"
        title={t("inbox.archiveOut")}
        variant="ghost"
      >
        <ArchiveIcon />
        <span className="hidden lg:inline">{t("inbox.archiveOut")}</span>
        <Kbd className="hidden 2xl:inline-flex">{getWorkspaceShortcutChord("inbox-dismiss")}</Kbd>
      </Button>
      {doc.sourceUrl ? (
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
      ) : null}
      {props.openFullDocButton}
    </div>
  );
}

function InboxClipOverflowActions(props: InboxClipDetailViewProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const doc = props.item.doc;
  const items: EntityActionSpec[] = [
    {
      kind: "item",
      id: "convert-article",
      label: t("inbox.convertToArticle"),
      icon: <FileTextIcon className="size-3.5" />,
      disabled: props.convertPending,
      shortcutId: "inbox-convert-article",
      onSelect: () => props.onConvertToArticle(doc),
    },
    {
      kind: "item",
      id: "dispatch",
      label: t("inbox.dispatchAde"),
      icon: <SendIcon className="size-3.5" />,
      shortcutId: "inbox-dispatch",
      onSelect: () =>
        props.onDispatchTarget({
          target: { entityType: "document", entityId: doc.id },
          spaceId: doc.spaceId,
          title: doc.title,
          excerpt: doc.excerpt || props.fullDoc?.contentText.slice(0, 260) || "",
        }),
    },
    { kind: "separator", id: "sep-danger" },
    {
      kind: "item",
      id: "trash",
      label: t("inbox.trashAria"),
      icon: <TrashIcon className="size-3.5" />,
      disabled: props.trashPending,
      variant: "destructive",
      shortcutId: "inbox-trash",
      onSelect: () => props.onTrash(doc.id),
    },
  ];
  return (
    <EntityMoreActionsMenu
      items={items}
      label={t("document.moreActionsAria")}
      size="icon-xs"
      testId="inbox-clip-more-actions"
    />
  );
}

export function InboxClipDetailView(props: InboxClipDetailViewProps): React.ReactElement {
  return (
    <InboxDetailShell
      headerLeft={<InboxClipHeaderActions {...props} />}
      headerOverflow={<InboxClipOverflowActions {...props} />}
    >
      {props.quickNoteSection}
      {props.bodySection}
    </InboxDetailShell>
  );
}
