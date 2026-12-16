import type { LibraryViewMode, SortDirection } from "@inkade/core";
import { ADE_STATUS_META } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  cn,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  Grid2x2Icon,
  KanbanIcon,
  ListIcon,
  SortVerticalIcon,
  SparklesIcon,
  TableIcon,
} from "@inkade/ui/icons";
import type React from "react";
import type { DocumentSortField } from "../shell/typed-properties.ts";
import type { AdeSummary } from "./document-presenters.ts";

const VIEW_SWITCHER_MODES = [
  { mode: "list", labelKey: "library.viewList", Icon: ListIcon },
  { mode: "grid", labelKey: "library.viewGrid", Icon: Grid2x2Icon },
  { mode: "table", labelKey: "library.viewTable", Icon: TableIcon },
  { mode: "board", labelKey: "library.viewBoard", Icon: KanbanIcon },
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
        "inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 overflow-hidden font-medium transition-colors hover:text-foreground",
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
      <span className="truncate">{label}</span>
      {isActive ? (
        direction === "asc" ? (
          <ArrowUpIcon className="size-3 shrink-0" />
        ) : (
          <ArrowDownIcon className="size-3 shrink-0" />
        )
      ) : (
        <SortVerticalIcon className="size-3 shrink-0 opacity-60" />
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
