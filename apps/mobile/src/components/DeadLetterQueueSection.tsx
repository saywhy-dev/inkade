import { useInkadeTranslation } from "@inkade/i18n";
import type { DeadLetterRecord, DiscardDependentAction } from "@inkade/sync-engine";
import { CopyIcon } from "@solar-icons/react-native/linear/copy";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { formatDeadLetterItemViewModel } from "../lib/view-models.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import type { DeadLetterDiscardPreviewState } from "../api/useDeadLetterController.ts";
import { HoldConfirmButton } from "./HoldConfirmButton.tsx";
import { MobileBottomSheet, MobileButton, MobileSegmentedControl } from "./native/index.ts";

export interface DeadLetterQueueSectionProps {
  readonly items: readonly DeadLetterRecord[];
  readonly busyIds: ReadonlySet<string>;
  readonly onRetry: (id: string) => void;
  readonly onCopyMarkdown: (item: DeadLetterRecord) => void;
  readonly onDiscard: (id: string) => void;
}

export function DeadLetterQueueSection({
  items,
  busyIds,
  onRetry,
  onCopyMarkdown,
  onDiscard,
}: DeadLetterQueueSectionProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  if (items.length === 0) {
    return null;
  }

  return (
    <View style={[styles.wrapper, { borderTopColor: theme.colors.hairline }]}>
      {items.map((item) => {
        const vm = formatDeadLetterItemViewModel(item, t("common.unknownError"));
        const isBusy = busyIds.has(vm.id);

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
                {vm.kind}
              </Text>
            </View>
            <Text numberOfLines={2} style={[styles.itemError, { color: theme.colors.destructive }]}>
              {vm.errorText}
            </Text>
            <View style={styles.actionsRow}>
              <MobileButton
                size="sm"
                variant="secondary"
                disabled={isBusy}
                icon={<RefreshIcon size={13} color={theme.colors.actionTint} />}
                label={t("common.retry")}
                onPress={() => onRetry(vm.id)}
                style={styles.actionBtn}
              />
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
      title={t("sync.settingsDeadLetterDiscardConfirmTitle")}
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
          {previewState.preview.isAtomicGroup ? (
            <Text
              maxFontSizeMultiplier={1.25}
              style={[styles.previewText, { color: theme.colors.warning }]}
            >
              {t("sync.settingsDeadLetterDiscardAtomicNotice")}
            </Text>
          ) : (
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
          )}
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
  actionsRow: {
    flexDirection: "row",
    gap: 8,
  },
  actionBtn: {
    flex: 1,
    minHeight: 44,
  },
});
