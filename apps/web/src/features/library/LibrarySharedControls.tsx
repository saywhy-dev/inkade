import type { LibraryViewMode, SortDirection } from "@inkade/core";
import { ADE_STATUS_META } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@inkade/ui";
import { ArrowDownIcon } from "@solar-icons/react/linear/arrow-down";
import { ArrowUpIcon } from "@solar-icons/react/linear/arrow-up";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { Grid2x2Icon } from "@solar-icons/react/linear/grid-2x2";
import { KanbanSquareIcon } from "@solar-icons/react/linear/kanban-square";
import { ListIcon } from "@solar-icons/react/linear/list";
import { SortVerticalIcon } from "@solar-icons/react/linear/sort-vertical";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { TableIcon } from "@solar-icons/react/linear/table";
import type React from "react";
import type { DocumentSortField } from "../shell/typed-properties.ts";
import type { AdeSummary } from "./document-presenters.ts";

const VIEW_SWITCHER_MODES = [
  { mode: "list", labelKey: "library.viewList", Icon: ListIcon },
  { mode: "grid", labelKey: "library.viewGrid", Icon: Grid2x2Icon },
  { mode: "table", labelKey: "library.viewTable", Icon: TableIcon },
  { mode: "board", labelKey: "library.viewBoard", Icon: KanbanSquareIcon },
] as const;

export function SortColumnHeader({
  label,
  field,
  activeField,
  direction,
  onToggle,
  onClick,
}: {
  readonly label: React.ReactNode;
  readonly field?: DocumentSortField | undefined;
  readonly activeField?: DocumentSortField | undefined;
  readonly direction: SortDirection | false;
  readonly onToggle?: ((field: DocumentSortField) => void) | undefined;
  readonly onClick?: ((event: React.MouseEvent<HTMLButtonElement>) => void) | undefined;
}): React.ReactElement {
  const isActive =
    field !== undefined && activeField !== undefined ? activeField === field : direction !== false;
  return (
    <button
      className={cn(
        "inline-flex cursor-pointer items-center gap-1 font-medium transition-colors hover:text-foreground",
        isActive ? "text-foreground" : "text-muted-foreground",
      )}
      onClick={(event) => {
        if (onClick) {
          onClick(event);
        } else if (field !== undefined && onToggle) {
          onToggle(field);
        }
      }}
      type="button"
    >
      <span>{label}</span>
      {isActive ? (
        direction === "asc" ? (
          <ArrowUpIcon className="size-3" />
        ) : (
          <ArrowDownIcon className="size-3" />
        )
      ) : (
        <SortVerticalIcon className="size-3 opacity-60" />
      )}
    </button>
  );
}

export function DocAdeBadge({
  summary,
}: {
  readonly summary: AdeSummary | null;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!summary) return null;
  return (
    <Badge size="sm" variant={ADE_STATUS_META[summary.primaryStatus].badgeVariant}>
      <SparklesIcon className="size-3" />
      <span>
        {summary.waitingCount > 0
          ? t("library.adeWaitingCount", { count: summary.waitingCount })
          : t("library.adeCount", { count: summary.total })}
      </span>
    </Badge>
  );
}

export function LibraryViewSwitcher({
  viewMode,
  compact = false,
  onViewModeChange,
}: {
  readonly viewMode: LibraryViewMode;
  readonly compact?: boolean | undefined;
  readonly onViewModeChange: (next: LibraryViewMode) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SegmentedControl aria-label={t("library.viewModeLabel")} size="sm">
      {VIEW_SWITCHER_MODES.map(({ mode, labelKey, Icon }) => {
        const label = t(labelKey);
        return (
          <SegmentedControlItem
            aria-label={label}
            key={mode}
            onClick={() => onViewModeChange(mode)}
            pressed={viewMode === mode}
            title={label}
          >
            <Icon className="size-3.5" />
            {!compact && <span>{label}</span>}
          </SegmentedControlItem>
        );
      })}
    </SegmentedControl>
  );
}

export function LibrarySortControls({
  sortBy,
  sortDir,
  compact = false,
  iconOnly = false,
  onSortByChange,
  onToggleSortDir,
}: {
  readonly sortBy: DocumentSortField;
  readonly sortDir: SortDirection;
  readonly compact?: boolean | undefined;
  readonly iconOnly?: boolean | undefined;
  readonly onSortByChange: (field: DocumentSortField) => void;
  readonly onToggleSortDir: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const sortLabels: Readonly<Record<DocumentSortField, string>> = {
    updatedAt: t("library.sortUpdatedAt"),
    createdAt: t("library.sortCreatedAt"),
    title: t("library.sortTitle"),
    kind: t("library.sortKind"),
    space: t("library.sortSpace"),
  };

  if (iconOnly) {
    return (
      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label={t("library.sortLabel")}
              size="icon-xs"
              title={`${t("library.sortLabel")}: ${sortLabels[sortBy]}`}
              variant="ghost"
            />
          }
        >
          <SortVerticalIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          {(["updatedAt", "createdAt", "title", "kind", "space"] as const).map((field) => (
            <MenuItem key={field} onClick={() => onSortByChange(field)}>
              <CheckIcon
                className={cn(
                  "size-3.5 transition-opacity",
                  sortBy === field ? "opacity-100" : "opacity-0",
                )}
              />
              <span>{sortLabels[field]}</span>
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem onClick={onToggleSortDir}>
            {sortDir === "asc" ? <ArrowUpIcon /> : <ArrowDownIcon />}
            <span>{sortDir === "asc" ? t("library.sortDirAsc") : t("library.sortDirDesc")}</span>
          </MenuItem>
        </MenuPopup>
      </Menu>
    );
  }

  return (
    <div className="flex items-center gap-1">
      <Select
        onValueChange={(value) => {
          if (value) onSortByChange(value);
        }}
        value={sortBy}
      >
        <SelectTrigger
          aria-label={t("library.sortLabel")}
          className={compact ? "min-w-24 text-xs" : "min-w-28 text-xs"}
          size="sm"
        >
          <SelectValue>{sortLabels[sortBy]}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {(["updatedAt", "createdAt", "title", "kind", "space"] as const).map((field) => (
            <SelectItem key={field} value={field}>
              {sortLabels[field]}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <Button
        aria-label={t("library.sortDirectionAria")}
        onClick={onToggleSortDir}
        size="icon-sm"
        title={sortDir === "asc" ? t("library.sortDirAsc") : t("library.sortDirDesc")}
        variant="outline"
      >
        {sortDir === "asc" ? <ArrowUpIcon /> : <ArrowDownIcon />}
      </Button>
    </div>
  );
}
