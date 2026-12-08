import type { DocumentId, DocumentSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeRelatedDocuments } from "@inkade/sdk/react";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { CalendarDateIcon } from "@solar-icons/react-native/linear/calendar-date";
import { CheckIcon } from "@solar-icons/react-native/linear/check";
import { HistoryIcon } from "@solar-icons/react-native/linear/history";
import { PinIcon } from "@solar-icons/react-native/linear/pin";
import { ShuffleIcon } from "@solar-icons/react-native/linear/shuffle";
import { SleepingIcon } from "@solar-icons/react-native/linear/sleeping";
import React, { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MobileEmptyState } from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  buildResurfacingCandidates,
  selectResurfacingBatch,
} from "./daily-helpers.ts";

export interface DailyResurfacingStripProps {
  readonly documentId: DocumentId | undefined;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly todayDate: string;
  readonly onOpenDocument: (documentId: DocumentId) => void;
}

const RELATED_FETCH_LIMIT = 6;

/**
 * Silent Contextual Resurfacing (G4 + M-P1-5b): quietly collapsed at the bottom of Daily with
 * original creation dates, 1-tap Shuffle across eligible older notes (<= 3 shown), and session
 * Keep / Snooze triage actions.
 */
export function DailyResurfacingStrip({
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
    () =>
      selectResurfacingBatch(candidates, {
        shuffleStep,
        snoozedIds,
        keptIds,
        maxItems: 3,
      }),
    [candidates, keptIds, shuffleStep, snoozedIds],
  );

  if (candidates.length === 0) {
    return null;
  }

  const handleShuffle = (): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    setShuffleStep((prev) => prev + 1);
    if (!expanded) {
      setExpanded(true);
    }
  };

  const handleToggleKeep = (targetDocId: string): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    setKeptIds((prev) => {
      const next = new Set(prev);
      if (next.has(targetDocId)) {
        next.delete(targetDocId);
      } else {
        next.add(targetDocId);
      }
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
          backgroundColor: theme.colors.card,
          borderColor: theme.colors.border,
          borderWidth: theme.borderWidth,
          borderRadius: theme.radii.card,
        },
      ]}
    >
      <View style={styles.stripHeaderRow}>
        <Pressable
          testID="daily-resurfacing-toggle"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.daily.resurfacingTitle")}
          accessibilityState={{ expanded }}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            setExpanded((prev) => !prev);
          }}
          style={styles.stripHeaderMain}
        >
          <HistoryIcon size={17} color={theme.colors.mutedForeground} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            style={[styles.stripTitle, { color: theme.colors.mutedForeground }]}
          >
            {t("mobile.daily.resurfacingTitle")}
          </Text>
          <Text
            maxFontSizeMultiplier={1.15}
            style={[styles.stripCount, { color: theme.colors.mutedForeground }]}
          >
            {String(batch.visible.length)}
          </Text>
          {expanded ? (
            <AltArrowDownIcon size={16} color={theme.colors.mutedForeground} />
          ) : (
            <AltArrowRightIcon size={16} color={theme.colors.mutedForeground} />
          )}
        </Pressable>

        <Pressable
          testID="daily-resurfacing-shuffle-btn"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.daily.resurfaceShuffle")}
          accessibilityState={{ disabled: !batch.canShuffle }}
          disabled={!batch.canShuffle}
          hitSlop={6}
          onPress={handleShuffle}
          style={({ pressed }) => [
            styles.shufflePill,
            {
              backgroundColor: pressed ? theme.colors.surfaceActive : theme.colors.muted,
              borderRadius: theme.radii.pill,
              opacity: batch.canShuffle ? 1 : 0.42,
            },
          ]}
        >
          <ShuffleIcon size={14} color={theme.colors.foreground} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.15}
            style={[styles.shuffleText, { color: theme.colors.foreground }]}
          >
            {t("mobile.daily.resurfaceShuffle")}
          </Text>
        </Pressable>
      </View>

      {expanded ? (
        <View style={[styles.list, { borderTopColor: theme.colors.border }]}>
          {batch.visible.length === 0 ? (
            <View style={styles.emptyWrap}>
              <MobileEmptyState compact title={t("mobile.common.empty")} />
            </View>
          ) : (
            batch.visible.map((item, idx) => {
              const isKept = keptIds.has(item.documentId);
              return (
                <View
                  key={item.documentId}
                  testID={`daily-resurface-card-${item.documentId}`}
                  style={[
                    styles.cardRow,
                    idx < batch.visible.length - 1
                      ? {
                          borderBottomWidth: StyleSheet.hairlineWidth,
                          borderBottomColor: theme.colors.border,
                        }
                      : undefined,
                  ]}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={item.title}
                    onPress={() => {
                      void triggerSelectionHaptic(hapticsEnabled);
                      onOpenDocument(item.documentId);
                    }}
                    style={({ pressed }) => [
                      styles.cardBody,
                      pressed ? { opacity: 0.72 } : undefined,
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={1.25}
                      style={[styles.cardTitle, { color: theme.colors.foreground }]}
                    >
                      {item.title}
                    </Text>

                    {item.excerpt.length > 0 ? (
                      <Text
                        numberOfLines={2}
                        maxFontSizeMultiplier={1.2}
                        style={[styles.cardExcerpt, { color: theme.colors.mutedForeground }]}
                      >
                        {item.excerpt}
                      </Text>
                    ) : null}
                  </Pressable>

                  <View style={styles.triageRow}>
                    <View style={styles.dateBadge}>
                      <CalendarDateIcon size={14} color={theme.colors.mutedForeground} />
                      <Text
                        numberOfLines={1}
                        maxFontSizeMultiplier={1.15}
                        style={[styles.dateText, { color: theme.colors.mutedForeground }]}
                      >
                        {item.createdAtIso}
                      </Text>
                    </View>

                    <View style={styles.triageActions}>
                      <Pressable
                        testID={`daily-resurface-keep-${item.documentId}`}
                        accessibilityRole="button"
                        accessibilityLabel={t("mobile.daily.resurfaceKeep")}
                        accessibilityState={{ selected: isKept }}
                        hitSlop={6}
                        onPress={() => handleToggleKeep(item.documentId)}
                        style={({ pressed }) => [
                          styles.triagePill,
                          {
                            backgroundColor: isKept ? theme.colors.primarySubtle : theme.colors.muted,
                            borderColor: isKept ? theme.colors.primary : "transparent",
                            borderWidth: isKept ? StyleSheet.hairlineWidth : 0,
                            borderRadius: theme.radii.pill,
                            opacity: pressed ? 0.75 : 1,
                          },
                        ]}
                      >
                        {isKept ? (
                          <CheckIcon size={14} color={theme.colors.primary} />
                        ) : (
                          <PinIcon size={14} color={theme.colors.mutedForeground} />
                        )}
                        <Text
                          numberOfLines={1}
                          maxFontSizeMultiplier={1.15}
                          style={[
                            styles.triageLabel,
                            { color: isKept ? theme.colors.primary : theme.colors.mutedForeground },
                          ]}
                        >
                          {t("mobile.daily.resurfaceKeep")}
                        </Text>
                      </Pressable>

                      <Pressable
                        testID={`daily-resurface-snooze-${item.documentId}`}
                        accessibilityRole="button"
                        accessibilityLabel={t("mobile.daily.resurfaceSnooze")}
                        hitSlop={6}
                        onPress={() => handleSnooze(item.documentId)}
                        style={({ pressed }) => [
                          styles.triagePill,
                          {
                            backgroundColor: pressed ? theme.colors.surfaceActive : theme.colors.muted,
                            borderRadius: theme.radii.pill,
                          },
                        ]}
                      >
                        <SleepingIcon size={14} color={theme.colors.mutedForeground} />
                        <Text
                          numberOfLines={1}
                          maxFontSizeMultiplier={1.15}
                          style={[styles.triageLabel, { color: theme.colors.mutedForeground }]}
                        >
                          {t("mobile.daily.resurfaceSnooze")}
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                </View>
              );
            })
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    overflow: "hidden",
  },
  stripHeaderRow: {
    minHeight: 48,
    paddingLeft: 14,
    paddingRight: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  stripHeaderMain: {
    flex: 1,
    minHeight: 48,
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
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  shufflePill: {
    minHeight: 36,
    paddingHorizontal: 11,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  shuffleText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  list: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  emptyWrap: {
    paddingVertical: 6,
  },
  cardRow: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  cardBody: {
    gap: 4,
  },
  cardTitle: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "600",
  },
  dateBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  dateText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
  },
  cardExcerpt: {
    fontSize: 14,
    lineHeight: 21,
  },
  triageRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  triageActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  triagePill: {
    minHeight: 36,
    paddingHorizontal: 11,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  triageLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
});
