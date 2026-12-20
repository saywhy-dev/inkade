import type { AdeThreadBinding, EntityRef, Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { MobileBadge, MobileButton, MobileInput, type MobileBadgeTone } from "../../components/native/index.ts";
import { ThreadDiffPreview } from "../../components/threads/ThreadDiffPreview.tsx";
import { buildThreadDiffViewModel } from "../../components/threads/thread-diff-helpers.ts";
import {
  resolveBindingEndActionKind,
  resolveThreadScopeSummary,
} from "../../components/threads/threads-helpers.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { AGENT_APPROVAL_RISKS, CORE_ENTITY_TYPES } from "@inkade/core";

export interface InboxBindingScopeShieldProps {
  readonly binding: AdeThreadBinding;
  readonly spaces?: readonly Space[] | undefined;
}

/**
 * Renders an honest Scope Permission Shield pill strictly from `binding.tokenScopeSummary`.
 * Omits the badge whenever `tokenScopeSummary` is null so human roles never leak onto external runs.
 */
export function InboxBindingScopeShield({
  binding,
  spaces = [],
}: InboxBindingScopeShieldProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const summary = useMemo(() => resolveThreadScopeSummary(binding, spaces), [binding, spaces]);
  if (!summary) return null;

  const postureText = t(summary.postureLabelKey);
  let spaceText = "";
  if (summary.allSpaces) {
    spaceText = t(summary.spaceFallbackKey);
  } else if (summary.spaceTitle) {
    spaceText = summary.spaceTitle;
  } else if (summary.spaceCount !== null) {
    spaceText = t("agentControl.scopeSpacesCount", { count: summary.spaceCount });
  }
  const hardDeleteText = summary.denyHardDelete ? t("agentControl.scopeNoHardDelete") : "";
  const label = [postureText, spaceText, hardDeleteText].filter(Boolean).join(" · ");
  let tone: MobileBadgeTone = "accent";
  if (summary.posture === "read_only") tone = "default";
  else if (summary.posture === "approval_gated") tone = "warning";

  return (
    <View style={styles.shieldWrap}>
      <MobileBadge
        testID="inbox-scope-shield-pill"
        size="sm"
        rounded="pill"
        tone={tone}
        label={label}
      />
    </View>
  );
}

export interface InboxApprovalControlsProps {
  readonly binding: AdeThreadBinding;
  readonly spaces?: readonly Space[] | undefined;
  readonly isOperatorReadOnly?: boolean | undefined;
  readonly onApproveBinding?: ((binding: AdeThreadBinding, note?: string) => void) | undefined;
  readonly onAdjustBinding?: ((binding: AdeThreadBinding, note: string) => void) | undefined;
  readonly onRejectBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onUndoBindingApproval?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onCancelBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenTarget?:
    | ((target: EntityRef, options?: { readonly reviewDiff?: boolean | undefined }) => void)
    | undefined;
}

/**
 * Full inline approval controls for Mobile Inbox: honest scope shield, expiry/risk guards,
 * structured `options[]` choices, `adjusted` review-note composer, fail-closed write gating,
 * mutually exclusive active Stop action, and inline diff/target inspection.
 */
export function InboxApprovalControls({
  binding,
  spaces = [],
  isOperatorReadOnly = false,
  onApproveBinding,
  onAdjustBinding,
  onRejectBinding,
  onUndoBindingApproval,
  onCancelBinding,
  onOpenTarget,
}: InboxApprovalControlsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const [diffExpanded, setDiffExpanded] = useState(false);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjustNote, setAdjustNote] = useState("");
  const [adjustError, setAdjustError] = useState<string | null>(null);

  const approval = binding.pendingApproval;
  const decided = Boolean(approval?.decision);
  const isExpired = Boolean(approval?.expiresAt && Date.parse(approval.expiresAt) <= Date.now());
  const actionDisabled = Boolean(isOperatorReadOnly || isExpired);
  const diffModel = useMemo(() => buildThreadDiffViewModel(binding), [binding]);
  const endAction = resolveBindingEndActionKind(binding.status);
  const options = approval?.options ?? [];

  useEffect(() => {
    if (decided) {
      setAdjustOpen(false);
      setAdjustNote("");
      setAdjustError(null);
    }
  }, [decided]);

  const handleSubmitAdjust = (): void => {
    if (actionDisabled) return;
    const trimmed = adjustNote.trim();
    if (!trimmed) {
      setAdjustError(t("validation.required"));
      return;
    }
    setAdjustError(null);
    onAdjustBinding?.(binding, trimmed);
  };

  let decisionButtons: React.ReactNode = null;
  if (decided) {
    decisionButtons = onUndoBindingApproval ? (
      <MobileButton
        testID={`inbox-undo-approval-${binding.id}`}
        size="sm"
        compact
        variant="tonal"
        disabled={Boolean(isOperatorReadOnly)}
        label={t("mobile.inbox.inlineUndo")}
        onPress={() => onUndoBindingApproval(binding)}
      />
    ) : null;
  } else {
    decisionButtons = (
      <>
        {onApproveBinding ? (
          <MobileButton
            testID={`inbox-approve-${binding.id}`}
            size="sm"
            compact
            variant="primary"
            disabled={actionDisabled}
            label={t("mobile.inbox.inlineApprove")}
            onPress={() => onApproveBinding(binding)}
          />
        ) : null}
        {onAdjustBinding ? (
          <MobileButton
            testID={`inbox-adjust-toggle-${binding.id}`}
            size="sm"
            compact
            variant="tonal"
            disabled={actionDisabled}
            label={t("agentControl.adjustAction")}
            onPress={() => setAdjustOpen((prev) => !prev)}
          />
        ) : null}
        {onRejectBinding ? (
          <MobileButton
            testID={`inbox-reject-${binding.id}`}
            size="sm"
            compact
            variant="destructive"
            disabled={actionDisabled}
            label={t("mobile.inbox.inlineReject")}
            onPress={() => onRejectBinding(binding)}
          />
        ) : null}
        {endAction === "stop" && onCancelBinding ? (
          <MobileButton
            testID={`inbox-stop-${binding.id}`}
            size="sm"
            compact
            variant="ghost"
            disabled={Boolean(isOperatorReadOnly)}
            label={t("tasks.delegateStopBtn")}
            onPress={() => onCancelBinding(binding)}
          />
        ) : null}
      </>
    );
  }

  return (
    <View style={styles.stack}>
      <InboxBindingScopeShield binding={binding} spaces={spaces} />

      {approval?.context ? (
        <Text
          numberOfLines={2}
          maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
          style={[styles.bodyText, { color: theme.colors.mutedForeground }]}
        >
          {approval.context}
        </Text>
      ) : null}

      {approval?.risk === AGENT_APPROVAL_RISKS.byKey.High && !decided ? (
        <Text
          maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
          style={[styles.warningText, { color: theme.colors.destructive }]}
        >
          {t("agentControl.highRiskIrreversibleWarning")}
        </Text>
      ) : null}

      {isExpired && !decided ? (
        <Text
          testID={`inbox-approval-expired-${binding.id}`}
          maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
          style={[styles.warningText, { color: theme.colors.warning }]}
        >
          {t("agentControl.approvalExpired")}
        </Text>
      ) : null}

      {decided && approval?.decisionNote ? (
        <Text
          testID={`inbox-decision-note-${binding.id}`}
          maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
          style={[styles.bodyText, { color: theme.colors.mutedForeground }]}
        >
          {approval.decisionNote}
        </Text>
      ) : null}

      {!decided && options.length > 0 && onApproveBinding ? (
        <View testID={`inbox-approval-options-${binding.id}`} style={styles.actionsRow}>
          {options.map((option, idx) => (
            <MobileButton
              key={`${idx}-${option}`}
              testID={`inbox-approval-option-${binding.id}-${idx}`}
              size="compact"
              compact
              variant="outline"
              disabled={actionDisabled}
              label={option}
              onPress={() => onApproveBinding(binding, option)}
            />
          ))}
        </View>
      ) : null}

      {!decided && adjustOpen ? (
        <View testID={`inbox-adjust-panel-${binding.id}`} style={styles.adjustPanel}>
          <MobileInput
            testID={`inbox-adjust-input-${binding.id}`}
            value={adjustNote}
            onChangeText={(next) => {
              setAdjustNote(next);
              if (adjustError) setAdjustError(null);
            }}
            placeholder={t("agentControl.adjustPlaceholder")}
            error={adjustError}
            editable={!actionDisabled}
            multiline
          />
          <View style={styles.actionsRow}>
            <MobileButton
              testID={`inbox-adjust-submit-${binding.id}`}
              size="sm"
              compact
              variant="primary"
              disabled={actionDisabled}
              label={t("agentControl.submitAdjust")}
              onPress={handleSubmitAdjust}
            />
            <MobileButton
              testID={`inbox-adjust-cancel-${binding.id}`}
              size="sm"
              compact
              variant="ghost"
              label={t("agentControl.cancelAdjust")}
              onPress={() => {
                setAdjustOpen(false);
                setAdjustError(null);
              }}
            />
          </View>
        </View>
      ) : null}

      <View style={styles.actionsRow}>
        {decisionButtons}

        {diffModel || onOpenTarget ? (
          <MobileButton
            testID={`inbox-diff-${binding.id}`}
            size="sm"
            compact
            variant="tonal"
            label={t("mobile.inbox.inlineDiff")}
            onPress={() => {
              if (diffModel) setDiffExpanded((previous) => !previous);
              else {
                onOpenTarget?.(binding.target, {
                  reviewDiff: binding.target.entityType === CORE_ENTITY_TYPES.byKey.Document,
                });
              }
            }}
          />
        ) : null}
        {diffModel && onOpenTarget ? (
          <MobileButton
            testID={`inbox-open-target-${binding.id}`}
            size="sm"
            compact
            variant="ghost"
            label={t("mobile.inbox.openOriginal")}
            onPress={() => onOpenTarget(binding.target)}
          />
        ) : null}
      </View>

      {diffExpanded && diffModel ? (
        <View testID={`inbox-inline-diff-${binding.id}`}>
          <ThreadDiffPreview
            lines={diffModel.lines}
            tokens={diffModel.tokens}
            oldText={diffModel.oldText}
            newText={diffModel.newText}
            additions={diffModel.additions}
            deletions={diffModel.deletions}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 6 },
  shieldWrap: { flexDirection: "row", flexWrap: "wrap" },
  bodyText: { fontSize: 14, lineHeight: 20 },
  warningText: { fontSize: 12.5, lineHeight: 17, fontWeight: "500" },
  actionsRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  adjustPanel: { gap: 6, paddingTop: 2 },
});
