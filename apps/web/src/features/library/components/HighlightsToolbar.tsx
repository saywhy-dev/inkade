import { COMMENT_COLORS, type CommentColor } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, PaneHeader, SegmentedControl, SegmentedControlItem } from "@inkade/ui";
import type React from "react";
import { WorkspaceSearchInput } from "../../shell/WorkspaceSearchInput.tsx";
import { getCommentColorLabelKey, getCommentDotClass } from "./HighlightFeedCard.tsx";

export interface HighlightsToolbarProps {
  readonly searchText: string;
  readonly onSearchTextChange: (next: string) => void;
  readonly statusFilter: "all" | "open" | "resolved";
  readonly onStatusFilterChange: (next: "all" | "open" | "resolved") => void;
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
        {(["all", "open", "resolved"] as const).map((st) => (
          <SegmentedControlItem
            key={st}
            onClick={() => onStatusFilterChange(st)}
            pressed={statusFilter === st}
          >
            {st === "all"
              ? t("reader.commentFilterAll")
              : st === "open"
                ? t("reader.commentFilterOpen")
                : t("reader.commentFilterResolved")}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>

      <div className="flex items-center gap-1.5">
        {COMMENT_COLORS.values.map((color) => {
          const active = colorFilter === color;
          const count = colorCounts?.[color] ?? 0;
          const colorLabel = `${t(getCommentColorLabelKey(color))} (${count})`;
          return (
            <button
              aria-label={colorLabel}
              aria-pressed={active}
              className={cn(
                "size-4 cursor-pointer rounded-full border transition-transform",
                getCommentDotClass(color),
                active
                  ? "scale-110 ring-2 ring-foreground/60 ring-offset-1"
                  : "opacity-65 hover:opacity-100",
              )}
              data-testid={`highlights-color-${color}`}
              key={color}
              onClick={() => onColorFilterChange(active ? null : color)}
              title={colorLabel}
              type="button"
            />
          );
        })}
      </div>

    </PaneHeader>
  );
}
