import {
  resolveDocumentDisplayTitle,
  stripLeadingDuplicateExcerptTitle,
  type DocumentHighlight,
  type DocumentId,
  type DocumentLink,
  type DocumentRecord,
  type DocumentSummary,
  type HighlightId,
  type OutlineNode,
  type RelatedDocumentHit,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { LinkIcon } from "@solar-icons/react-native/linear/link";
import { StarsMinimalisticIcon } from "@solar-icons/react-native/linear/stars-minimalistic";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React, { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Switch, Text, View } from "react-native";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileBottomSheet,
  MobileEmptyState,
  MobileRow,
  MobileSegmentedControl,
  NativeInlineMarkdown,
  NativeRichText,
} from "../components/native/index.ts";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import {
  computeDocumentInspectorStats,
  filterRelatedByHideSameTag,
  formatInspectorCount,
  type DocumentInspectorStats,
} from "./document-inspector-helpers.ts";

export {
  computeDocumentInspectorStats,
  filterRelatedByHideSameTag,
  type DocumentInspectorStats,
};

export const MAX_RELATED_RESURFACING_ITEMS = 3 as const;

export type DocumentRelationsTab = "annotations" | "backlinks" | "related" | "stats";

export interface DocumentRelationsSheetProps {
  readonly visible: boolean;
  readonly initialTab?: DocumentRelationsTab | undefined;
  readonly focusedHighlightId?: string | null | undefined;
  readonly document?: DocumentRecord | undefined;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly highlights: readonly DocumentHighlight[];
  readonly backlinks: readonly DocumentLink[];
  readonly relatedDocs: readonly RelatedDocumentHit[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly onNavigateDocument: (documentId: DocumentId) => void;
  readonly onToggleResolveHighlight?:
    | ((highlight: DocumentHighlight) => void)
    | undefined;
  readonly onDeleteHighlight?: ((highlightId: HighlightId) => void) | undefined;
  readonly onClose: () => void;
}

const EMPTY_TAGS: readonly string[] = [];

export function DocumentRelationsSheet({
  visible,
  initialTab = "annotations",
  focusedHighlightId,
  document,
  outlineNodes,
  highlights,
  backlinks,
  relatedDocs,
  workspaceDocs,
  onNavigateDocument,
  onToggleResolveHighlight,
  onDeleteHighlight,
  onClose,
}: DocumentRelationsSheetProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const [activeTab, setActiveTab] = useState<DocumentRelationsTab>(initialTab);
  const [hideSameTag, setHideSameTag] = useState(false);

  useEffect(() => {
    if (visible) {
      setActiveTab(initialTab);
    }
  }, [initialTab, visible]);

  const currentDocTags = document?.tags ?? EMPTY_TAGS;

  const filteredRelated = useMemo(
    () =>
      filterRelatedByHideSameTag(relatedDocs, currentDocTags, hideSameTag).slice(
        0,
        MAX_RELATED_RESURFACING_ITEMS,
      ),
    [currentDocTags, hideSameTag, relatedDocs],
  );

  const stats = useMemo(
    () => computeDocumentInspectorStats(document, outlineNodes),
    [document, outlineNodes],
  );

  const docTitleById = useMemo(() => {
    const map = new Map<string, string>();
    const fallback = t("common.untitled");
    for (const doc of workspaceDocs) {
      map.set(doc.id, resolveDocumentDisplayTitle(doc, fallback));
    }
    return map;
  }, [t, workspaceDocs]);

  const tabOptions = useMemo(
    () => [
      {
        value: "annotations" as const,
        label: t(MOBILE_NATIVE_I18N_KEYS.doc.annotationsTab),
        ...(highlights.length > 0 ? { count: highlights.length } : {}),
      },
      {
        value: "backlinks" as const,
        label: t(MOBILE_NATIVE_I18N_KEYS.doc.backlinksTab),
        ...(backlinks.length > 0 ? { count: backlinks.length } : {}),
      },
      {
        value: "related" as const,
        label: t(MOBILE_NATIVE_I18N_KEYS.doc.relatedTab),
        ...(filteredRelated.length > 0 ? { count: filteredRelated.length } : {}),
      },
      {
        value: "stats" as const,
        label: t("mobile.doc.statsTab"),
      },
    ],
    [backlinks.length, filteredRelated.length, highlights.length, t],
  );

  const renderAnnotationsTab = (): React.ReactElement => {
    if (highlights.length === 0) {
      return <MobileEmptyState compact title={t("mobile.library.highlightsEmpty")} />;
    }
    return (
      <View style={styles.cardsGap}>
        {highlights.map((hl) => {
          const swatch = theme.colors.highlights[hl.color] ?? theme.colors.highlights.amber;
          const isFocused = focusedHighlightId === hl.id;
          const isResolved = hl.status === "resolved";
          return (
            <View
              key={hl.id}
              style={[
                styles.highlightCard,
                {
                  backgroundColor: isFocused ? theme.colors.subtle : theme.colors.card,
                  borderColor: isFocused ? theme.colors.primary : theme.colors.border,
                  borderWidth: theme.borderWidth,
                  borderRadius: theme.radii.card,
                },
              ]}
            >
              <View
                style={[
                  styles.quoteBox,
                  {
                    backgroundColor: swatch.bg,
                    borderRadius: theme.radii.control,
                  },
                ]}
              >
                <View style={[styles.quoteAccentStrip, { backgroundColor: swatch.border }]} />
                <View style={styles.quoteContent}>
                  <NativeInlineMarkdown text={hl.quote} variant="prose" selectable />
                </View>
              </View>

              {hl.noteMarkdown.trim().length > 0 ? (
                <View style={styles.noteWrap}>
                  <NativeRichText markdown={hl.noteMarkdown} usePaperPalette={false} />
                </View>
              ) : null}

              <View style={styles.highlightFooter}>
                {isResolved ? (
                  <Text
                    maxFontSizeMultiplier={1.2}
                    style={[styles.resolvedBadge, { color: theme.colors.success }]}
                  >
                    {t("reader.commentResolvedBadge")}
                  </Text>
                ) : (
                  <View />
                )}

                <View style={styles.highlightActions}>
                  {onToggleResolveHighlight ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        isResolved ? t("reader.reopenThread") : t("reader.resolveThread")
                      }
                      onPress={() => {
                        void triggerSelectionHaptic(hapticsEnabled);
                        onToggleResolveHighlight(hl);
                      }}
                      style={styles.iconBtn}
                    >
                      <CheckCircleIcon
                        size={18}
                        color={isResolved ? theme.colors.success : theme.colors.mutedForeground}
                      />
                    </Pressable>
                  ) : null}

                  {onDeleteHighlight ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("reader.deleteHighlight")}
                      onPress={() => {
                        void triggerSelectionHaptic(hapticsEnabled);
                        onDeleteHighlight(hl.id);
                      }}
                      style={styles.iconBtn}
                    >
                      <TrashBinMinimalisticIcon size={18} color={theme.colors.destructive} />
                    </Pressable>
                  ) : null}
                </View>
              </View>
            </View>
          );
        })}
      </View>
    );
  };

  const renderBacklinksTab = (): React.ReactElement => {
    if (backlinks.length === 0) {
      return (
        <MobileEmptyState
          compact
          title={t("reader.backlinksEmptyTitle")}
          description={t("reader.backlinksEmptyDesc")}
        />
      );
    }
    return (
      <View style={styles.edgeToEdge}>
        {backlinks.map((link, idx) => {
          const sourceTitle =
            docTitleById.get(link.sourceDocumentId) ?? link.targetSlugOrTitle ?? t("common.untitled");
          return (
            <MobileRow
              key={link.id}
              surface="popover"
              style={styles.topAlignedRow}
              title={sourceTitle}
              subtitle={
                link.contextSnippet.trim() ? (
                  <NativeInlineMarkdown
                    text={link.contextSnippet}
                    variant="secondary"
                    color={theme.colors.mutedForeground}
                    numberOfLines={2}
                  />
                ) : undefined
              }
              leading={
                <View style={styles.topAlignedLeading}>
                  <LinkIcon size={18} color={theme.colors.primary} />
                </View>
              }
              showDivider={idx < backlinks.length - 1}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                onClose();
                onNavigateDocument(link.sourceDocumentId);
              }}
            />
          );
        })}
      </View>
    );
  };

  const renderRelatedTab = (): React.ReactElement => (
    <View style={styles.relatedTabBody}>
      <View
        testID="doc-related-hide-same-tag-row"
        style={[
          styles.hideSameTagRow,
          {
            backgroundColor: theme.colors.card,
            borderColor: theme.colors.border,
            borderWidth: theme.borderWidth,
            borderRadius: theme.radii.control,
          },
        ]}
      >
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.25}
          style={[styles.hideSameTagLabel, { color: theme.colors.foreground }]}
        >
          {t("mobile.doc.hideSameTag")}
        </Text>
        <Switch
          testID="doc-related-hide-same-tag-switch"
          value={hideSameTag}
          onValueChange={(next) => {
            void triggerSelectionHaptic(hapticsEnabled);
            setHideSameTag(next);
          }}
          accessibilityLabel={t("mobile.doc.hideSameTag")}
          thumbColor={theme.isDark ? "#f4f4f5" : "#ffffff"}
          trackColor={{ false: theme.colors.border, true: theme.colors.primary }}
        />
      </View>

      {filteredRelated.length === 0 ? (
        <MobileEmptyState compact title={t("inspector.relatedDocsEmpty")} />
      ) : (
        <View style={styles.edgeToEdge}>
          {filteredRelated.map((item, idx) => {
            const percent = Math.round(Math.max(0, Math.min(1, item.similarity)) * 100);
            const resolvedTitle = item.title || t("common.untitled");
            const cleanedExcerpt = stripLeadingDuplicateExcerptTitle(item.excerpt, resolvedTitle);
            return (
              <MobileRow
                key={item.documentId}
                surface="popover"
                style={styles.topAlignedRow}
                title={resolvedTitle}
                subtitle={
                  cleanedExcerpt.length > 0 ? (
                    <NativeInlineMarkdown
                      text={cleanedExcerpt}
                      variant="secondary"
                      color={theme.colors.mutedForeground}
                      numberOfLines={2}
                    />
                  ) : undefined
                }
                leading={
                  <View style={styles.topAlignedLeading}>
                    <StarsMinimalisticIcon size={18} color={theme.colors.primary} />
                  </View>
                }
                trailing={
                  <View
                    style={[
                      styles.similarityPill,
                      {
                        backgroundColor: theme.colors.muted,
                        borderRadius: theme.radii.pill,
                      },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={1.15}
                      style={[styles.similarityPillText, { color: theme.colors.mutedForeground }]}
                    >
                      {t("inspector.relatedSimilarity", { percent })}
                    </Text>
                  </View>
                }
                showDivider={idx < filteredRelated.length - 1}
                onPress={() => {
                  void triggerSelectionHaptic(hapticsEnabled);
                  onClose();
                  onNavigateDocument(item.documentId);
                }}
              />
            );
          })}
        </View>
      )}
    </View>
  );

  const renderStatsTab = (): React.ReactElement => {
    const taskPercent = Math.round(stats.taskProgress * 100);
    return (
      <View testID="doc-stats-bento-grid" style={styles.bentoGrid}>
        <View style={styles.bentoRow}>
          <View
            style={[
              styles.bentoCard,
              {
                backgroundColor: theme.colors.card,
                borderColor: theme.colors.border,
                borderWidth: theme.borderWidth,
                borderRadius: theme.radii.card,
              },
            ]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[styles.bentoLabel, { color: theme.colors.mutedForeground }]}
            >
              {t("mobile.doc.statsWords")}
            </Text>
            <Text
              maxFontSizeMultiplier={1.25}
              style={[styles.bentoValue, { color: theme.colors.foreground }]}
            >
              {formatInspectorCount(stats.wordCount, i18n.language)}
            </Text>
          </View>

          <View
            style={[
              styles.bentoCard,
              {
                backgroundColor: theme.colors.card,
                borderColor: theme.colors.border,
                borderWidth: theme.borderWidth,
                borderRadius: theme.radii.card,
              },
            ]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[styles.bentoLabel, { color: theme.colors.mutedForeground }]}
            >
              {t("mobile.doc.statsChars")}
            </Text>
            <Text
              maxFontSizeMultiplier={1.25}
              style={[styles.bentoValue, { color: theme.colors.foreground }]}
            >
              {formatInspectorCount(stats.charCount, i18n.language)}
            </Text>
          </View>
        </View>

        <View style={styles.bentoRow}>
          <View
            style={[
              styles.bentoCard,
              {
                backgroundColor: theme.colors.card,
                borderColor: theme.colors.border,
                borderWidth: theme.borderWidth,
                borderRadius: theme.radii.card,
              },
            ]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[styles.bentoLabel, { color: theme.colors.mutedForeground }]}
            >
              {t("mobile.doc.statsReadTime")}
            </Text>
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.25}
              style={[styles.bentoValue, { color: theme.colors.foreground }]}
            >
              {t("clipper.popupMetaReadMinutes", { minutes: stats.readingMinutes })}
            </Text>
          </View>

          <View
            style={[
              styles.bentoCard,
              {
                backgroundColor: theme.colors.card,
                borderColor: theme.colors.border,
                borderWidth: theme.borderWidth,
                borderRadius: theme.radii.card,
              },
            ]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[styles.bentoLabel, { color: theme.colors.mutedForeground }]}
            >
              {t("mobile.library.viewTasks")}
            </Text>
            <Text
              maxFontSizeMultiplier={1.25}
              style={[styles.bentoValue, { color: theme.colors.foreground }]}
            >
              {`${stats.completedTasks}/${stats.totalTasks}`}
            </Text>
            <View
              style={[
                styles.taskBarTrack,
                { backgroundColor: theme.colors.muted },
              ]}
            >
              <View
                style={[
                  styles.taskBarFill,
                  {
                    width: `${taskPercent}%`,
                    backgroundColor:
                      stats.totalTasks > 0 && stats.remainingTasks === 0
                        ? theme.colors.success
                        : theme.colors.primary,
                  },
                ]}
              />
            </View>
            {stats.totalTasks > 0 ? (
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.15}
                style={[styles.bentoMeta, { color: theme.colors.mutedForeground }]}
              >
                {t("mobile.doc.tasksRemaining", { count: stats.remainingTasks })}
              </Text>
            ) : null}
          </View>
        </View>
      </View>
    );
  };

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      title={t("mobile.doc.relationsTitle")}
      detent="tall"
      testID="doc-relations-sheet"
    >
      <View style={styles.relationsBody}>
        <MobileSegmentedControl
          options={tabOptions}
          value={activeTab}
          onChange={setActiveTab}
          accessibilityLabel={t("mobile.doc.relationsTitle")}
        />
        {activeTab === "annotations" ? renderAnnotationsTab() : null}
        {activeTab === "backlinks" ? renderBacklinksTab() : null}
        {activeTab === "related" ? renderRelatedTab() : null}
        {activeTab === "stats" ? renderStatsTab() : null}
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  edgeToEdge: { marginHorizontal: -16 },
  relationsBody: { gap: 14 },
  relatedTabBody: { gap: 12 },
  hideSameTagRow: {
    minHeight: 48,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  hideSameTagLabel: {
    flex: 1,
    fontSize: 14.5,
    lineHeight: 20,
    fontWeight: "500",
  },
  bentoGrid: {
    gap: 10,
    paddingBottom: 8,
  },
  bentoRow: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 10,
  },
  bentoCard: {
    flex: 1,
    paddingVertical: 12,
    paddingHorizontal: 14,
    gap: 4,
    justifyContent: "flex-start",
  },
  bentoLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  bentoValue: {
    fontSize: 24,
    lineHeight: 30,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  bentoMeta: {
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ["tabular-nums"],
  },
  topAlignedRow: {
    alignItems: "flex-start",
  },
  topAlignedLeading: {
    marginTop: 2,
  },
  similarityPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    marginTop: 1,
  },
  similarityPillText: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  taskBarTrack: {
    height: 5,
    borderRadius: 3,
    overflow: "hidden",
    marginTop: 2,
  },
  taskBarFill: {
    height: 5,
    borderRadius: 3,
  },
  cardsGap: { gap: 12, paddingBottom: 8 },
  highlightCard: { padding: 12, gap: 10 },
  quoteBox: {
    flexDirection: "row",
    alignItems: "stretch",
    paddingHorizontal: 10,
    paddingVertical: 10,
    gap: 10,
  },
  quoteAccentStrip: {
    width: 4,
    borderRadius: 2,
    flexShrink: 0,
  },
  quoteContent: {
    flex: 1,
  },
  noteWrap: { paddingHorizontal: 2 },
  highlightFooter: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  resolvedBadge: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
  highlightActions: { flexDirection: "row", alignItems: "center", gap: 4 },
  iconBtn: { minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center" },
});
