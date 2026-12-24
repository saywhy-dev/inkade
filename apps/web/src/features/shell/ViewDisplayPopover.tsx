import {
  SORT_DIRECTIONS,
  UI_DENSITIES,
  type ReaderMeasurePref,
  type SortDirection,
  type UiDensity,
  type WorkspaceCanvasWidth,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Separator,
  Switch,
  cn,
} from "@inkade/ui";
import { ArrowDownIcon, ArrowUpIcon, SlidersHorizontalIcon } from "@inkade/ui/icons";
import type React from "react";

const READER_MEASURE_OPTIONS = [
  { value: "65ch", labelKey: "display.measureNarrow" },
  { value: "72ch", labelKey: "display.measureReading" },
  { value: "88ch", labelKey: "display.measureWide" },
  { value: "full", labelKey: "display.measureFull" },
] as const;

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

export interface ViewDisplaySortControl {
  readonly sectionLabel?: string | undefined;
  readonly fieldAriaLabel: string;
  readonly value: string;
  readonly options: readonly ViewDisplayOptionItem[];
  readonly onValueChange: (next: string) => void;
  readonly direction: SortDirection;
  readonly directionAriaLabel: string;
  readonly directionTitle: string;
  readonly directionTestId?: string | undefined;
  readonly onToggleDirection: () => void;
}

/**
 * Discriminated width control contract: views explicitly opt into either single-column canvas
 * width or 4-stop reader measure, or `none` (split-pane / kanban / table / agenda).
 */
export type ViewDisplayWidthControl =
  | { readonly kind: "none" }
  | {
      readonly kind: "canvas";
      readonly value: WorkspaceCanvasWidth;
      readonly onChange: (next: WorkspaceCanvasWidth) => void;
    }
  | {
      readonly kind: "reader-measure";
      readonly value: ReaderMeasurePref;
      readonly onChange: (next: ReaderMeasurePref) => void;
    };

export interface ViewDisplayPopoverProps {
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly compact?: boolean | undefined;
  readonly className?: string | undefined;
  readonly triggerAriaLabel?: string | undefined;
  readonly triggerTitle?: string | undefined;
  readonly layoutLabel?: string | undefined;
  readonly layoutValue?: string | undefined;
  readonly layoutOptions?: readonly ViewDisplayOptionItem[] | undefined;
  readonly onLayoutChange?: ((value: string) => void) | undefined;
  readonly groupByLabel?: string | undefined;
  readonly groupByValue?: string | undefined;
  readonly groupByOptions?: readonly ViewDisplayOptionItem[] | undefined;
  readonly groupByVariant?: "segmented" | "select" | undefined;
  readonly groupByHint?: string | undefined;
  readonly onGroupByChange?: ((value: string) => void) | undefined;
  readonly sortControl?: ViewDisplaySortControl | undefined;
  readonly togglesLabel?: string | undefined;
  readonly toggles?: readonly ViewDisplayToggleItem[] | undefined;
  readonly densityValue?: UiDensity | undefined;
  readonly onDensityChange?: ((next: UiDensity) => void) | undefined;
  readonly widthControl?: ViewDisplayWidthControl | undefined;
  readonly cardOpenModeControl?:
    | {
        readonly label?: string | undefined;
        readonly value: "full" | "peek";
        readonly onChange: (next: "full" | "peek") => void;
      }
    | undefined;
  readonly extraContent?: React.ReactNode | undefined;
  readonly footerActions?: readonly ViewDisplayActionItem[] | undefined;
}

