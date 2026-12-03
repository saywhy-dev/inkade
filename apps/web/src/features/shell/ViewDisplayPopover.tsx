import type { ReaderMeasurePref, WorkspaceCanvasWidth } from "@inkade/core";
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
  cn,
} from "@inkade/ui";
import { SliderHorizontalIcon } from "@solar-icons/react/linear/slider-horizontal";
import type React from "react";

export interface ViewDisplayOptionItem<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly icon?: React.ReactNode | undefined;
}

export interface ViewDisplayToggleItem {
  readonly key: string;
  readonly label: string;
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}

export interface ViewDisplayActionItem {
  readonly key: string;
  readonly label: string;
  readonly icon?: React.ReactNode | undefined;
  readonly onClick: () => void;
}

export interface ViewDisplayPopoverProps {
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly compact?: boolean | undefined;
  readonly triggerAriaLabel?: string | undefined;
  readonly triggerTitle?: string | undefined;
  readonly layoutLabel?: string | undefined;
  readonly layoutValue?: string | undefined;
  readonly layoutOptions?: readonly ViewDisplayOptionItem[] | undefined;
  readonly onLayoutChange?: ((value: string) => void) | undefined;
  readonly groupByLabel?: string | undefined;
  readonly groupByValue?: string | undefined;
  readonly groupByOptions?: readonly ViewDisplayOptionItem[] | undefined;
  readonly onGroupByChange?: ((value: string) => void) | undefined;
  readonly toggles?: readonly ViewDisplayToggleItem[] | undefined;
  readonly densityValue?: "compact" | "comfortable" | undefined;
  readonly onDensityChange?: ((next: "compact" | "comfortable") => void) | undefined;
  readonly canvasWidth?: WorkspaceCanvasWidth | undefined;
  readonly onCanvasWidthChange?: ((next: WorkspaceCanvasWidth) => void) | undefined;
  readonly readerMeasure?: ReaderMeasurePref | undefined;
  readonly onReaderMeasureChange?: ((next: ReaderMeasurePref) => void) | undefined;
  readonly extraContent?: React.ReactNode | undefined;
  readonly footerActions?: readonly ViewDisplayActionItem[] | undefined;
}

/**
 * Unified Linear-style Display popover consolidating layout switching, grouping,
 * visible fields, density, canvas/reading width, and secondary workspace actions.
 */
