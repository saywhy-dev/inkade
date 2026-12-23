import { defineLiteralSet, TASK_PRIORITIES, type TaskPriority } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  Kbd,
  MenuItem,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import {
  AlertCircleIcon,
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  CheckIcon,
  MinusIcon,
  type InkadeIconComponent,
} from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { TASK_PRIORITY_META } from "../../shared/task-presenters.ts";
import { EnumOptionPicker, type EnumOptionItem } from "./EnumOptionPicker.tsx";

const PRIORITY_ICON_META: Readonly<
  Record<TaskPriority, { readonly iconName: string; readonly Icon: InkadeIconComponent; readonly fallbackClass: string }>
> = {
  [TASK_PRIORITIES.byKey.P1]: { iconName: "alert-circle", Icon: AlertCircleIcon, fallbackClass: "" },
  [TASK_PRIORITIES.byKey.P2]: { iconName: "arrow-up", Icon: ArrowUpIcon, fallbackClass: "" },
  [TASK_PRIORITIES.byKey.P3]: { iconName: "arrow-right", Icon: ArrowRightIcon, fallbackClass: "" },
  [TASK_PRIORITIES.byKey.P4]: { iconName: "arrow-down", Icon: ArrowDownIcon, fallbackClass: "" },
  [TASK_PRIORITIES.byKey.None]: { iconName: "minus", Icon: MinusIcon, fallbackClass: "text-muted-foreground/60" },
};

function TaskPriorityGlyph({
  priority,
  iconClass,
}: {
  readonly priority: TaskPriority;
  readonly iconClass: string;
}): React.ReactElement {
  const { iconName, Icon, fallbackClass } = PRIORITY_ICON_META[priority];
  return (
    <Icon
      aria-hidden="true"
      className={cn("size-3.5 shrink-0", iconClass || fallbackClass)}
      data-priority-icon={iconName}
    />
  );
}

export const INLINE_PRIORITY_LAYOUT_MODES = /*#__PURE__*/ defineLiteralSet(["grid", "list"]);
type InlinePriorityLayoutMode = (typeof INLINE_PRIORITY_LAYOUT_MODES.values)[number];

export type TaskPriorityPickerMode =
  | "popover"
  | "inline-buttons"
  | "segmented"
  | "menu-items";

export interface TaskPriorityPickerProps {
  readonly value: TaskPriority;
  readonly onChange: (priority: TaskPriority) => void;
  readonly mode?: TaskPriorityPickerMode | undefined;
  readonly inlineLayout?: InlinePriorityLayoutMode | undefined;
  readonly trigger?: React.ReactElement | undefined;
  readonly anchor?: React.ReactElement | undefined;
  readonly ariaLabel?: string | undefined;
  readonly listAriaLabel?: string | undefined;
  readonly title?: React.ReactNode | undefined;
  readonly testId?: string | undefined;
  readonly listTestId?: string | undefined;
  readonly size?: "xs" | "sm" | undefined;
  readonly variant?: "outline" | "secondary" | "ghost" | undefined;
  readonly className?: string | undefined;
  readonly popupClassName?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly side?: "top" | "bottom" | "left" | "right" | undefined;
  readonly sideOffset?: number | undefined;
  readonly searchMode?: "always" | "auto" | "never" | undefined;
  readonly scrollable?: boolean | undefined;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly onEscape?: (() => void) | undefined;
  readonly onPopupClick?: ((event: React.MouseEvent<HTMLElement>) => void) | undefined;
}

/**
 * Canonical TaskPriority selector consuming `TASK_PRIORITY_META` and `EnumOptionPicker`.
 * Supports `"popover"`, `"inline-buttons"`, `"segmented"`, and `"menu-items"` modes from one source.
 */
