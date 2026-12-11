import {
  formatRelativeTime,
  resolveDocumentDisplayTitle,
  type CommentColor,
  type EntityCommentListItem,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { LegendList } from "@legendapp/list/react-native";
import { ChatRoundDotsIcon } from "@solar-icons/react-native/linear/chat-round-dots";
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
import { buildThemeListExtraData, resolveSpaceColor } from "../../theme/tokens.ts";
import {
  isEntityDiscussionComment,
  resolveCommentColorLabelKey,
} from "./library-helpers.ts";
import { useMobileHighlightsFeed } from "./useMobileHighlightsFeed.ts";

interface CommentFeedCardProps {
  readonly item: EntityCommentListItem;
  readonly space: Space | undefined;
  readonly locale: string;
  readonly hapticsEnabled: boolean;
}

function HighlightCardMetaRow({
  space,
  docTitle,
  relativeTime,
}: {
  readonly space: Space | undefined;
  readonly docTitle: string;
  readonly relativeTime: string;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  const captionStyle = {
    fontSize: theme.typography.caption.fontSize,
    lineHeight: theme.typography.caption.lineHeight,
  };

  return (
    <View style={styles.metaRow}>
      {space ? (
        <View style={styles.metaItem}>
          <View style={[styles.spaceDot, { backgroundColor: resolveSpaceColor(space.color) }]} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[captionStyle, { color: theme.colors.mutedForeground }]}
          >
            {space.name}
          </Text>
        </View>
      ) : null}
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
        style={[styles.docTitleMeta, captionStyle, { color: theme.colors.recessedForeground }]}
      >
        {docTitle}
      </Text>
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
        style={[theme.typography.tabularNums, captionStyle, { color: theme.colors.mutedForeground }]}
      >
        {relativeTime}
      </Text>
    </View>
  );
}

function CommentFeedCard({
  item,
  space,
  locale,
  hapticsEnabled,
}: CommentFeedCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const palette = theme.colors.commentColors[item.color] ?? theme.colors.commentColors.amber;
  const docTitle = resolveDocumentDisplayTitle(
    { title: item.targetTitle ?? "" },
    t("document.untitledPlaceholder"),
  );
  const relativeTime = formatRelativeTime(item.createdAt, { locale });
  const isDiscussion = isEntityDiscussionComment(item);
  const quoteText = item.anchor?.quote ?? "";
  const hasNote = item.bodyMarkdown.trim().length > 0;

  return (
    <View style={[styles.rowWrapper, { backgroundColor: theme.colors.canvas }]}>
      <Pressable
        testID={`highlight-card-${item.id}`}
        accessibilityRole="button"
        accessibilityLabel={isDiscussion ? `${docTitle} — ${t("document.discussionsTitle")}` : docTitle}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          if (item.targetType === "task") {
            router.push(`/tasks?taskId=${encodeURIComponent(item.targetId)}`);
            return;
          }
          if (item.targetType === "project") {
            router.push(`/tasks?projectId=${encodeURIComponent(item.targetId)}`);
            return;
          }
          router.push(`/doc/${encodeURIComponent(item.targetId)}`);
        }}
        style={({ pressed }) => [
          styles.rowBody,
          {
            paddingHorizontal: theme.spacing.screenX,
            backgroundColor: pressed ? theme.colors.subtleSurface : theme.colors.canvas,
          },
        ]}
      >
        {isDiscussion ? (
          <View
            testID={`highlight-discussion-header-${item.id}`}
            style={[
              styles.discussionBadgeRow,
              {
                backgroundColor: palette.bg,
                borderColor: theme.colors.surfaceRim,
                borderWidth: StyleSheet.hairlineWidth,
                borderRadius: theme.radii.pill === 0 ? 0 : 999,
              },
            ]}
          >
            <ChatRoundDotsIcon size={14} color={palette.border} />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[styles.discussionBadgeLabel, { color: theme.colors.foreground }]}
            >
              {t("document.discussionsTitle")}
            </Text>
          </View>
        ) : (
          <View
            style={[
              styles.quoteBlock,
              {
                backgroundColor: palette.bg,
                borderColor: theme.colors.surfaceRim,
                borderWidth: StyleSheet.hairlineWidth,
                borderRadius: theme.radii.pill === 0 ? 0 : 12,
              },
            ]}
          >
            <View style={styles.quoteRow}>
              <View style={[styles.quoteSwatchDot, { backgroundColor: palette.border }]} />
              <View style={styles.quoteTextWrap}>
                <NativeInlineMarkdown
                  text={quoteText}
                  variant="prose"
                  numberOfLines={5}
                  color={theme.colors.foreground}
                />
              </View>
            </View>
          </View>
        )}

        {hasNote ? (
          <View style={styles.noteWrap}>
            <NativeRichText
              markdown={item.bodyMarkdown}
              usePaperPalette={false}
              compact
              selectable={false}
            />
          </View>
        ) : null}

        <HighlightCardMetaRow space={space} docTitle={docTitle} relativeTime={relativeTime} />
      </Pressable>

      <View
        style={[
          styles.hairline,
          { marginLeft: theme.spacing.screenX, backgroundColor: theme.colors.hairline },
        ]}
      />
    </View>
  );
}

