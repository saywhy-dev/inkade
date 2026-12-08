import { resolveDocumentDisplayTitle, type TaskPriority, type WorkspaceTaskItem } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CheckIcon } from "@solar-icons/react-native/bold/check";
import { CalendarMinimalisticIcon } from "@solar-icons/react-native/linear/calendar-minimalistic";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { NotesMinimalisticIcon } from "@solar-icons/react-native/linear/notes-minimalistic";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MobileRow, NativeInlineMarkdown } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  classifyTaskDateTone,
  getTaskEffectiveDate,
  isTaskOverdue,
  resolveTaskPriorityLabelKey,
  resolveTaskRowMicroIndicators,
  type MobileTaskListRow,
  type TaskDateVisualTone,
} from "./task-helpers.ts";

export interface TaskListRowItemProps {
  readonly row: MobileTaskListRow;
  readonly todayIso: string;
  readonly onSelectTask: (rowKey: string) => void;
  readonly onToggleDone: (task: WorkspaceTaskItem) => void;
  readonly onDeferTomorrow: (task: WorkspaceTaskItem) => void;
}

function resolveTaskDateTextColor(
  tone: TaskDateVisualTone,
  isCompleted: boolean,
  theme: MobileTheme,
): string {
  if (!isCompleted && (tone === "overdue" || tone === "today")) {
    return theme.colors.todayFlag;
  }
  return theme.colors.mutedForeground;
}

function resolvePriorityDotColor(
  priority: TaskPriority | null | undefined,
  theme: MobileTheme,
): string {
  if (priority === "p1") return theme.colors.todayFlag;
  if (priority === "p2") return theme.colors.warning;
  if (priority === "p3") return theme.colors.actionTint;
  return theme.colors.statusIconForeground;
}

