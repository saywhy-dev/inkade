import type { LibraryViewMode, SortDirection, WorkspaceCanvasWidth } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SegmentedControl,
  SegmentedControlItem,
  Separator,
  Switch,
} from "@inkade/ui";
import { SlidersHorizontalIcon } from "@inkade/ui/icons";
import type React from "react";
import type { DocumentSortField } from "../../shell/typed-properties.ts";
import {
  buildLibraryDisplayFooterActions,
  buildLibraryPropertyToggles,
  type LibraryPropertyToggleLabels,
} from "../library-display-toggles.tsx";
import type { LibraryDisplayOptions } from "../types.ts";
import { LibraryDisplaySortSection } from "./LibraryDisplaySortSection.tsx";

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

function LibraryDisplayLayoutSection({
  viewMode,
  displayOptions,
  showsCanvasWidth,
  canvasWidth,
  onUpdateDisplayOptions,
  onCanvasWidthChange,
}: {
  readonly viewMode: LibraryViewMode;
  readonly displayOptions: LibraryDisplayOptions;
  readonly showsCanvasWidth: boolean;
  readonly canvasWidth: WorkspaceCanvasWidth;
  readonly onUpdateDisplayOptions: (patch: Partial<LibraryDisplayOptions>) => void;
  readonly onCanvasWidthChange: (next: WorkspaceCanvasWidth) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-2">
      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {t("library.displaySectionLayout")}
      </span>
      {viewMode === "list" ? (
        <label className="flex cursor-pointer items-center justify-between gap-2 text-xs text-foreground">
          <span>{t("library.showSplitPreview")}</span>
          <Switch
            aria-label={t("library.showSplitPreview")}
            checked={Boolean(displayOptions.showSplitPreview)}
            onCheckedChange={(checked) => onUpdateDisplayOptions({ showSplitPreview: Boolean(checked) })}
          />
        </label>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-muted-foreground">{t("display.sectionDensity")}</span>
        <SegmentedControl size="sm">
          <SegmentedControlItem
            onClick={() => onUpdateDisplayOptions({ density: "compact" })}
            pressed={displayOptions.density === "compact"}
          >
            {t("display.densityCompact")}
          </SegmentedControlItem>
          <SegmentedControlItem
            onClick={() => onUpdateDisplayOptions({ density: "comfortable" })}
            pressed={displayOptions.density === "comfortable"}
          >
            {t("display.densityComfortable")}
          </SegmentedControlItem>
        </SegmentedControl>
      </div>
      {showsCanvasWidth ? (
        <div className="hidden items-center justify-between gap-2 sm:flex">
          <span className="text-[11px] font-medium text-muted-foreground">{t("display.sectionCanvasWidth")}</span>
          <SegmentedControl data-testid="view-display-canvas-width" size="sm">
            <SegmentedControlItem
              data-value="fluid"
              onClick={() => onCanvasWidthChange("fluid")}
              pressed={canvasWidth === "fluid"}
            >
              {t("display.canvasFluid")}
            </SegmentedControlItem>
            <SegmentedControlItem
              data-value="centered"
              onClick={() => onCanvasWidthChange("centered")}
              pressed={canvasWidth === "centered"}
            >
              {t("display.canvasCentered")}
            </SegmentedControlItem>
          </SegmentedControl>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Linear-grade Library `Display` popover grouped into three clear sections:
 * Layout & Preview, Ordering (Select + single direction toggle), and Display Properties.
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
  const propertyLabels: LibraryPropertyToggleLabels = {
    showExcerpt: t("library.showExcerpt"),
    showTags: t("library.showTags"),
    showAdeBadge: t("library.showAdeBadge"),
    showProperties: t("library.showProperties"),
    showEmptyDailies: t("library.showEmptyDailies"),
  };
  const propertyToggles = buildLibraryPropertyToggles({
    displayOptions,
    onUpdateDisplayOptions,
    labels: propertyLabels,
  });
  const footerActions = buildLibraryDisplayFooterActions({
    onOpenGraph,
    onOpenChange,
    label: t("library.openGraphLink"),
  });

  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label={t("library.displayOptionsAria")}
            className="gap-1.5"
            data-testid="view-display-trigger"
            size="icon-sm"
            title={t("library.displayOptionsAria")}
            variant="ghost"
          />
        }
      >
        <SlidersHorizontalIcon />
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-72" viewportClassName="p-3">
        <div className="flex flex-col gap-3 text-xs">
          <LibraryDisplayLayoutSection
            canvasWidth={canvasWidth}
            displayOptions={displayOptions}
            onCanvasWidthChange={onCanvasWidthChange}
            onUpdateDisplayOptions={onUpdateDisplayOptions}
            showsCanvasWidth={showsCanvasWidth}
            viewMode={viewMode}
          />
          <LibraryDisplaySortSection
            onSortByChange={onSortByChange}
            onSortDirChange={onSortDirChange}
            sortBy={sortBy}
            sortDir={sortDir}
          />
          <div className="flex flex-col gap-2 border-t border-[var(--inkade-divider)] pt-2.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              {t("library.displaySectionProperties")}
            </span>
            {propertyToggles.map((item) => (
              <label
                className="flex cursor-pointer items-center justify-between gap-2 text-xs text-foreground"
                key={item.key}
              >
                <span>{item.label}</span>
                <Switch
                  aria-label={item.label}
                  checked={item.checked}
                  onCheckedChange={(checked) => item.onCheckedChange(Boolean(checked))}
                />
              </label>
            ))}
          </div>
          {footerActions && footerActions.length > 0 ? (
            <>
              <Separator />
              <div className="flex flex-col gap-1">
                {footerActions.map((action) => (
                  <button
                    className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    key={action.key}
                    onClick={action.onClick}
                    type="button"
                  >
                    {action.icon}
                    <span>{action.label}</span>
                  </button>
                ))}
              </div>
            </>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