export function ViewDisplayPopover({
  open,
  onOpenChange,
  compact = false,
  triggerAriaLabel,
  triggerTitle,
  layoutLabel,
  layoutValue,
  layoutOptions,
  onLayoutChange,
  groupByLabel,
  groupByValue,
  groupByOptions,
  onGroupByChange,
  toggles,
  densityValue,
  onDensityChange,
  canvasWidth,
  onCanvasWidthChange,
  readerMeasure,
  onReaderMeasureChange,
  extraContent,
  footerActions,
}: ViewDisplayPopoverProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const hasLayout = Boolean(layoutOptions && layoutOptions.length > 0 && onLayoutChange);
  const hasGroupBy = Boolean(groupByOptions && groupByOptions.length > 0 && onGroupByChange);
  const hasToggles = Boolean(toggles && toggles.length > 0);
  const hasDensity = Boolean(densityValue && onDensityChange);
  const hasCanvasWidth = Boolean(canvasWidth && onCanvasWidthChange);
  const hasReaderMeasure = Boolean(readerMeasure && onReaderMeasureChange);
  const hasFooterActions = Boolean(footerActions && footerActions.length > 0);
  const resolvedAriaLabel = triggerAriaLabel ?? t("display.triggerAria");

  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label={resolvedAriaLabel}
            className="gap-1.5"
            data-testid="view-display-trigger"
            size={compact ? "icon-sm" : "sm"}
            title={triggerTitle ?? resolvedAriaLabel}
            variant="ghost"
          />
        }
      >
        <SliderHorizontalIcon className="size-3.5" />
        {!compact ? <span>{t("display.triggerLabel")}</span> : null}
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-64" viewportClassName="p-3">
        <div className="flex flex-col gap-3 text-xs">
          {hasLayout && layoutOptions ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] font-medium text-muted-foreground">
                {layoutLabel ?? t("display.sectionLayout")}
              </span>
              <SegmentedControl className="w-full" size="sm">
                {layoutOptions.map((option) => (
                  <SegmentedControlItem
                    className="flex-1 justify-center gap-1"
                    data-pressed={layoutValue === option.value ? "" : undefined}
                    data-value={option.value}
                    key={option.value}
                    onClick={() => onLayoutChange?.(option.value)}
                  >
                    {option.icon}
                    <span>{option.label}</span>
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </div>
          ) : null}

          {hasGroupBy && groupByOptions ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-muted-foreground">
                {groupByLabel ?? t("display.sectionGroupBy")}
              </span>
              <SegmentedControl size="sm">
                {groupByOptions.map((option) => (
                  <SegmentedControlItem
                    data-pressed={groupByValue === option.value ? "" : undefined}
                    data-value={option.value}
                    key={option.value}
                    onClick={() => onGroupByChange?.(option.value)}
                  >
                    {option.label}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </div>
          ) : null}

          {hasToggles && toggles ? (
            <div
              className={cn(
                "flex flex-col gap-2",
                (hasLayout || hasGroupBy) && "border-t border-border/60 pt-2.5",
              )}
            >
              {toggles.map((item) => (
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
          ) : null}

          {hasDensity && onDensityChange ? (
            <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2.5">
              <span className="text-[11px] font-medium text-muted-foreground">
                {t("display.sectionDensity")}
              </span>
              <SegmentedControl size="sm">
                <SegmentedControlItem
                  data-pressed={densityValue === "compact" ? "" : undefined}
                  onClick={() => onDensityChange("compact")}
                >
                  {t("display.densityCompact")}
                </SegmentedControlItem>
                <SegmentedControlItem
                  data-pressed={densityValue === "comfortable" ? "" : undefined}
                  onClick={() => onDensityChange("comfortable")}
                >
                  {t("display.densityComfortable")}
                </SegmentedControlItem>
              </SegmentedControl>
            </div>
          ) : null}

          {hasCanvasWidth && onCanvasWidthChange ? (
            <div className="hidden items-center justify-between gap-2 border-t border-border/60 pt-2.5 sm:flex">
              <span className="text-[11px] font-medium text-muted-foreground">
                {t("display.sectionCanvasWidth")}
              </span>
              <SegmentedControl data-testid="view-display-canvas-width" size="sm">
                <SegmentedControlItem
                  data-pressed={canvasWidth === "fluid" ? "" : undefined}
                  data-value="fluid"
                  onClick={() => onCanvasWidthChange("fluid")}
                >
                  {t("display.canvasFluid")}
                </SegmentedControlItem>
                <SegmentedControlItem
                  data-pressed={canvasWidth === "centered" ? "" : undefined}
                  data-value="centered"
                  onClick={() => onCanvasWidthChange("centered")}
                >
                  {t("display.canvasCentered")}
                </SegmentedControlItem>
              </SegmentedControl>
            </div>
          ) : null}

          {hasReaderMeasure && onReaderMeasureChange ? (
            <div className="hidden items-center justify-between gap-2 border-t border-border/60 pt-2.5 sm:flex">
              <span className="text-[11px] font-medium text-muted-foreground">
                {t("display.sectionReaderMeasure")}
              </span>
              <SegmentedControl data-testid="view-display-reader-measure" size="sm">
                <SegmentedControlItem
                  data-pressed={readerMeasure === "72ch" || readerMeasure === "65ch" ? "" : undefined}
                  data-value="72ch"
                  onClick={() => onReaderMeasureChange("72ch")}
                >
                  {t("display.measureReading")}
                </SegmentedControlItem>
                <SegmentedControlItem
                  data-pressed={readerMeasure === "88ch" ? "" : undefined}
                  data-value="88ch"
                  onClick={() => onReaderMeasureChange("88ch")}
                >
                  {t("display.measureWide")}
                </SegmentedControlItem>
                <SegmentedControlItem
                  data-pressed={readerMeasure === "full" ? "" : undefined}
                  data-value="full"
                  onClick={() => onReaderMeasureChange("full")}
                >
                  {t("display.measureFull")}
                </SegmentedControlItem>
              </SegmentedControl>
            </div>
          ) : null}

          {extraContent}

          {hasFooterActions && footerActions ? (
            <>
              <Separator />
              <div className="flex flex-col gap-1">
                {footerActions.map((action) => (
                  <button
                    className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-0 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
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
