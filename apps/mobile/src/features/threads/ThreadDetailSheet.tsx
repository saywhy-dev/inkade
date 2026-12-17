import {
  asDocumentId,
  asProjectId,
  asTaskId,
  formatHostDisplayName,
  type AdeThreadBinding,
  type EntityRef,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useApproveThreadBindingMutation,
  useOptionalInkadeSdkContext,
  useSessionCapabilities,
  useUndoThreadApprovalMutation,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MobileBottomSheet, MobileButton, NativeRichText } from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { ThreadDetailFooter } from "./ThreadDetailFooter.tsx";
import {
  ThreadApprovalCallout,
  ThreadDetailHeaderMeta,
  ThreadProgressStepsList,
} from "./ThreadDetailHeaderMeta.tsx";
import { ThreadDiffPreview } from "./ThreadDiffPreview.tsx";
import { ThreadSteeringComposer } from "./ThreadSteeringComposer.tsx";
import {
  buildThreadDiffViewModel,
  canArchiveThreadBinding,
  canRetryThreadBinding,
  hasPendingActionableApproval,
  isThreadSteerable,
  resolveThreadScopeSummary,
  resolveThreadTargetLabel,
  stripDiffCodeFences,
} from "./threads-helpers.ts";
import { useThreadBindingLifecycleActions } from "./useThreadBindingLifecycleActions.ts";

export interface ThreadDetailSheetProps {
  readonly binding: AdeThreadBinding | null;
  readonly spaces?: readonly Space[] | undefined;
  readonly targetSpaceId?: SpaceId | null | undefined;
  readonly onClose: () => void;
  readonly onOpenTarget: (target: EntityRef) => void;
  readonly onBindingUpdated?: ((updated: AdeThreadBinding) => void) | undefined;
}

const EMPTY_SPACES: readonly Space[] = [];

function useThreadApprovalActions(params: {
  readonly binding: AdeThreadBinding | null;
  readonly isOperatorReadOnly: boolean;
  readonly onBindingUpdated?: ((updated: AdeThreadBinding) => void) | undefined;
}) {
  const { binding, isOperatorReadOnly, onBindingUpdated } = params;
  const { t } = useInkadeTranslation();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const [submittingAction, setSubmittingAction] = useState<"approved" | "denied" | "undo" | null>(
    null,
  );
  const approveMutation = useApproveThreadBindingMutation();
  const undoMutation = useUndoThreadApprovalMutation();

  const handleDecision = useCallback(
    async (decision: "approved" | "denied"): Promise<void> => {
      if (!binding || !binding.pendingApproval || submittingAction !== null) return;
      if (isOperatorReadOnly) return;
      if (!sdkCtx?.client) {
        showToast({ message: t("mobile.offline.bannerOffline"), tone: "warning" });
        return;
      }
      setSubmittingAction(decision);
      try {
        const updated = await approveMutation.mutateAsync({
          bindingId: binding.id,
          input: { approvalId: binding.pendingApproval.id, decision },
        });
        const invalidations = [...inkadeInvalidations.threadBindingChanged(queryClient)];
        if (binding.target.entityType === "document") {
          invalidations.push(
            ...inkadeInvalidations.documentChanged(queryClient, {
              documentId: asDocumentId(binding.target.entityId),
            }),
          );
        } else if (binding.target.entityType === "task") {
          invalidations.push(
            ...inkadeInvalidations.taskChanged(queryClient, asTaskId(binding.target.entityId)),
          );
        } else if (binding.target.entityType === "project") {
          invalidations.push(
            ...inkadeInvalidations.projectChanged(queryClient, asProjectId(binding.target.entityId)),
          );
        }
        await Promise.all(invalidations);
        void triggerOutcomeHaptic(hapticsEnabled, decision === "approved" ? "success" : "warning");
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
        setSubmittingAction(null);
      }
    },
    [approveMutation, binding, hapticsEnabled, isOperatorReadOnly, onBindingUpdated, queryClient, sdkCtx?.client, showToast, submittingAction, t],
  );

  const handleUndoApproval = useCallback(async (): Promise<void> => {
    if (!binding || !binding.pendingApproval || submittingAction !== null || isOperatorReadOnly) return;
    if (!sdkCtx?.client) {
      showToast({ message: t("mobile.offline.bannerOffline"), tone: "warning" });
      return;
    }
    setSubmittingAction("undo");
    try {
      const updated = await undoMutation.mutateAsync(binding);
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("agentControl.approvalUndoToast"), tone: "success" });
      onBindingUpdated?.(updated);
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    } finally {
      setSubmittingAction(null);
    }
  }, [binding, hapticsEnabled, isOperatorReadOnly, onBindingUpdated, sdkCtx?.client, showToast, submittingAction, t, undoMutation]);

  return { submittingAction, handleDecision, handleUndoApproval };
}

