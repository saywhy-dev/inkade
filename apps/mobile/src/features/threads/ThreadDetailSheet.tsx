import {
  formatHostDisplayName,
  formatRelativeTime,
  type AdeThreadBinding,
  type DocumentId,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { ClockCircleIcon } from "@solar-icons/react-native/linear/clock-circle";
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
  readonly backgroundColor: string;
  readonly borderColor: string;
  readonly foregroundColor: string;
  readonly useWarningIcon: boolean;
}

function resolveScopeShieldVisuals(
  posture: ThreadScopePosture,
  theme: MobileTheme,
): ScopeShieldVisuals {
  if (posture === "approval_gated") {
    return {
      backgroundColor: theme.colors.warningSubtle,
      borderColor: theme.colors.warning,
      foregroundColor: theme.colors.warning,
      useWarningIcon: true,
    };
  }
  if (posture === "writable") {
    return {
      backgroundColor: theme.colors.infoSubtle,
      borderColor: theme.colors.info,
      foregroundColor: theme.colors.info,
      useWarningIcon: false,
    };
  }
  return {
    backgroundColor: theme.colors.muted,
    borderColor: theme.colors.border,
    foregroundColor: theme.colors.recessedForeground,
    useWarningIcon: false,
  };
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
    if (!binding) return undefined;
    const isBusy = submittingDecision !== null;

    if (canRespondApproval) {
      return (
        <View style={styles.footerStack}>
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
                  borderColor: theme.colors.destructive,
                  borderWidth: Math.max(1.5, theme.borderWidth),
                  borderRadius: theme.radii.control,
                  opacity: isBusy || pressed ? 0.78 : 1,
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
                } else if (approveDisabled || pressed) {
                  opacity = 0.82;
                }
                return [
                  styles.approvalActionBtn,
                  {
                    backgroundColor: isReadOnlyScope ? theme.colors.muted : theme.colors.primary,
                    borderRadius: theme.radii.control,
                    opacity,
                  },
                ];
              }}
            >
              {submittingDecision === "approved" ? (
                <ActivityIndicator size="small" color={theme.colors.onPrimary} />
              ) : (
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.2}
                  style={[
                    styles.approvalActionText,
                    {
                      color: isReadOnlyScope
                        ? theme.colors.mutedForeground
                        : theme.colors.onPrimary,
                    },
                  ]}
                >
                  {t("mobile.threads.approveAndApply")}
                </Text>
              )}
            </Pressable>
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("mobile.threads.openLinkedDoc")}
            onPress={handleOpenLinkedDoc}
            style={({ pressed }) => [
              styles.secondaryDocBtn,
              {
                backgroundColor: theme.colors.background,
                borderColor: theme.colors.border,
                borderWidth: theme.borderWidth,
                borderRadius: theme.radii.control,
                opacity: pressed ? 0.82 : 1,
              },
            ]}
          >
            <DocumentTextIcon size={17} color={theme.colors.foreground} />
            <Text
              maxFontSizeMultiplier={1.2}
              style={[styles.secondaryDocLabel, { color: theme.colors.foreground }]}
            >
              {t("mobile.threads.openLinkedDoc")}
            </Text>
          </Pressable>
        </View>
      );
    }

    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("mobile.threads.openLinkedDoc")}
        onPress={handleOpenLinkedDoc}
        style={({ pressed }) => [
          styles.openDocBtn,
          {
            backgroundColor: theme.colors.primary,
            borderRadius: theme.radii.control,
            opacity: pressed ? 0.85 : 1,
          },
        ]}
      >
        <DocumentTextIcon size={18} color={theme.colors.onPrimary} />
        <Text style={[styles.openDocLabel, { color: theme.colors.onPrimary }]}>
          {t("mobile.threads.openLinkedDoc")}
        </Text>
      </Pressable>
    );
  };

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
          <View style={styles.metaStrip}>
            <View
              style={[
                styles.statusPill,
                {
                  backgroundColor: statusTone.bg,
                  borderRadius: theme.radii.pill,
                },
              ]}
            >
              <View style={[styles.statusDot, { backgroundColor: statusTone.dot }]} />
              <Text style={[styles.statusText, { color: statusTone.text }]}>{statusLabel}</Text>
            </View>

            <View
              style={[
                styles.hostPill,
                {
                  backgroundColor: theme.colors.muted,
                  borderRadius: theme.radii.pill,
                },
              ]}
            >
              <Text style={[styles.hostText, { color: theme.colors.mutedForeground }]}>
                {formatHostDisplayName(binding.adeKind)}
              </Text>
            </View>

            {scopeShieldVisuals && scopeShieldText ? (
              <View
                testID="thread-scope-shield-pill"
                style={[
                  styles.scopeShieldPill,
                  {
                    backgroundColor: scopeShieldVisuals.backgroundColor,
                    borderColor: scopeShieldVisuals.borderColor,
                    borderWidth: theme.borderWidth,
                    borderRadius: theme.radii.pill,
                  },
                ]}
              >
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

            <View style={styles.timeBadge}>
              <ClockCircleIcon size={14} color={theme.colors.mutedForeground} />
              <Text
                style={[
                  styles.timeText,
                  theme.typography.tabularNums,
                  { color: theme.colors.mutedForeground },
                ]}
              >
                {relativeSynced}
              </Text>
            </View>
          </View>

          {binding.pendingApproval ? (
            <View
              style={[
                styles.approvalCard,
                {
                  backgroundColor: theme.colors.warningSubtle,
                  borderColor: theme.colors.warning,
                  borderWidth: theme.borderWidth,
                  borderRadius: theme.radii.control,
                },
              ]}
            >
              <Text style={[styles.approvalTitle, { color: theme.colors.warning }]}>
                {binding.pendingApproval.action}
              </Text>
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
            <View
              style={[
                styles.summaryCard,
                {
                  backgroundColor: theme.colors.card,
                  borderColor: theme.colors.border,
                  borderWidth: theme.borderWidth,
                  borderRadius: theme.radii.control,
                },
              ]}
            >
              <NativeRichText markdown={cleanedSummary} usePaperPalette={false} compact />
            </View>
          ) : null}

          {cleanedSummary.length === 0 && !diffModel ? (
            <Text style={[styles.emptySummary, { color: theme.colors.mutedForeground }]}>
              {t("inbox.completedSummaryEmpty")}
            </Text>
          ) : null}

          {binding.progressSteps && binding.progressSteps.length > 0 ? (
            <View
              style={[
                styles.stepsCard,
                {
                  backgroundColor: theme.colors.card,
                  borderColor: theme.colors.border,
                  borderWidth: theme.borderWidth,
                  borderRadius: theme.radii.control,
                },
              ]}
            >
              {binding.progressSteps.map((step) => {
                const isDone = step.status === "completed";
                return (
                  <View key={step.id} style={styles.stepRow}>
                    <CheckCircleIcon
                      size={16}
                      color={isDone ? theme.colors.success : theme.colors.mutedForeground}
                    />
                    <Text
                      style={[
                        styles.stepText,
                        {
                          color: isDone ? theme.colors.foreground : theme.colors.mutedForeground,
                        },
                      ]}
                    >
                      {step.label}
                    </Text>
                  </View>
                );
              })}
            </View>
          ) : null}
        </View>
      ) : null}
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: {
    gap: 14,
    paddingBottom: 16,
  },
  metaStrip: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  statusText: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
  },
  hostPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  hostText: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "500",
  },
  scopeShieldPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    flexShrink: 1,
  },
  scopeShieldText: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
    flexShrink: 1,
  },
  timeBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  timeText: {
    fontSize: 13,
    lineHeight: 17,
  },
  approvalCard: {
    padding: 12,
    gap: 6,
  },
  approvalTitle: {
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
  summaryCard: {
    padding: 14,
  },
  emptySummary: {
    fontSize: 14.5,
    lineHeight: 20,
  },
  stepsCard: {
    padding: 12,
    gap: 8,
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
  footerStack: {
    gap: 10,
  },
  approvalActionsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  approvalActionBtn: {
    flex: 1,
    minHeight: 48,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  approvalActionText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
    textAlign: "center",
  },
  secondaryDocBtn: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 16,
  },
  secondaryDocLabel: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
  openDocBtn: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 16,
  },
  openDocLabel: {
    fontSize: 15.5,
    lineHeight: 20,
    fontWeight: "600",
  },
});
