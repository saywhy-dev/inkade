import { todayLocalDateString, type DocumentId, type WorkspaceTaskItem } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeTasks,
  useLocalFirstMarkdownTaskPatch,
  useLocalFirstOutlineBatch,
} from "@inkade/sdk/react";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import React, { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Circle, Svg } from "react-native-svg";
import {
  MobileTaskCheckbox,
  NativeInlineMarkdown,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  computeDailyFocusProgress,
  resolveDailyTaskDateBadge,
  selectDailyFocusTasks,
} from "./daily-helpers.ts";

const PROGRESS_RING_SIZE = 16;
const PROGRESS_RING_STROKE = 2;
const PROGRESS_RING_RADIUS = (PROGRESS_RING_SIZE - PROGRESS_RING_STROKE) / 2;
const PROGRESS_RING_CIRCUMFERENCE = 2 * Math.PI * PROGRESS_RING_RADIUS;

export interface DailyFocusTasksCardProps {
  readonly selectedDate: string;
  readonly todayDate?: string | undefined;
  readonly isViewingToday?: boolean | undefined;
  readonly onOpenTasks: () => void;
  readonly onOpenDocument: (documentId: DocumentId) => void;
}

export function DailyFocusTasksCard({
  selectedDate,
  todayDate,
  isViewingToday = true,
  onOpenTasks,
  onOpenDocument,
}: DailyFocusTasksCardProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const locale = i18n.language || "en-US";
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const [expanded, setExpanded] = useState(true);
  const [optimisticDoneIds, setOptimisticDoneIds] = useState<ReadonlySet<string>>(() => new Set());

  const tasksQuery = useInkadeTasks({ status: "all", limit: 300 });
  const markdownTaskPatch = useLocalFirstMarkdownTaskPatch();
  const outlineBatch = useLocalFirstOutlineBatch();
  const resolvedToday = useMemo(() => todayDate ?? todayLocalDateString(), [todayDate]);

  const dateLabels = useMemo(
    () => ({
      today: t("mobile.daily.today"),
      yesterday: t("mobile.daily.yesterday"),
      tomorrow: t("mobile.daily.tomorrow"),
    }),
    [t],
  );

  const focusTasks = useMemo(
    () => selectDailyFocusTasks(tasksQuery.data ?? [], selectedDate, 5),
    [selectedDate, tasksQuery.data],
  );
  const focusProgress = useMemo(
    () => computeDailyFocusProgress(tasksQuery.data ?? [], selectedDate, optimisticDoneIds),
    [optimisticDoneIds, selectedDate, tasksQuery.data],
  );

  const handleToggleTask = async (item: WorkspaceTaskItem): Promise<void> => {
    const taskKey = item.taskId ?? item.node.id;
    const currentlyChecked = item.node.checked === true || optimisticDoneIds.has(taskKey);
    const nextChecked = !currentlyChecked;

    void triggerOutcomeHaptic(hapticsEnabled, "success");
    setOptimisticDoneIds((prev) => {
      const next = new Set(prev);
      if (nextChecked) {
        next.add(taskKey);
      } else {
        next.delete(taskKey);
      }
      return next;
    });

    try {
      const isMarkdownTask =
        item.sourceEngine === "markdown" ||
        (item.document.kind !== undefined && item.document.kind !== "outline");

      if (isMarkdownTask) {
        await markdownTaskPatch.mutateAsync({
          documentId: item.document.id,
          selector: {
            blockKey: item.blockKey ?? item.node.id,
            title: item.node.contentText || item.node.contentMarkdown,
            ...(item.lineIndex !== undefined && item.lineIndex !== null
              ? { lineIndex: item.lineIndex }
              : {}),
          },
          patch: { completed: nextChecked, checked: nextChecked },
          ...(item.taskId ? { taskId: item.taskId } : {}),
        });
      } else {
        await outlineBatch.mutateAsync({
          documentId: item.document.id,
          ...(item.document.dailyDate ? { dailyDate: item.document.dailyDate } : {}),
          operations: [
            {
              op: "update",
              nodeId: item.node.id,
              checked: nextChecked,
            },
          ],
        });
      }
      void tasksQuery.refetch();
    } catch (error) {
      setOptimisticDoneIds((prev) => {
        const next = new Set(prev);
        if (currentlyChecked) {
          next.add(taskKey);
        } else {
          next.delete(taskKey);
        }
        return next;
      });
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    }
  };

  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;
  const ringTrackColor = theme.isDark
    ? "rgba(255, 255, 255, 0.28)"
    : "rgba(15, 23, 42, 0.10)";
  const ringStrokeColor =
    focusProgress.completed >= focusProgress.total && focusProgress.total > 0
      ? theme.colors.success
      : theme.colors.actionTint;
  const ringDashOffset = PROGRESS_RING_CIRCUMFERENCE * (1 - focusProgress.ratio);

  return (
    <View style={styles.section}>
      <View style={styles.headerRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("daily.toggleTodosAria")}
          accessibilityState={{ expanded }}
          hitSlop={4}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            setExpanded((prev) => !prev);
          }}
          style={({ pressed }) => [
            styles.headerToggle,
            pressed ? { opacity: 0.7 } : undefined,
          ]}
        >
          <Text
            maxFontSizeMultiplier={1.25}
            style={[styles.headerTitle, { color: theme.colors.mutedForeground }]}
          >
            {isViewingToday ? t("mobile.daily.focusTasks") : t("mobile.daily.dayFocusTasks")}
          </Text>
          {focusProgress.total > 0 ? (
            <View testID="daily-focus-progress-ring" style={styles.progressWrap}>
              <Svg width={PROGRESS_RING_SIZE} height={PROGRESS_RING_SIZE}>
                <Circle
                  cx={PROGRESS_RING_SIZE / 2}
                  cy={PROGRESS_RING_SIZE / 2}
                  r={PROGRESS_RING_RADIUS}
                  stroke={ringTrackColor}
                  strokeWidth={PROGRESS_RING_STROKE}
                  fill="none"
                />
                {focusProgress.ratio > 0 ? (
                  <Circle
                    cx={PROGRESS_RING_SIZE / 2}
                    cy={PROGRESS_RING_SIZE / 2}
                    r={PROGRESS_RING_RADIUS}
                    stroke={ringStrokeColor}
                    strokeWidth={PROGRESS_RING_STROKE}
                    strokeDasharray={PROGRESS_RING_CIRCUMFERENCE}
                    strokeDashoffset={ringDashOffset}
                    strokeLinecap="round"
                    rotation={-90}
                    origin={`${PROGRESS_RING_SIZE / 2}, ${PROGRESS_RING_SIZE / 2}`}
                    fill="none"
                  />
                ) : null}
              </Svg>
              <Text
                maxFontSizeMultiplier={1.2}
                style={[
                  styles.countText,
                  theme.typography.tabularNums,
                  { color: theme.colors.mutedForeground },
                ]}
              >
                {`${focusProgress.completed}/${focusProgress.total}`}
              </Text>
            </View>
          ) : null}
          {expanded ? (
            <AltArrowDownIcon size={14} color={theme.colors.statusIconForeground} />
          ) : (
            <AltArrowRightIcon size={14} color={theme.colors.statusIconForeground} />
          )}
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("mobile.library.viewTasks")}
          hitSlop={6}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onOpenTasks();
          }}
          style={({ pressed }) => [
            styles.allTasksBtn,
            pressed ? { opacity: 0.72, transform: [{ scale: pressScale }] } : undefined,
          ]}
        >
          <Text
            maxFontSizeMultiplier={1.25}
            style={[styles.allTasksText, { color: theme.colors.actionTint }]}
          >
            {t("mobile.library.viewTasks")}
          </Text>
        </Pressable>
      </View>

      {expanded ? (
        <View style={styles.listWrap}>
          {focusTasks.length === 0 ? (
            <Text style={[styles.emptyText, { color: theme.colors.mutedForeground }]}>
              {t("mobile.daily.noTasksToday")}
            </Text>
          ) : (
            focusTasks.map((item) => {
              const taskKey = item.taskId ?? item.node.id;
              const isChecked = item.node.checked === true || optimisticDoneIds.has(taskKey);
              const dateBadge = resolveDailyTaskDateBadge({
                dueDate: item.node.dueDate,
                scheduledDate: item.node.scheduledDate,
                todayDate: resolvedToday,
                isChecked,
                locale,
                labels: dateLabels,
              });
              const showDocSource =
                !item.document.dailyDate && item.document.title.trim().length > 0;
              const isTodayFlag = dateBadge?.tone === "todayFlag";

              return (
                <View key={taskKey} style={styles.taskRow}>
                  <MobileTaskCheckbox
                    checked={isChecked}
                    overdue={isTodayFlag}
                    accessibilityLabel={t("tasks.toggleTaskAria", {
                      title: item.node.contentText || item.node.contentMarkdown,
                    })}
                    onPress={() => void handleToggleTask(item)}
                    style={styles.checkboxLead}
                  />

                  <Pressable
                    accessibilityRole="button"
                    onPress={() => onOpenDocument(item.document.id)}
                    style={({ pressed }) => [
                      styles.taskBody,
                      pressed ? { opacity: 0.72 } : undefined,
                    ]}
                  >
                    <View style={styles.taskBodyContent}>
                      <NativeInlineMarkdown
                        text={item.node.contentMarkdown || item.node.contentText}
                        variant="row"
                        numberOfLines={2}
                        muted={isChecked}
                        color={isChecked ? theme.colors.mutedForeground : theme.colors.foreground}
                        style={isChecked ? styles.checkedTitle : undefined}
                      />
                      {showDocSource ? (
                        <Text
                          numberOfLines={1}
                          maxFontSizeMultiplier={1.2}
                          style={[styles.taskSource, { color: theme.colors.mutedForeground }]}
                        >
                          {item.document.title}
                        </Text>
                      ) : null}
                    </View>

                    {dateBadge ? (
                      <View style={styles.dateBadgeRow}>
                        {isTodayFlag ? (
                          <View
                            style={[
                              styles.dateUrgencyDot,
                              { backgroundColor: theme.colors.todayFlag },
                            ]}
                          />
                        ) : null}
                        <Text
                          numberOfLines={1}
                          maxFontSizeMultiplier={1.15}
                          style={[
                            styles.dateFlagText,
                            theme.typography.tabularNums,
                            {
                              color: isTodayFlag
                                ? theme.colors.todayFlag
                                : theme.colors.mutedForeground,
                            },
                          ]}
                        >
                          {dateBadge.text}
                        </Text>
                      </View>
                    ) : null}
                  </Pressable>
                </View>
              );
            })
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: 2,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 36,
  },
  headerToggle: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    minHeight: 36,
  },
  headerTitle: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
    letterSpacing: 0.1,
  },
  progressWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  countText: {
    fontSize: 12.5,
    lineHeight: 16,
    fontWeight: "600",
  },
  allTasksBtn: {
    minHeight: 36,
    minWidth: 44,
    paddingLeft: 8,
    alignItems: "flex-end",
    justifyContent: "center",
  },
  allTasksText: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
  },
  listWrap: {
    paddingTop: 6,
  },
  emptyText: {
    paddingVertical: 10,
    fontSize: 14.5,
    lineHeight: 20,
  },
  taskRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    minHeight: 48,
  },
  checkboxLead: {
    marginLeft: -14,
  },
  taskBody: {
    flex: 1,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 11,
  },
  taskBodyContent: {
    flex: 1,
    gap: 2,
  },
  checkedTitle: {
    textDecorationLine: "line-through",
    opacity: 0.72,
  },
  taskSource: {
    fontSize: 12.5,
    lineHeight: 17,
  },
  dateBadgeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexShrink: 0,
    marginTop: 2,
  },
  dateUrgencyDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  dateFlagText: {
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: "600",
  },
});
