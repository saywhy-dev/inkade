import { resolveDocumentDisplayTitle, type DocumentId, type DocumentRecord, type DocumentSummary, CORE_ENTITY_TYPES } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, DocumentKindIcon, Kbd } from "@inkade/ui";
import {
  ArchiveIcon,
  ExternalLinkIcon,
  FileTextIcon,
  SendIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import { useAppHotkeys } from "@tanstack/react-hotkeys";
import type React from "react";
import { useShortcutDisplayFormatter } from "../../lib/hotkey-display.tsx";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import type { EntityActionSpec } from "../shell/entity-actions.ts";
import { EntityMoreActionsMenu } from "../shell/EntityContextMenu.tsx";
import { InboxCaptureSourceBadge } from "./InboxCaptureSourceBadge.tsx";
import { InboxDetailShell } from "./InboxDetailShell.tsx";
import {
  resolveInboxCaptureProvenance,
  resolveSafeDocOriginUrl,
} from "./inbox-capture-source.ts";
import type { UnifiedInboxItem } from "./types.ts";

interface InboxClipDetailViewProps {
  readonly item: Extract<UnifiedInboxItem, { kind: "clip" }>;
  readonly fullDoc: DocumentRecord | null;
  readonly isReadOnly?: boolean | undefined;
  readonly convertPending: boolean;
  readonly archiveOutPending: boolean;
  readonly trashPending: boolean;
  readonly backButton: React.ReactNode;
  readonly metaControls: React.ReactNode;
  readonly moveToSpaceMenu: React.ReactNode;
  readonly handoffMenu?: React.ReactNode | undefined;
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
  const appHotkeys = useAppHotkeys();
  const formatShortcut = useShortcutDisplayFormatter();
  const dismissShortcut = formatShortcut(appHotkeys["inbox-dismiss"].hotkey);
  const doc = props.item.doc;
  const isReadOnly = props.isReadOnly === true;
  const safeOriginUrl = resolveSafeDocOriginUrl(doc);
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <div className="flex min-w-0 items-center">{props.metaControls}</div>
      {!isReadOnly ? props.handoffMenu : null}
      {!isReadOnly ? props.moveToSpaceMenu : null}
      {!isReadOnly ? props.quickEditButton : null}
      {!isReadOnly ? (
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
          {dismissShortcut ? <Kbd className="hidden 2xl:inline-flex">{dismissShortcut}</Kbd> : null}
        </Button>
      ) : null}
      {safeOriginUrl ? (
        <Button
          aria-label={t("inbox.sourceOriginal")}
          data-origin-url={safeOriginUrl}
          data-testid="inbox-detail-origin-link"
          nativeButton={false}
          render={<a href={safeOriginUrl} rel="noreferrer noopener" target="_blank" />}
          size="xs"
          title={t("inbox.captureOriginLinkAria", { url: safeOriginUrl })}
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
          target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id },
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
  const { t } = useInkadeTranslation();
  const doc = props.item.doc;
  const provenance = resolveInboxCaptureProvenance(doc);
  return (
    <InboxDetailShell
      headerLeft={
        <>
          {props.backButton}
          <DocumentKindIcon kind={doc.kind} size="xs" />
          <span className="truncate text-sm font-medium text-foreground">
            {resolveDocumentDisplayTitle(doc, t("common.untitled"))}
          </span>
          <Badge size="sm" variant="secondary">
            {t("inbox.kindClip")}
          </Badge>
          {provenance ? (
            <InboxCaptureSourceBadge
              provenance={provenance}
              testId="inbox-detail-capture-badge"
            />
          ) : null}
        </>
      }
      headerOverflow={props.isReadOnly ? undefined : <InboxClipOverflowActions {...props} />}
      headerRight={<InboxClipHeaderActions {...props} />}
    >
      {props.quickNoteSection}
      {props.bodySection}
    </InboxDetailShell>
  );
}