function ViewDisplayWidthSection({
  widthControl,
  hasAboveWidth,
}: {
  readonly widthControl: ViewDisplayWidthControl;
  readonly hasAboveWidth: boolean;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (widthControl.kind === "none") return null;

  if (widthControl.kind === "canvas") {
    return (
      <div
        className={cn(
          "hidden items-center justify-between gap-2 sm:flex",
          hasAboveWidth && "border-t border-[var(--inkade-divider)] pt-2.5",
        )}
      >
        <span className="text-[11px] font-medium text-muted-foreground">
          {t("display.sectionCanvasWidth")}
        </span>
        <SegmentedControl data-testid="view-display-canvas-width" size="sm">
          <SegmentedControlItem
            data-value="fluid"
            onClick={() => widthControl.onChange("fluid")}
            pressed={widthControl.value === "fluid"}
          >
            {t("display.canvasFluid")}
          </SegmentedControlItem>
          <SegmentedControlItem
            data-value="centered"
            onClick={() => widthControl.onChange("centered")}
            pressed={widthControl.value === "centered"}
          >
            {t("display.canvasCentered")}
          </SegmentedControlItem>
        </SegmentedControl>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "hidden flex-col gap-1.5 sm:flex",
        hasAboveWidth && "border-t border-[var(--inkade-divider)] pt-2.5",
      )}
    >
      <span className="text-[11px] font-medium text-muted-foreground">
        {t("display.sectionReaderMeasure")}
      </span>
      <SegmentedControl className="w-full" data-testid="view-display-reader-measure" size="sm">
        {READER_MEASURE_OPTIONS.map((opt) => (
          <SegmentedControlItem
            className="flex-1 justify-center px-1.5"
            data-value={opt.value}
            key={opt.value}
            onClick={() => widthControl.onChange(opt.value)}
            pressed={widthControl.value === opt.value}
          >
            {t(opt.labelKey)}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </div>
  );
}

function ViewDisplayLayoutSection({
  layoutLabel,
  layoutValue,
  layoutOptions,
  onLayoutChange,
}: {
  readonly layoutLabel?: string | undefined;
  readonly layoutValue?: string | undefined;
  readonly layoutOptions: readonly ViewDisplayOptionItem[];
  readonly onLayoutChange?: ((value: string) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[11px] font-medium text-muted-foreground">
        {layoutLabel ?? t("display.sectionLayout")}
      </span>
      <SegmentedControl className="w-full" size="sm">
        {layoutOptions.map((option) => (
          <SegmentedControlItem
            className="flex-1 justify-center gap-1"
            data-value={option.value}
            key={option.value}
            onClick={() => onLayoutChange?.(option.value)}
            pressed={layoutValue === option.value}
          >
            {option.icon}
            <span>{option.label}</span>
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </div>
  );
}

function ViewDisplayCardOpenModeSection({
  control,
  separatorMode,
}: {
  readonly control: NonNullable<ViewDisplayPopoverProps["cardOpenModeControl"]>;
  readonly separatorMode: "none" | "always" | "sm";
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className={cn(
        "flex flex-col gap-1.5",
        separatorMode === "always" && "border-t border-border/60 pt-2.5",
        separatorMode === "sm" && "sm:border-t sm:border-border/60 sm:pt-2.5",
      )}
    >
      <span className="text-[11px] font-medium text-muted-foreground">
        {control.label ?? t("library.cardOpenModeLabel")}
      </span>
      <SegmentedControl className="w-full" data-testid="view-display-card-open-mode" size="sm">
        <SegmentedControlItem
          className="flex-1 justify-center"
          data-testid="view-display-card-open-mode-full"
          data-value="full"
          onClick={() => control.onChange("full")}
          pressed={control.value === "full"}
        >
          {t("library.cardOpenModeFull")}
        </SegmentedControlItem>
        <SegmentedControlItem
          className="flex-1 justify-center"
          data-testid="view-display-card-open-mode-peek"
          data-value="peek"
          onClick={() => control.onChange("peek")}
          pressed={control.value === "peek"}
        >
          {t("library.cardOpenModePeek")}
        </SegmentedControlItem>
      </SegmentedControl>
    </div>
  );
}

function ViewDisplayGroupBySection({
  groupByLabel,
  groupByValue,
  groupByOptions,
  groupByVariant = "segmented",
  groupByHint,
  onGroupByChange,
}: {
  readonly groupByLabel?: string | undefined;
  readonly groupByValue?: string | undefined;
  readonly groupByOptions: readonly ViewDisplayOptionItem[];
  readonly groupByVariant?: "segmented" | "select" | undefined;
  readonly groupByHint?: string | undefined;
  readonly onGroupByChange: (value: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const activeOption = groupByOptions.find((option) => option.value === groupByValue);

  if (groupByVariant === "select") {
    return (
      <div className="flex flex-col gap-1.5" data-testid="view-display-group-by">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-muted-foreground">
            {groupByLabel ?? t("display.sectionGroupBy")}
          </span>
          <Select<string>
            onValueChange={(value) => {
              if (value) onGroupByChange(value);
            }}
            value={groupByValue ?? groupByOptions[0]?.value ?? ""}
          >
            <SelectTrigger aria-label={groupByLabel ?? t("display.sectionGroupBy")} className="w-40 text-xs" size="sm">
              <SelectValue>{activeOption?.label ?? groupByValue ?? ""}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {groupByOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        {groupByHint ? <p className="text-[11px] leading-relaxed text-muted-foreground">{groupByHint}</p> : null}
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[11px] font-medium text-muted-foreground">
        {groupByLabel ?? t("display.sectionGroupBy")}
      </span>
      <SegmentedControl size="sm">
        {groupByOptions.map((option) => (
          <SegmentedControlItem
            data-value={option.value}
            key={option.value}
            onClick={() => onGroupByChange(option.value)}
            pressed={groupByValue === option.value}
          >
            {option.label}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </div>
  );
}

function ViewDisplaySortSection({
  sortControl,
  hasTopSections,
}: {
  readonly sortControl: ViewDisplaySortControl;
  readonly hasTopSections: boolean;
}): React.ReactElement {
  const activeOption = sortControl.options.find((opt) => opt.value === sortControl.value);
  return (
    <div
      className={cn(
        "flex flex-col gap-2",
        hasTopSections && "border-t border-[var(--inkade-divider)] pt-2.5",
      )}
      data-testid="view-display-sort"
    >
      {sortControl.sectionLabel ? (
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {sortControl.sectionLabel}
        </span>
      ) : null}
      <div className="flex items-center gap-1.5">
        <Select<string>
          onValueChange={(value) => {
            if (value) sortControl.onValueChange(value);
          }}
          value={sortControl.value}
        >
          <SelectTrigger aria-label={sortControl.fieldAriaLabel} className="min-w-0 flex-1 text-xs" size="sm">
            <SelectValue>{activeOption?.label ?? sortControl.value}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {sortControl.options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Button
          aria-label={sortControl.directionAriaLabel}
          data-testid={sortControl.directionTestId}
          data-value={sortControl.direction}
          onClick={sortControl.onToggleDirection}
          size="icon-sm"
          title={sortControl.directionTitle}
          type="button"
          variant="outline"
        >
          {sortControl.direction === SORT_DIRECTIONS.byKey.Asc ? (
            <ArrowUpIcon className="size-3.5" />
          ) : (
            <ArrowDownIcon className="size-3.5" />
          )}
        </Button>
      </div>
    </div>
  );
}

function ViewDisplayTogglesAndDensity({
  togglesLabel,
  toggles,
  densityValue,
  onDensityChange,
  hasTopSections,
}: {
  readonly togglesLabel?: string | undefined;
  readonly toggles?: readonly ViewDisplayToggleItem[] | undefined;
  readonly densityValue?: UiDensity | undefined;
  readonly onDensityChange?: ((next: UiDensity) => void) | undefined;
  readonly hasTopSections: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const hasToggles = Boolean(toggles && toggles.length > 0);
  const hasDensity = Boolean(densityValue && onDensityChange);

  return (
    <>
      {hasToggles && toggles ? (
        <div
          className={cn(
            "flex flex-col gap-2",
            hasTopSections && "border-t border-[var(--inkade-divider)] pt-2.5",
          )}
        >
          {togglesLabel ? (
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              {togglesLabel}
            </span>
          ) : null}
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
        <div
          className={cn(
            "flex items-center justify-between gap-2",
            (hasTopSections || hasToggles) && "border-t border-[var(--inkade-divider)] pt-2.5",
          )}
        >
          <span className="text-[11px] font-medium text-muted-foreground">
            {t("display.sectionDensity")}
          </span>
          <SegmentedControl size="sm">
            <SegmentedControlItem
              onClick={() => onDensityChange("compact")}
              pressed={densityValue === UI_DENSITIES.byKey.Compact}
            >
              {t("display.densityCompact")}
            </SegmentedControlItem>
            <SegmentedControlItem
              onClick={() => onDensityChange("comfortable")}
              pressed={densityValue === UI_DENSITIES.byKey.Comfortable}
            >
              {t("display.densityComfortable")}
            </SegmentedControlItem>
          </SegmentedControl>
        </div>
      ) : null}
    </>
  );
}

function ViewDisplayFooterActions({
  footerActions,
  separatorMode,
}: {
  readonly footerActions: readonly ViewDisplayActionItem[];
  readonly separatorMode: "none" | "always" | "sm";
}): React.ReactElement {
  return (
    <>
      {separatorMode === "always" ? <Separator /> : null}
      {separatorMode === "sm" ? <Separator className="hidden sm:block" /> : null}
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
  );
}

type ViewDisplaySeparatorMode = "none" | "always" | "sm";

function resolveViewDisplaySections(props: {
  readonly layoutOptions: ViewDisplayPopoverProps["layoutOptions"];
  readonly onLayoutChange: ViewDisplayPopoverProps["onLayoutChange"];
  readonly groupByOptions: ViewDisplayPopoverProps["groupByOptions"];
  readonly onGroupByChange: ViewDisplayPopoverProps["onGroupByChange"];
  readonly sortControl: ViewDisplayPopoverProps["sortControl"];
  readonly toggles: ViewDisplayPopoverProps["toggles"];
  readonly densityValue: ViewDisplayPopoverProps["densityValue"];
  readonly onDensityChange: ViewDisplayPopoverProps["onDensityChange"];
  readonly widthControl: NonNullable<ViewDisplayPopoverProps["widthControl"]>;
  readonly cardOpenModeControl: ViewDisplayPopoverProps["cardOpenModeControl"];
  readonly extraContent: ViewDisplayPopoverProps["extraContent"];
  readonly footerActions: ViewDisplayPopoverProps["footerActions"];
}): {
  readonly hasLayout: boolean;
  readonly hasGroupBy: boolean;
  readonly hasSort: boolean;
  readonly hasAboveWidth: boolean;
  readonly isEmpty: boolean;
  readonly cardOpenModeSeparatorMode: ViewDisplaySeparatorMode;
  readonly footerSeparatorMode: ViewDisplaySeparatorMode;
} {
  const hasLayout = Boolean(props.layoutOptions?.length && props.onLayoutChange);
  const hasGroupBy = Boolean(props.groupByOptions?.length && props.onGroupByChange);
  const hasSort = Boolean(props.sortControl?.options.length);
  const hasToggles = Boolean(props.toggles?.length);
  const hasDensity = Boolean(props.densityValue && props.onDensityChange);
  const hasAboveWidth = hasLayout || hasGroupBy || hasSort || hasToggles || hasDensity;
  const hasWidth = props.widthControl.kind !== "none";
  const hasExtraContent = Boolean(props.extraContent);
  const hasFooterActions = Boolean(props.footerActions?.length);
  const isEmpty =
    !hasAboveWidth && !hasWidth && !props.cardOpenModeControl && !hasExtraContent && !hasFooterActions;

  let cardOpenModeSeparatorMode: ViewDisplaySeparatorMode = "none";
  if (hasAboveWidth) cardOpenModeSeparatorMode = "always";
  else if (hasWidth) cardOpenModeSeparatorMode = "sm";

  let footerSeparatorMode: ViewDisplaySeparatorMode = "none";
  if (hasAboveWidth || props.cardOpenModeControl || hasExtraContent) footerSeparatorMode = "always";
  else if (hasWidth) footerSeparatorMode = "sm";

  return {
    hasLayout,
    hasGroupBy,
    hasSort,
    hasAboveWidth,
    isEmpty,
    cardOpenModeSeparatorMode,
    footerSeparatorMode,
  };
}

/**
 * Unified Linear-style Display popover consolidating layout switching, grouping,
 * visible fields, density, width governance, and secondary workspace actions.
 */
export function ViewDisplayPopover({
  open,
  onOpenChange,
  compact = false,
  className,
  triggerAriaLabel,
  triggerTitle,
  layoutLabel,
  layoutValue,
  layoutOptions,
  onLayoutChange,
  groupByLabel,
  groupByValue,
  groupByOptions,
  groupByVariant = "segmented",
  groupByHint,
  onGroupByChange,
  sortControl,
  togglesLabel,
  toggles,
  densityValue,
  onDensityChange,
  widthControl = { kind: "none" },
  cardOpenModeControl,
  extraContent,
  footerActions,
}: ViewDisplayPopoverProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const resolvedAriaLabel = triggerAriaLabel ?? t("display.triggerAria");
  const {
    hasLayout,
    hasGroupBy,
    hasSort,
    hasAboveWidth,
    isEmpty,
    cardOpenModeSeparatorMode,
    footerSeparatorMode,
  } = resolveViewDisplaySections({
    layoutOptions,
    onLayoutChange,
    groupByOptions,
    onGroupByChange,
    sortControl,
    toggles,
    densityValue,
    onDensityChange,
    widthControl,
    cardOpenModeControl,
    extraContent,
    footerActions,
  });
  if (isEmpty) return null;

  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label={resolvedAriaLabel}
            className="gap-1.5"
            data-testid="view-display-trigger"
            data-touch-expand="true"
            size={compact ? "icon-sm" : "sm"}
            title={triggerTitle ?? resolvedAriaLabel}
            variant="ghost"
          />
        }
      >
        <SlidersHorizontalIcon />
        {!compact ? <span>{t("display.triggerLabel")}</span> : null}
      </PopoverTrigger>
      <PopoverPopup align="end" className={cn("w-72 p-3", className)} density="flush">
        <div className="flex flex-col gap-3 text-xs">
          {hasLayout && layoutOptions ? (
            <ViewDisplayLayoutSection
              layoutLabel={layoutLabel}
              layoutOptions={layoutOptions}
              layoutValue={layoutValue}
              onLayoutChange={onLayoutChange}
            />
          ) : null}

          {hasGroupBy && groupByOptions && onGroupByChange ? (
            <ViewDisplayGroupBySection
              groupByHint={groupByHint}
              groupByLabel={groupByLabel}
              groupByOptions={groupByOptions}
              groupByValue={groupByValue}
              groupByVariant={groupByVariant}
              onGroupByChange={onGroupByChange}
            />
          ) : null}

          {hasSort && sortControl ? (
            <ViewDisplaySortSection
              hasTopSections={hasLayout || hasGroupBy}
              sortControl={sortControl}
            />
          ) : null}

          <ViewDisplayTogglesAndDensity
            densityValue={densityValue}
            hasTopSections={hasLayout || hasGroupBy || hasSort}
            onDensityChange={onDensityChange}
            toggles={toggles}
            togglesLabel={togglesLabel}
          />
          <ViewDisplayWidthSection hasAboveWidth={hasAboveWidth} widthControl={widthControl} />
          {cardOpenModeControl ? (
            <ViewDisplayCardOpenModeSection
              control={cardOpenModeControl}
              separatorMode={cardOpenModeSeparatorMode}
            />
          ) : null}
          {extraContent}
          {footerActions && footerActions.length > 0 ? (
            <ViewDisplayFooterActions
              footerActions={footerActions}
              separatorMode={footerSeparatorMode}
            />
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
