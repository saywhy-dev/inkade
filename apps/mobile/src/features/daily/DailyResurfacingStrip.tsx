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

  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;

  return (
    <View
      testID="daily-resurfacing-strip"
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.subtleSurface,
          borderRadius: theme.radii.pill === 0 ? 0 : 16,
          borderWidth: theme.isDark ? StyleSheet.hairlineWidth : 0,
          borderColor: theme.colors.surfaceRim,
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
          style={({ pressed }) => [
            styles.stripHeaderMain,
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
            style={[
              styles.stripCount,
              theme.typography.tabularNums,
              { color: theme.colors.mutedForeground },
            ]}
          >
            {String(batch.visible.length)}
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
          accessibilityState={{ disabled: !batch.canShuffle }}
          disabled={!batch.canShuffle}
          hitSlop={6}
          onPress={handleShuffle}
          style={({ pressed }) => {
            let opacity = 1;
            if (!batch.canShuffle) {
              opacity = 0.38;
            } else if (pressed) {
              opacity = 0.7;
            }
            return [
              styles.bareActionBtn,
              {
                opacity,
                transform: [{ scale: pressed && batch.canShuffle ? pressScale : 1 }],
              },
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

      {expanded ? (
        <View style={[styles.list, { borderTopColor: theme.colors.hairline }]}>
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
                          borderBottomColor: theme.colors.hairline,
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
                      <View
                        style={[
                          styles.dateTick,
                          {
                            backgroundColor: isKept
                              ? theme.colors.actionTint
                              : theme.colors.statusIconForeground,
                          },
                        ]}
                      />
                      <CalendarDateIcon size={13} color={theme.colors.statusIconForeground} />
                      <Text
                        numberOfLines={1}
                        maxFontSizeMultiplier={1.15}
                        style={[
                          styles.dateText,
                          theme.typography.tabularNums,
                          { color: theme.colors.mutedForeground },
                        ]}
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
                          styles.bareActionBtn,
                          {
                            opacity: pressed ? 0.68 : 1,
                            transform: [{ scale: pressed ? pressScale : 1 }],
                          },
                        ]}
                      >
                        {isKept ? (
                          <CheckIcon size={14} color={theme.colors.actionTint} />
                        ) : (
                          <PinIcon size={14} color={theme.colors.actionTint} />
                        )}
                        <Text
                          numberOfLines={1}
                          maxFontSizeMultiplier={1.15}
                          style={[
                            styles.bareActionText,
                            {
                              color: theme.colors.actionTint,
                              fontWeight: isKept ? "700" : "600",
                            },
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
                          styles.bareActionBtn,
                          {
                            opacity: pressed ? 0.68 : 1,
                            transform: [{ scale: pressed ? pressScale : 1 }],
                          },
                        ]}
                      >
                        <SleepingIcon size={14} color={theme.colors.mutedForeground} />
                        <Text
                          numberOfLines={1}
                          maxFontSizeMultiplier={1.15}
                          style={[styles.bareActionText, { color: theme.colors.mutedForeground }]}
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
    minHeight: 46,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  stripHeaderMain: {
    flex: 1,
    minHeight: 46,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  stripTitle: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: "600",
  },
  stripCount: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "500",
  },
  bareActionBtn: {
    minHeight: 36,
    paddingHorizontal: 4,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  bareActionText: {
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
    paddingVertical: 11,
    gap: 8,
  },
  cardBody: {
    gap: 3,
  },
  cardTitle: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: "600",
  },
  dateBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexShrink: 0,
  },
  dateTick: {
    width: 2,
    height: 11,
    borderRadius: 1,
  },
  dateText: {
    fontSize: 12.5,
    lineHeight: 17,
    fontWeight: "500",
  },
  cardExcerpt: {
    fontSize: 13.5,
    lineHeight: 20,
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
    gap: 12,
  },
});
