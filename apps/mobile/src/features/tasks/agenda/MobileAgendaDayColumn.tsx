/**
 * One day column of the native Agenda grid: dimmed non-working bands, hour tap targets,
 * absolutely positioned task/event pills, and the semantic-red current-time line.
 */
import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../../../theme/ThemeProvider.tsx";
import {
  AGENDA_DAY_END_MIN,
  AGENDA_DAY_START_MIN,
  AGENDA_HOUR_HEIGHT,
  AGENDA_HOUR_MARKS,
  AGENDA_WORK_END_MIN,
  AGENDA_WORK_START_MIN,
  agendaMinuteToOffset,
} from "./agenda-geometry.ts";
import { formatAgendaDayNumber, formatAgendaMinute, formatAgendaWeekday } from "./agenda-format.ts";
import type { AgendaDayBucket } from "./agenda-entries.ts";
import { withAlpha } from "./agenda-palette.ts";
import { MobileAgendaTimedBlock } from "./MobileAgendaTimedBlock.tsx";

const SLOT_HOURS = AGENDA_HOUR_MARKS.slice(0, -1);

export function AgendaDayHeader({
  day,
  locale,
  width,
}: {
  readonly day: AgendaDayBucket;
  readonly locale: string;
  readonly width: number;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  const accent = day.isToday ? theme.colors.actionTint : theme.colors.mutedForeground;
  return (
    <View style={[styles.dayHeader, { width }]}>
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.2}
        style={[styles.dayHeaderWeekday, { color: accent }]}
      >
        {formatAgendaWeekday(day.weekdayIndex, locale)}
      </Text>
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.2}
        style={[
          styles.dayHeaderNumber,
          { color: day.isToday ? theme.colors.actionTint : theme.colors.foreground },
        ]}
      >
        {formatAgendaDayNumber(day.date)}
      </Text>
    </View>
  );
}

function AgendaNowLine({
  minute,
  label,
}: {
  readonly minute: number;
  readonly label: string;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  return (
    <View
      pointerEvents="none"
      accessibilityLabel={label}
      style={[styles.nowLine, { top: agendaMinuteToOffset(minute) }]}
      testID="agenda-now-line"
    >
      <View style={[styles.nowDot, { backgroundColor: theme.colors.destructive }]} />
      <View style={[styles.nowRule, { backgroundColor: theme.colors.destructive }]} />
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.1}
        style={[
          styles.nowPill,
          {
            color: theme.colors.canvas,
            backgroundColor: theme.colors.destructive,
            borderRadius: theme.radii.pill,
          },
        ]}
      >
        {formatAgendaMinute(minute)}
      </Text>
    </View>
  );
}

export function AgendaDayColumn({
  day,
  columnWidth,
  nowMinute,
  canCreate = true,
  canWriteTask,
  onPressTask,
  onLongPressTask,
  onToggleDone,
  onCreateAt,
}: {
  readonly day: AgendaDayBucket;
  readonly columnWidth: number;
  readonly nowMinute: number | null;
  readonly canCreate?: boolean | undefined;
  readonly canWriteTask?: ((taskId: string) => boolean) | undefined;
  readonly onPressTask: (taskId: string) => void;
  readonly onLongPressTask?: ((taskId: string) => void) | undefined;
  readonly onToggleDone: (taskId: string, completed: boolean) => void;
  readonly onCreateAt: (date: string, startMin: number) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const dim = withAlpha(theme.colors.foreground, theme.isDark ? 0.055 : 0.024);
  const laneShare = Math.max(30, columnWidth - 4);
  const workEndOffset = agendaMinuteToOffset(AGENDA_WORK_END_MIN);
  const dayEndOffset = agendaMinuteToOffset(AGENDA_DAY_END_MIN);

  return (
    <View
      testID={`agenda-day-column-${day.date}`}
      style={[styles.dayColumn, { width: columnWidth }]}
    >
      <View
        pointerEvents="none"
        style={[
          styles.dimBand,
          {
            top: agendaMinuteToOffset(AGENDA_DAY_START_MIN),
            height: agendaMinuteToOffset(AGENDA_WORK_START_MIN),
            backgroundColor: dim,
          },
        ]}
      />
      <View
        pointerEvents="none"
        style={[
          styles.dimBand,
          { top: workEndOffset, height: dayEndOffset - workEndOffset, backgroundColor: dim },
        ]}
      />
      {SLOT_HOURS.map((hour) => (
        <Pressable
          key={`slot-${hour}`}
          testID={`agenda-slot-${day.date}-${hour}`}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.agenda.createAt", {
            time: formatAgendaMinute(hour * 60),
          })}
          disabled={!canCreate}
          onPress={() => onCreateAt(day.date, hour * 60)}
          style={[
            styles.slot,
            { top: agendaMinuteToOffset(hour * 60), height: AGENDA_HOUR_HEIGHT },
          ]}
        />
      ))}
      {day.timed.map((entry) => (
        <MobileAgendaTimedBlock
          key={entry.key}
          entry={entry}
          laneLeft={3 + (entry.laneIndex * laneShare) / entry.laneCount}
          laneWidth={laneShare / entry.laneCount}
          canWriteTask={canWriteTask}
          onPressTask={onPressTask}
          onLongPressTask={onLongPressTask}
          onToggleDone={onToggleDone}
        />
      ))}
      {day.isToday && nowMinute !== null ? (
        <AgendaNowLine
          minute={nowMinute}
          label={t("mobile.agenda.nowLabel", { time: formatAgendaMinute(nowMinute) })}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  dayHeader: {
    alignItems: "center",
    gap: 1,
    paddingHorizontal: 2,
  },
  dayHeaderWeekday: {
    fontSize: 10.5,
    lineHeight: 13,
    fontWeight: "600",
    textTransform: "uppercase",
  },
  dayHeaderNumber: {
    fontSize: 15,
    lineHeight: 18,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  dayColumn: { position: "relative", height: "100%" },
  dimBand: { position: "absolute", left: 0, right: 0 },
  slot: { position: "absolute", left: 0, right: 0 },
  nowLine: {
    position: "absolute",
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  nowDot: { width: 6, height: 6, borderRadius: 3 },
  nowRule: { flex: 1, height: 1 },
  nowPill: {
    fontSize: 8.5,
    lineHeight: 11,
    paddingHorizontal: 3,
    fontVariant: ["tabular-nums"],
    overflow: "hidden",
  },
});
