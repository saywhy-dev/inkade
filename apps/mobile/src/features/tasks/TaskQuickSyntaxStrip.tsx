import {
  formatScheduledStartMin,
  TASK_PRIORITIES,
  type TaskPriority,
  type TaskRecurrencePreset,
  type TaskScheduleSlot,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { MobileChip } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveTaskPriorityLabelKey } from "./task-helpers.ts";
import {
  isQuickSyntaxScheduleSlot,
  type TaskQuickSyntaxChip,
} from "./task-quick-syntax.ts";

type Translate = ReturnType<typeof useInkadeTranslation>["t"];

type SlotLabelKey = "tasks.slotMorning" | "tasks.slotAfternoon" | "tasks.slotEvening";

type RecurrenceLabelKey =
  | "tasks.recurrenceDaily"
  | "tasks.recurrenceWeekdays"
  | "tasks.recurrenceWeekly"
  | "tasks.recurrenceMonthly";

const SLOT_LABEL_KEYS: Readonly<Record<TaskScheduleSlot, SlotLabelKey>> = {
  morning: "tasks.slotMorning",
  afternoon: "tasks.slotAfternoon",
  evening: "tasks.slotEvening",
};

const RECURRENCE_PRESET_KEYS: Readonly<Record<TaskRecurrencePreset, RecurrenceLabelKey>> = {
  daily: "tasks.recurrenceDaily",
  weekdays: "tasks.recurrenceWeekdays",
  weekly: "tasks.recurrenceWeekly",
  monthly: "tasks.recurrenceMonthly",
};

function isTaskPriority(value: unknown): value is TaskPriority {
  return typeof value === "string" && (TASK_PRIORITIES.values as readonly string[]).includes(value);
}

function resolveRecurrenceLabelKey(rule: string): RecurrenceLabelKey | null {
  switch (rule.toLowerCase()) {
    case "daily":
      return RECURRENCE_PRESET_KEYS.daily;
    case "weekdays":
      return RECURRENCE_PRESET_KEYS.weekdays;
    case "weekly":
      return RECURRENCE_PRESET_KEYS.weekly;
    case "monthly":
      return RECURRENCE_PRESET_KEYS.monthly;
    default:
      return null;
  }
}

function formatQuickSyntaxDuration(durationMin: number, t: Translate): string {
  if (durationMin >= 60 && durationMin % 30 === 0) {
    return t("tasks.durationHours", { hours: Number((durationMin / 60).toFixed(1)) });
  }
  return t("tasks.durationMinutes", { minutes: durationMin });
}

function resolveQuickSyntaxDateText(
  isoDate: string,
  todayIso: string,
  tomorrowIso: string,
  t: Translate,
): string {
  if (isoDate === todayIso) return t("mobile.daily.today");
  if (isoDate === tomorrowIso) return t("mobile.daily.tomorrow");
  return isoDate;
}

function resolveChipLabel(
  chip: TaskQuickSyntaxChip,
  todayIso: string,
  tomorrowIso: string,
  t: Translate,
): string {
  switch (chip.kind) {
    case "priority": {
      const priority = isTaskPriority(chip.value) ? chip.value : null;
      const labelKey = resolveTaskPriorityLabelKey(priority);
      return labelKey ? t(labelKey) : t("tasks.priorityShortNone");
    }
    case "tag":
      return t("mobile.tasks.syntax.tagChip", { tag: String(chip.value ?? "") });
    case "scheduledDate": {
      if (chip.value === null) return t("tasks.anytimeBadge");
      if (typeof chip.value !== "string") return chip.raw;
      return resolveQuickSyntaxDateText(chip.value, todayIso, tomorrowIso, t);
    }
    case "scheduledSlot":
      return isQuickSyntaxScheduleSlot(chip.value) ? t(SLOT_LABEL_KEYS[chip.value]) : chip.raw;
    case "scheduledStartMin":
      return typeof chip.value === "number" ? formatScheduledStartMin(chip.value) : chip.raw;
    case "dueTimeMin":
      return typeof chip.value === "number"
        ? t("mobile.tasks.syntax.dueTimeChip", { time: formatScheduledStartMin(chip.value) })
        : chip.raw;
    case "durationMin":
      return typeof chip.value === "number" ? formatQuickSyntaxDuration(chip.value, t) : chip.raw;
    case "dueDate": {
      if (typeof chip.value !== "string") return chip.raw;
      return t("tasks.dueBadge", {
        date: resolveQuickSyntaxDateText(chip.value, todayIso, tomorrowIso, t),
      });
    }
    case "recurrenceRule": {
      if (typeof chip.value !== "string") return chip.raw;
      const labelKey = resolveRecurrenceLabelKey(chip.value);
      return labelKey ? t(labelKey) : chip.value;
    }
  }
}

export interface TaskQuickSyntaxStripProps {
  readonly chips: readonly TaskQuickSyntaxChip[];
  readonly todayIso: string;
  readonly tomorrowIso: string;
  readonly onDismiss: (tokenId: string) => void;
}

/**
 * Native dismissible preview for parsed quick-syntax. Tapping a chip keeps that phrase
 * verbatim inside the title (the spec's trust-building escape hatch for wrong NLP matches).
 */
export function TaskQuickSyntaxStrip({
  chips,
  todayIso,
  tomorrowIso,
  onDismiss,
}: TaskQuickSyntaxStripProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  if (chips.length === 0) return null;

  const dismissGlyph = t("mobile.tasks.syntax.dismissGlyph");

  return (
    <View style={styles.wrap} testID="task-create-syntax-preview">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.row}>
          {chips.map((chip) => {
            const label = resolveChipLabel(chip, todayIso, tomorrowIso, t);
            return (
              <MobileChip
                key={chip.id}
                testID={`task-create-syntax-chip-${chip.id}`}
                label={`${label} ${dismissGlyph}`}
                accessibilityLabel={t("mobile.tasks.syntax.dismissA11y", { label })}
                onPress={() => onDismiss(chip.id)}
              />
            );
          })}
        </View>
      </ScrollView>
      <Text
        maxFontSizeMultiplier={1.2}
        style={[styles.hint, { color: theme.colors.mutedForeground }]}
      >
        {t("mobile.tasks.syntax.dismissHint")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 8, paddingRight: 12 },
  hint: { fontSize: 12, lineHeight: 16, paddingHorizontal: 2 },
});
