import {
  resolveDocumentDisplayTitle,
  todayLocalDateString,
  type SpaceId,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeTasks } from "@inkade/sdk/react";
import { LegendList } from "@legendapp/list/react-native";
import { CheckCircleIcon as CheckCircleBoldIcon } from "@solar-icons/react-native/bold/check-circle";
import { CalendarDateIcon } from "@solar-icons/react-native/linear/calendar-date";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import { FlagIcon } from "@solar-icons/react-native/linear/flag";
import { router } from "expo-router";
import React, { useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  MobileEmptyState,
  MobileRow,
  MobileUndoToast,
  NativeInlineMarkdown,
  type MobileRowMetaItem,
} from "../../components/native/index.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  classifyTaskDateTone,
  flattenTaskSections,
  getMobileTaskRowKey,
  getTaskEffectiveDate,
  groupMobileTasks,
  isTaskOverdue,
  resolveTaskPriorityLabelKey,
  type MobileTaskListRow,
  type TaskDateVisualTone,
} from "./task-helpers.ts";
import { TaskDetailSheet } from "./TaskDetailSheet.tsx";
import { useMobileTaskActions } from "./useMobileTaskActions.ts";

export interface NativeTasksListProps {
  readonly spaceId?: SpaceId | null | undefined;
  readonly bottomPadding?: number | undefined;
  readonly toastBottomOffset?: number | undefined;
}

const EMPTY_TASKS: readonly WorkspaceTaskItem[] = [];

function resolveTaskDateIconColor(tone: TaskDateVisualTone, theme: MobileTheme): string {
  if (tone === "overdue") return theme.colors.destructive;
  if (tone === "today" || tone === "upcoming") return theme.colors.warning;
  return theme.colors.mutedForeground;
}

