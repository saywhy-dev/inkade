import { useInkadeTranslation } from "@inkade/i18n";
import type { OfflineQueuedMutation } from "@inkade/sdk/offline";
import { CopyIcon } from "@solar-icons/react-native/linear/copy";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import { HoldConfirmButton } from "./HoldConfirmButton.tsx";

export interface DeadLetterQueueSectionProps {
  readonly items: readonly OfflineQueuedMutation[];
  readonly busyId: string | null;
  readonly onRetry: (id: string) => void;
  readonly onCopyMarkdown: (item: OfflineQueuedMutation) => void;
  readonly onDiscard: (id: string) => void;
}

function summarizeMutationTitle(mutation: OfflineQueuedMutation): string {
  switch (mutation.kind) {
    case "create_document":
      return mutation.input.title?.trim() || mutation.id;
    case "update_document":
      return mutation.input.title ?? mutation.documentId;
    case "daily_append":
      return `Daily · ${mutation.date}`;
    case "batch_outline":
      return mutation.documentId;
  }
}

export function DeadLetterQueueSection({
  items,
  busyId,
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
    <View style={[styles.wrapper, { borderTopColor: theme.colors.border }]}>
      {items.map((item) => {
        const statusPrefix =
          item.lastError?.status !== undefined ? `HTTP ${item.lastError.status} · ` : "";
        const errorText = `${statusPrefix}${item.lastError?.message ?? t("common.unknownError")}`;
        const isBusy = busyId === item.id;

        return (
          <View
            key={item.id}
            style={[
              styles.itemCard,
              {
                backgroundColor: theme.colors.background,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <View style={styles.itemHeader}>
              <Text numberOfLines={1} style={[styles.itemTitle, { color: theme.colors.foreground }]}>
                {summarizeMutationTitle(item)}
              </Text>
              <Text style={[styles.itemKind, { color: theme.colors.mutedForeground }]}>
                {item.kind}
              </Text>
            </View>
            <Text numberOfLines={2} style={[styles.itemError, { color: theme.colors.destructive }]}>
              {errorText}
            </Text>
            <View style={styles.actionsRow}>
              <Pressable
                accessibilityRole="button"
                disabled={isBusy}
                onPress={() => onRetry(item.id)}
                style={[
                  styles.smallBtn,
                  {
                    backgroundColor: theme.colors.card,
                    borderColor: theme.colors.border,
                    opacity: isBusy ? 0.5 : 1,
                  },
                ]}
              >
                <RefreshIcon size={13} color={theme.colors.foreground} />
                <Text style={[styles.smallBtnText, { color: theme.colors.foreground }]}>
                  {t("common.retry")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={isBusy}
                onPress={() => onCopyMarkdown(item)}
                style={[
                  styles.smallBtn,
                  {
                    backgroundColor: theme.colors.card,
                    borderColor: theme.colors.border,
                    opacity: isBusy ? 0.5 : 1,
                  },
                ]}
              >
                <CopyIcon size={13} color={theme.colors.foreground} />
                <Text style={[styles.smallBtnText, { color: theme.colors.foreground }]}>
                  {t("mobile.offline.copyMarkdownBtn")}
                </Text>
              </Pressable>
            </View>
            <HoldConfirmButton
              disabled={isBusy}
              holdingLabel={t("mobile.common.keepHolding")}
              icon={<TrashBinMinimalisticIcon size={14} color={theme.colors.destructive} />}
              label={t("mobile.offline.holdDiscardBtn")}
              onConfirm={() => onDiscard(item.id)}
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
    borderWidth: 1,
    borderRadius: 6,
    padding: 10,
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
    fontSize: 13.5,
    fontWeight: "600",
  },
  itemKind: {
    fontSize: 11.5,
    fontWeight: "500",
  },
  itemError: {
    fontSize: 12,
    lineHeight: 16,
  },
  actionsRow: {
    flexDirection: "row",
    gap: 8,
  },
  smallBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderWidth: 1,
    borderRadius: 6,
    paddingVertical: 7,
    paddingHorizontal: 10,
  },
  smallBtnText: {
    fontSize: 12.5,
    fontWeight: "600",
  },
});