function formatRuntimeTimestamp(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale || undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    // intentional-fallback: best-effort timestamp formatting failed; show the raw ISO value
    return iso;
  }
}

function ThreadRuntimeDetails({
  binding,
  locale,
  expanded,
  onToggle,
}: {
  readonly binding: AdeThreadBinding;
  readonly locale: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const rows: readonly (readonly [string, string])[] = [
    [t("threads.propHost"), formatHostDisplayName(binding.adeKind)],
    [t("threads.propExternalId"), binding.externalThreadId],
    [t("threads.propNode"), resolveThreadTargetLabel(binding)],
    ...(binding.externalWorkspaceId
      ? [[t("threads.propWorkspace"), binding.externalWorkspaceId] as const]
      : []),
    [t("threads.propCreated"), formatRuntimeTimestamp(binding.createdAt, locale)],
    [t("threads.propSynced"), formatRuntimeTimestamp(binding.lastSyncedAt, locale)],
    ...(binding.cancelRequestedAt
      ? [[t("threads.cancelRequested"), formatRuntimeTimestamp(binding.cancelRequestedAt, locale)] as const]
      : []),
    ...(binding.leaseExpiresAt
      ? [[t("threads.leaseExpires"), formatRuntimeTimestamp(binding.leaseExpiresAt, locale)] as const]
      : []),
  ];

  return (
    <View style={styles.runtimeDetails}>
      <Pressable
        testID="thread-runtime-details-toggle"
        accessibilityRole="button"
        accessibilityLabel={t("mobile.threads.runtimeDetails")}
        accessibilityState={{ expanded }}
        onPress={onToggle}
        style={[styles.runtimeToggle, { borderColor: theme.colors.hairline }]}
      >
        <Text style={[styles.runtimeToggleLabel, { color: theme.colors.mutedForeground }]}>
          {t("mobile.threads.runtimeDetails")}
        </Text>
        <Text style={[styles.runtimeToggleGlyph, { color: theme.colors.mutedForeground }]}>
          {expanded ? "−" : "+"}
        </Text>
      </Pressable>
      {expanded ? (
        <View testID="thread-runtime-details-body" style={styles.runtimeRows}>
          {rows.map(([label, value]) => (
            <View key={label} style={styles.runtimeRow}>
              <Text style={[styles.runtimeLabel, { color: theme.colors.mutedForeground }]}>
                {label}
              </Text>
              <Text
                selectable
                numberOfLines={2}
                style={[styles.runtimeValue, { color: theme.colors.foreground }]}
              >
                {value}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function resolveFooterMode(binding: AdeThreadBinding | null): "pending" | "decided" | null {
  if (!binding) return null;
  if (hasPendingActionableApproval(binding)) return "pending";
  if (binding.pendingApproval && binding.pendingApproval.decision != null) return "decided";
  return null;
}

function ThreadDetailSheetBody({
  binding,
  scopeSummary,
  locale,
  canOpenTarget,
  onOpenTarget,
  diffModel,
  cleanedSummary,
  isOperatorReadOnly,
  onBindingUpdated,
  retrying,
  archiving,
  retryBinding,
  archiveBinding,
  progressSteps,
  hasPrecedingBody,
  runtimeDetailsExpanded,
  onToggleRuntimeDetails,
}: {
  readonly binding: AdeThreadBinding;
  readonly scopeSummary: ReturnType<typeof resolveThreadScopeSummary> | null;
  readonly locale: string;
  readonly canOpenTarget: boolean;
  readonly onOpenTarget: () => void;
  readonly diffModel: ReturnType<typeof buildThreadDiffViewModel> | null;
  readonly cleanedSummary: string;
  readonly isOperatorReadOnly: boolean;
  readonly onBindingUpdated?: ((updated: AdeThreadBinding) => void) | undefined;
  readonly retrying: boolean;
  readonly archiving: boolean;
  readonly retryBinding: (id: AdeThreadBinding["id"]) => Promise<void>;
  readonly archiveBinding: (id: AdeThreadBinding["id"]) => Promise<void>;
  readonly progressSteps: readonly NonNullable<AdeThreadBinding["progressSteps"]>[number][];
  readonly hasPrecedingBody: boolean;
  readonly runtimeDetailsExpanded: boolean;
  readonly onToggleRuntimeDetails: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const showLifecycleRow = canRetryThreadBinding(binding) || canArchiveThreadBinding(binding);

  return (
    <View style={styles.body}>
      <ThreadDetailHeaderMeta
        binding={binding}
        scopeSummary={scopeSummary}
        locale={locale}
        onOpenTarget={canOpenTarget ? onOpenTarget : undefined}
      />
      <View style={[styles.hairline, { backgroundColor: theme.colors.hairline }]} />
      {binding.pendingApproval ? <ThreadApprovalCallout approval={binding.pendingApproval} /> : null}
      {diffModel ? (
        <ThreadDiffPreview
          lines={diffModel.lines}
          tokens={diffModel.tokens}
          oldText={diffModel.oldText}
          newText={diffModel.newText}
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
      {isThreadSteerable(binding.status) ? (
        <ThreadSteeringComposer
          binding={binding}
          disabled={isOperatorReadOnly}
          onUpdated={onBindingUpdated}
        />
      ) : null}
      {showLifecycleRow ? (
        <View style={styles.lifecycleRow}>
          {canRetryThreadBinding(binding) ? (
            <MobileButton
              testID="thread-retry-btn"
              variant="tonal"
              size="sm"
              loading={retrying}
              disabled={isOperatorReadOnly || archiving}
              label={t("mobile.threads.retryRun")}
              onPress={() => {
                void retryBinding(binding.id);
              }}
              style={styles.lifecycleButton}
            />
          ) : null}
          {canArchiveThreadBinding(binding) ? (
            <MobileButton
              testID="thread-archive-btn"
              variant="ghost"
              size="sm"
              loading={archiving}
              disabled={isOperatorReadOnly || retrying}
              label={t("mobile.threads.archiveThread")}
              onPress={() => {
                void archiveBinding(binding.id);
              }}
              style={styles.lifecycleButton}
            />
          ) : null}
        </View>
      ) : null}
      {progressSteps.length > 0 ? (
        <>
          {hasPrecedingBody ? (
            <View style={[styles.hairline, { backgroundColor: theme.colors.hairline }]} />
          ) : null}
          <ThreadProgressStepsList steps={progressSteps} />
        </>
      ) : null}
      <ThreadRuntimeDetails
        binding={binding}
        locale={locale}
        expanded={runtimeDetailsExpanded}
        onToggle={onToggleRuntimeDetails}
      />
    </View>
  );
}

export function ThreadDetailSheet({
  binding,
  spaces,
  targetSpaceId,
  onClose,
  onOpenTarget,
  onBindingUpdated,
}: ThreadDetailSheetProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const locale = i18n.language || "en-US";
  const connection = useAppStore((s) => s.connection);
  const isOnline = useAppStore((s) => s.isOnline);
  const sessionExpired = useAppStore((s) => s.sessionExpired);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const [runtimeDetailsExpanded, setRuntimeDetailsExpanded] = useState(false);

  useEffect(() => {
    setRuntimeDetailsExpanded(false);
  }, [binding?.id]);

  const isConnected = connection.status === "connected";
  const cachedWhoami = isConnected ? connection.whoami : null;
  const sessionCaps = useSessionCapabilities({
    whoami: isOnline && isConnected ? undefined : cachedWhoami,
    enabled: isConnected && isOnline && binding !== null,
  });
  const isOperatorReadOnly =
    !isConnected ||
    sessionExpired ||
    (isOnline && (sessionCaps.isPending || sessionCaps.isError)) ||
    sessionCaps.isOperatorReadOnly;
  const effectiveSpaces =
    spaces ?? sessionCaps.whoami?.visibleSpaces ?? cachedWhoami?.visibleSpaces ?? EMPTY_SPACES;

  const scopeSummary = useMemo(
    () =>
      binding
        ? resolveThreadScopeSummary(binding, effectiveSpaces, { targetSpaceId })
        : null,
    [binding, effectiveSpaces, targetSpaceId],
  );
  const diffModel = useMemo(() => (binding ? buildThreadDiffViewModel(binding) : null), [binding]);
  const cleanedSummary = useMemo(() => {
    const raw = binding?.lastSummary ?? "";
    if (!raw.trim()) return "";
    return diffModel ? stripDiffCodeFences(raw) : raw.trim();
  }, [binding?.lastSummary, diffModel]);

  const { submittingAction, handleDecision, handleUndoApproval } = useThreadApprovalActions({
    binding,
    isOperatorReadOnly,
    onBindingUpdated,
  });
  const { retryBinding, archiveBinding, retrying, archiving } =
    useThreadBindingLifecycleActions(onBindingUpdated);

  const handleOpenTarget = useCallback((): void => {
    if (!binding) return;
    void triggerSelectionHaptic(hapticsEnabled);
    onClose();
    onOpenTarget(binding.target);
  }, [binding, hapticsEnabled, onClose, onOpenTarget]);

  const canOpenTarget =
    binding?.target.entityType === "document" ||
    binding?.target.entityType === "task" ||
    binding?.target.entityType === "project" ||
    binding?.target.entityType === "space";

  const footerMode = resolveFooterMode(binding);
  const progressSteps = binding?.progressSteps ?? [];
  const hasPrecedingBody = Boolean(binding?.pendingApproval || diffModel || cleanedSummary.length > 0);

  return (
    <MobileBottomSheet
      visible={binding !== null}
      onClose={onClose}
      detent="tall"
      title={binding?.title ?? t("editor.defaultThreadTitle")}
      subtitle={binding ? resolveThreadTargetLabel(binding) : undefined}
      footer={
        binding && footerMode ? (
          <ThreadDetailFooter
            mode={footerMode}
            submittingAction={submittingAction}
            isOperatorReadOnly={isOperatorReadOnly}
            onApprove={() => void handleDecision("approved")}
            onReject={() => void handleDecision("denied")}
            onUndoApproval={() => void handleUndoApproval()}
          />
        ) : undefined
      }
    >
      {binding ? (
        <ThreadDetailSheetBody
          binding={binding}
          scopeSummary={scopeSummary}
          locale={locale}
          canOpenTarget={canOpenTarget}
          onOpenTarget={handleOpenTarget}
          diffModel={diffModel}
          cleanedSummary={cleanedSummary}
          isOperatorReadOnly={isOperatorReadOnly}
          onBindingUpdated={onBindingUpdated}
          retrying={retrying}
          archiving={archiving}
          retryBinding={retryBinding}
          archiveBinding={archiveBinding}
          progressSteps={progressSteps}
          hasPrecedingBody={hasPrecedingBody}
          runtimeDetailsExpanded={runtimeDetailsExpanded}
          onToggleRuntimeDetails={() => setRuntimeDetailsExpanded((prev) => !prev)}
        />
      ) : null}
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 12, paddingBottom: 12 },
  hairline: { height: StyleSheet.hairlineWidth },
  summarySection: { paddingVertical: 2 },
  emptySummary: { fontSize: 14.5, lineHeight: 20 },
  runtimeDetails: { gap: 8, paddingTop: 2 },
  lifecycleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  lifecycleButton: { flex: 1 },
  runtimeToggle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 38,
    paddingHorizontal: 2,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
  },
  runtimeToggleLabel: { fontSize: 12.5, lineHeight: 17, fontWeight: "600" },
  runtimeToggleGlyph: { fontSize: 16, lineHeight: 18, fontWeight: "600" },
  runtimeRows: { gap: 6 },
  runtimeRow: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  runtimeLabel: { width: 96, fontSize: 12, lineHeight: 17 },
  runtimeValue: { flex: 1, fontSize: 12, lineHeight: 17 },
});