export function NativeTasksList({
  spaceId = null,
  bottomPadding,
  toastBottomOffset = 84,
}: NativeTasksListProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const resolvedBottomPadding = Math.max(bottomPadding ?? 96, Math.max(insets.bottom, 20) + 16);

  const tasksQuery = useInkadeTasks(
    {
      status: "all",
      ...(spaceId ? { spaceId } : {}),
      limit: 300,
    },
    { enabled: isConnected },
  );

  const actions = useMobileTaskActions();
  const [selectedTaskKey, setSelectedTaskKey] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const todayIso = todayLocalDateString();
  const allTasks = tasksQuery.data ?? EMPTY_TASKS;

  const rows = useMemo(() => {
    const sections = groupMobileTasks(allTasks, { todayIso, spaceId, includeCompleted: true });
    return flattenTaskSections(sections);
  }, [allTasks, spaceId, todayIso]);

  const selectedTask = useMemo(() => {
    if (!selectedTaskKey) return null;
    return allTasks.find((item) => getMobileTaskRowKey(item) === selectedTaskKey) ?? null;
  }, [allTasks, selectedTaskKey]);

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void tasksQuery.refetch().finally(() => {
      setRefreshing(false);
    });
  }, [tasksQuery]);

  const handleOpenDocument = useCallback((documentId: string) => {
    router.push(`/doc/${documentId}`);
  }, []);

  const renderRow = useCallback(
    ({ item: row }: { readonly item: MobileTaskListRow }) => {
      if (row.kind === "header") {
        return (
          <View
            style={[
              styles.sectionHeader,
              {
                paddingHorizontal: theme.spacing.screenX,
                backgroundColor: theme.colors.ground,
              },
            ]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
              style={{
                fontSize: theme.typography.caption.fontSize,
                lineHeight: theme.typography.caption.lineHeight,
                fontWeight: "700",
                color: theme.colors.mutedForeground,
                textTransform: "uppercase",
              }}
            >
              {t(row.titleKey)}
            </Text>
            <Text
              maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
              style={{
                fontSize: theme.typography.caption.fontSize,
                lineHeight: theme.typography.caption.lineHeight,
                fontWeight: "600",
                color: theme.colors.mutedForeground,
              }}
            >
              {String(row.count)}
            </Text>
          </View>
        );
      }

      const task = row.item;
      const isCompleted = task.node.checked === true;
      const overdue = isTaskOverdue(task, todayIso);
      const effectiveDate = getTaskEffectiveDate(task);
      const priorityKey = resolveTaskPriorityLabelKey(task.node.priority);
      const docTitle = resolveDocumentDisplayTitle(
        { title: task.document.title },
        t("document.untitledPlaceholder"),
      );

      // Strictly <= 2 metadata signals for Things 3 scannability
      const meta: MobileRowMetaItem[] = [];
      if (effectiveDate) {
        const visualTone = classifyTaskDateTone(effectiveDate, todayIso, isCompleted);
        let dateTone: MobileRowMetaItem["tone"] = "default";
        if (visualTone === "overdue") {
          dateTone = "destructive";
        } else if (visualTone === "today") {
          dateTone = "warning";
        }
        meta.push({
          key: "date",
          label: effectiveDate === todayIso ? t("mobile.daily.today") : effectiveDate,
          tone: dateTone,
          icon: (
            <CalendarDateIcon
              size={13}
              color={resolveTaskDateIconColor(visualTone, theme)}
            />
          ),
        });
      }
      if (priorityKey) {
        meta.push({
          key: "priority",
          label: t(priorityKey),
          tone: task.node.priority === "p1" ? "destructive" : "accent",
          icon: (
            <FlagIcon
              size={13}
              color={
                task.node.priority === "p1"
                  ? theme.colors.destructive
                  : theme.colors.subtleText
              }
            />
          ),
        });
      } else {
        meta.push({
          key: "doc",
          label: docTitle,
          tone: "default",
        });
      }

      const rowTitle = task.node.contentMarkdown || task.node.contentText;
      const checkboxLabel = t("tasks.toggleTaskAria", {
        title: task.node.contentText || task.node.contentMarkdown,
      });

      return (
        <MobileRow
          testID={`task-row-${row.key}`}
          title={
            <NativeInlineMarkdown
              text={rowTitle}
              variant="row"
              numberOfLines={2}
              color={isCompleted ? theme.colors.mutedForeground : theme.colors.foreground}
              style={isCompleted ? styles.completedTitle : undefined}
            />
          }
          meta={meta.slice(0, 2)}
          leading={
            <Pressable
              testID={`task-check-${row.key}`}
              accessibilityRole="checkbox"
              accessibilityLabel={checkboxLabel}
              accessibilityState={{ checked: isCompleted }}
              hitSlop={12}
              onPress={() => void actions.toggleTaskDone(task)}
              style={styles.checkboxHit}
            >
              {isCompleted ? (
                <CheckCircleBoldIcon size={22} color={theme.colors.primary} />
              ) : (
                <View
                  style={[
                    styles.uncheckedCircle,
                    {
                      borderColor: overdue
                        ? theme.colors.destructive
                        : theme.colors.mutedForeground,
                    },
                  ]}
                />
              )}
            </Pressable>
          }
          onPress={() => setSelectedTaskKey(row.key)}
          leftSwipeActions={[
            {
              key: "toggle-done",
              label: isCompleted ? t("tasks.batchReopen") : t("mobile.common.done"),
              tone: isCompleted ? "default" : "success",
              icon: <CheckCircleIcon size={20} color="#ffffff" />,
              onPress: () => void actions.toggleTaskDone(task),
            },
          ]}
          rightSwipeActions={
            !isCompleted
              ? [
                  {
                    key: "defer-tomorrow",
                    label: t("mobile.daily.deferTomorrow"),
                    tone: "primary",
                    icon: <CalendarDateIcon size={20} color={theme.colors.onPrimary} />,
                    onPress: () => void actions.deferTaskToTomorrow(task),
                  },
                ]
              : undefined
          }
        />
      );
    },
    [actions, t, theme, todayIso],
  );

  if (tasksQuery.isPending && allTasks.length === 0) {
    return <MobileEmptyState variant="loading" />;
  }

  if (tasksQuery.isError && allTasks.length === 0) {
    return (
      <MobileEmptyState
        variant="error"
        onAction={() => void tasksQuery.refetch()}
      />
    );
  }

  return (
    <View style={styles.root}>
      <LegendList
        data={rows}
        keyExtractor={(item) => item.key}
        getItemType={(item) => item.kind}
        estimatedItemSize={68}
        recycleItems
        refreshing={refreshing}
        onRefresh={handleRefresh}
        renderItem={renderRow}
        contentContainerStyle={{ paddingBottom: resolvedBottomPadding }}
        ListEmptyComponent={
          <MobileEmptyState
            title={t("mobile.library.tasksEmpty")}
            icon={<ChecklistMinimalisticIcon size={24} color={theme.colors.mutedForeground} />}
          />
        }
      />

      <TaskDetailSheet
        task={selectedTask}
        visible={Boolean(selectedTask)}
        onClose={() => setSelectedTaskKey(null)}
        onToggleDone={(task) => void actions.toggleTaskDone(task)}
        onDeferTomorrow={(task) => void actions.deferTaskToTomorrow(task)}
        onChangePriority={(task, priority) => void actions.updateTaskPriority(task, priority)}
        onOpenDocument={handleOpenDocument}
      />

      <MobileUndoToast
        visible={Boolean(actions.undoToast)}
        message={actions.undoToast?.message ?? ""}
        tone={actions.undoToast?.tone}
        onUndo={actions.undoToast?.onUndo}
        onDismiss={actions.dismissUndoToast}
        bottomOffset={toastBottomOffset}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 18,
    paddingBottom: 8,
  },
  checkboxHit: {
    minWidth: 48,
    minHeight: 48,
    marginLeft: -10,
    marginVertical: -6,
    alignItems: "center",
    justifyContent: "center",
  },
  uncheckedCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
  },
  completedTitle: {
    textDecorationLine: "line-through",
  },
});
