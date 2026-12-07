import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeRelatedDocuments } from "@inkade/sdk/react";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { HistoryIcon } from "@solar-icons/react-native/linear/history";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MobileRow } from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface DailyResurfacingStripProps {
  readonly documentId: DocumentId | undefined;
  readonly onOpenDocument: (documentId: DocumentId) => void;
}

/**
 * Silent Contextual Resurfacing (G4): remains quietly collapsed at the bottom of Daily
 * with zero popups or notification badges, surfacing <= 3 related notes on demand.
 */
export function DailyResurfacingStrip({
  documentId,
  onOpenDocument,
}: DailyResurfacingStripProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isOnline = useAppStore((s) => s.isOnline);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const [expanded, setExpanded] = useState(false);

  const relatedQuery = useInkadeRelatedDocuments(documentId, 3, {
    enabled: Boolean(documentId) && isOnline,
  });

  const hits = (relatedQuery.data ?? []).slice(0, 3);
  if (hits.length === 0) {
    return null;
  }

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.card,
          borderColor: theme.colors.border,
          borderWidth: theme.borderWidth,
          borderRadius: theme.radii.card,
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("mobile.daily.resurfacingTitle")}
        accessibilityState={{ expanded }}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          setExpanded((prev) => !prev);
        }}
        style={styles.stripHeader}
      >
        <HistoryIcon size={17} color={theme.colors.mutedForeground} />
        <Text
          numberOfLines={1}
          style={[styles.stripTitle, { color: theme.colors.mutedForeground }]}
        >
          {t("mobile.daily.resurfacingTitle")}
        </Text>
        <Text style={[styles.stripCount, { color: theme.colors.mutedForeground }]}>
          {String(hits.length)}
        </Text>
        {expanded ? (
          <AltArrowDownIcon size={16} color={theme.colors.mutedForeground} />
        ) : (
          <AltArrowRightIcon size={16} color={theme.colors.mutedForeground} />
        )}
      </Pressable>

      {expanded ? (
        <View style={[styles.list, { borderTopColor: theme.colors.border }]}>
          {hits.map((hit, idx) => (
            <MobileRow
              key={hit.documentId}
              title={hit.title || t("common.untitled")}
              subtitle={hit.excerpt || undefined}
              showDivider={idx < hits.length - 1}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                onOpenDocument(hit.documentId);
              }}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    overflow: "hidden",
  },
  stripHeader: {
    minHeight: 48,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  stripTitle: {
    flex: 1,
    fontSize: 14,
    lineHeight: 19,
    fontWeight: "600",
  },
  stripCount: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "500",
  },
  list: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
