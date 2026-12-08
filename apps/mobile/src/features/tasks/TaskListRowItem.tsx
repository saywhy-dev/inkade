import { resolveDocumentDisplayTitle, type WorkspaceTaskItem } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CheckIcon } from "@solar-icons/react-native/bold/check";
import { CalendarMinimalisticIcon } from "@solar-icons/react-native/linear/calendar-minimalistic";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { FlagIcon } from "@solar-icons/react-native/linear/flag";
import { NotesMinimalisticIcon } from "@solar-icons/react-native/linear/notes-minimalistic";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  MobileRow,
  NativeInlineMarkdown,
  type MobileRowMetaItem,
  type MobileRowMicroIndicator,
} from "../../components/native/index.ts";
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

function resolveTaskDateIconColor(tone: TaskDateVisualTone, theme: MobileTheme): string {
  if (tone === "overdue") return theme.colors.destructive;
  if (tone === "today" || tone === "upcoming") return theme.colors.warning;
  return theme.colors.mutedForeground;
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
        <CalendarMinimalisticIcon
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

  const microKinds = resolveTaskRowMicroIndicators(task, {
    hasPriorityMeta: Boolean(priorityKey),
  });
  const microOpacity = isCompleted ? 0.55 : 0.85;
  const microIndicators: MobileRowMicroIndicator[] = microKinds.map((kind) => {
    if (kind === "note") {
      return {
        key: "note",
        icon: (
          <View style={{ opacity: microOpacity }}>
            <NotesMinimalisticIcon size={12} color={theme.colors.mutedForeground} />
          </View>
        ),
      };
    }
    if (kind === "checklist") {
      return {
        key: "checklist",
        icon: (
          <View style={{ opacity: microOpacity }}>
            <ChecklistMinimalisticIcon size={12} color={theme.colors.mutedForeground} />
          </View>
        ),
      };
    }
    return {
      key: "linked_doc",
      icon: (
        <View style={{ opacity: microOpacity }}>
          <DocumentTextIcon size={12} color={theme.colors.mutedForeground} />
        </View>
      ),
    };
  });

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
          muted={isCompleted}
          color={isCompleted ? theme.colors.mutedForeground : theme.colors.foreground}
          style={isCompleted ? styles.completedTitle : undefined}
        />
      }
      meta={meta.slice(0, 2)}
      microIndicators={microIndicators.length > 0 ? microIndicators : undefined}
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
                { backgroundColor: theme.colors.primary },
              ]}
            >
              <CheckIcon size={13} color={theme.colors.onPrimary} />
            </View>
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
                icon: <CalendarMinimalisticIcon size={20} color={theme.colors.onPrimary} />,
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
    borderWidth: 2,
  },
  completedTitle: {
    textDecorationLine: "line-through",
  },
});
