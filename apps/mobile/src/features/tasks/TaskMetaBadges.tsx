import {
  formatHostDisplayName,
  WORKFLOW_STATE_CATEGORIES,
  type AdeThreadBinding,
  type TaskRecord,
  type WorkflowStateCategory,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { StarsMinimalisticIcon } from "@solar-icons/react-native/linear/stars-minimalistic";
import { UserRoundedIcon } from "@solar-icons/react-native/linear/user-rounded";
import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import {
  MobileBadge,
  resolveCompactHitSlop,
  resolveMobileTouchTarget,
} from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";

function resolveStateCategoryDotColor(category: WorkflowStateCategory, theme: MobileTheme): string {
  switch (category) {
    case WORKFLOW_STATE_CATEGORIES.byKey.Triage:
    case WORKFLOW_STATE_CATEGORIES.byKey.Backlog:
      return theme.colors.warning;
    case WORKFLOW_STATE_CATEGORIES.byKey.Unstarted:
      return theme.colors.mutedForeground;
    case WORKFLOW_STATE_CATEGORIES.byKey.Started:
      return theme.colors.actionTint;
    case WORKFLOW_STATE_CATEGORIES.byKey.Completed:
      return theme.colors.success;
    case WORKFLOW_STATE_CATEGORIES.byKey.Canceled:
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
    <MobileBadge
      testID={`workflow-state-badge-${state.id}`}
      tone="default"
      size={compact ? "sm" : "md"}
      dotColor={dotColor}
      label={state.name}
      style={styles.maxPill}
    />
  );
}

function renderDelegateChip(
  hasDelegate: boolean,
  delegatedBinding: AdeThreadBinding | null | undefined,
  onPressDelegate: ((binding: AdeThreadBinding) => void) | undefined,
  delegatePillContent: React.ReactElement,
  hitSlop: ReturnType<typeof resolveCompactHitSlop>,
): React.ReactElement | null {
  if (!hasDelegate) return null;
  if (delegatedBinding && onPressDelegate) {
    return (
      <Pressable
        testID="task-detail-delegate-chip"
        accessibilityRole="button"
        hitSlop={hitSlop}
        onPress={() => onPressDelegate(delegatedBinding)}
        style={({ pressed }) => [styles.delegatePress, pressed ? { opacity: 0.72 } : undefined]}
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
  const hasDelegate = Boolean(task.delegatedBindingId || delegatedBinding);
  if (!hasHuman && !hasDelegate) return null;

  const badgeSize = compact ? "sm" : "md";
  const iconSize = compact ? 11 : 12;
  const delegateHitSlop = resolveCompactHitSlop(
    compact ? 22 : 26,
    resolveMobileTouchTarget(theme),
    6,
  );
  const delegateDot = delegatedBinding
    ? theme.colors.ade[delegatedBinding.status].dot
    : theme.colors.actionTint;
  const delegateLabel = delegatedBinding
    ? formatHostDisplayName(delegatedBinding.adeKind)
    : t("tasks.delegateAgentLabel");

  const delegatePillContent = (
    <MobileBadge
      testID="task-delegate-capsule"
      tone="accent"
      size={badgeSize}
      dotColor={delegateDot}
      icon={<StarsMinimalisticIcon size={iconSize} color={theme.colors.actionTint} />}
      label={delegateLabel}
      style={styles.maxPill}
    />
  );

  return (
    <View style={styles.row}>
      {hasHuman ? (
        <MobileBadge
          testID="task-assignee-capsule"
          tone="default"
          size={badgeSize}
          icon={<UserRoundedIcon size={iconSize} color={theme.colors.statusIconForeground} />}
          label={assigneeName?.trim() || task.assigneeId || ""}
          style={styles.maxPill}
        />
      ) : null}

      {renderDelegateChip(
        hasDelegate,
        delegatedBinding,
        onPressDelegate,
        delegatePillContent,
        delegateHitSlop,
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  maxPill: { maxWidth: 160 },
  delegatePress: { justifyContent: "center" },
});
