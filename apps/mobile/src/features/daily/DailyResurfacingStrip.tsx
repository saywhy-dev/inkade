import type { DocumentId, DocumentSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeRelatedDocuments } from "@inkade/client-runtime";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { HistoryIcon } from "@solar-icons/react-native/linear/history";
import { ShuffleIcon } from "@solar-icons/react-native/linear/shuffle";
import React, { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  MobileEmptyState,
  resolveCompactHitSlop,
  resolveMobileTouchTarget,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { DailyResurfacingCard } from "./DailyResurfacingCard.tsx";
import { buildResurfacingCandidates, selectResurfacingBatch } from "./daily-helpers.ts";

export interface DailyResurfacingStripProps {
  readonly selectedDate?: string | undefined;
  readonly isLoading?: boolean | undefined;
  readonly documentId: DocumentId | undefined;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly todayDate: string;
  readonly onOpenDocument: (documentId: DocumentId) => void;
}

const RELATED_FETCH_LIMIT = 6;

function DailyResurfacingHeader({
  expanded,
  visibleCount,
  canShuffle,
  onToggleExpanded,
  onShuffle,
}: {
  readonly expanded: boolean;
  readonly visibleCount: number;
  readonly canShuffle: boolean;
  readonly onToggleExpanded: () => void;
  readonly onShuffle: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;
  const minTouch = resolveMobileTouchTarget(theme);
  const shuffleHitSlop = resolveCompactHitSlop(36, minTouch, 8);

  return (
    <View style={[styles.stripHeaderRow, { minHeight: minTouch }]}>
      <Pressable
        testID="daily-resurfacing-toggle"
        accessibilityRole="button"
        accessibilityLabel={t("mobile.daily.resurfacingTitle")}
        accessibilityState={{ expanded }}
        onPress={onToggleExpanded}
        style={({ pressed }) => [
          styles.stripHeaderMain,
          { minHeight: minTouch },
          pressed ? { opacity: 0.72 } : undefined,
        ]}
      >
        <HistoryIcon size={16} color={theme.colors.statusIconForeground} />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.stripTitle, { color: theme.colors.foreground }]}
        >
          {t("mobile.daily.resurfacingTitle")}
        </Text>
        <Text
          maxFontSizeMultiplier={1.15}
          style={[styles.stripCount, theme.typography.tabularNums, { color: theme.colors.mutedForeground }]}
        >
          {String(visibleCount)}
        </Text>
        {expanded ? (
          <AltArrowDownIcon size={15} color={theme.colors.statusIconForeground} />
        ) : (
          <AltArrowRightIcon size={15} color={theme.colors.statusIconForeground} />
        )}
      </Pressable>

      <Pressable
        testID="daily-resurfacing-shuffle-btn"
        accessibilityRole="button"
        accessibilityLabel={t("mobile.daily.resurfaceShuffle")}
        accessibilityState={{ disabled: !canShuffle }}
        disabled={!canShuffle}
        hitSlop={shuffleHitSlop}
        onPress={onShuffle}
        style={({ pressed }) => {
          let opacity = 1;
          if (!canShuffle) opacity = 0.38;
          else if (pressed) opacity = 0.7;
          return [
            styles.bareActionBtn,
            { opacity, transform: [{ scale: pressed && canShuffle ? pressScale : 1 }] },
          ];
        }}
      >
        <ShuffleIcon size={14} color={theme.colors.actionTint} />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.15}
          style={[styles.bareActionText, { color: theme.colors.actionTint }]}
        >
          {t("mobile.daily.resurfaceShuffle")}
        </Text>
      </Pressable>
    </View>
  );
}

export function DailyResurfacingStrip({
  selectedDate,
  isLoading = false,
  documentId,
  workspaceDocs,
  todayDate,
  onOpenDocument,
}: DailyResurfacingStripProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isOnline = useAppStore((s) => s.isOnline);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const [expanded, setExpanded] = useState(false);
  const [shuffleStep, setShuffleStep] = useState(0);
  const [keptIds, setKeptIds] = useState<ReadonlySet<string>>(() => new Set());
  const [snoozedIds, setSnoozedIds] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    setExpanded(false);
    setShuffleStep(0);
    setKeptIds(new Set());
    setSnoozedIds(new Set());
  }, [selectedDate]);

  const relatedQuery = useInkadeRelatedDocuments(documentId, RELATED_FETCH_LIMIT, {
    enabled: Boolean(documentId) && isOnline,
  });
  const untitledLabel = t("common.untitled");

  const candidates = useMemo(
    () =>
      buildResurfacingCandidates({
        relatedHits: relatedQuery.data ?? [],
        workspaceDocs,
        excludeDocumentId: documentId,
        todayIso: todayDate,
        untitledLabel,
      }),
    [documentId, relatedQuery.data, todayDate, untitledLabel, workspaceDocs],
  );
  const batch = useMemo(
    () => selectResurfacingBatch(candidates, { shuffleStep, snoozedIds, keptIds, maxItems: 3 }),
    [candidates, keptIds, shuffleStep, snoozedIds],
  );

  if (isLoading || candidates.length === 0) return null;

  const handleToggleKeep = (targetDocId: string): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    setKeptIds((prev) => {
      const next = new Set(prev);
      if (next.has(targetDocId)) next.delete(targetDocId);
      else next.add(targetDocId);
      return next;
    });
  };

  const handleSnooze = (targetDocId: string): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    setKeptIds((prev) => {
      if (!prev.has(targetDocId)) return prev;
      const next = new Set(prev);
      next.delete(targetDocId);
      return next;
    });
    setSnoozedIds((prev) => {
      const next = new Set(prev);
      next.add(targetDocId);
      return next;
    });
  };

  return (
    <View
      testID="daily-resurfacing-strip"
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.subtleSurface,
          borderRadius: theme.radii.group,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.colors.surfaceRim,
        },
      ]}
    >
      <DailyResurfacingHeader
        expanded={expanded}
        visibleCount={batch.visible.length}
        canShuffle={batch.canShuffle}
        onToggleExpanded={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          setExpanded((prev) => !prev);
        }}
        onShuffle={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          setShuffleStep((prev) => prev + 1);
          if (!expanded) setExpanded(true);
        }}
      />

      {expanded ? (
        <View style={[styles.list, { borderTopColor: theme.colors.hairline }]}>
          {batch.visible.length === 0 ? (
            <View style={styles.emptyWrap}>
              <MobileEmptyState compact title={t("mobile.common.empty")} />
            </View>
          ) : (
            batch.visible.map((item, idx) => (
              <DailyResurfacingCard
                key={item.documentId}
                item={item}
                isKept={keptIds.has(item.documentId)}
                showDivider={idx < batch.visible.length - 1}
                hapticsEnabled={hapticsEnabled}
                onOpenDocument={onOpenDocument}
                onToggleKeep={handleToggleKeep}
                onSnooze={handleSnooze}
              />
            ))
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { overflow: "hidden" },
  stripHeaderRow: {
    minHeight: 44,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  stripHeaderMain: { flex: 1, minHeight: 44, flexDirection: "row", alignItems: "center", gap: 7 },
  stripTitle: { fontSize: 14, lineHeight: 19, fontWeight: "600" },
  stripCount: { fontSize: 13, lineHeight: 17, fontWeight: "500" },
  bareActionBtn: {
    minHeight: 36,
    paddingHorizontal: 4,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  bareActionText: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  list: { borderTopWidth: StyleSheet.hairlineWidth },
  emptyWrap: { paddingVertical: 6 },
});
