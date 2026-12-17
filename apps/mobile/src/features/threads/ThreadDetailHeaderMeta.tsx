import {
  formatHostDisplayName,
  formatRelativeTime,
  type AdeThreadBinding,
  type AgentStepStatus,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { ClockCircleIcon } from "@solar-icons/react-native/linear/clock-circle";
import { CloseCircleIcon } from "@solar-icons/react-native/linear/close-circle";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { ShieldCheckIcon } from "@solar-icons/react-native/linear/shield-check";
import { ShieldWarningIcon } from "@solar-icons/react-native/linear/shield-warning";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  resolveThreadStatusLabelKey,
  type ThreadScopePosture,
  type ThreadScopeSummary,
} from "./threads-helpers.ts";

function resolveScopeShieldVisuals(posture: ThreadScopePosture, theme: MobileTheme) {
  if (posture === "approval_gated") {
    return { foregroundColor: theme.colors.warning, useWarningIcon: true };
  }
  if (posture === "writable") {
    return { foregroundColor: theme.colors.actionTint, useWarningIcon: false };
  }
  return { foregroundColor: theme.colors.recessedForeground, useWarningIcon: false };
}

function resolveScopePostureLabel(
  posture: ThreadScopePosture,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (posture === "read_only") return t("mobile.threads.scopeReadOnly");
  if (posture === "approval_gated") return t("mobile.threads.scopeApprovalGated");
  return t("mobile.threads.scopeWritable");
}

function renderProgressStepIcon(status: AgentStepStatus, theme: MobileTheme): React.ReactElement {
  if (status === "completed") return <CheckCircleIcon size={16} color={theme.colors.success} />;
  if (status === "failed") return <CloseCircleIcon size={16} color={theme.colors.destructive} />;
  if (status === "running") return <ClockCircleIcon size={16} color={theme.colors.warning} />;
  return <ClockCircleIcon size={16} color={theme.colors.statusIconForeground} />;
}

function resolveOpenTargetLabelKey(
  entityType: AdeThreadBinding["target"]["entityType"],
):
  | "mobile.threads.openLinkedDoc"
  | "mobile.threads.openLinkedTask"
  | "mobile.threads.openLinkedProject"
  | "mobile.threads.openLinkedEntity" {
  switch (entityType) {
    case "document":
      return "mobile.threads.openLinkedDoc";
    case "task":
      return "mobile.threads.openLinkedTask";
    case "project":
      return "mobile.threads.openLinkedProject";
    default:
      return "mobile.threads.openLinkedEntity";
  }
}

function resolveSpaceScopeText(
  scopeSummary: ThreadScopeSummary,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (scopeSummary.spaceTitle) return scopeSummary.spaceTitle;
  if (scopeSummary.allSpaces) return t(scopeSummary.spaceFallbackKey);
  if (scopeSummary.spaceCount !== null) {
    return t("agentControl.scopeSpacesCount", { count: scopeSummary.spaceCount });
  }
  return t(scopeSummary.spaceFallbackKey);
}

