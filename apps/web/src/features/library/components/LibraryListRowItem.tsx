import type { DocumentId } from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  Checkbox,
  cn,
  DocumentKindIcon,
  SpaceColorBadge,
  TagList,
} from "@inkade/ui";
import { PinIcon } from "@inkade/ui/icons";
import type React from "react";
import { ClipFavicon } from "../../shared/clip-media.tsx";
import { formatTimestamp } from "../../shell/dates.ts";
import { EntityContextMenu } from "../../shell/EntityContextMenu.tsx";
import type { EntityContextMenuEntry } from "../../shell/EntityContextMenu.tsx";
import { MasterListRow } from "../../shell/MasterListPane.tsx";
import { useWorkspaceShellStore } from "../../shell/workspace-shell-store.ts";
import { formatLibraryCompactDate, type LibraryCardViewModel } from "../document-presenters.ts";
import { DocAdeBadge } from "../LibrarySharedControls.tsx";
import type { LibraryDisplayOptions } from "../types.ts";

export interface LibraryListRowItemProps {
  readonly card: LibraryCardViewModel;
  readonly virtualIndex: number;
  readonly virtualStart: number;
  readonly isCompact: boolean;
  readonly isBulkSelected: boolean;
  readonly hasAnyBulkSelected: boolean;
  readonly displayOptions: LibraryDisplayOptions;
  readonly rowRef: (el: HTMLDivElement | null) => void;
  readonly onSelectRow: (event: React.MouseEvent<HTMLElement>) => void;
  readonly onToggleSelection: (docId: DocumentId) => void;
  /** Full 15-handler document context menu entries built by `useLibraryDocRowActions`. */
  readonly contextMenuItems: readonly EntityContextMenuEntry[];
}

function LibraryListRowTrailingMeta({
  card,
  displayOptions,
}: {
  readonly card: LibraryCardViewModel;
  readonly displayOptions: LibraryDisplayOptions;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const { doc, space, adeSummary, propsInfo } = card;

  return (
    <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
      {displayOptions.showAdeBadge && <DocAdeBadge summary={adeSummary} />}
      {displayOptions.showProperties && propsInfo.sourceDomain ? (
        <span
          className="hidden items-center gap-1 sm:inline-flex"
          title={t("library.sourceDomainAria", { domain: propsInfo.sourceDomain })}
        >
          <ClipFavicon className="size-3" domain={propsInfo.sourceDomain} faviconUrl={propsInfo.faviconUrl} />
        </span>
      ) : null}
      <span title={space?.name ?? undefined}>
        <SpaceColorBadge color={space?.color} size="sm" />
      </span>
      <span
        className="shrink-0 font-mono tabular-nums"
        title={formatTimestamp(doc.updatedAt, { variant: "local-full", locale })}
      >
        {formatLibraryCompactDate(doc.updatedAt, Date.now(), locale)}
      </span>
    </div>
  );
}

/**
 * Linear-grade high-signal document row: one primary axis
 * `[hover checkbox] [muted kind icon] [title + pin + tags] … [ADE] [space dot] [short date]`
 * plus an optional single excerpt line. Row-level property actions live exclusively in the
 * right-click menu, never as a floating button strip.
 */
export function LibraryListRowItem({
  card,
  virtualIndex,
  virtualStart,
  isCompact,
  isBulkSelected,
  hasAnyBulkSelected,
  displayOptions,
  rowRef,
  onSelectRow,
  onToggleSelection,
  contextMenuItems,
}: LibraryListRowItemProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { doc, excerpt, listRowTone, isListSelected } = card;
  const showCheckbox = hasAnyBulkSelected || isBulkSelected;

  return (
    <EntityContextMenu items={contextMenuItems}>
      <MasterListRow
        as="div"
        className={cn("group/row absolute top-0 left-0 @container/row", isCompact && "gap-0.5 py-1")}
        data-index={virtualIndex}
        density={isCompact ? "compact" : "default"}
        elementRef={rowRef}
        selected={isListSelected}
        style={{ transform: `translateY(${virtualStart}px)` }}
        tone={listRowTone}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="relative flex size-4 shrink-0 items-center justify-center">
            <span
              className={cn(
                "flex items-center justify-center transition-opacity",
                showCheckbox ? "opacity-0" : "opacity-100 group-hover/row:opacity-0 group-focus-within/row:opacity-0",
              )}
            >
              <DocumentKindIcon
                className="text-muted-foreground dark:text-muted-foreground"
                kind={doc.kind}
                size="xs"
              />
            </span>
            <span
              className={cn(
                "absolute inset-0 flex items-center justify-center transition-opacity",
                showCheckbox
                  ? "opacity-100"
                  : "pointer-events-none opacity-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100",
              )}
            >
              <Checkbox
                aria-label={t("library.selectItemAria", { title: doc.title })}
                checked={isBulkSelected}
                onCheckedChange={() => onToggleSelection(doc.id)}
              />
            </span>
          </span>

          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button
              className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 text-left text-sm font-medium text-foreground focus-visible:outline-none focus-visible:underline"
              onClick={(event) => {
                if (event.shiftKey || event.altKey) {
                  event.preventDefault();
                  event.stopPropagation();
                  useWorkspaceShellStore.getState().openSidePeek(doc.id);
                  return;
                }
                onSelectRow(event);
              }}
              title={doc.title}
              type="button"
            >
              {doc.unreadAgentUpdate && (
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full bg-primary"
                  title={t("library.unreadAgentUpdate")}
                />
              )}
              <span className="min-w-0 truncate">{doc.title}</span>
              {doc.pinned && (
                <PinIcon
                  aria-label={t("library.pinnedFilterBadge")}
                  className="size-3 shrink-0 text-amber-500 dark:text-warning"
                />
              )}
            </button>
            {displayOptions.showTags && doc.tags.length > 0 ? (
              <TagList
                className="hidden min-w-0 max-w-48 shrink-0 @[440px]/row:flex"
                formatOverflow={(count) => t("library.moreTagsCount", { count })}
                maxFallbackVisible={2}
                size="sm"
                tags={doc.tags}
              />
            ) : null}
          </div>

          <LibraryListRowTrailingMeta card={card} displayOptions={displayOptions} />
        </div>

        {displayOptions.showExcerpt && excerpt ? (
          <p
            className={cn(
              "line-clamp-1 pl-6 text-muted-foreground",
              isCompact ? "text-[11px] leading-snug" : "text-xs leading-relaxed",
            )}
          >
            {excerpt}
          </p>
        ) : null}
      </MasterListRow>
    </EntityContextMenu>
  );
}
