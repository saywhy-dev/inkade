import {
  COMMENT_COLOR_SPECS,
  COMMENT_STATUS_FILTERS,
  type CommentColor,
  type CommentStatusFilter,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  ColorSwatchPicker,
  PaneHeader,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import type React from "react";
import { WorkspaceSearchInput } from "../../shell/WorkspaceSearchInput.tsx";
import { getCommentColorLabelKey } from "./HighlightFeedCard.tsx";

export interface HighlightsToolbarProps {
  readonly searchText: string;
  readonly onSearchTextChange: (next: string) => void;
  readonly statusFilter: CommentStatusFilter;
  readonly onStatusFilterChange: (next: CommentStatusFilter) => void;
  readonly colorFilter: CommentColor | null;
  readonly onColorFilterChange: (next: CommentColor | null) => void;
  readonly colorCounts?: Readonly<Record<CommentColor, number>> | undefined;
  readonly total: number;
  readonly actionsSlot?: React.ReactNode | undefined;
}

export function HighlightsToolbar({
  searchText,
  onSearchTextChange,
  statusFilter,
  onStatusFilterChange,
  colorFilter,
  onColorFilterChange,
  colorCounts,
  total,
  actionsSlot,
}: HighlightsToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <PaneHeader
      actions={
        <div className="flex min-w-0 items-center gap-2">
          <span className="font-mono text-xs text-muted-foreground tabular-nums">
            {t("library.highlightsCountLabel", { count: total })}
          </span>
          {actionsSlot}
        </div>
      }
      className="px-3 lg:px-4"
      seamGroup="library"
    >
      <WorkspaceSearchInput
        ariaLabel={t("library.highlightsSearchPlaceholder")}
        className="min-w-44 flex-1 sm:max-w-72"
        onChange={onSearchTextChange}
        placeholder={t("common.pickerSearchPlaceholder")}
        size="sm"
        testId="highlights-feed-search"
        value={searchText}
      />

      <SegmentedControl size="sm">
        {COMMENT_STATUS_FILTERS.values.map((st) => (
          <SegmentedControlItem
            key={st}
            onClick={() => onStatusFilterChange(st)}
            pressed={statusFilter === st}
          >
            {st === COMMENT_STATUS_FILTERS.byKey.All
              ? t("reader.commentFilterAll")
              : st === COMMENT_STATUS_FILTERS.byKey.Open
                ? t("reader.commentFilterOpen")
                : t("reader.commentFilterResolved")}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>

      <ColorSwatchPicker
        allowDeselect
        ariaLabel={t("library.highlightsColorFilterLabel")}
        className="gap-1.5"
        itemTestIdPrefix="highlights-color-"
        onChange={onColorFilterChange}
        onDeselect={() => onColorFilterChange(null)}
        options={COMMENT_COLOR_SPECS.map((spec) => ({
          value: spec.color,
          label: `${t(getCommentColorLabelKey(spec.color))} (${colorCounts?.[spec.color] ?? 0})`,
          swatchClassName: spec.swatchClass,
          dataColor: spec.color,
        }))}
        selectionMode="toggle"
        size="sm"
        value={colorFilter}
      />

    </PaneHeader>
  );
}
