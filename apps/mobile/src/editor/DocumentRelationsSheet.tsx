import {
  resolveDocumentDisplayTitle,
  type DocumentHighlight,
  type DocumentId,
  type DocumentLink,
  type DocumentSummary,
  type HighlightId,
  type RelatedDocumentHit,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { LinkIcon } from "@solar-icons/react-native/linear/link";
import { StarsMinimalisticIcon } from "@solar-icons/react-native/linear/stars-minimalistic";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React, { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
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

export const MAX_RELATED_RESURFACING_ITEMS = 3 as const;

export type DocumentRelationsTab = "annotations" | "backlinks" | "related";

export interface DocumentRelationsSheetProps {
  readonly visible: boolean;
  readonly initialTab?: DocumentRelationsTab | undefined;
  readonly focusedHighlightId?: string | null | undefined;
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

export function DocumentRelationsSheet({
  visible,
  initialTab = "annotations",
  focusedHighlightId,
  highlights,
  backlinks,
  relatedDocs,
  workspaceDocs,
  onNavigateDocument,
  onToggleResolveHighlight,
  onDeleteHighlight,
  onClose,
}: DocumentRelationsSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const [activeTab, setActiveTab] = useState<DocumentRelationsTab>(initialTab);

  useEffect(() => {
    if (visible) {
      setActiveTab(initialTab);
    }
  }, [initialTab, visible]);

  const cappedRelated = useMemo(
    () => relatedDocs.slice(0, MAX_RELATED_RESURFACING_ITEMS),
    [relatedDocs],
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
        count: highlights.length,
      },
      {
        value: "backlinks" as const,
        label: t(MOBILE_NATIVE_I18N_KEYS.doc.backlinksTab),
        count: backlinks.length,
      },
      {
        value: "related" as const,
        label: t(MOBILE_NATIVE_I18N_KEYS.doc.relatedTab),
        count: cappedRelated.length,
      },
    ],
    [backlinks.length, cappedRelated.length, highlights.length, t],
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
              leading={<LinkIcon size={18} color={theme.colors.primary} />}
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

  const renderRelatedTab = (): React.ReactElement => {
    if (cappedRelated.length === 0) {
      return <MobileEmptyState compact title={t("inspector.relatedDocsEmpty")} />;
    }
    return (
      <View style={styles.edgeToEdge}>
        {cappedRelated.map((item, idx) => {
          const percent = Math.round(Math.max(0, Math.min(1, item.similarity)) * 100);
          return (
            <MobileRow
              key={item.documentId}
              surface="popover"
              title={item.title || t("common.untitled")}
              subtitle={
                item.excerpt.trim() ? (
                  <NativeInlineMarkdown
                    text={item.excerpt}
                    variant="secondary"
                    color={theme.colors.mutedForeground}
                    numberOfLines={2}
                  />
                ) : undefined
              }
              meta={[
                {
                  key: "sim",
                  label: t("inspector.relatedSimilarity", { percent }),
                  tone: "accent",
                },
              ]}
              leading={<StarsMinimalisticIcon size={18} color={theme.colors.primary} />}
              showDivider={idx < cappedRelated.length - 1}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                onClose();
                onNavigateDocument(item.documentId);
              }}
            />
          );
        })}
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
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  edgeToEdge: { marginHorizontal: -16 },
  relationsBody: { gap: 14 },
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
