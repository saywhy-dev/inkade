import type { TASKS_QUICK_ADD_PRESETS, TasksQuickAddPreset } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Menu, MenuItem, MenuPopup, MenuTrigger } from "@inkade/ui";
import {
  CalendarIcon,
  ChevronDownIcon,
  InboxIcon,
  MoonIcon,
  SunIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { buildQuickSchedulePresets, type SchedulePresetDescriptor } from "../schedule-presets.ts";

const BULK_EVENING_ICON = <MoonIcon className="size-3.5 text-indigo-500" />;

type BulkSchedulePresetId = Exclude<
  TasksQuickAddPreset,
  typeof TASKS_QUICK_ADD_PRESETS.byKey.Tonight
>;

const BULK_PRESET_ICONS: Readonly<Record<BulkSchedulePresetId, React.ReactElement>> = {
  today: <SunIcon className="size-3.5 text-amber-500" />,
  tomorrow: <CalendarIcon className="size-3.5 text-sky-500" />,
  anytime: <InboxIcon className="size-3.5" />,
};

/** `next_week` is intentionally absent: bulk scheduling stays to the three exact presets. */
function resolveBulkSchedulePresets(todayStr: string) {
  return buildQuickSchedulePresets(todayStr, null).filter(
    (preset): preset is typeof preset & { readonly id: BulkSchedulePresetId } =>
      preset.id !== "next_week",
  );
}

export interface TasksBulkScheduleMenuProps {
  readonly isPending: boolean;
  readonly todayStr: string;
  readonly onSchedulePreset: (preset: SchedulePresetDescriptor) => void;
  readonly onScheduleTonight: () => void;
}

/**
 * Bulk schedule menu. The patch semantics live with the caller so the Anytime minute-clearing
 * contract stays in one place (`buildBulkSchedulePresetPatch`).
 */
export function TasksBulkScheduleMenu({
  isPending,
  todayStr,
  onSchedulePreset,
  onScheduleTonight,
}: TasksBulkScheduleMenuProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const quickPresets = resolveBulkSchedulePresets(todayStr);

  return (
    <Menu>
      <MenuTrigger render={<Button disabled={isPending} size="xs" variant="outline" />}>
        <CalendarIcon className="size-3.5" />
        <span>{t("common.contextSchedule")}</span>
        <ChevronDownIcon className="size-3 opacity-60" />
      </MenuTrigger>
      <MenuPopup align="start">
        {quickPresets.map((preset) => (
          <MenuItem key={preset.id} onClick={() => onSchedulePreset(preset)}>
            {BULK_PRESET_ICONS[preset.id]}
            <span>{t(preset.batchLabelKey)}</span>
          </MenuItem>
        ))}
        <MenuItem onClick={onScheduleTonight}>
          {BULK_EVENING_ICON}
          <span>{t("tasks.whenTonight")}</span>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
