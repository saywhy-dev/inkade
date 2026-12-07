import {
  formatRelativeTime,
  resolveDocumentDisplayTitle,
  type HighlightColor,
  type Space,
  type SpaceId,
  type WorkspaceHighlightItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { LegendList } from "@legendapp/list/react-native";
import { HighlighterIcon } from "@solar-icons/react-native/linear/highlighter";
import { router } from "expo-router";
import React, { useCallback, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import {
  MobileChip,
  MobileEmptyState,
  NativeInlineMarkdown,
  NativeRichText,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../../theme/tokens.ts";
import { resolveHighlightColorLabelKey } from "./library-helpers.ts";
import { useMobileHighlightsFeed } from "./useMobileHighlightsFeed.ts";

export interface LibraryHighlightsFeedProps {
  readonly spaceId: SpaceId | null;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly bottomPadding?: number | undefined;
}

const HIGHLIGHT_COLORS: readonly HighlightColor[] = ["amber", "emerald", "blue", "rose"];

export function LibraryHighlightsFeed({
  spaceId,
  spaceById,
  bottomPadding = 96,
}: LibraryHighlightsFeedProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const [selectedColor, setSelectedColor] = useState<HighlightColor | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const feed = useMobileHighlightsFeed({ spaceId, color: selectedColor });

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void feed.refetch().finally(() => {
      setRefreshing(false);
    });
  }, [feed]);

  const renderHighlightCard = useCallback(
    ({ item }: { readonly item: WorkspaceHighlightItem }) => {
      const palette = theme.colors.highlights[item.color] ?? theme.colors.highlights.amber;
      const docTitle = resolveDocumentDisplayTitle(
        { title: item.documentTitle },
        t("document.untitledPlaceholder"),
      );
      const space = spaceById.get(item.spaceId);
      const relativeTime = formatRelativeTime(item.createdAt, { locale: i18n.language });
      const hasNote = item.noteMarkdown.trim().length > 0;

      return (
        <Pressable
          testID={`highlight-card-${item.id}`}
          accessibilityRole="button"
          accessibilityLabel={docTitle}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            router.push(`/doc/${item.documentId}`);
          }}
          style={({ pressed }) => [
            styles.card,
            {
              marginHorizontal: theme.spacing.screenX,
              backgroundColor: pressed ? theme.colors.surfaceActive : theme.colors.card,
              borderColor: theme.colors.border,
              borderWidth: theme.borderWidth,
              borderRadius: theme.radii.card,
            },
          ]}
        >
          <View style={styles.cardInner}>
            <View
              style={[
                styles.accentBar,
                {
                  backgroundColor: palette.border,
                },
              ]}
            />
            <View style={styles.cardBody}>
              <View
                style={[
                  styles.quoteWrap,
                  {
                    backgroundColor: palette.bg,
                    borderRadius: Math.max(4, theme.radii.control - 2),
                  },
                ]}
              >
                <NativeInlineMarkdown
                  text={item.quote}
                  variant="prose"
                  numberOfLines={5}
                  color={theme.colors.foreground}
                />
              </View>

              {hasNote ? (
                <View style={styles.noteWrap}>
                  <NativeRichText
                    markdown={item.noteMarkdown}
                    usePaperPalette={false}
                    compact
                    selectable={false}
                  />
                </View>
              ) : null}

              <View style={styles.metaRow}>
                {space ? (
                  <View style={styles.metaItem}>
                    <View
                      style={[
                        styles.spaceDot,
                        { backgroundColor: resolveSpaceColor(space.color) },
                      ]}
                    />
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                      style={{
                        fontSize: theme.typography.caption.fontSize,
                        lineHeight: theme.typography.caption.lineHeight,
                        color: theme.colors.mutedForeground,
                      }}
                    >
                      {space.name}
                    </Text>
                  </View>
                ) : null}
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                  style={[
                    styles.docTitleMeta,
                    {
                      fontSize: theme.typography.caption.fontSize,
                      lineHeight: theme.typography.caption.lineHeight,
                      color: theme.colors.foreground,
                    },
                  ]}
                >
                  {docTitle}
                </Text>
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                  style={{
                    fontSize: theme.typography.caption.fontSize,
                    lineHeight: theme.typography.caption.lineHeight,
                    color: theme.colors.mutedForeground,
                  }}
                >
                  {relativeTime}
                </Text>
              </View>
            </View>
          </View>
        </Pressable>
      );
    },
    [hapticsEnabled, i18n.language, spaceById, t, theme],
  );

  if (feed.isPending && feed.items.length === 0) {
    return <MobileEmptyState variant="loading" />;
  }

  if (feed.isError && feed.items.length === 0) {
    return <MobileEmptyState variant="error" onAction={() => void feed.refetch()} />;
  }

  return (
    <View style={styles.root}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.colorFilterScroll}
        contentContainerStyle={[
          styles.colorFilterRow,
          { paddingHorizontal: theme.spacing.screenX },
        ]}
      >
        <MobileChip
          testID="highlight-color-all"
          label={t("mobile.common.all")}
          selected={selectedColor === null}
          onPress={() => setSelectedColor(null)}
        />

        {HIGHLIGHT_COLORS.map((color) => {
          const active = selectedColor === color;
          const swatch = theme.colors.highlights[color];
          const colorLabel = t(resolveHighlightColorLabelKey(color));
          return (
            <MobileChip
              key={color}
              testID={`highlight-color-${color}`}
              label={colorLabel}
              accessibilityLabel={colorLabel}
              dotColor={swatch.border}
              selected={active}
              onPress={() => {
                setSelectedColor((prev) => (prev === color ? null : color));
              }}
            />
          );
        })}
      </ScrollView>

      <LegendList
        data={feed.items}
        keyExtractor={(item) => item.id}
        estimatedItemSize={150}
        recycleItems
        refreshing={refreshing}
        onRefresh={handleRefresh}
        renderItem={renderHighlightCard}
        contentContainerStyle={[styles.listContent, { paddingBottom: bottomPadding }]}
        ListEmptyComponent={
          <MobileEmptyState
            title={t("mobile.library.highlightsEmpty")}
            icon={<HighlighterIcon size={24} color={theme.colors.mutedForeground} />}
          />
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  colorFilterScroll: {
    flexGrow: 0,
    flexShrink: 0,
  },
  colorFilterRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingBottom: 10,
  },
  listContent: {
    gap: 10,
    paddingTop: 4,
  },
  card: {
    overflow: "hidden",
    marginBottom: 10,
  },
  cardInner: {
    flexDirection: "row",
    alignItems: "stretch",
  },
  accentBar: {
    width: 4,
  },
  cardBody: {
    flex: 1,
    padding: 13,
    gap: 10,
  },
  quoteWrap: {
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  noteWrap: {
    paddingLeft: 2,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  metaItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexShrink: 0,
  },
  spaceDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  docTitleMeta: {
    flex: 1,
    fontWeight: "600",
  },
});
