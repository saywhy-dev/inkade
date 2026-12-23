import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import {
  CalendarIcon,
  CalendarMarkIcon,
  InboxIcon,
  MoonIcon,
  SunIcon,
  type InkadeIconComponent,
} from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { EnumOptionPicker, type EnumOptionItem } from "./EnumOptionPicker.tsx";
import {
  resolveSharedSchedulePreset,
  SHARED_SCHEDULE_PRESET_META,
  type ResolvedSharedSchedulePreset,
  type SharedSchedulePresetId,
} from "./schedule-presets-shared.ts";

const SCHEDULE_PRESET_ICON_META = {
  today: { iconName: "sun", Icon: SunIcon, iconClass: "text-warning-text" },
  tonight: { iconName: "moon", Icon: MoonIcon, iconClass: "text-primary" },
  tomorrow: { iconName: "calendar-mark", Icon: CalendarMarkIcon, iconClass: "text-info-text" },
  this_week: { iconName: "calendar", Icon: CalendarIcon, iconClass: "text-foreground/75" },
  anytime: { iconName: "inbox", Icon: InboxIcon, iconClass: "text-muted-foreground" },
} as const satisfies Record<
  SharedSchedulePresetId,
  { readonly iconName: string; readonly Icon: InkadeIconComponent; readonly iconClass: string }
>;

export interface SchedulePresetPickerProps {
  readonly referenceDate: string;
  readonly value: SharedSchedulePresetId | null;
  readonly presetIds?: readonly SharedSchedulePresetId[] | undefined;
  readonly onSelect: (preset: SharedSchedulePresetId, resolved: ResolvedSharedSchedulePreset) => void;
  readonly trigger?: React.ReactElement | undefined;
  readonly ariaLabel?: string | undefined;
  readonly testId?: string | undefined;
  readonly size?: "xs" | "sm" | undefined;
  readonly variant?: "outline" | "secondary" | "ghost" | undefined;
  readonly className?: string | undefined;
  readonly popupClassName?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly side?: "top" | "bottom" | "left" | "right" | undefined;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
}

/**
 * Shared short-list schedule preset picker (`searchMode="never"`) backed by `EnumOptionPicker`
 * and `SHARED_SCHEDULE_PRESET_META`. Never hardcodes button heights over `Button size`.
 */
export function SchedulePresetPicker({
  referenceDate,
  value,
  presetIds,
  onSelect,
  trigger,
  ariaLabel,
  testId,
  size = "xs",
  variant = "outline",
  className,
  popupClassName,
  disabled = false,
  align = "start",
  side = "bottom",
  open,
  onOpenChange,
}: SchedulePresetPickerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const options = useMemo<readonly EnumOptionItem<SharedSchedulePresetId>[]>(() => {
    const allowed = presetIds ? new Set(presetIds) : null;
    return SHARED_SCHEDULE_PRESET_META.filter((item) => !allowed || allowed.has(item.id)).map((item) => {
      const resolved = resolveSharedSchedulePreset(item.id, referenceDate);
      const { iconName, Icon, iconClass } = SCHEDULE_PRESET_ICON_META[item.id];
      return {
        value: item.id,
        label: t(item.labelKey),
        description: resolved.scheduledDate ?? undefined,
        leading: (
          <Icon
            aria-hidden="true"
            className={cn("size-3.5 shrink-0", iconClass)}
            data-preset-icon={iconName}
          />
        ),
        dataAttributes: { "data-schedule-preset": item.id },
      };
    });
  }, [presetIds, referenceDate, t]);

  return (
    <EnumOptionPicker<SharedSchedulePresetId>
      align={align}
      ariaLabel={ariaLabel ?? t("tasks.scheduleSectionTitle")}
      className={className}
      disabled={disabled}
      onChange={(preset) => onSelect(preset, resolveSharedSchedulePreset(preset, referenceDate))}
      onOpenChange={onOpenChange}
      open={open}
      options={options}
      popupClassName={popupClassName ?? "w-52"}
      scrollable={false}
      searchMode="never"
      side={side}
      size={size}
      testId={testId}
      trigger={trigger}
      value={value}
      variant={variant}
    />
  );
}
