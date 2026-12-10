import type { LibraryViewMode, SortDirection, WorkspaceCanvasWidth } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import type { DocumentSortField } from "../../shell/typed-properties.ts";
import { ViewDisplayPopover } from "../../shell/ViewDisplayPopover.tsx";
import { LibraryDisplaySortSection } from "./LibraryDisplaySortSection.tsx";
import {
  buildLibraryDisplayFooterActions,
  buildLibraryDisplayToggles,
  type LibraryDisplayToggleLabels,
} from "../library-display-toggles.tsx";
import type { LibraryDisplayOptions } from "../types.ts";

export interface LibraryDisplayOptionsPopoverProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly viewMode: LibraryViewMode;
  readonly canvasWidth: WorkspaceCanvasWidth;
  readonly onCanvasWidthChange: (next: WorkspaceCanvasWidth) => void;
  readonly displayOptions: LibraryDisplayOptions;
  readonly onUpdateDisplayOptions: (patch: Partial<LibraryDisplayOptions>) => void;
  readonly onOpenGraph?: (() => void) | undefined;
  readonly sortBy: DocumentSortField;
  readonly sortDir: SortDirection;
  readonly onSortByChange: (next: DocumentSortField) => void;
  readonly onSortDirChange: (next: SortDirection) => void;
}

/**
 * Linear-grade Library `Display` popover: density, canvas width, visibility toggles, sort, and the
 * graph jump. Split preview keeps its own `list`-only slot so no other mode shows a dead control.
 */
export function LibraryDisplayOptionsPopover(
  props: LibraryDisplayOptionsPopoverProps,
): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    canvasWidth,
    displayOptions,
    onCanvasWidthChange,
    onOpenChange,
    onOpenGraph,
    onSortByChange,
    onSortDirChange,
    onUpdateDisplayOptions,
    open,
    sortBy,
    sortDir,
    viewMode,
  } = props;
  const usesSplitPreview = viewMode === "list" && Boolean(displayOptions.showSplitPreview);
  const showsCanvasWidth = viewMode === "grid" || (viewMode === "list" && !usesSplitPreview);
  const toggleLabels: LibraryDisplayToggleLabels = {
    showSplitPreview: t("library.showSplitPreview"),
    showExcerpt: t("library.showExcerpt"),
    showTags: t("library.showTags"),
    showAdeBadge: t("library.showAdeBadge"),
    showProperties: t("library.showProperties"),
    showEmptyDailies: t("library.showEmptyDailies"),
  };

  return (
    <ViewDisplayPopover
      compact
      densityValue={displayOptions.density}
      extraContent={
        <LibraryDisplaySortSection
          onSortByChange={onSortByChange}
          onSortDirChange={onSortDirChange}
          sortBy={sortBy}
          sortDir={sortDir}
        />
      }
      footerActions={buildLibraryDisplayFooterActions({
        onOpenGraph,
        onOpenChange,
        label: t("library.openGraphLink"),
      })}
      onDensityChange={(next) => onUpdateDisplayOptions({ density: next })}
      onOpenChange={onOpenChange}
      open={open}
      toggles={buildLibraryDisplayToggles({
        viewMode,
        displayOptions,
        onUpdateDisplayOptions,
        labels: toggleLabels,
      })}
      triggerAriaLabel={t("library.displayOptionsAria")}
      triggerTitle={t("library.displayOptionsAria")}
      widthControl={
        showsCanvasWidth
          ? { kind: "canvas", value: canvasWidth, onChange: onCanvasWidthChange }
          : { kind: "none" }
      }
    />
  );
}
