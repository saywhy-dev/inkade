import { SYNC_PUSH_ERROR_CODES } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { DeadLetterRecord, DiscardDependentAction } from "@inkade/sync-engine";
import { CopyIcon } from "@solar-icons/react-native/linear/copy";
import { DownloadMinimalisticIcon } from "@solar-icons/react-native/linear/download-minimalistic";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import * as Clipboard from "expo-clipboard";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { formatDeadLetterItemViewModel } from "../lib/view-models.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import type {
  DeadLetterDiscardPreviewState,
  ExportedMobileDeadLetterState,
} from "../api/useDeadLetterController.ts";
import { HoldConfirmButton } from "./HoldConfirmButton.tsx";
import { MobileBottomSheet, MobileButton, MobileSegmentedControl } from "./native/index.ts";

export interface DeadLetterQueueSectionProps {
  readonly items: readonly DeadLetterRecord[];
  readonly busyIds: ReadonlySet<string>;
  readonly exportedPayload?: ExportedMobileDeadLetterState | null | undefined;
  readonly onRetry: (id: string) => void;
  readonly onCopyMarkdown: (item: DeadLetterRecord) => void;
  readonly onExportJson?: ((id: string) => void) | undefined;
  readonly onClearExportedPayload?: (() => void) | undefined;
  readonly onDiscard: (id: string) => void;
}

