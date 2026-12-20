import { useInkadeTranslation } from "@inkade/i18n";
import type { BlockedMutationDetail } from "@inkade/sync-engine";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import { MobileButton } from "./native/index.ts";

export interface BlockedMutationsSectionProps {
  readonly items: readonly BlockedMutationDetail[];
  readonly busyIds: ReadonlySet<string>;
  readonly onRetry: (id: string) => void;
  readonly onDiscard: (id: string) => void;
}

export function BlockedMutationsSection({
  items,
  busyIds,
  onRetry,
  onDiscard,
}: BlockedMutationsSectionProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  if (items.length === 0) {
    return null;
  }

  return (
    <View style={styles.wrapper}>
      {items.map((detail) => {
        const id = detail.mutation.mutationId;
        const isBusy = busyIds.has(id);
        const blockerIds = [
          ...detail.deadLetterBlockerIds,
          ...detail.conflictBlockerIds,
        ];
        const canRetry = detail.canRetryDirectly && detail.allowedActions.includes("retry");

        return (
          <View
            key={id}
            style={[
              styles.itemCard,
              {
                backgroundColor: theme.colors.subtleSurface,
                borderRadius: theme.radii.control,
              },
            ]}
            testID="mobile-blocked-row"
          >
            <View style={styles.itemHeader}>
              <Text numberOfLines={1} style={[styles.itemTitle, { color: theme.colors.foreground }]}>
                {detail.mutation.op.op}
              </Text>
              <Text
                style={[
                  styles.itemBadge,
                  { color: detail.canRetryDirectly ? theme.colors.actionTint : theme.colors.warning },
                ]}
              >
                {detail.canRetryDirectly
                  ? t("sync.settingsBlockedReadyBadge")
                  : t("sync.settingsBlockedWaitingBadge")}
              </Text>
            </View>
            <Text
              numberOfLines={2}
              style={[styles.itemDetail, { color: theme.colors.mutedForeground }]}
              testID={`mobile-blocked-sources-${id}`}
            >
              {blockerIds.length > 0
                ? t("sync.settingsBlockedSourcesLabel", { ids: blockerIds.join(", ") })
                : t("sync.settingsBlockedNoUpstreamHint")}
            </Text>
            <View style={styles.actionsRow}>
              {canRetry ? (
                <MobileButton
                  disabled={isBusy}
                  icon={<RefreshIcon size={13} color={theme.colors.actionTint} />}
                  label={t("sync.settingsBlockedRetry")}
                  onPress={() => onRetry(id)}
                  size="sm"
                  style={styles.actionBtn}
                  testID={`mobile-blocked-retry-${id}`}
                  variant="secondary"
                />
              ) : null}
              <MobileButton
                disabled={isBusy}
                icon={<TrashBinMinimalisticIcon size={13} color={theme.colors.destructive} />}
                label={t("sync.settingsBlockedDiscard")}
                onPress={() => onDiscard(id)}
                size="sm"
                style={styles.actionBtn}
                testID={`mobile-blocked-discard-${id}`}
                variant="destructive"
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: 10 },
  itemCard: { padding: 12, gap: 8 },
  itemHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  itemTitle: { flex: 1, fontSize: 14.5, lineHeight: 20, fontWeight: "600", fontFamily: "monospace" },
  itemBadge: { fontSize: 12.5, lineHeight: 16, fontWeight: "600" },
  itemDetail: { fontSize: 13, lineHeight: 18 },
  actionsRow: { flexDirection: "row", gap: 8 },
  actionBtn: { flex: 1, minHeight: 44 },
});
