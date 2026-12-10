import { formatRelativeTime, type DocumentId, type Space, type SpaceId } from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Checkbox,
  cn,
  DocumentKindIcon,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  SpaceColorBadge,
  SpaceIcon,
  TagList,
} from "@inkade/ui";
import { Columns2Icon, PinIcon, PinOffIcon } from "@inkade/ui/icons";
import type React from "react";
import { ClipFavicon } from "../../shared/clip-media.tsx";
import { buildDocumentContextMenuEntries } from "../../shell/EntityContextMenus.tsx";
import { EntityContextMenu } from "../../shell/EntityContextMenu.tsx";
import { MasterListRow } from "../../shell/MasterListPane.tsx";
import type { LibraryCardViewModel } from "../document-presenters.ts";
import { DocAdeBadge } from "../LibrarySharedControls.tsx";
import type { LibraryDisplayOptions } from "../types.ts";

export interface LibraryListRowItemProps {
  readonly card: LibraryCardViewModel;
  readonly virtualIndex: number;
  readonly virtualStart: number;
  readonly isCompact: boolean;
  readonly isLgUp: boolean;
  readonly isReadOnly?: boolean | undefined;
  readonly selectedDocId: DocumentId | null;
  readonly isBulkSelected: boolean;
  readonly hasAnyBulkSelected: boolean;
  readonly isSplitActive: boolean;
  readonly displayOptions: LibraryDisplayOptions;
  readonly activeSpaces: readonly Space[];
  readonly kindLabel: string;
  readonly rowRef: (el: HTMLDivElement | null) => void;
  readonly onSelectRow: (event: React.MouseEvent<HTMLElement>) => void;
  readonly onMoveSpace: (docId: DocumentId, spaceId: SpaceId) => void;
  readonly onToggleSelection: (docId: DocumentId) => void;
  readonly onTogglePin: (docId: DocumentId, pinned: boolean) => void;
  readonly onToggleSplit: (docId: DocumentId | null) => void;
}