export function DeadLetterQueueSection({
  items,
  busyIds,
  exportedPayload,
  onRetry,
  onCopyMarkdown,
  onExportJson,
  onClearExportedPayload,
  onDiscard,
}: DeadLetterQueueSectionProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());

  if (items.length === 0) {
    return null;
  }

  const toggleDetails = (id: string): void => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCopyDetails = (detail: string): void => {
    void Clipboard.setStringAsync(detail)
      .then(() => {
        useAppStore.getState().showToast({
          message: t("errors.technicalDetailsCopied"),
          tone: "success",
        });
      })
      .catch(() => {
        useAppStore.getState().showToast({
          message: t("common.unknownError"),
          tone: "error",
        });
      });
  };

  return (
    <View style={[styles.wrapper, { borderTopColor: theme.colors.hairline }]}>
      {items.map((item) => {
        const vm = formatDeadLetterItemViewModel(item, t("common.unknownError"), t);
        const isBusy = busyIds.has(vm.id);
        const isOversized = item.errorCode === SYNC_PUSH_ERROR_CODES.byKey.PayloadTooLarge;
        const blockRetry = isOversized || vm.isUnknownWriteOutcome;
        const detailsExpanded = expandedIds.has(vm.id);

        return (
          <View
            key={vm.id}
            style={[
              styles.itemCard,
              {
                backgroundColor: theme.colors.subtleSurface,
                borderRadius: theme.radii.control,
              },
            ]}
          >
            <View style={styles.itemHeader}>
              <Text numberOfLines={1} style={[styles.itemTitle, { color: theme.colors.foreground }]}>
                {vm.title}
              </Text>
              <Text style={[styles.itemKind, { color: theme.colors.mutedForeground }]}>
                {isOversized ? t("sync.settingsDeadLetterOversizedBadge") : vm.kind}
              </Text>
            </View>
            <Text style={[styles.itemError, { color: theme.colors.destructive }]}>
              {vm.errorText}
            </Text>
            {vm.technicalDetail ? (
              <View style={styles.detailBlock}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: detailsExpanded }}
                  onPress={() => toggleDetails(vm.id)}
                  style={styles.detailToggle}
                  testID={`mobile-dead-letter-details-toggle-${vm.id}`}
                >
                  <Text style={[styles.detailToggleText, { color: theme.colors.mutedForeground }]}>
                    {t("mobile.offline.technicalDetailsLabel")}
                  </Text>
                </Pressable>
                {detailsExpanded ? (
                  <View
                    style={[styles.exportPreview, { borderColor: theme.colors.hairline }]}
                    testID={`mobile-dead-letter-details-${vm.id}`}
                  >
                    <Text selectable style={[styles.exportJson, { color: theme.colors.foreground }]}>
                      {vm.technicalDetail}
                    </Text>
                    <MobileButton
                      icon={<CopyIcon size={13} color={theme.colors.foreground} />}
                      label={t("mobile.offline.copyTechnicalDetails")}
                      onPress={() => handleCopyDetails(vm.technicalDetail!)}
                      size="sm"
                      testID={`mobile-dead-letter-copy-details-${vm.id}`}
                      variant="secondary"
                    />
                  </View>
                ) : null}
              </View>
            ) : null}
            {isOversized ? (
              <Text
                testID={`mobile-dead-letter-oversized-${vm.id}`}
                style={[styles.oversizedHint, { color: theme.colors.warning }]}
              >
                {t("sync.settingsDeadLetterOversizedHint")}
              </Text>
            ) : null}
            <View style={styles.actionsRow}>
              <MobileButton
                testID={`mobile-dead-letter-retry-${vm.id}`}
                size="sm"
                variant="secondary"
                disabled={isBusy || blockRetry}
                icon={<RefreshIcon size={13} color={theme.colors.actionTint} />}
                label={t("common.retry")}
                onPress={() => onRetry(vm.id)}
                style={styles.actionBtn}
              />
              {onExportJson ? (
                <MobileButton
                  testID={`mobile-dead-letter-export-${vm.id}`}
                  size="sm"
                  variant="secondary"
                  disabled={isBusy}
                  icon={<DownloadMinimalisticIcon size={13} color={theme.colors.foreground} />}
                  label={t("mobile.offline.exportJsonBtn")}
                  onPress={() => onExportJson(vm.id)}
                  style={styles.actionBtn}
                />
              ) : null}
              <MobileButton
                size="sm"
                variant="secondary"
                disabled={isBusy}
                icon={<CopyIcon size={13} color={theme.colors.foreground} />}
                label={t("mobile.offline.copyMarkdownBtn")}
                onPress={() => onCopyMarkdown(item)}
                style={styles.actionBtn}
              />
            </View>
            {exportedPayload && exportedPayload.mutationId === vm.id ? (
              <View
                testID="mobile-dead-letter-export-preview"
                style={[styles.exportPreview, { borderColor: theme.colors.hairline }]}
              >
                <Text style={[styles.previewText, { color: theme.colors.mutedForeground }]}>
                  {t("sync.settingsDeadLetterExportPreviewTitle", { id: exportedPayload.mutationId })}
                </Text>
                <Text selectable style={[styles.exportJson, { color: theme.colors.foreground }]}>
                  {exportedPayload.json}
                </Text>
                {onClearExportedPayload ? (
                  <MobileButton
                    size="sm"
                    variant="secondary"
                    label={t("common.close")}
                    onPress={onClearExportedPayload}
                  />
                ) : null}
              </View>
            ) : null}
            <HoldConfirmButton
              disabled={isBusy}
              holdingLabel={t("mobile.common.keepHolding")}
              icon={<TrashBinMinimalisticIcon size={14} color={theme.colors.destructive} />}
              label={t("mobile.offline.holdDiscardBtn")}
              onConfirm={() => onDiscard(vm.id)}
            />
          </View>
        );
      })}
    </View>
  );
}

export interface DeadLetterDiscardPreviewSheetProps {
  readonly previewState: DeadLetterDiscardPreviewState | null;
  readonly onSelectAction: (action: DiscardDependentAction) => void;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}

