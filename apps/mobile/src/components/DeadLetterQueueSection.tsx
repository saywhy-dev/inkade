import { useInkadeTranslation } from "@inkade/i18n";
import type { DeadLetterRecord } from "@inkade/sync-engine";
import { CopyIcon } from "@solar-icons/react-native/linear/copy";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { formatDeadLetterItemViewModel } from "../lib/view-models.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import { HoldConfirmButton } from "./HoldConfirmButton.tsx";
import { MobileButton } from "./native/index.ts";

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

const styles = StyleSheet.create({
  wrapper: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    gap: 10,
  },
  itemCard: {
    borderRadius: 12,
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
