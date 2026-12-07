import { formatRelativeTime, type AdeThreadBinding, type DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { ClockCircleIcon } from "@solar-icons/react-native/linear/clock-circle";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  MobileBottomSheet,
  NativeRichText,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { ThreadDiffPreview } from "./ThreadDiffPreview.tsx";
import {
  buildThreadDiffViewModel,
  resolveThreadStatusLabelKey,
} from "./threads-helpers.ts";

export interface ThreadDetailSheetProps {
  readonly binding: AdeThreadBinding | null;
  readonly onClose: () => void;
  readonly onOpenDocument: (documentId: DocumentId) => void;
}

export function ThreadDetailSheet({
  binding,
  onClose,
  onOpenDocument,
}: ThreadDetailSheetProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const locale = i18n.language || "en-US";
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const diffModel = useMemo(
    () => (binding ? buildThreadDiffViewModel(binding) : null),
    [binding],
  );

  const statusTone = binding ? theme.colors.ade[binding.status] : theme.colors.ade.queued;
  const statusLabel = binding ? t(resolveThreadStatusLabelKey(binding.status)) : "";
  const relativeSynced = binding
    ? formatRelativeTime(binding.lastSyncedAt, { locale })
    : "";

  const handleOpenLinkedDoc = (): void => {
    if (!binding) return;
    void triggerSelectionHaptic(hapticsEnabled);
    const targetDocId = binding.documentId;
    onClose();
    onOpenDocument(targetDocId);
  };

  return (
    <MobileBottomSheet
      visible={binding !== null}
      onClose={onClose}
      detent="tall"
      title={binding?.title ?? t("editor.defaultThreadTitle")}
      subtitle={binding?.documentTitle || binding?.documentId}
      footer={
        binding ? (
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
        ) : undefined
      }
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
                {binding.adeKind}
              </Text>
            </View>

            <View style={styles.timeBadge}>
              <ClockCircleIcon size={14} color={theme.colors.mutedForeground} />
              <Text style={[styles.timeText, { color: theme.colors.mutedForeground }]}>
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
              tokens={diffModel.tokens}
              additions={diffModel.additions}
              deletions={diffModel.deletions}
            />
          ) : null}

          {binding.lastSummary ? (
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
              <NativeRichText markdown={binding.lastSummary} usePaperPalette={false} />
            </View>
          ) : (
            <Text style={[styles.emptySummary, { color: theme.colors.mutedForeground }]}>
              {t("inbox.completedSummaryEmpty")}
            </Text>
          )}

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