export function TaskPriorityPicker({
  value,
  onChange,
  mode = "popover",
  inlineLayout = "grid",
  trigger,
  anchor,
  ariaLabel,
  listAriaLabel,
  title,
  testId,
  listTestId,
  size = "xs",
  variant = "outline",
  className,
  popupClassName,
  disabled = false,
  align = "start",
  side = "bottom",
  sideOffset = 4,
  searchMode = "never",
  scrollable = false,
  open,
  onOpenChange,
  onEscape,
  onPopupClick,
}: TaskPriorityPickerProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const options = useMemo<readonly EnumOptionItem<TaskPriority>[]>(
    () =>
      TASK_PRIORITY_META.map((meta) => ({
        value: meta.priority,
        label: t(meta.labelKey),
        keywords: `${meta.priority} ${meta.shortcut} ${t(meta.shortLabelKey)}`,
        leading: <TaskPriorityGlyph iconClass={meta.iconClass} priority={meta.priority} />,
        shortcut: meta.shortcut,
        dataAttributes: { "data-priority-option": meta.priority },
      })),
    [t],
  );

  if (mode === "inline-buttons") {
    const isGrid = inlineLayout === INLINE_PRIORITY_LAYOUT_MODES.byKey.Grid;
    return (
      <div
        className={isGrid ? "grid grid-cols-5 gap-1" : "flex flex-col gap-0.5"}
        data-testid={testId}
      >
        {TASK_PRIORITY_META.map((meta) => {
          const active = value === meta.priority;
          const fullLabel = t(meta.labelKey);
          const shortLabel = t(meta.shortLabelKey);
          const semanticLabel = meta.semanticKey ? t(meta.semanticKey) : null;
          return (
            <Button
              aria-label={fullLabel}
              className={
                isGrid
                  ? "h-auto flex-col gap-0.5 px-1 py-1 text-[11px]"
                  : "justify-start gap-2 text-xs"
              }
              data-priority-option={meta.priority}
              disabled={disabled}
              key={meta.priority}
              onClick={() => onChange(meta.priority)}
              size="xs"
              title={fullLabel}
              type="button"
              variant={active ? "secondary" : "ghost"}
            >
              {isGrid ? (
                <>
                  <span className="inline-flex items-center gap-1">
                    <TaskPriorityGlyph iconClass={meta.iconClass} priority={meta.priority} />
                    <span className="truncate font-medium">{shortLabel}</span>
                  </span>
                  {semanticLabel ? (
                    <span className="max-w-full truncate text-[11px] leading-none text-muted-foreground">
                      {semanticLabel}
                    </span>
                  ) : null}
                </>
              ) : (
                <>
                  <TaskPriorityGlyph iconClass={meta.iconClass} priority={meta.priority} />
                  <span className="truncate">{shortLabel}</span>
                </>
              )}
            </Button>
          );
        })}
      </div>
    );
  }

  if (mode === "segmented") {
    return (
      <SegmentedControl
        aria-label={ariaLabel ?? t("tasks.priorityLabel")}
        className={className}
        data-testid={testId}
        size="sm"
      >
        {TASK_PRIORITY_META.map((meta) => (
          <SegmentedControlItem
            aria-label={t(meta.labelKey)}
            data-priority-option={meta.priority}
            disabled={disabled}
            key={meta.priority}
            onClick={() => onChange(meta.priority)}
            pressed={value === meta.priority}
            title={t(meta.labelKey)}
          >
            <TaskPriorityGlyph iconClass={meta.iconClass} priority={meta.priority} />
            <span>{t(meta.shortLabelKey)}</span>
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    );
  }

  if (mode === "menu-items") {
    return (
      <>
        {TASK_PRIORITY_META.map((meta) => {
          const selected = value === meta.priority;
          return (
            <MenuItem
              data-priority-option={meta.priority}
              disabled={disabled}
              key={meta.priority}
              onClick={() => onChange(meta.priority)}
            >
              <TaskPriorityGlyph iconClass={meta.iconClass} priority={meta.priority} />
              <span className="min-w-0 flex-1 truncate">{t(meta.labelKey)}</span>
              {selected ? <CheckIcon className="size-3.5 shrink-0 text-primary" /> : null}
              <Kbd aria-hidden="true" className="shrink-0 font-mono text-[11px] text-muted-foreground/80">
                {meta.shortcut}
              </Kbd>
            </MenuItem>
          );
        })}
      </>
    );
  }

  return (
    <EnumOptionPicker<TaskPriority>
      align={align}
      anchor={anchor}
      ariaLabel={ariaLabel ?? t("tasks.priorityLabel")}
      className={className}
      disabled={disabled}
      listAriaLabel={
        listAriaLabel ??
        (typeof title === "string" ? title : undefined) ??
        t("tasks.priorityPickerTitle")
      }
      listTestId={listTestId}
      onChange={onChange}
      onEscape={onEscape}
      onOpenChange={onOpenChange}
      onPopupClick={onPopupClick}
      open={open}
      options={options}
      popupClassName={popupClassName ?? "w-56"}
      scrollable={scrollable}
      searchMode={searchMode}
      searchThreshold={7}
      side={side}
      sideOffset={sideOffset}
      size={size}
      testId={testId}
      title={title}
      trigger={trigger}
      value={value}
      variant={variant}
    />
  );
}
