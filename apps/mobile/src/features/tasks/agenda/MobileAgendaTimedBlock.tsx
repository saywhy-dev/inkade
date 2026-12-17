/**
 * One absolutely-positioned Agenda pill. Owned tasks get a soft tinted surface with a
 * hairline border, priority dot, inline completion affordance and time range; external
 * meetings use a dashed read-only treatment with a lock badge. No left-edge colour stripe.
 */
import { DEFAULT_ROW_GESTURE_CONTRACT } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CheckIcon } from "@solar-icons/react-native/linear/check";
import { LockIcon } from "@solar-icons/react-native/linear/lock";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../../theme/tokens.ts";
import { AGENDA_MIN_BLOCK_HEIGHT } from "./agenda-geometry.ts";
import { formatAgendaMinute, formatAgendaTimeRange } from "./agenda-format.ts";
import type { AgendaTimedEntry } from "./agenda-entries.ts";
import {
  resolveAgendaExternalAccent,
  resolveAgendaTaskAccent,
  withAlpha,
} from "./agenda-palette.ts";

export interface MobileAgendaTimedBlockProps {
  readonly entry: AgendaTimedEntry;
  readonly laneLeft: number;
  readonly laneWidth: number;
  readonly canWriteTask?: ((taskId: string) => boolean) | undefined;
  readonly onPressTask: (taskId: string) => void;
  readonly onLongPressTask?: ((taskId: string) => void) | undefined;
  readonly onToggleDone: (taskId: string, completed: boolean) => void;
}

function resolveAccent(entry: AgendaTimedEntry, theme: MobileTheme): string {
  if (entry.kind === "external") return resolveAgendaExternalAccent(entry.color, theme);
  if (!entry.priority) return theme.colors.statusIconForeground;
  return resolveAgendaTaskAccent(entry.priority, entry.completed, theme);
}

function TaskDoneToggle({
  entry,
  accent,
  disabled,
  theme,
  onToggleDone,
}: {
  readonly entry: AgendaTimedEntry;
  readonly accent: string;
  readonly disabled: boolean;
  readonly theme: MobileTheme;
  readonly onToggleDone: (taskId: string, completed: boolean) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const taskId = entry.taskId;
  if (!taskId) return null;
  return (
    <Pressable
      testID={`agenda-task-check-${taskId}`}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: entry.completed, disabled }}
      accessibilityLabel={t("mobile.agenda.toggleDone", { title: entry.title })}
      disabled={disabled}
      hitSlop={8}
      onPress={() => onToggleDone(taskId, entry.completed)}
      style={[styles.checkColumn, disabled ? { opacity: 0.45 } : undefined]}
    >
      <View
        style={[
          styles.checkBox,
          {
            borderColor: withAlpha(accent, entry.completed ? 0.9 : 0.55),
            backgroundColor: entry.completed ? accent : "transparent",
          },
        ]}
      >
        {entry.completed ? <CheckIcon size={9} color={theme.colors.canvas} /> : null}
      </View>
    </Pressable>
  );
}

