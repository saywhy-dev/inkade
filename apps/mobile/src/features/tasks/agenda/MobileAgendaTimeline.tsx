/**
 * Native touch-first hourly timeline: 06:00–23:00 grid, soft task pills, read-only
 * external meetings, a semantic-red current-time line, and horizontal swipe navigation.
 * Vertical scrolling is a plain RN ScrollView; horizontal paging never traps nested scrolls.
 */
import React, { useCallback, useMemo, useRef } from "react";
import {
  PanResponder,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type ScrollViewInstance,
} from "react-native";
import { useMobileTheme } from "../../../theme/ThemeProvider.tsx";
import {
  AGENDA_DAY_END_MIN,
  AGENDA_HOUR_MARKS,
  agendaMinuteToOffset,
  resolveAgendaSwipeDirection,
} from "./agenda-geometry.ts";
import { formatAgendaMinute } from "./agenda-format.ts";
import type { AgendaProjection } from "./agenda-layout.ts";
import { AgendaDayColumn, AgendaDayHeader } from "./MobileAgendaDayColumn.tsx";

const GUTTER_WIDTH = 44;
const INITIAL_SCROLL_MIN = 8 * 60;
const HOUR_LABELS = AGENDA_HOUR_MARKS.slice(0, -1);

export interface MobileAgendaTimelineProps {
  readonly projection: AgendaProjection;
  readonly locale: string;
  readonly nowMinute: number | null;
  readonly canCreate?: boolean | undefined;
  readonly canWriteTask?: ((taskId: string) => boolean) | undefined;
  readonly onPressTask: (taskId: string) => void;
  readonly onLongPressTask?: ((taskId: string) => void) | undefined;
  readonly onToggleDone: (taskId: string, completed: boolean) => void;
  readonly onCreateAt: (date: string, startMin: number) => void;
  readonly onSwipeRange: (direction: -1 | 1) => void;
}

export function MobileAgendaTimeline({
  projection,
  locale,
  nowMinute,
  canCreate = true,
  canWriteTask,
  onPressTask,
  onLongPressTask,
  onToggleDone,
  onCreateAt,
  onSwipeRange,
}: MobileAgendaTimelineProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const { width } = useWindowDimensions();
  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const didAutoScroll = useRef(false);
  const scrollOffsetRef = useRef<number | null>(null);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) =>
          Math.abs(gesture.dx) > 18 && Math.abs(gesture.dx) > Math.abs(gesture.dy),
        onPanResponderRelease: (_event, gesture) => {
          const direction = resolveAgendaSwipeDirection(gesture.dx);
          if (direction !== 0) onSwipeRange(direction);
        },
      }),
    [onSwipeRange],
  );

  const contentWidth = Math.max(160, width - theme.spacing.screenX * 2);
  const columnsWidth = Math.max(80, contentWidth - GUTTER_WIDTH);
  const columnWidth = columnsWidth / Math.max(1, projection.days.length);
  const timelineHeight = agendaMinuteToOffset(AGENDA_DAY_END_MIN);

  const handleContentSizeChange = useCallback(() => {
    if (didAutoScroll.current) {
      if (scrollOffsetRef.current !== null) {
        scrollRef.current?.scrollTo({ y: scrollOffsetRef.current, animated: false });
      }
      return;
    }
    didAutoScroll.current = true;
    scrollRef.current?.scrollTo({
      y: Math.max(0, agendaMinuteToOffset(INITIAL_SCROLL_MIN) - 8),
      animated: false,
    });
  }, []);

  return (
    <View style={styles.root}>
      <View
        style={[
          styles.headerRow,
          { paddingHorizontal: theme.spacing.screenX, borderBottomColor: theme.colors.hairline },
        ]}
      >
        <View style={{ width: GUTTER_WIDTH }} />
        {projection.days.map((day) => (
          <AgendaDayHeader key={day.date} day={day} locale={locale} width={columnWidth} />
        ))}
      </View>
      <ScrollView
        ref={scrollRef}
        showsVerticalScrollIndicator={false}
        onContentSizeChange={handleContentSizeChange}
        onScroll={(event) => {
          scrollOffsetRef.current = event.nativeEvent.contentOffset.y;
        }}
        scrollEventThrottle={16}
        contentContainerStyle={styles.scrollContent}
        {...panResponder.panHandlers}
      >
        <View
          style={[
            styles.grid,
            { height: timelineHeight, paddingHorizontal: theme.spacing.screenX },
          ]}
        >
          <View style={[styles.gutter, { width: GUTTER_WIDTH, height: timelineHeight }]}>
            {HOUR_LABELS.map((hour) => (
              <Text
                key={`label-${hour}`}
                numberOfLines={1}
                maxFontSizeMultiplier={1.1}
                style={[
                  styles.hourLabel,
                  {
                    top: Math.max(0, agendaMinuteToOffset(hour * 60) - 6),
                    color: theme.colors.mutedForeground,
                  },
                ]}
              >
                {formatAgendaMinute(hour * 60)}
              </Text>
            ))}
          </View>
          <View style={[styles.columns, { width: columnsWidth, height: timelineHeight }]}>
            {AGENDA_HOUR_MARKS.map((hour) => (
              <View
                key={`rule-${hour}`}
                pointerEvents="none"
                style={[
                  styles.hourRule,
                  {
                    top: agendaMinuteToOffset(hour * 60),
                    backgroundColor: theme.colors.hairline,
                  },
                ]}
              />
            ))}
            {projection.days.map((day) => (
              <AgendaDayColumn
                key={day.date}
                day={day}
                columnWidth={columnWidth}
                nowMinute={nowMinute}
                canCreate={canCreate}
                canWriteTask={canWriteTask}
                onPressTask={onPressTask}
                onLongPressTask={onLongPressTask}
                onToggleDone={onToggleDone}
                onCreateAt={onCreateAt}
              />
            ))}
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    paddingBottom: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  scrollContent: { paddingBottom: 110 },
  grid: { flexDirection: "row" },
  gutter: { position: "relative" },
  hourLabel: {
    position: "absolute",
    right: 6,
    fontSize: 9.5,
    lineHeight: 12,
    fontVariant: ["tabular-nums"],
  },
  columns: { position: "relative", flexDirection: "row", overflow: "hidden" },
  hourRule: {
    position: "absolute",
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
  },
});