export function DeadLetterDiscardPreviewSheet({
  previewState,
  onSelectAction,
  onConfirm,
  onClose,
}: DeadLetterDiscardPreviewSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  return (
    <MobileBottomSheet
      visible={previewState !== null}
      onClose={onClose}
      detent="compact"
      scrollable
      dismissOnBackdropPress={!previewState?.submitting}
      title={
        previewState?.kind === "blocked_mutation"
          ? t("sync.settingsBlockedDiscardConfirmTitle")
          : t("sync.settingsDeadLetterDiscardConfirmTitle")
      }
      testID="mobile-dead-letter-discard-sheet"
      footer={
        previewState ? (
          <View style={styles.previewActions}>
            <MobileButton
              testID="mobile-dead-letter-discard-confirm-btn"
              variant="destructive"
              size="lg"
              fullWidth
              loading={previewState.submitting}
              label={
                previewState.preview.isAtomicGroup || previewState.dependentAction === "drop"
                  ? t("sync.settingsDeadLetterDiscardConfirmAll", {
                      count: previewState.preview.totalCount,
                    })
                  : t("sync.settingsDeadLetterDiscardConfirmDetach")
              }
              onPress={onConfirm}
            />
            <MobileButton
              variant="secondary"
              size="md"
              fullWidth
              disabled={previewState.submitting}
              label={t("common.cancel")}
              onPress={onClose}
            />
          </View>
        ) : null
      }
    >
      {previewState ? (
        <View style={styles.previewBody}>
          {previewState.stale ? (
            <Text
              testID="mobile-dead-letter-discard-stale"
              maxFontSizeMultiplier={1.25}
              style={[styles.previewText, { color: theme.colors.warning }]}
            >
              {t("sync.settingsDeadLetterDiscardStaleWarning")}
            </Text>
          ) : null}
          <Text
            maxFontSizeMultiplier={1.25}
            style={[styles.previewText, { color: theme.colors.foreground }]}
          >
            {t("sync.settingsDeadLetterDiscardAffectedSummary", {
              total: previewState.preview.totalCount,
              sameGroup: previewState.preview.sameGroupCount,
              transitive: previewState.preview.transitiveDependentCount,
            })}
          </Text>
          {previewState.preview.entitySummaries.length > 0 ? (
            <View style={[styles.affectedList, { borderColor: theme.colors.hairline }]}>
              {previewState.preview.entitySummaries.slice(0, 12).map((summary) => (
                <Text
                  key={summary.mutationId}
                  maxFontSizeMultiplier={1.25}
                  style={[styles.affectedItem, { color: theme.colors.mutedForeground }]}
                >
                  {summary.mutationId}
                </Text>
              ))}
            </View>
          ) : null}
          {previewState.preview.isAtomicGroup ? (
            <Text
              maxFontSizeMultiplier={1.25}
              style={[styles.previewText, { color: theme.colors.warning }]}
            >
              {t("sync.settingsDeadLetterDiscardAtomicNotice")}
            </Text>
          ) : null}
          {previewState.preview.hasDependents && !previewState.preview.isAtomicGroup ? (
            <MobileSegmentedControl
              testID="mobile-dead-letter-discard-action"
              accessibilityLabel={t("sync.settingsDeadLetterDiscardActionLabel")}
              value={previewState.dependentAction}
              onChange={onSelectAction}
              options={[
                { value: "drop", label: t("sync.settingsDeadLetterDiscardActionDrop") },
                {
                  value: "keep_detached",
                  label: t("sync.settingsDeadLetterDiscardActionDetach"),
                },
              ]}
            />
          ) : null}
          {previewState.errorMessage ? (
            <Text
              maxFontSizeMultiplier={1.25}
              style={[styles.previewText, { color: theme.colors.destructive }]}
            >
              {previewState.errorMessage}
            </Text>
          ) : null}
        </View>
      ) : (
        <View />
      )}
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  previewBody: {
    gap: 12,
  },
  previewActions: {
    gap: 10,
  },
  previewText: {
    fontSize: 13.5,
    lineHeight: 19,
  },
  wrapper: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    gap: 10,
  },
  itemCard: {
    padding: 12,
    gap: 8,
  },
  itemHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  itemTitle: {
    flex: 1,
    fontSize: 15.5,
    lineHeight: 21,
    fontWeight: "600",
  },
  itemKind: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: "500",
  },
  itemError: {
    fontSize: 14,
    lineHeight: 20,
  },
  detailBlock: {
    gap: 6,
  },
  detailToggle: {
    alignSelf: "flex-start",
    paddingVertical: 4,
  },
  detailToggleText: {
    fontSize: 12.5,
    lineHeight: 17,
    fontWeight: "600",
    textDecorationLine: "underline",
  },
  actionsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  actionBtn: {
    flexGrow: 1,
    minHeight: 44,
  },
  oversizedHint: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  exportPreview: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    padding: 10,
    gap: 6,
  },
  exportJson: {
    fontSize: 11.5,
    lineHeight: 16,
    fontFamily: "monospace",
  },
  affectedList: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    padding: 8,
    gap: 4,
  },
  affectedItem: {
    fontSize: 12,
    lineHeight: 16,
    fontFamily: "monospace",
  },
});
