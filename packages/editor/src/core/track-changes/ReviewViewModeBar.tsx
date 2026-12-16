"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { MaximizeIcon, MinimizeIcon } from "@inkade/ui/icons";
import {
  Button,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import type React from "react";
import type { SuggestionViewMode } from "./SuggestionHunkCard.tsx";

export interface ReviewViewModeBarProps {
  readonly mode: SuggestionViewMode;
  readonly onModeChange: (mode: SuggestionViewMode) => void;
  readonly deletedExpanded: boolean;
  readonly onToggleDeletedExpanded: () => void;
  readonly hasHunks: boolean;
  readonly hasDeletions: boolean;
}

/** Prose-first three-state switch: annotated (default) / clean draft / source comparison. */
export function ReviewViewModeBar({
  mode,
  onModeChange,
  deletedExpanded,
  onToggleDeletedExpanded,
  hasHunks,
  hasDeletions,
}: ReviewViewModeBarProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!hasHunks) return null;

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/25 px-4 py-1.5"
      data-slot="review-view-mode-bar"
    >
      <SegmentedControl size="sm">
        <SegmentedControlItem
          onClick={() => onModeChange("annotated")}
          pressed={mode === "annotated"}
        >
          {t("reader.reviewModeAnnotated")}
        </SegmentedControlItem>
        <SegmentedControlItem
          onClick={() => onModeChange("clean")}
          pressed={mode === "clean"}
        >
          {t("reader.reviewModeClean")}
        </SegmentedControlItem>
        <SegmentedControlItem
          onClick={() => onModeChange("source")}
          pressed={mode === "source"}
        >
          {t("reader.reviewModeSource")}
        </SegmentedControlItem>
      </SegmentedControl>

      {mode === "annotated" && hasDeletions && (
        <Button
          onClick={onToggleDeletedExpanded}
          size="xs"
          variant="ghost"
        >
          {deletedExpanded ? <MinimizeIcon /> : <MaximizeIcon />}
          {deletedExpanded
            ? t("reader.collapseDeletedText")
            : t("reader.expandDeletedText")}
        </Button>
      )}
    </div>
  );
}
