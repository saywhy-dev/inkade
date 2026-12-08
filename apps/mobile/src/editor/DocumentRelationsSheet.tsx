import {
  resolveDocumentDisplayTitle,
  stripLeadingDuplicateExcerptTitle,
  type DocumentHighlight,
  type DocumentId,
  type DocumentKind,
  type DocumentLink,
  type DocumentRecord,
  type DocumentSummary,
  type HighlightId,
  type OutlineNode,
  type RelatedDocumentHit,
  type Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { ClockCircleIcon } from "@solar-icons/react-native/linear/clock-circle";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { HashtagIcon } from "@solar-icons/react-native/linear/hashtag";
import { LinkIcon } from "@solar-icons/react-native/linear/link";
import { LinkRoundIcon } from "@solar-icons/react-native/linear/link-round";
import { ListIcon } from "@solar-icons/react-native/linear/list";
import { NotesMinimalisticIcon } from "@solar-icons/react-native/linear/notes-minimalistic";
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
import { resolveSpaceColor } from "../theme/tokens.ts";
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

export interface SplitMetricNumeral {
  readonly numeral: string;
  readonly unit: string;
}

/**
 * Splits a localized formatted metric string (e.g. `"3 分钟"` or `"3 min"`) into its leading
 * tabular numeral and trailing muted unit label so KPI Bento cards style them on one baseline
 * without duplicating or hardcoding localized unit copy.
 */
export function splitLocalizedMetricNumeral(formatted: string): SplitMetricNumeral {
  const trimmed = formatted.trim();
  const match = /^([\d.,]+)\s*(.*)$/.exec(trimmed);
  if (match && match[1]) {
    return {
      numeral: match[1],
      unit: (match[2] ?? "").trim(),
    };
  }
  return { numeral: trimmed, unit: "" };
}

function resolveKindLabelKey(
  kind: DocumentKind,
): "mobile.library.kindArticle" | "mobile.library.kindOutline" | "mobile.library.kindClip" {
  switch (kind) {
    case "article":
      return MOBILE_NATIVE_I18N_KEYS.library.kindArticle;
    case "outline":
      return MOBILE_NATIVE_I18N_KEYS.library.kindOutline;
    case "clip":
      return MOBILE_NATIVE_I18N_KEYS.library.kindClip;
  }
}

function renderKindMicroIcon(kind: DocumentKind, color: string): React.ReactElement {
  switch (kind) {
    case "article":
      return <DocumentTextIcon size={13} color={color} />;
    case "outline":
      return <ListIcon size={13} color={color} />;
    case "clip":
      return <LinkRoundIcon size={13} color={color} />;
  }
}

export const MAX_RELATED_RESURFACING_ITEMS = 3 as const;

export type DocumentRelationsTab = "annotations" | "backlinks" | "related" | "stats";

export interface DocumentRelationsSheetProps {
  readonly visible: boolean;
  readonly initialTab?: DocumentRelationsTab | undefined;
  readonly focusedHighlightId?: string | null | undefined;
  readonly document?: DocumentRecord | undefined;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly spaces?: readonly Space[] | undefined;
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
  spaces,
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

  const matchedSpace = useMemo(() => {
    if (!document || !spaces || spaces.length === 0) return null;
    return spaces.find((sp) => sp.id === document.spaceId) ?? null;
  }, [document, spaces]);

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
                  backgroundColor: isFocused
                    ? theme.colors.actionTintSubtle
                    : theme.colors.subtleSurface,
                  borderColor: theme.colors.surfaceRim,
                  borderWidth: StyleSheet.hairlineWidth,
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
                <View style={[styles.quoteSwatchDot, { backgroundColor: swatch.border }]} />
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
                        color={
                          isResolved ? theme.colors.success : theme.colors.statusIconForeground
                        }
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
                  <LinkIcon size={18} color={theme.colors.actionTint} />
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
            backgroundColor: theme.colors.subtleSurface,
            borderColor: theme.colors.surfaceRim,
            borderWidth: StyleSheet.hairlineWidth,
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
          thumbColor="#ffffff"
          trackColor={{ false: theme.colors.hairline, true: theme.colors.actionTint }}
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
                    <StarsMinimalisticIcon size={18} color={theme.colors.actionTint} />
                  </View>
                }
                trailing={
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={1.15}
                    style={[
                      styles.similarityText,
                      theme.typography.tabularNums,
                      { color: theme.colors.mutedForeground },
                    ]}
                  >
                    {t("inspector.relatedSimilarity", { percent })}
                  </Text>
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
    const bentoRadius = theme.radii.pill === 0 ? 0 : 16;
    const microPillRadius = theme.radii.pill === 0 ? 0 : 999;
    const readTimeParts = splitLocalizedMetricNumeral(
      t("clipper.popupMetaReadMinutes", { minutes: stats.readingMinutes }),
    );
    const tileStyle = [
      styles.bentoCard,
      {
        backgroundColor: theme.colors.subtleSurface,
        borderColor: theme.colors.surfaceRim,
        borderWidth: StyleSheet.hairlineWidth,
        borderRadius: bentoRadius,
      },
    ];
    const microPillStyle = [
      styles.propertyPill,
      {
        backgroundColor: theme.colors.subtleSurface,
        borderColor: theme.colors.surfaceRim,
        borderWidth: StyleSheet.hairlineWidth,
        borderRadius: microPillRadius,
      },
    ];

    return (
      <View testID="doc-stats-bento-grid" style={styles.bentoGrid}>
        <View style={styles.bentoRow}>
          <View style={tileStyle}>
            <View style={styles.bentoCardHeader}>
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.2}
                style={[styles.bentoLabel, { color: theme.colors.mutedForeground }]}
              >
                {t("mobile.doc.statsWords")}
              </Text>
              <View style={styles.bentoCornerIcon}>
                <DocumentTextIcon size={15} color={theme.colors.statusIconForeground} />
              </View>
            </View>
            <View style={styles.bentoValueRow}>
              <Text
                maxFontSizeMultiplier={1.25}
                style={[styles.bentoValue, { color: theme.colors.foreground }]}
              >
                {formatInspectorCount(stats.wordCount, i18n.language)}
              </Text>
            </View>
          </View>

          <View style={tileStyle}>
            <View style={styles.bentoCardHeader}>
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.2}
                style={[styles.bentoLabel, { color: theme.colors.mutedForeground }]}
              >
                {t("mobile.doc.statsChars")}
              </Text>
              <View style={styles.bentoCornerIcon}>
                <NotesMinimalisticIcon size={15} color={theme.colors.statusIconForeground} />
              </View>
            </View>
            <View style={styles.bentoValueRow}>
              <Text
                maxFontSizeMultiplier={1.25}
                style={[styles.bentoValue, { color: theme.colors.foreground }]}
              >
                {formatInspectorCount(stats.charCount, i18n.language)}
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.bentoRow}>
          <View style={tileStyle}>
            <View style={styles.bentoCardHeader}>
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.2}
                style={[styles.bentoLabel, { color: theme.colors.mutedForeground }]}
              >
                {t("mobile.doc.statsReadTime")}
              </Text>
              <View style={styles.bentoCornerIcon}>
                <ClockCircleIcon size={15} color={theme.colors.statusIconForeground} />
              </View>
            </View>
            <View style={styles.bentoValueRow}>
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.25}
                style={[styles.bentoValue, { color: theme.colors.foreground }]}
              >
                {readTimeParts.numeral}
              </Text>
              {readTimeParts.unit.length > 0 ? (
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.2}
                  style={[styles.bentoUnit, { color: theme.colors.mutedForeground }]}
                >
                  {readTimeParts.unit}
                </Text>
              ) : null}
            </View>
          </View>

          <View style={tileStyle}>
            <View style={styles.bentoCardHeader}>
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.2}
                style={[styles.bentoLabel, { color: theme.colors.mutedForeground }]}
              >
                {t("mobile.library.viewTasks")}
              </Text>
              <View style={styles.bentoCornerIcon}>
                <CheckCircleIcon size={15} color={theme.colors.statusIconForeground} />
              </View>
            </View>
            <View style={styles.bentoValueRow}>
              <Text
                maxFontSizeMultiplier={1.25}
                style={[styles.bentoValue, { color: theme.colors.foreground }]}
              >
                {String(stats.completedTasks)}
              </Text>
              <Text
                maxFontSizeMultiplier={1.2}
                style={[
                  styles.bentoUnit,
                  theme.typography.tabularNums,
                  { color: theme.colors.mutedForeground },
                ]}
              >
                {`/ ${stats.totalTasks}`}
              </Text>
            </View>
            <View
              style={[
                styles.taskBarTrack,
                { backgroundColor: theme.colors.hairline },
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
                        : theme.colors.actionTint,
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

        {document ? (
          <View testID="doc-info-property-pills" style={styles.propertyPillsWrap}>
            <View style={microPillStyle}>
              {renderKindMicroIcon(document.kind, theme.colors.statusIconForeground)}
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.2}
                style={[styles.propertyPillText, { color: theme.colors.foreground }]}
              >
                {t(resolveKindLabelKey(document.kind))}
              </Text>
            </View>

            {matchedSpace ? (
              <View style={microPillStyle}>
                <View
                  style={[
                    styles.spaceMicroDot,
                    { backgroundColor: resolveSpaceColor(matchedSpace.color) },
                  ]}
                />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.2}
                  style={[styles.propertyPillText, { color: theme.colors.foreground }]}
                >
                  {matchedSpace.name}
                </Text>
              </View>
            ) : null}

            <View style={microPillStyle}>
              <HashtagIcon size={13} color={theme.colors.statusIconForeground} />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.2}
                style={[
                  styles.propertyPillText,
                  theme.typography.tabularNums,
                  { color: theme.colors.foreground },
                ]}
              >
                {`${t("clipper.tagsLabel")} ${currentDocTags.length}`}
              </Text>
            </View>
          </View>
        ) : null}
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
          variant="pill"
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
    padding: 15,
    gap: 6,
    justifyContent: "flex-start",
  },
  bentoCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  bentoCornerIcon: {
    opacity: 0.72,
  },
  bentoLabel: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  bentoValueRow: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 4,
    flexWrap: "wrap",
  },
  bentoValue: {
    fontSize: 26,
    lineHeight: 30,
    fontWeight: "700",
    letterSpacing: -0.6,
    fontVariant: ["tabular-nums"],
  },
  bentoUnit: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "500",
  },
  bentoMeta: {
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ["tabular-nums"],
  },
  propertyPillsWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    paddingTop: 4,
  },
  propertyPill: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 5,
    gap: 5,
  },
  propertyPillText: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "500",
  },
  spaceMicroDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  topAlignedRow: {
    alignItems: "flex-start",
  },
  topAlignedLeading: {
    marginTop: 2,
  },
  similarityText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    marginTop: 2,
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
    alignItems: "flex-start",
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  quoteSwatchDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginTop: 7,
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
