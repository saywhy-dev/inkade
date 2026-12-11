import {
  asDocumentId,
  asProjectId,
  asTaskId,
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
  useUndoThreadApprovalMutation,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import React, { useCallback, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { MobileBottomSheet, NativeRichText } from "../../components/native/index.ts";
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
import {
  buildThreadDiffViewModel,
  hasPendingActionableApproval,
  resolveThreadScopeSummary,
  resolveThreadTargetLabel,
  stripDiffCodeFences,
} from "./threads-helpers.ts";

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
  readonly isReadOnlyScope: boolean;
  readonly onBindingUpdated?: ((updated: AdeThreadBinding) => void) | undefined;
}) {
  const { binding, isReadOnlyScope, onBindingUpdated } = params;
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
      if (decision === "approved" && isReadOnlyScope) return;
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
    [approveMutation, binding, hapticsEnabled, isReadOnlyScope, onBindingUpdated, queryClient, sdkCtx?.client, showToast, submittingAction, t],
  );

  const handleUndoApproval = useCallback(async (): Promise<void> => {
    if (!binding || !binding.pendingApproval || submittingAction !== null || isReadOnlyScope) return;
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
  }, [binding, hapticsEnabled, isReadOnlyScope, onBindingUpdated, sdkCtx?.client, showToast, submittingAction, t, undoMutation]);

  return { submittingAction, handleDecision, handleUndoApproval };
}

function resolveFooterMode(binding: AdeThreadBinding | null): "pending" | "decided" | null {
  if (!binding) return null;
  if (hasPendingActionableApproval(binding)) return "pending";
  if (binding.pendingApproval && binding.pendingApproval.decision != null) return "decided";
  return null;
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
  const { theme } = useMobileTheme();
  const connection = useAppStore((s) => s.connection);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const whoami = connection.status === "connected" ? connection.whoami : null;
  const effectiveSpaces = spaces ?? whoami?.visibleSpaces ?? EMPTY_SPACES;
  const tokenPermission = whoami?.scope.permission ?? null;

  const scopeSummary = useMemo(
    () =>
      binding
        ? resolveThreadScopeSummary(binding, effectiveSpaces, { targetSpaceId, tokenPermission })
        : null,
    [binding, effectiveSpaces, targetSpaceId, tokenPermission],
  );
  const diffModel = useMemo(() => (binding ? buildThreadDiffViewModel(binding) : null), [binding]);
  const cleanedSummary = useMemo(() => {
    const raw = binding?.lastSummary ?? "";
    if (!raw.trim()) return "";
    return diffModel ? stripDiffCodeFences(raw) : raw.trim();
  }, [binding?.lastSummary, diffModel]);

  const isReadOnlyScope = scopeSummary?.posture === "read_only";
  const { submittingAction, handleDecision, handleUndoApproval } = useThreadApprovalActions({
    binding,
    isReadOnlyScope,
    onBindingUpdated,
  });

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
            isReadOnlyScope={isReadOnlyScope}
            onApprove={() => void handleDecision("approved")}
            onReject={() => void handleDecision("denied")}
            onUndoApproval={() => void handleUndoApproval()}
          />
        ) : undefined
      }
    >
      {binding ? (
        <View style={styles.body}>
          <ThreadDetailHeaderMeta
            binding={binding}
            scopeSummary={scopeSummary}
            locale={locale}
            onOpenTarget={canOpenTarget ? handleOpenTarget : undefined}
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
          {progressSteps.length > 0 ? (
            <>
              {hasPrecedingBody ? (
                <View style={[styles.hairline, { backgroundColor: theme.colors.hairline }]} />
              ) : null}
              <ThreadProgressStepsList steps={progressSteps} />
            </>
          ) : null}
        </View>
      ) : null}
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 12, paddingBottom: 12 },
  hairline: { height: StyleSheet.hairlineWidth },
  summarySection: { paddingVertical: 2 },
  emptySummary: { fontSize: 14.5, lineHeight: 20 },
});