export function MobileAgendaTimedBlock({
  entry,
  laneLeft,
  laneWidth,
  canWriteTask,
  onPressTask,
  onLongPressTask,
  onToggleDone,
}: MobileAgendaTimedBlockProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const accent = resolveAccent(entry, theme);
  const height = Math.max(AGENDA_MIN_BLOCK_HEIGHT, entry.height - 2);
  const showRange = height >= 46;
  const showCalendar = entry.kind === "external" && height >= 62;
  const titleLines = height >= 62 ? 2 : 1;
  const timeLabel = showRange
    ? formatAgendaTimeRange(t, entry.startMin, entry.endMin)
    : formatAgendaMinute(entry.startMin);
  const background = withAlpha(accent, entry.completed ? 0.06 : 0.13);
  const border = withAlpha(accent, entry.completed ? 0.2 : 0.34);
  const taskId = entry.taskId;
  const canWrite = taskId ? (canWriteTask?.(taskId) ?? true) : false;

  const content = (
    <>
      <View style={styles.titleRow}>
        {entry.kind === "external" ? (
          <LockIcon size={10} color={theme.colors.mutedForeground} />
        ) : (
          <View style={[styles.priorityDot, { backgroundColor: accent }]} />
        )}
        <Text
          numberOfLines={titleLines}
          maxFontSizeMultiplier={1.2}
          style={[
            styles.title,
            {
              color: entry.completed ? theme.colors.mutedForeground : theme.colors.foreground,
              textDecorationLine: entry.completed ? "line-through" : "none",
            },
          ]}
        >
          {entry.title}
        </Text>
      </View>
      {height >= 34 ? (
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.15}
          style={[styles.time, { color: theme.colors.mutedForeground }]}
        >
          {timeLabel}
        </Text>
      ) : null}
      {showCalendar && entry.calendarName ? (
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.15}
          style={[styles.calendar, { color: theme.colors.mutedForeground }]}
        >
          {entry.calendarName}
        </Text>
      ) : null}
    </>
  );

  return (
    <View
      style={[
        styles.block,
        {
          top: entry.top + 1,
          height,
          left: laneLeft,
          width: Math.max(30, laneWidth - 3),
          backgroundColor: background,
          borderColor: border,
          borderRadius: theme.radii.control,
          borderStyle: entry.kind === "external" ? "dashed" : "solid",
          opacity: entry.completed ? 0.82 : 1,
        },
      ]}
    >
      {taskId ? (
        <TaskDoneToggle
          entry={entry}
          accent={accent}
          disabled={!canWrite}
          theme={theme}
          onToggleDone={onToggleDone}
        />
      ) : (
        <View style={styles.externalLock} accessibilityLabel={t("mobile.agenda.externalReadOnly")}>
          <LockIcon size={11} color={theme.colors.mutedForeground} />
        </View>
      )}
      {taskId ? (
        <Pressable
          testID={`agenda-task-block-${taskId}`}
          accessibilityRole="button"
          accessibilityLabel={`${t("mobile.agenda.openTask", { title: entry.title })} · ${timeLabel}`}
          hitSlop={4}
          onPress={() => {
            if (DEFAULT_ROW_GESTURE_CONTRACT.tap === "open_detail") onPressTask(taskId);
          }}
          onLongPress={
            canWrite
              ? () => {
                  if (DEFAULT_ROW_GESTURE_CONTRACT.longPress === "open_quick_actions") {
                    (onLongPressTask ?? onPressTask)(taskId);
                  }
                }
              : undefined
          }
          style={styles.contentPress}
        >
          {content}
        </Pressable>
      ) : (
        <View
          testID={`agenda-event-block-${entry.eventId ?? "unknown"}`}
          accessible
          accessibilityLabel={`${entry.title} · ${timeLabel} · ${t("mobile.agenda.externalReadOnly")}`}
          onStartShouldSetResponder={() => true}
          style={styles.contentPress}
        >
          {content}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  block: {
    position: "absolute",
    flexDirection: "row",
    alignItems: "flex-start",
    borderWidth: 1,
    overflow: "hidden",
    paddingVertical: 2,
  },
  checkColumn: {
    width: 22,
    alignItems: "center",
    paddingTop: 5,
  },
  externalLock: {
    width: 20,
    alignItems: "center",
    paddingTop: 6,
  },
  checkBox: {
    width: 13,
    height: 13,
    borderRadius: 4,
    borderWidth: 1.4,
    alignItems: "center",
    justifyContent: "center",
  },
  contentPress: {
    flex: 1,
    paddingRight: 4,
    paddingTop: 1,
    gap: 1,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 3,
  },
  priorityDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    marginTop: 4.5,
  },
  title: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 14,
    fontWeight: "600",
  },
  time: {
    fontSize: 10,
    lineHeight: 12.5,
    fontVariant: ["tabular-nums"],
  },
  calendar: {
    fontSize: 9.5,
    lineHeight: 12,
  },
});