function LibraryListRowMetaCluster({
  card,
  displayOptions,
  activeSpaces,
  kindLabel,
  onMoveSpace,
}: {
  readonly card: LibraryCardViewModel;
  readonly displayOptions: LibraryDisplayOptions;
  readonly activeSpaces: readonly Space[];
  readonly kindLabel: string;
  readonly onMoveSpace: (docId: DocumentId, spaceId: SpaceId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { doc, space, adeSummary, propsInfo, firstListProperty } = card;

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1 [--inkade-touch-expand-block-pad:2px] [--inkade-touch-expand-inline-pad:2px]">
      <Menu>
        <MenuTrigger
          render={
            <button
              aria-label={`${space?.name ?? kindLabel} — ${t("library.quickMoveSpaceAria")}`}
              className="inline-flex max-w-28 cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-[11px] font-medium text-foreground/85 transition-colors hover:bg-muted max-md:min-h-6 pointer-coarse:min-h-6"
              data-touch-expand="true"
              title={t("library.quickMoveSpaceAria")}
              type="button"
            />
          }
        >
          <SpaceColorBadge color={space?.color} size="sm" />
          <span className="truncate">{space?.name ?? kindLabel}</span>
        </MenuTrigger>
        <MenuPopup align="start">
          {activeSpaces.map((s) => (
            <MenuItem key={s.id} onClick={() => onMoveSpace(doc.id, s.id)}>
              <SpaceIcon color={s.color} icon={s.icon} size="xs" tone="mono" />
              <span>{s.name}</span>
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>

      {displayOptions.showProperties && propsInfo.sourceDomain && (
        <span
          className="inline-flex min-w-0 max-w-36 items-center gap-1.5 text-[11px] text-muted-foreground"
          title={propsInfo.sourceDomain}
        >
          <ClipFavicon
            className="size-3.5"
            domain={propsInfo.sourceDomain}
            faviconUrl={propsInfo.faviconUrl}
          />
          <span className="truncate">{propsInfo.sourceDomain}</span>
        </span>
      )}
      {displayOptions.showProperties && firstListProperty && (
        <Badge size="sm" variant="outline">
          <span className="max-w-20 truncate">{firstListProperty.displayValue}</span>
        </Badge>
      )}
      {displayOptions.showAdeBadge && <DocAdeBadge summary={adeSummary} />}
      {displayOptions.showTags && doc.tags.length > 0 && (
        <TagList
          className="min-w-20 flex-1"
          formatOverflow={(count) => t("library.moreTagsCount", { count })}
          maxFallbackVisible={2}
          size="sm"
          tags={doc.tags}
        />
      )}
    </div>
  );
}

function LibraryListRowTrailingActions({
  card,
  isLgUp,
  selectedDocId,
  isBulkSelected,
  hasAnyBulkSelected,
  isSplitActive,
  onToggleSelection,
  onTogglePin,
  onToggleSplit,
}: {
  readonly card: LibraryCardViewModel;
  readonly isLgUp: boolean;
  readonly selectedDocId: DocumentId | null;
  readonly isBulkSelected: boolean;
  readonly hasAnyBulkSelected: boolean;
  readonly isSplitActive: boolean;
  readonly onToggleSelection: (docId: DocumentId) => void;
  readonly onTogglePin: (docId: DocumentId, pinned: boolean) => void;
  readonly onToggleSplit: (docId: DocumentId | null) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const { doc } = card;

  return (
    <div className="relative flex shrink-0 items-center justify-end">
      <span
        className={cn(
          "shrink-0 font-mono text-[11px] tabular-nums transition-opacity",
          hasAnyBulkSelected || isBulkSelected
            ? "opacity-0"
            : "opacity-100 [@media(hover:hover)]:group-hover:opacity-0 group-focus-within:opacity-0",
        )}
      >
        {formatRelativeTime(doc.updatedAt, { locale })}
      </span>

      <div
        className={cn(
          "absolute right-0 top-1/2 -translate-y-1/2 flex items-center gap-1 rounded-md bg-card/95 px-1 py-0.5 shadow-xs backdrop-blur-xs transition-opacity",
          hasAnyBulkSelected || isBulkSelected
            ? "pointer-events-auto opacity-100"
            : "pointer-events-none opacity-0 [@media(hover:hover)]:group-hover:pointer-events-auto [@media(hover:hover)]:group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100",
        )}
      >
        <Checkbox
          aria-label={t("library.selectItemAria", { title: doc.title })}
          checked={isBulkSelected}
          onCheckedChange={() => onToggleSelection(doc.id)}
        />
        <div className="hidden items-center gap-0.5 [@media(hover:hover)]:flex">
          <Button
            aria-label={doc.pinned ? t("library.unpinAction") : t("library.pinAction")}
            onClick={() => onTogglePin(doc.id, !doc.pinned)}
            size="icon-xs"
            title={doc.pinned ? t("library.unpinAction") : t("library.pinAction")}
            variant="ghost"
          >
            {doc.pinned ? <PinOffIcon className="text-amber-500" /> : <PinIcon />}
          </Button>
          {isLgUp && selectedDocId && selectedDocId !== doc.id && (
            <Button
              aria-label={t("library.openInSplitPane")}
              aria-pressed={isSplitActive}
              onClick={() => onToggleSplit(isSplitActive ? null : doc.id)}
              size="icon-xs"
              title={t("library.openInSplitPane")}
              variant={isSplitActive ? "secondary" : "ghost"}
            >
              <Columns2Icon />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

export function LibraryListRowItem({
  card,
  virtualIndex,
  virtualStart,
  isCompact,
  isLgUp,
  isReadOnly = false,
  selectedDocId,
  isBulkSelected,
  hasAnyBulkSelected,
  isSplitActive,
  displayOptions,
  activeSpaces,
  kindLabel,
  rowRef,
  onSelectRow,
  onMoveSpace,
  onToggleSelection,
  onTogglePin,
  onToggleSplit,
}: LibraryListRowItemProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { doc, excerpt, listRowTone, isListSelected } = card;

  const contextMenuItems = buildDocumentContextMenuEntries(
    {
      doc,
      spaces: activeSpaces,
      isReadOnly,
      canSplit: isLgUp && Boolean(selectedDocId) && selectedDocId !== doc.id,
      onOpen: () => {
        onSelectRow({ metaKey: false, ctrlKey: false } as React.MouseEvent<HTMLElement>);
      },
      onOpenSplit: () => onToggleSplit(isSplitActive ? null : doc.id),
      onMoveSpace: (spaceId) => onMoveSpace(doc.id, spaceId),
      onTogglePin: () => onTogglePin(doc.id, !doc.pinned),
      onCopyTitle: () => {
        void navigator.clipboard?.writeText(doc.title);
      },
      onCopyLink: () => {
        if (typeof window !== "undefined") {
          void navigator.clipboard?.writeText(`${window.location.origin}/docs/${doc.id}`);
        }
      },
    },
    t,
  );

  return (
    <EntityContextMenu items={contextMenuItems}>
      <MasterListRow
        as="div"
        className="absolute top-0 left-0"
        data-index={virtualIndex}
        density={isCompact ? "compact" : "comfortable"}
        elementRef={rowRef}
        selected={isListSelected}
        style={{ transform: `translateY(${virtualStart}px)` }}
        tone={listRowTone}
      >
      <div className="flex items-start justify-between gap-2">
        <button
          className="line-clamp-2 min-w-0 flex-1 cursor-pointer text-left text-sm font-semibold leading-snug text-foreground focus-visible:outline-none after:absolute after:inset-0 after:z-0 after:rounded-md focus-visible:after:outline-2 focus-visible:after:outline-ring"
          onClick={onSelectRow}
          type="button"
        >
          {doc.title}
        </button>
        <div className="mt-0.5 flex shrink-0 items-center gap-1.5">
          {doc.unreadAgentUpdate && (
            <>
              <span
                aria-hidden="true"
                className="size-2 rounded-full bg-primary animate-pulse"
                title={t("library.unreadAgentUpdate")}
              />
              <span className="sr-only">{t("library.unreadAgentUpdate")}</span>
            </>
          )}
          {doc.pinned && <PinIcon className="size-3 text-amber-500 dark:text-warning" />}
          <span className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground">
            <DocumentKindIcon kind={doc.kind} size="xs" />
          </span>
        </div>
      </div>

      {displayOptions.showExcerpt && excerpt && (
        <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">{excerpt}</p>
      )}

      <div
        className="relative z-10 mt-0.5 flex min-h-6 items-center justify-between gap-2 text-[11px] text-muted-foreground"
        onClick={(e) => e.stopPropagation()}
      >
        <LibraryListRowMetaCluster
          activeSpaces={activeSpaces}
          card={card}
          displayOptions={displayOptions}
          kindLabel={kindLabel}
          onMoveSpace={onMoveSpace}
        />
        <LibraryListRowTrailingActions
          card={card}
          hasAnyBulkSelected={hasAnyBulkSelected}
          isBulkSelected={isBulkSelected}
          isLgUp={isLgUp}
          isSplitActive={isSplitActive}
          onTogglePin={onTogglePin}
          onToggleSelection={onToggleSelection}
          onToggleSplit={onToggleSplit}
          selectedDocId={selectedDocId}
        />
      </div>
      </MasterListRow>
    </EntityContextMenu>
  );
}