export function TaskListRowItem({
  row,
  todayIso,
  onSelectTask,
  onToggleDone,
  onDeferTomorrow,
}: TaskListRowItemProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  if (row.kind === "header") {
    return (
      <View
        style={[
          styles.sectionHeader,
          {
            paddingHorizontal: theme.spacing.screenX,
            backgroundColor: theme.colors.canvas,
            borderBottomColor: theme.colors.hairline,
          },
        ]}
      >
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
          style={{
            fontSize: theme.typography.caption.fontSize,
            lineHeight: theme.typography.caption.lineHeight,
            fontWeight: "600",
            color: theme.colors.mutedForeground,
          }}
        >
          {t(row.titleKey)}
        </Text>
        <Text
          maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
          style={[
            theme.typography.tabularNums,
            {
              fontSize: theme.typography.caption.fontSize,
              lineHeight: theme.typography.caption.lineHeight,
              fontWeight: "600",
              color: theme.colors.mutedForeground,
            },
          ]}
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

  const dateVisualTone = classifyTaskDateTone(effectiveDate, todayIso, isCompleted);
  const isTodayOrOverdue =
    !isCompleted && (dateVisualTone === "overdue" || dateVisualTone === "today");
  const dateTextColor = resolveTaskDateTextColor(dateVisualTone, isCompleted, theme);
  const dateLabel =
    effectiveDate === todayIso ? t("mobile.daily.today") : effectiveDate;
  const priorityTextColor =
    !isCompleted && task.node.priority === "p1"
      ? theme.colors.todayFlag
      : theme.colors.mutedForeground;
  const microKinds = resolveTaskRowMicroIndicators(task, {
    hasPriorityMeta: Boolean(priorityKey),
  });
  const microIconColor = isCompleted
    ? theme.colors.mutedForeground
    : theme.colors.statusIconForeground;

  const rowTitle = task.node.contentMarkdown || task.node.contentText;
  const checkboxLabel = t("tasks.toggleTaskAria", {
    title: task.node.contentText || task.node.contentMarkdown,
  });

  const metadataRow = (
    <View style={styles.metaRow}>
      <View style={styles.metaItemsGroup}>
        {dateLabel ? (
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[
              theme.typography.tabularNums,
              styles.metaText,
              {
                color: dateTextColor,
                fontWeight: isTodayOrOverdue ? "500" : "400",
              },
            ]}
          >
            {dateLabel}
          </Text>
        ) : null}

        {priorityKey ? (
          <View style={styles.priorityMeta}>
            <View
              style={[
                styles.priorityDot,
                { backgroundColor: resolvePriorityDotColor(task.node.priority, theme) },
              ]}
            />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
              style={[
                styles.metaText,
                {
                  color: priorityTextColor,
                  fontWeight: "500",
                },
              ]}
            >
              {t(priorityKey)}
            </Text>
          </View>
        ) : (
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[
              styles.metaText,
              styles.docMetaText,
              { color: theme.colors.mutedForeground },
            ]}
          >
            {docTitle}
          </Text>
        )}
      </View>

      {microKinds.length > 0 ? (
        <View
          testID={`task-row-${row.key}-micro-indicators`}
          style={styles.microIndicatorsRow}
        >
          {microKinds.map((kind) => {
            if (kind === "note") {
              return (
                <NotesMinimalisticIcon
                  key="note"
                  size={13}
                  color={microIconColor}
                />
              );
            }
            if (kind === "checklist") {
              return (
                <ChecklistMinimalisticIcon
                  key="checklist"
                  size={13}
                  color={microIconColor}
                />
              );
            }
            return (
              <DocumentTextIcon
                key="linked_doc"
                size={13}
                color={microIconColor}
              />
            );
          })}
        </View>
      ) : null}
    </View>
  );

  return (
    <MobileRow
      testID={`task-row-${row.key}`}
      surface="canvas"
      title={
        <NativeInlineMarkdown
          text={rowTitle}
          variant="row"
          numberOfLines={2}
          muted={isCompleted}
          color={isCompleted ? theme.colors.mutedForeground : theme.colors.foreground}
          style={isCompleted ? styles.completedTitle : undefined}
        />
      }
      subtitle={metadataRow}
      leading={
        <Pressable
          testID={`task-check-${row.key}`}
          accessibilityRole="checkbox"
          accessibilityLabel={checkboxLabel}
          accessibilityState={{ checked: isCompleted }}
          hitSlop={12}
          onPress={() => onToggleDone(task)}
          style={styles.checkboxHit}
        >
          {isCompleted ? (
            <View
              style={[
                styles.checkedCircle,
                { backgroundColor: theme.colors.actionTint },
              ]}
            >
              <CheckIcon size={13} color={theme.colors.actionTintOnSolid} />
            </View>
          ) : (
            <View
              style={[
                styles.uncheckedCircle,
                {
                  borderColor: overdue
                    ? theme.colors.todayFlag
                    : theme.colors.checkboxBorder,
                },
              ]}
            />
          )}
        </Pressable>
      }
      onPress={() => onSelectTask(row.key)}
      leftSwipeActions={[
        {
          key: "toggle-done",
          label: isCompleted ? t("tasks.batchReopen") : t("mobile.common.done"),
          tone: isCompleted ? "default" : "success",
          icon: <CheckCircleIcon size={20} color="#ffffff" />,
          onPress: () => onToggleDone(task),
        },
      ]}
      rightSwipeActions={
        !isCompleted
          ? [
              {
                key: "defer-tomorrow",
                label: t("mobile.daily.deferTomorrow"),
                tone: "primary",
                icon: (
                  <CalendarMinimalisticIcon
                    size={20}
                    color={theme.colors.actionTintOnSolid}
                  />
                ),
                onPress: () => onDeferTomorrow(task),
              },
            ]
          : undefined
      }
    />
  );
}

const styles = StyleSheet.create({
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 18,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginTop: 2,
  },
  metaItemsGroup: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minWidth: 0,
  },
  metaText: {
    fontSize: 13,
    lineHeight: 18,
  },
  docMetaText: {
    flexShrink: 1,
  },
  priorityMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexShrink: 0,
  },
  priorityDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  microIndicatorsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  checkboxHit: {
    minWidth: 48,
    minHeight: 48,
    marginLeft: -10,
    marginVertical: -6,
    alignItems: "center",
    justifyContent: "center",
  },
  checkedCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  uncheckedCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.75,
  },
  completedTitle: {
    textDecorationLine: "line-through",
  },
});
