import { todayLocalDateString, type DocumentId, type WorkspaceTaskItem } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeTasks,
  useLocalFirstMarkdownTaskPatch,
  useLocalFirstOutlineBatch,
} from "@inkade/sdk/react";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { CheckIcon } from "@solar-icons/react-native/linear/check";
import React, { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { NativeInlineMarkdown } from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveDailyTaskDateBadge, selectDailyFocusTasks } from "./daily-helpers.ts";

export interface DailyFocusTasksCardProps {
  readonly selectedDate: string;
  readonly todayDate?: string | undefined;
  readonly onOpenTasks: () => void;
  readonly onOpenDocument: (documentId: DocumentId) => void;
}

export function DailyFocusTasksCard({
  selectedDate,
  todayDate,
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

  const tasksQuery = useInkadeTasks({ status: "open", limit: 60 });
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

  return (
    <View style={styles.section}>
      <View
        style={[
          styles.headerRow,
          { borderBottomColor: theme.colors.hairline },
        ]}
      >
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
            {t("mobile.daily.focusTasks")}
          </Text>
          {focusTasks.length > 0 ? (
            <Text
              maxFontSizeMultiplier={1.2}
              style={[
                styles.countText,
                theme.typography.tabularNums,
                { color: theme.colors.mutedForeground },
              ]}
            >
              {String(focusTasks.length)}
            </Text>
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
              const checkBorderColor = isChecked
                ? theme.colors.actionTint
                : theme.colors.checkboxBorder;

              return (
                <View key={taskKey} style={styles.taskRow}>
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityLabel={t("tasks.toggleTaskAria", {
                      title: item.node.contentText || item.node.contentMarkdown,
                    })}
                    accessibilityState={{ checked: isChecked }}
                    onPress={() => void handleToggleTask(item)}
                    style={({ pressed }) => [
                      styles.checkboxBtn,
                      pressed ? { opacity: 0.72 } : undefined,
                    ]}
                  >
                    <View
                      style={[
                        styles.checkCircle,
                        {
                          borderColor: checkBorderColor,
                          backgroundColor: isChecked ? theme.colors.actionTint : "transparent",
                        },
                      ]}
                    >
                      {isChecked ? (
                        <CheckIcon size={12} color={theme.colors.actionTintOnSolid} />
                      ) : null}
                    </View>
                  </Pressable>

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
                      <Text
                        numberOfLines={1}
                        maxFontSizeMultiplier={1.15}
                        style={[
                          styles.dateFlagText,
                          theme.typography.tabularNums,
                          {
                            color:
                              dateBadge.tone === "todayFlag"
                                ? theme.colors.todayFlag
                                : theme.colors.mutedForeground,
                          },
                        ]}
                      >
                        {dateBadge.text}
                      </Text>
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
    minHeight: 40,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerToggle: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 40,
  },
  headerTitle: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
    letterSpacing: 0.1,
  },
  countText: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "500",
  },
  allTasksBtn: {
    minHeight: 40,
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
    paddingTop: 4,
  },
  emptyText: {
    paddingVertical: 12,
    fontSize: 14.5,
    lineHeight: 20,
  },
  taskRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    minHeight: 48,
  },
  checkboxBtn: {
    width: 48,
    height: 48,
    marginLeft: -14,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  checkCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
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
  dateFlagText: {
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: "600",
    flexShrink: 0,
    marginTop: 2,
  },
});
