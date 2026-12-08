import type { DocumentId, WorkspaceTaskItem } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeTasks,
  useLocalFirstMarkdownTaskPatch,
  useLocalFirstOutlineBatch,
} from "@inkade/sdk/react";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { CheckIcon } from "@solar-icons/react-native/linear/check";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import React, { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { NativeInlineMarkdown } from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { selectDailyFocusTasks } from "./daily-helpers.ts";

export interface DailyFocusTasksCardProps {
  readonly selectedDate: string;
  readonly onOpenTasks: () => void;
  readonly onOpenDocument: (documentId: DocumentId) => void;
}

export function DailyFocusTasksCard({
  selectedDate,
  onOpenTasks,
  onOpenDocument,
}: DailyFocusTasksCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const [expanded, setExpanded] = useState(true);
  const [optimisticDoneIds, setOptimisticDoneIds] = useState<ReadonlySet<string>>(() => new Set());

  const tasksQuery = useInkadeTasks({ status: "open", limit: 60 });
  const markdownTaskPatch = useLocalFirstMarkdownTaskPatch();
  const outlineBatch = useLocalFirstOutlineBatch();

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

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: theme.colors.card,
          borderColor: theme.colors.border,
          borderWidth: theme.borderWidth,
          borderRadius: theme.radii.card,
        },
      ]}
    >
      <View style={styles.headerRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("daily.toggleTodosAria")}
          accessibilityState={{ expanded }}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            setExpanded((prev) => !prev);
          }}
          style={styles.headerToggle}
        >
          <ChecklistMinimalisticIcon size={18} color={theme.colors.primary} />
          <Text
            maxFontSizeMultiplier={1.3}
            style={[styles.headerTitle, { color: theme.colors.foreground }]}
          >
            {t("mobile.daily.focusTasks")}
          </Text>
          <View
            style={[
              styles.countBadge,
              {
                backgroundColor: theme.colors.subtle,
                borderRadius: theme.radii.pill,
              },
            ]}
          >
            <Text style={[styles.countText, { color: theme.colors.subtleText }]}>
              {String(focusTasks.length)}
            </Text>
          </View>
          {expanded ? (
            <AltArrowDownIcon size={16} color={theme.colors.mutedForeground} />
          ) : (
            <AltArrowRightIcon size={16} color={theme.colors.mutedForeground} />
          )}
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("mobile.library.viewTasks")}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onOpenTasks();
          }}
          style={({ pressed }) => [
            styles.allTasksBtn,
            pressed ? { opacity: 0.7 } : undefined,
          ]}
        >
          <Text style={[styles.allTasksText, { color: theme.colors.primary }]}>
            {t("mobile.library.viewTasks")}
          </Text>
        </Pressable>
      </View>

      {expanded ? (
        <View style={[styles.listWrap, { borderTopColor: theme.colors.border }]}>
          {focusTasks.length === 0 ? (
            <Text style={[styles.emptyText, { color: theme.colors.mutedForeground }]}>
              {t("mobile.daily.noTasksToday")}
            </Text>
          ) : (
            focusTasks.map((item, idx) => {
              const taskKey = item.taskId ?? item.node.id;
              const isChecked = item.node.checked === true || optimisticDoneIds.has(taskKey);
              const dueLabel = item.node.dueDate ?? item.node.scheduledDate ?? null;
              const showDueLabel = dueLabel !== null && dueLabel !== selectedDate;
              const isOverdue = dueLabel !== null && dueLabel < selectedDate && !isChecked;
              let checkBorderColor = theme.colors.mutedForeground;
              if (isChecked) {
                checkBorderColor = theme.colors.primary;
              } else if (isOverdue) {
                checkBorderColor = theme.colors.destructive;
              }

              return (
                <View
                  key={taskKey}
                  style={[
                    styles.taskRow,
                    idx > 0
                      ? {
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: theme.colors.border,
                        }
                      : undefined,
                  ]}
                >
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityLabel={t("tasks.toggleTaskAria", {
                      title: item.node.contentText || item.node.contentMarkdown,
                    })}
                    accessibilityState={{ checked: isChecked }}
                    onPress={() => void handleToggleTask(item)}
                    style={({ pressed }) => [
                      styles.checkboxBtn,
                      pressed ? { opacity: 0.7 } : undefined,
                    ]}
                  >
                    <View
                      style={[
                        styles.checkCircle,
                        {
                          borderColor: checkBorderColor,
                          backgroundColor: isChecked ? theme.colors.primary : "transparent",
                        },
                      ]}
                    >
                      {isChecked ? <CheckIcon size={13} color={theme.colors.onPrimary} /> : null}
                    </View>
                  </Pressable>

                  <Pressable
                    accessibilityRole="button"
                    onPress={() => onOpenDocument(item.document.id)}
                    style={({ pressed }) => [
                      styles.taskBody,
                      pressed ? { opacity: 0.75 } : undefined,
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
                      {showDueLabel ? (
                        <Text
                          style={[
                            styles.taskMeta,
                            {
                              color: isOverdue
                                ? theme.colors.destructive
                                : theme.colors.mutedForeground,
                            },
                          ]}
                        >
                          {dueLabel}
                        </Text>
                      ) : null}
                    </View>
                    <AltArrowRightIcon size={16} color={theme.colors.mutedForeground} />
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
  card: {
    overflow: "hidden",
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    minHeight: 48,
  },
  headerToggle: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
  },
  headerTitle: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
  countBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  countText: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: "600",
  },
  allTasksBtn: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 6,
    alignItems: "flex-end",
    justifyContent: "center",
  },
  allTasksText: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: "600",
  },
  listWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  emptyText: {
    paddingHorizontal: 14,
    paddingVertical: 14,
    fontSize: 14.5,
    lineHeight: 20,
  },
  taskRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingRight: 14,
    paddingLeft: 4,
    paddingVertical: 4,
    minHeight: 52,
  },
  checkboxBtn: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  checkCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  taskBody: {
    flex: 1,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 6,
  },
  taskBodyContent: {
    flex: 1,
    gap: 2,
  },
  checkedTitle: {
    textDecorationLine: "line-through",
    opacity: 0.72,
  },
  taskMeta: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "500",
  },
});