export function ThreadDetailHeaderMeta({
  binding,
  scopeSummary,
  locale,
  onOpenTarget,
}: {
  readonly binding: AdeThreadBinding;
  readonly scopeSummary: ThreadScopeSummary | null;
  readonly locale: string;
  readonly onOpenTarget?: (() => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const statusTone = theme.colors.ade[binding.status];
  const metaLineText = [
    t(resolveThreadStatusLabelKey(binding.status)),
    formatHostDisplayName(binding.adeKind),
    formatRelativeTime(binding.lastSyncedAt, { locale }),
  ]
    .filter((part) => part.length > 0)
    .join(" · ");
  const scopeShieldVisuals = scopeSummary ? resolveScopeShieldVisuals(scopeSummary.posture, theme) : null;
  const scopeShieldText = scopeSummary
    ? `${resolveScopePostureLabel(scopeSummary.posture, t)} · ${resolveSpaceScopeText(scopeSummary, t)}`
    : null;

  const openTargetLabel = t(resolveOpenTargetLabelKey(binding.target.entityType));

  return (
    <View style={styles.metaBlock}>
      <View style={styles.metaLineRow}>
        <View style={[styles.statusDot, { backgroundColor: statusTone.dot }]} />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.metaLineText, theme.typography.tabularNums, { color: theme.colors.mutedForeground }]}
        >
          {metaLineText}
        </Text>
      </View>

      {(scopeShieldVisuals && scopeShieldText) || onOpenTarget ? (
        <View style={styles.scopeActionRow}>
          {scopeShieldVisuals && scopeShieldText ? (
            <View testID="thread-scope-shield-pill" style={styles.scopeStrip}>
              {scopeShieldVisuals.useWarningIcon ? (
                <ShieldWarningIcon size={14} color={scopeShieldVisuals.foregroundColor} />
              ) : (
                <ShieldCheckIcon size={14} color={scopeShieldVisuals.foregroundColor} />
              )}
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.15}
                style={[styles.scopeShieldText, { color: scopeShieldVisuals.foregroundColor }]}
              >
                {scopeShieldText}
              </Text>
            </View>
          ) : null}

          {onOpenTarget ? (
            <Pressable
              testID="thread-open-linked-doc-btn"
              accessibilityRole="button"
              accessibilityLabel={openTargetLabel}
              hitSlop={8}
              onPress={onOpenTarget}
              style={({ pressed }) => [styles.openDocInlineLink, { opacity: pressed ? 0.6 : 1 }]}
            >
              <DocumentTextIcon size={14} color={theme.colors.actionTint} />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.2}
                style={[styles.openDocInlineLabel, { color: theme.colors.actionTint }]}
              >
                {openTargetLabel}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function ThreadApprovalCallout({
  approval,
}: {
  readonly approval: NonNullable<AdeThreadBinding["pendingApproval"]>;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  return (
    <View
      testID="thread-approval-callout"
      style={[
        styles.approvalPrompt,
        {
          backgroundColor: theme.colors.warningWash,
          borderRadius: theme.radii.pill === 0 ? 0 : 14,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.colors.warningBorder,
        },
      ]}
    >
      <View style={styles.approvalHeaderRow}>
        {approval.risk === "high" ? (
          <ShieldWarningIcon size={16} color={theme.colors.warning} />
        ) : (
          <ShieldCheckIcon size={16} color={theme.colors.warning} />
        )}
        <Text style={[styles.approvalTitle, { color: theme.colors.warning }]}>
          {approval.action}
        </Text>
      </View>
      {approval.question ? (
        <Text style={[styles.approvalBody, { color: theme.colors.foreground }]}>
          {approval.question}
        </Text>
      ) : null}
      {approval.context ? (
        <Text style={[styles.approvalContext, { color: theme.colors.mutedForeground }]}>
          {approval.context}
        </Text>
      ) : null}
    </View>
  );
}

export function ThreadProgressStepsList({
  steps,
}: {
  readonly steps: NonNullable<AdeThreadBinding["progressSteps"]>;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  return (
    <View style={styles.stepsList}>
      {steps.map((step) => (
        <View key={step.id} style={styles.stepRow}>
          {renderProgressStepIcon(step.status, theme)}
          <Text
            style={[
              styles.stepText,
              {
                color:
                  step.status === "completed"
                    ? theme.colors.foreground
                    : theme.colors.mutedForeground,
              },
            ]}
          >
            {step.label}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  metaBlock: { gap: 6 },
  metaLineRow: { flexDirection: "row", alignItems: "center", gap: 7 },
  statusDot: { width: 7, height: 7, borderRadius: 3.5, flexShrink: 0 },
  metaLineText: { flex: 1, fontSize: 13.5, lineHeight: 19, fontWeight: "500" },
  scopeActionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
  },
  scopeStrip: { flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1 },
  scopeShieldText: { fontSize: 13, lineHeight: 18, fontWeight: "600", flexShrink: 1 },
  openDocInlineLink: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 32,
    marginLeft: "auto",
    justifyContent: "flex-end",
    flexShrink: 0,
  },
  openDocInlineLabel: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  approvalPrompt: { paddingHorizontal: 14, paddingVertical: 11, gap: 5 },
  approvalHeaderRow: { flexDirection: "row", alignItems: "center", gap: 7 },
  approvalTitle: { flex: 1, fontSize: 14.5, lineHeight: 20, fontWeight: "700" },
  approvalBody: { fontSize: 14.5, lineHeight: 21 },
  approvalContext: { fontSize: 13.5, lineHeight: 19 },
  stepsList: { gap: 8, paddingVertical: 2 },
  stepRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  stepText: { flex: 1, fontSize: 14, lineHeight: 20 },
});