export interface LibraryHighlightsFeedProps {
  readonly spaceId: SpaceId | null;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly bottomPadding?: number | undefined;
}

const COMMENT_COLORS: readonly CommentColor[] = [
  "amber",
  "emerald",
  "sky",
  "violet",
  "rose",
  "slate",
];

export function LibraryHighlightsFeed({
  spaceId,
  spaceById,
  bottomPadding = 96,
}: LibraryHighlightsFeedProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const [selectedColor, setSelectedColor] = useState<CommentColor | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const feed = useMobileHighlightsFeed({ spaceId, color: selectedColor });

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void feed.refetch().finally(() => {
      setRefreshing(false);
    });
  }, [feed]);

  const themeExtraData = buildThemeListExtraData(theme);

  const renderCommentCard = useCallback(
    ({ item }: { readonly item: EntityCommentListItem }) => (
      <CommentFeedCard
        item={item}
        space={spaceById.get(item.spaceId)}
        locale={i18n.language}
        hapticsEnabled={hapticsEnabled}
      />
    ),
    [hapticsEnabled, i18n.language, spaceById],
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
        {COMMENT_COLORS.map((color) => {
          const swatch = theme.colors.commentColors[color];
          const colorLabel = t(resolveCommentColorLabelKey(color));
          return (
            <MobileChip
              key={color}
              testID={`highlight-color-${color}`}
              label={colorLabel}
              accessibilityLabel={colorLabel}
              dotColor={swatch.border}
              selected={selectedColor === color}
              onPress={() => setSelectedColor((prev) => (prev === color ? null : color))}
            />
          );
        })}
      </ScrollView>

      <LegendList
        data={feed.items}
        extraData={themeExtraData}
        keyExtractor={(item) => item.id}
        estimatedItemSize={150}
        recycleItems
        refreshing={refreshing}
        onRefresh={handleRefresh}
        renderItem={renderCommentCard}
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
  root: { flex: 1 },
  colorFilterScroll: { flexGrow: 0, flexShrink: 0 },
  colorFilterRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingBottom: 10 },
  listContent: { paddingTop: 2 },
  rowWrapper: { width: "100%" },
  rowBody: { paddingVertical: 14, gap: 10 },
  quoteBlock: { paddingHorizontal: 12, paddingVertical: 10 },
  discussionBadgeRow: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  discussionBadgeLabel: { fontSize: 12.5, lineHeight: 16, fontWeight: "600" },
  quoteRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  quoteSwatchDot: { width: 7, height: 7, borderRadius: 3.5, marginTop: 8, flexShrink: 0 },
  quoteTextWrap: { flex: 1, minWidth: 0 },
  noteWrap: { paddingLeft: 4 },
  hairline: { height: StyleSheet.hairlineWidth },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  metaItem: { flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0 },
  spaceDot: { width: 7, height: 7, borderRadius: 3.5 },
  docTitleMeta: { flex: 1, fontWeight: "500" },
});
