import { HIGHLIGHT_COLORS, type HighlightColor } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, Input, SegmentedControl, SegmentedControlItem } from "@inkade/ui";
import { SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import {
  HIGHLIGHT_COLOR_DOT_CLASSES,
  HIGHLIGHT_COLOR_LABEL_KEYS,
} from "./HighlightFeedCard.tsx";

export interface HighlightsToolbarProps {
  readonly searchText: string;
  readonly onSearchTextChange: (next: string) => void;
  readonly statusFilter: "all" | "open" | "resolved";
  readonly onStatusFilterChange: (next: "all" | "open" | "resolved") => void;
  readonly colorFilter: HighlightColor | null;
  readonly onColorFilterChange: (next: HighlightColor | null) => void;
  readonly colorCounts?: Readonly<Record<HighlightColor, number>> | undefined;
  readonly total: number;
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
}: HighlightsToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-[var(--inkade-divider)] px-4 py-2.5 lg:px-6">
      <Input
        aria-label={t("library.highlightsSearchPlaceholder")}
        className="min-w-44 flex-1 sm:max-w-72"
        data-testid="highlights-feed-search"
        onChange={(e) => onSearchTextChange(e.target.value)}
        placeholder={t("common.pickerSearchPlaceholder")}
        size="sm"
        startAddon={<SearchIcon />}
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
        {HIGHLIGHT_COLORS.map((color) => {
          const active = colorFilter === color;
          const count = colorCounts?.[color] ?? 0;
          const colorLabel = `${t(HIGHLIGHT_COLOR_LABEL_KEYS[color])} (${count})`;
          return (
            <button
              aria-label={colorLabel}
              aria-pressed={active}
              className={cn(
                "size-4 cursor-pointer rounded-full border transition-transform",
                HIGHLIGHT_COLOR_DOT_CLASSES[color],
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

      <span className="ml-auto font-mono text-xs text-muted-foreground tabular-nums">
        {t("library.highlightsCountLabel", { count: total })}
      </span>
    </div>
  );
}
