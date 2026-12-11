import {
  formatHostDisplayName,
  type AdeThreadBinding,
  type TaskRecord,
  type WorkflowStateCategory,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { StarsMinimalisticIcon } from "@solar-icons/react-native/linear/stars-minimalistic";
import { UserRoundedIcon } from "@solar-icons/react-native/linear/user-rounded";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";

function resolveStateCategoryDotColor(category: WorkflowStateCategory, theme: MobileTheme): string {
  switch (category) {
    case "triage":
    case "backlog":
      return theme.colors.warning;
    case "unstarted":
      return theme.colors.mutedForeground;
    case "started":
      return theme.colors.actionTint;
    case "completed":
      return theme.colors.success;
    case "canceled":
      return theme.colors.recessedForeground;
  }
}

export function WorkflowStateBadge({
  state,
  compact = false,
}: {
  readonly state: WorkflowStateRecord | null | undefined;
  readonly compact?: boolean | undefined;
}): React.ReactElement | null {
  const { theme } = useMobileTheme();
  if (!state) return null;
  const dotColor = resolveStateCategoryDotColor(state.category, theme);

  return (
    <View
      testID={`workflow-state-badge-${state.id}`}
      style={[
        styles.pill,
        compact ? styles.pillCompact : undefined,
        { backgroundColor: theme.colors.subtleSurface },
      ]}
    >
      <View style={[styles.dot, { backgroundColor: dotColor }]} />
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.15}
        style={[
          styles.label,
          compact ? styles.labelCompact : undefined,
          { color: theme.colors.foreground },
        ]}
      >
        {state.name}
      </Text>
    </View>
  );
}

function renderDelegateChip(
  hasDelegate: boolean,
  delegatedBinding: AdeThreadBinding | null | undefined,
  onPressDelegate: ((binding: AdeThreadBinding) => void) | undefined,
  delegatePillContent: React.ReactElement,
): React.ReactElement | null {
  if (!hasDelegate) return null;
  if (delegatedBinding && onPressDelegate) {
    return (
      <Pressable
        testID="task-detail-delegate-chip"
        accessibilityRole="button"
        onPress={() => onPressDelegate(delegatedBinding)}
        style={({ pressed }) => [pressed ? { opacity: 0.72 } : undefined]}
      >
        {delegatePillContent}
      </Pressable>
    );
  }
  return delegatePillContent;
}

export function TaskDualTrackCapsules({
  task,
  assigneeName,
  delegatedBinding,
  compact = false,
  onPressDelegate,
}: {
  readonly task: Pick<TaskRecord, "assigneeId" | "delegatedBindingId">;
  readonly assigneeName?: string | null | undefined;
  readonly delegatedBinding?: AdeThreadBinding | null | undefined;
  readonly compact?: boolean | undefined;
  readonly onPressDelegate?: ((binding: AdeThreadBinding) => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hasHuman = Boolean(task.assigneeId);
  const hasDelegate = Boolean(task.delegatedBindingId);
  if (!hasHuman && !hasDelegate) return null;

  const delegateDot = delegatedBinding
    ? theme.colors.ade[delegatedBinding.status].dot
    : theme.colors.actionTint;
  const delegateLabel = delegatedBinding
    ? formatHostDisplayName(delegatedBinding.adeKind)
    : t("tasks.delegateAgentLabel");

  const delegatePillContent = (
    <View
      testID="task-delegate-capsule"
      style={[
        styles.pill,
        compact ? styles.pillCompact : undefined,
        { backgroundColor: theme.colors.actionTintSubtle },
      ]}
    >
      <StarsMinimalisticIcon size={compact ? 11 : 12} color={theme.colors.actionTint} />
      <View style={[styles.dot, { backgroundColor: delegateDot }]} />
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.15}
        style={[
          styles.label,
          compact ? styles.labelCompact : undefined,
          { color: theme.colors.actionTint },
        ]}
      >
        {delegateLabel}
      </Text>
    </View>
  );

  return (
    <View style={styles.row}>
      {hasHuman ? (
        <View
          testID="task-assignee-capsule"
          style={[
            styles.pill,
            compact ? styles.pillCompact : undefined,
            { backgroundColor: theme.colors.subtleSurface },
          ]}
        >
          <UserRoundedIcon size={compact ? 11 : 12} color={theme.colors.statusIconForeground} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.15}
            style={[
              styles.label,
              compact ? styles.labelCompact : undefined,
              { color: theme.colors.foreground },
            ]}
          >
            {assigneeName?.trim() || task.assigneeId}
          </Text>
        </View>
      ) : null}

      {renderDelegateChip(hasDelegate, delegatedBinding, onPressDelegate, delegatePillContent)}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    maxWidth: 160,
  },
  pillCompact: { paddingHorizontal: 6, paddingVertical: 2 },
  dot: { width: 6, height: 6, borderRadius: 3, flexShrink: 0 },
  label: { fontSize: 12, lineHeight: 16, fontWeight: "600", flexShrink: 1 },
  labelCompact: { fontSize: 11, lineHeight: 14 },
});
