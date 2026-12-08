import {
  formatHostDisplayName,
  formatRelativeTime,
  type AdeThreadBinding,
  type AgentStepStatus,
  type DocumentId,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { ClockCircleIcon } from "@solar-icons/react-native/linear/clock-circle";
import { CloseCircleIcon } from "@solar-icons/react-native/linear/close-circle";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { ShieldCheckIcon } from "@solar-icons/react-native/linear/shield-check";
import { ShieldWarningIcon } from "@solar-icons/react-native/linear/shield-warning";
import { useQueryClient } from "@tanstack/react-query";
import React, { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import {
  MobileBottomSheet,
  NativeRichText,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import { ThreadDiffPreview } from "./ThreadDiffPreview.tsx";
import {
  buildThreadDiffViewModel,
  hasPendingActionableApproval,
  resolveThreadScopeSummary,
  resolveThreadStatusLabelKey,
  stripDiffCodeFences,
  type ThreadScopePosture,
} from "./threads-helpers.ts";

interface ScopeShieldVisuals {
  readonly foregroundColor: string;
  readonly useWarningIcon: boolean;
}

function resolveScopeShieldVisuals(
  posture: ThreadScopePosture,
  theme: MobileTheme,
): ScopeShieldVisuals {
  if (posture === "approval_gated") {
    return {
      foregroundColor: theme.colors.warning,
      useWarningIcon: true,
    };
  }
  if (posture === "writable") {
    return {
      foregroundColor: theme.colors.actionTint,
      useWarningIcon: false,
    };
  }
  return {
    foregroundColor: theme.colors.recessedForeground,
    useWarningIcon: false,
  };
}

function renderProgressStepIcon(
  status: AgentStepStatus,
  theme: MobileTheme,
): React.ReactElement {
  if (status === "completed") {
    return <CheckCircleIcon size={16} color={theme.colors.success} />;
  }
  if (status === "failed") {
    return <CloseCircleIcon size={16} color={theme.colors.destructive} />;
  }
  if (status === "running") {
    return <ClockCircleIcon size={16} color={theme.colors.warning} />;
  }
  return <ClockCircleIcon size={16} color={theme.colors.statusIconForeground} />;
}

function resolveScopePostureLabel(
  posture: ThreadScopePosture,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (posture === "read_only") {
    return t("mobile.threads.scopeReadOnly");
  }
  if (posture === "approval_gated") {
    return t("mobile.threads.scopeApprovalGated");
  }
  return t("mobile.threads.scopeWritable");
}

export interface ThreadDetailSheetProps {
  readonly binding: AdeThreadBinding | null;
  readonly spaces?: readonly Space[] | undefined;
  readonly documentSpaceId?: SpaceId | null | undefined;
  readonly onClose: () => void;
  readonly onOpenDocument: (documentId: DocumentId) => void;
  readonly onBindingUpdated?: ((updated: AdeThreadBinding) => void) | undefined;
}

const EMPTY_SPACES: readonly Space[] = [];

export function ThreadDetailSheet({
  binding,
  spaces,
  documentSpaceId,
  onClose,
  onOpenDocument,
  onBindingUpdated,
}: ThreadDetailSheetProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const locale = i18n.language || "en-US";
  const { theme } = useMobileTheme();
  const connection = useAppStore((s) => s.connection);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();

  const [submittingDecision, setSubmittingDecision] = useState<"approved" | "denied" | null>(null);

  const whoami = connection.status === "connected" ? connection.whoami : null;
  const effectiveSpaces = spaces ?? whoami?.visibleSpaces ?? EMPTY_SPACES;
  const tokenPermission = whoami?.scope.permission ?? null;

  const scopeSummary = useMemo(
    () =>
      binding
        ? resolveThreadScopeSummary(binding, effectiveSpaces, {
            documentSpaceId,
            tokenPermission,
          })
        : null,
    [binding, documentSpaceId, effectiveSpaces, tokenPermission],
  );

  const diffModel = useMemo(
    () => (binding ? buildThreadDiffViewModel(binding) : null),
    [binding],
  );

  const cleanedSummary = useMemo(() => {
    const raw = binding?.lastSummary ?? "";
    if (!raw.trim()) return "";
    return diffModel ? stripDiffCodeFences(raw) : raw.trim();
  }, [binding?.lastSummary, diffModel]);

  const canRespondApproval = Boolean(binding && hasPendingActionableApproval(binding));
  const isReadOnlyScope = scopeSummary?.posture === "read_only";
  const scopeShieldVisuals = scopeSummary
    ? resolveScopeShieldVisuals(scopeSummary.posture, theme)
    : null;
  const scopeShieldText = scopeSummary
    ? `${resolveScopePostureLabel(scopeSummary.posture, t)} · ${scopeSummary.spaceTitle ?? t("mobile.threads.scopeAllSpaces")}`
    : null;
  const statusTone = binding ? theme.colors.ade[binding.status] : theme.colors.ade.queued;
  const statusLabel = binding ? t(resolveThreadStatusLabelKey(binding.status)) : "";
  const relativeSynced = binding
    ? formatRelativeTime(binding.lastSyncedAt, { locale })
    : "";

  const handleOpenLinkedDoc = useCallback((): void => {
    if (!binding) return;
    void triggerSelectionHaptic(hapticsEnabled);
    const targetDocId = binding.documentId;
    onClose();
    onOpenDocument(targetDocId);
  }, [binding, hapticsEnabled, onClose, onOpenDocument]);

  const handleApprovalDecision = useCallback(
    async (decision: "approved" | "denied"): Promise<void> => {
      if (!binding || !binding.pendingApproval || submittingDecision !== null) return;
      if (decision === "approved" && isReadOnlyScope) return;
      const client = sdkCtx?.client;
      if (!client) {
        showToast({ message: t("mobile.offline.bannerOffline"), tone: "warning" });
        return;
      }

      setSubmittingDecision(decision);
      try {
        const updated = await client.threadBindings.approve(binding.id, {
          approvalId: binding.pendingApproval.id,
          decision,
        });
        await Promise.all([
          ...inkadeInvalidations.threadBindingChanged(queryClient),
          ...inkadeInvalidations.documentChanged(queryClient, {
            documentId: binding.documentId,
          }),
        ]);
        void triggerOutcomeHaptic(
          hapticsEnabled,
          decision === "approved" ? "success" : "warning",
        );
        showToast({
          message: t(
            decision === "approved"
              ? "mobile.threads.approvalApplied"
              : "mobile.threads.approvalRejected",
          ),
          tone: "success",
        });
        onBindingUpdated?.(updated);
      } catch (error) {
        showToast({ message: formatErrorMessage(error, t), tone: "error" });
      } finally {
        setSubmittingDecision(null);
      }
    },
    [
      binding,
      hapticsEnabled,
      isReadOnlyScope,
      onBindingUpdated,
      queryClient,
      sdkCtx?.client,
      showToast,
      submittingDecision,
      t,
    ],
  );

  const renderFooter = (): React.ReactNode => {
    if (!binding || !canRespondApproval) return undefined;
    const isBusy = submittingDecision !== null;
    const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;
    const ctaRadius = theme.radii.pill === 0 ? 0 : 16;

    return (
      <View style={styles.approvalActionsRow}>
        <Pressable
          testID="thread-reject-approval-btn"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.threads.rejectApproval")}
          accessibilityState={{ disabled: isBusy }}
          disabled={isBusy}
          onPress={() => void handleApprovalDecision("denied")}
          style={({ pressed }) => [
            styles.approvalActionBtn,
            {
              backgroundColor: theme.colors.destructiveSubtle,
              borderRadius: ctaRadius,
              opacity: isBusy ? 0.5 : 1,
              transform: [{ scale: pressed && !isBusy ? pressScale : 1 }],
            },
          ]}
        >
          {submittingDecision === "denied" ? (
            <ActivityIndicator size="small" color={theme.colors.destructive} />
          ) : (
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[styles.approvalActionText, { color: theme.colors.destructive }]}
            >
              {t("mobile.threads.rejectApproval")}
            </Text>
          )}
        </Pressable>

        <Pressable
          testID="thread-approve-apply-btn"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.threads.approveAndApply")}
          accessibilityState={{ disabled: isBusy || isReadOnlyScope }}
          disabled={isBusy || isReadOnlyScope}
          onPress={() => void handleApprovalDecision("approved")}
          style={({ pressed }) => {
            const approveDisabled = isBusy || isReadOnlyScope;
            let opacity = 1;
            if (isReadOnlyScope) {
              opacity = 0.45;
            } else if (isBusy) {
              opacity = 0.72;
            }
            return [
              styles.approvalActionBtn,
              {
                backgroundColor: isReadOnlyScope
                  ? theme.colors.subtleSurface
                  : theme.colors.actionTint,
                borderRadius: ctaRadius,
                opacity,
                transform: [{ scale: pressed && !approveDisabled ? pressScale : 1 }],
              },
            ];
          }}
        >
          {submittingDecision === "approved" ? (
            <ActivityIndicator size="small" color={theme.colors.actionTintOnSolid} />
          ) : (
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[
                styles.approvalActionText,
                {
                  color: isReadOnlyScope
                    ? theme.colors.mutedForeground
                    : theme.colors.actionTintOnSolid,
                },
              ]}
            >
              {t("mobile.threads.approveAndApply")}
            </Text>
          )}
        </Pressable>
      </View>
    );
  };

  const metaLineText = binding
    ? [statusLabel, formatHostDisplayName(binding.adeKind), relativeSynced]
        .filter((part) => part.length > 0)
        .join(" · ")
    : "";
  const progressSteps = binding?.progressSteps ?? [];
  const hasSteps = progressSteps.length > 0;
  const hasPrecedingBody = Boolean(
    binding?.pendingApproval || diffModel || cleanedSummary.length > 0,
  );

  return (
    <MobileBottomSheet
      visible={binding !== null}
      onClose={onClose}
      detent="tall"
      title={binding?.title ?? t("editor.defaultThreadTitle")}
      subtitle={binding?.documentTitle || binding?.documentId}
      footer={renderFooter()}
    >
      {binding ? (
        <View style={styles.body}>
          <View style={styles.metaBlock}>
            <View style={styles.metaLineRow}>
              <View style={[styles.statusDot, { backgroundColor: statusTone.dot }]} />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.2}
                style={[
                  styles.metaLineText,
                  theme.typography.tabularNums,
                  { color: theme.colors.mutedForeground },
                ]}
              >
                {metaLineText}
              </Text>
            </View>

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
                    style={[
                      styles.scopeShieldText,
                      { color: scopeShieldVisuals.foregroundColor },
                    ]}
                  >
                    {scopeShieldText}
                  </Text>
                </View>
              ) : null}

              <Pressable
                testID="thread-open-linked-doc-btn"
                accessibilityRole="button"
                accessibilityLabel={t("mobile.threads.openLinkedDoc")}
                hitSlop={8}
                onPress={handleOpenLinkedDoc}
                style={({ pressed }) => [
                  styles.openDocInlineLink,
                  { opacity: pressed ? 0.6 : 1 },
                ]}
              >
                <DocumentTextIcon size={14} color={theme.colors.actionTint} />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.2}
                  style={[styles.openDocInlineLabel, { color: theme.colors.actionTint }]}
                >
                  {t("mobile.threads.openLinkedDoc")}
                </Text>
              </Pressable>
            </View>
          </View>

          <View style={[styles.hairline, { backgroundColor: theme.colors.hairline }]} />

          {binding.pendingApproval ? (
            <View
              testID="thread-approval-callout"
              style={[
                styles.approvalPrompt,
                {
                  backgroundColor: theme.isDark
                    ? "rgba(251, 191, 36, 0.09)"
                    : "rgba(217, 119, 6, 0.07)",
                  borderRadius: theme.radii.pill === 0 ? 0 : 14,
                  borderWidth: StyleSheet.hairlineWidth,
                  borderColor: theme.isDark
                    ? "rgba(251, 191, 36, 0.20)"
                    : "rgba(217, 119, 6, 0.18)",
                },
              ]}
            >
              <View style={styles.approvalHeaderRow}>
                {binding.pendingApproval.risk === "high" ? (
                  <ShieldWarningIcon size={16} color={theme.colors.warning} />
                ) : (
                  <ShieldCheckIcon size={16} color={theme.colors.warning} />
                )}
                <Text style={[styles.approvalTitle, { color: theme.colors.warning }]}>
                  {binding.pendingApproval.action}
                </Text>
              </View>
              {binding.pendingApproval.question ? (
                <Text style={[styles.approvalBody, { color: theme.colors.foreground }]}>
                  {binding.pendingApproval.question}
                </Text>
              ) : null}
              {binding.pendingApproval.context ? (
                <Text style={[styles.approvalContext, { color: theme.colors.mutedForeground }]}>
                  {binding.pendingApproval.context}
                </Text>
              ) : null}
            </View>
          ) : null}

          {diffModel ? (
            <ThreadDiffPreview
              lines={diffModel.lines}
              tokens={diffModel.tokens}
              additions={diffModel.additions}
              deletions={diffModel.deletions}
            />
          ) : null}

          {cleanedSummary.length > 0 ? (
            <View style={styles.summarySection}>
              <NativeRichText markdown={cleanedSummary} usePaperPalette={false} compact />
            </View>
          ) : null}

          {cleanedSummary.length === 0 && !diffModel ? (
            <Text style={[styles.emptySummary, { color: theme.colors.mutedForeground }]}>
              {t("inbox.completedSummaryEmpty")}
            </Text>
          ) : null}

          {hasSteps ? (
            <>
              {hasPrecedingBody ? (
                <View style={[styles.hairline, { backgroundColor: theme.colors.hairline }]} />
              ) : null}
              <View style={styles.stepsList}>
                {progressSteps.map((step) => {
                  const isDone = step.status === "completed";
                  return (
                    <View key={step.id} style={styles.stepRow}>
                      {renderProgressStepIcon(step.status, theme)}
                      <Text
                        style={[
                          styles.stepText,
                          {
                            color: isDone
                              ? theme.colors.foreground
                              : theme.colors.mutedForeground,
                          },
                        ]}
                      >
                        {step.label}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </>
          ) : null}
        </View>
      ) : null}
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: {
    gap: 12,
    paddingBottom: 12,
  },
  metaBlock: {
    gap: 6,
  },
  metaLineRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    flexShrink: 0,
  },
  metaLineText: {
    flex: 1,
    fontSize: 13.5,
    lineHeight: 19,
    fontWeight: "500",
  },
  scopeActionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
  },
  scopeStrip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexShrink: 1,
  },
  scopeShieldText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    flexShrink: 1,
  },
  openDocInlineLink: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 32,
    marginLeft: "auto",
    justifyContent: "flex-end",
    flexShrink: 0,
  },
  openDocInlineLabel: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
  },
  hairline: {
    height: StyleSheet.hairlineWidth,
  },
  approvalPrompt: {
    paddingHorizontal: 14,
    paddingVertical: 11,
    gap: 5,
  },
  approvalHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  approvalTitle: {
    flex: 1,
    fontSize: 14.5,
    lineHeight: 20,
    fontWeight: "700",
  },
  approvalBody: {
    fontSize: 14.5,
    lineHeight: 21,
  },
  approvalContext: {
    fontSize: 13.5,
    lineHeight: 19,
  },
  summarySection: {
    paddingVertical: 2,
  },
  emptySummary: {
    fontSize: 14.5,
    lineHeight: 20,
  },
  stepsList: {
    gap: 8,
    paddingVertical: 2,
  },
  stepRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  stepText: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
  },
  approvalActionsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  approvalActionBtn: {
    flex: 1,
    minHeight: 50,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  approvalActionText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
    textAlign: "center",
  },
});
