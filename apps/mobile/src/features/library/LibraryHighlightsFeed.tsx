import {
  COMMENT_COLORS as CORE_COMMENT_COLORS,
  CORE_ENTITY_TYPES,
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
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  MobileBadge,
  MobileCard,
  MobileEmptyState,
  MobileFilterBar,
  NativeInlineMarkdown,
  NativeRichText,
  useTabDockBottomPadding,
  type MobileFilterOption,
} from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { buildThemeListExtraData, resolveSpaceColor } from "../../theme/tokens.ts";
import {
  isEntityDiscussionComment,
  resolveCommentColorLabelKey,
} from "./library-helpers.ts";
import { useMobileHighlightsFeed } from "./useMobileHighlightsFeed.ts";
import {
  buildMobileDocumentRoutePath,
  buildMobileProjectRoutePath,
  buildMobileTaskRoutePath,
} from "../../shell/deep-link-mapper.ts";

interface CommentFeedCardProps {
  readonly item: EntityCommentListItem;
  readonly space: Space | undefined;
  readonly locale: string;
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
}: CommentFeedCardProps): React.ReactElement {
  const router = useRouter();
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

  const headerOrQuote = isDiscussion ? (
    <MobileBadge
      testID={`highlight-discussion-header-${item.id}`}
      tone="default"
      size="md"
      icon={<ChatRoundDotsIcon size={14} color={palette.border} />}
      label={t("document.discussionsTitle")}
      style={{
        backgroundColor: palette.bg,
        borderColor: theme.colors.surfaceRim,
        borderWidth: StyleSheet.hairlineWidth,
      }}
    />
  ) : (
    <View
      style={[
        styles.quoteBlock,
        {
          backgroundColor: palette.bg,
          borderColor: theme.colors.surfaceRim,
          borderWidth: StyleSheet.hairlineWidth,
          borderRadius: 12,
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
  );

  return (
    <View style={[styles.cardWrap, { paddingHorizontal: theme.spacing.screenX }]}>
      <MobileCard
        testID={`highlight-card-${item.id}`}
        surface="canvas"
        padding={14}
        accessibilityLabel={isDiscussion ? `${docTitle} — ${t("document.discussionsTitle")}` : docTitle}
        style={styles.card}
        onPress={() => {
          if (item.targetType === CORE_ENTITY_TYPES.byKey.Task) {
            router.push(buildMobileTaskRoutePath(item.targetId));
            return;
          }
          if (item.targetType === CORE_ENTITY_TYPES.byKey.Project) {
            router.push(buildMobileProjectRoutePath(item.targetId));
            return;
          }
          router.push(buildMobileDocumentRoutePath(item.targetId));
        }}
      >
        {headerOrQuote}
        <View style={styles.cardBody}>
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
        </View>
      </MobileCard>
    </View>
  );
}

export interface LibraryHighlightsFeedProps {
  readonly spaceId: SpaceId | null;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly bottomPadding?: number | undefined;
}

const ALL_COLORS_KEY = "all" as const;
type HighlightColorFilterKey = typeof ALL_COLORS_KEY | CommentColor;

const COMMENT_COLORS: readonly CommentColor[] = [
  CORE_COMMENT_COLORS.byKey.Amber,
  CORE_COMMENT_COLORS.byKey.Emerald,
  CORE_COMMENT_COLORS.byKey.Sky,
  CORE_COMMENT_COLORS.byKey.Violet,
  CORE_COMMENT_COLORS.byKey.Rose,
  CORE_COMMENT_COLORS.byKey.Slate,
];

export function LibraryHighlightsFeed({
  spaceId,
  spaceById,
  bottomPadding,
}: LibraryHighlightsFeedProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const resolvedBottomPadding = useTabDockBottomPadding(bottomPadding);
  const [selectedColor, setSelectedColor] = useState<CommentColor | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    setSelectedColor(null);
    setRefreshing(false);
  }, [spaceId]);

  const feed = useMobileHighlightsFeed({ spaceId, color: selectedColor });

  const colorOptions = useMemo<readonly MobileFilterOption<HighlightColorFilterKey>[]>(
    () => [
      {
        key: ALL_COLORS_KEY,
        label: t("mobile.common.all"),
        testID: "highlight-color-all",
      },
      ...COMMENT_COLORS.map((color) => {
        const swatch = theme.colors.commentColors[color];
        const colorLabel = t(resolveCommentColorLabelKey(color));
        return {
          key: color,
          label: colorLabel,
          dotColor: swatch.border,
          accessibilityLabel: colorLabel,
          testID: `highlight-color-${color}`,
        };
      }),
    ],
    [t, theme.colors.commentColors],
  );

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
      />
    ),
    [i18n.language, spaceById],
  );

  let listBody: React.ReactElement;
  if (feed.isPending && feed.items.length === 0) {
    listBody = <MobileEmptyState variant="loading" />;
  } else if (feed.isError && feed.items.length === 0) {
    listBody = <MobileEmptyState variant="error" onAction={() => void feed.refetch()} />;
  } else {
    listBody = (
      <LegendList
        data={feed.items}
        extraData={themeExtraData}
        keyExtractor={(item) => item.id}
        estimatedItemSize={150}
        recycleItems
        refreshing={refreshing}
        onRefresh={handleRefresh}
        renderItem={renderCommentCard}
        contentContainerStyle={[styles.listContent, { paddingBottom: resolvedBottomPadding }]}
        ListEmptyComponent={
          <MobileEmptyState
            title={t("mobile.library.highlightsEmpty")}
            icon={<HighlighterIcon size={24} color={theme.colors.mutedForeground} />}
          />
        }
      />
    );
  }

  return (
    <View style={styles.root}>
      <View style={styles.colorFilterWrap}>
        <MobileFilterBar
          testID="highlight-color-filter-bar"
          options={colorOptions}
          selectedKey={selectedColor ?? ALL_COLORS_KEY}
          allKey={ALL_COLORS_KEY}
          onSelect={(next) => {
            if (!next || next === ALL_COLORS_KEY) {
              setSelectedColor(null);
              return;
            }
            setSelectedColor(next);
          }}
        />
      </View>

      {listBody}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  colorFilterWrap: { paddingBottom: 8 },
  listContent: { paddingTop: 2 },
  cardWrap: { paddingBottom: 10 },
  card: { gap: 8 },
  cardBody: { gap: 8 },
  quoteBlock: { paddingHorizontal: 12, paddingVertical: 10 },
  quoteRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  quoteSwatchDot: { width: 7, height: 7, borderRadius: 3.5, marginTop: 8, flexShrink: 0 },
  quoteTextWrap: { flex: 1, minWidth: 0 },
  noteWrap: { paddingLeft: 4 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  metaItem: { flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0 },
  spaceDot: { width: 7, height: 7, borderRadius: 3.5 },
  docTitleMeta: { flex: 1, fontWeight: "500" },
});
