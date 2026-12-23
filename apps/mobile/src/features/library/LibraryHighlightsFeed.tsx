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
import { resolveSafeTaskSourceExcerpt } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useLocalFirstTaskMutations } from "@inkade/client-runtime";
import { LegendList } from "@legendapp/list/react-native";
import { ChatRoundDotsIcon } from "@solar-icons/react-native/linear/chat-round-dots";
import { CheckSquareIcon } from "@solar-icons/react-native/linear/check-square";
import { HighlighterIcon } from "@solar-icons/react-native/linear/highlighter";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  MobileBadge,
  MobileButton,
  MobileCard,
  MobileEmptyState,
  MobileFilterBar,
  NativeInlineMarkdown,
  NativeRichText,
  useTabDockBottomPadding,
  type MobileFilterOption,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { truncateUtf16Safe } from "../../lib/staged-share-intent.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { useAppStore } from "../../store/app-store.ts";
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
  readonly canConvertToTask: boolean;
  readonly isConverting: boolean;
  readonly onConvertToTask: (item: EntityCommentListItem) => void;
}

function HighlightCardMetaRow({
  space,
  docTitle,
  relativeTime,
  trailing,
}: {
  readonly space: Space | undefined;
  readonly docTitle: string;
  readonly relativeTime: string;
  readonly trailing?: React.ReactNode | undefined;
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
      {trailing}
    </View>
  );
}

function CommentFeedCard({
  item,
  space,
  locale,
  canConvertToTask,
  isConverting,
  onConvertToTask,
}: CommentFeedCardProps): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const palette = theme.colors.commentColors[item.color] ?? theme.colors.commentColors.amber;
  const docTitle = resolveDocumentDisplayTitle(
    { title: item.targetTitle },
    t("document.untitledPlaceholder"),
  );
  const relativeTime = formatRelativeTime(item.createdAt, { locale });
  const isDiscussion = isEntityDiscussionComment(item);
  const quoteText = item.anchor?.quote ? item.anchor.quote : "";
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
      testID={`highlight-quote-layer-${item.id}`}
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
      <Text
        maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
        style={[styles.layerLabel, { color: theme.colors.mutedForeground }]}
      >
        {t("mobile.library.highlightQuoteLabel")}
      </Text>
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
            router.push(buildMobileTaskRoutePath(item.targetId, { commentId: item.id }));
            return;
          }
          if (item.targetType === CORE_ENTITY_TYPES.byKey.Project) {
            router.push(buildMobileProjectRoutePath(item.targetId));
            return;
          }
          router.push(buildMobileDocumentRoutePath(item.targetId, { commentId: item.id }));
        }}
      >
        {headerOrQuote}
        <View style={styles.cardBody}>
          {hasNote ? (
            <View
              testID={`highlight-note-layer-${item.id}`}
              style={[
                styles.noteWrap,
                {
                  backgroundColor: theme.colors.trough,
                  borderRadius: theme.radii.control,
                },
              ]}
            >
              <Text
                maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                style={[styles.layerLabel, { color: theme.colors.mutedForeground }]}
              >
                {t("mobile.library.highlightNoteLabel")}
              </Text>
              <NativeRichText
                markdown={item.bodyMarkdown}
                usePaperPalette={false}
                compact
                selectable={false}
              />
            </View>
          ) : null}
          <HighlightCardMetaRow
            space={space}
            docTitle={docTitle}
            relativeTime={relativeTime}
            trailing={
              canConvertToTask ? (
                <MobileButton
                  testID={`highlight-convert-task-${item.id}`}
                  variant="tonal"
                  size="compact"
                  loading={isConverting}
                  disabled={isConverting}
                  label={t("mobile.library.highlightConvertToTask")}
                  icon={<CheckSquareIcon size={13} color={theme.colors.actionTint} />}
                  onPress={() => onConvertToTask(item)}
                />
              ) : undefined
            }
          />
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

function deriveTaskTitleFromHighlight(item: EntityCommentListItem, fallback: string): string {
  const quote = item.anchor?.quote ? item.anchor.quote.trim() : "";
  const source = quote.length > 0 ? quote : item.bodyMarkdown.trim();
  if (!source) return fallback;
  const singleLine = source.replace(/\s+/g, " ").trim();
  if (singleLine.length <= 80) return singleLine;
  return `${truncateUtf16Safe(singleLine, 77)}…`;
}

export function LibraryHighlightsFeed({
  spaceId,
  spaceById,
  bottomPadding,
}: LibraryHighlightsFeedProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const queryClient = useQueryClient();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const taskWriteAccess = useMobileWriteAccess({ spaceId, entityType: "task" });
  const taskMutations = useLocalFirstTaskMutations();
  const resolvedBottomPadding = useTabDockBottomPadding(bottomPadding);
  const [selectedColor, setSelectedColor] = useState<CommentColor | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [convertingIds, setConvertingIds] = useState<ReadonlySet<string>>(() => new Set());
  const convertingRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setSelectedColor(null);
    setRefreshing(false);
  }, [spaceId]);

  const feed = useMobileHighlightsFeed({ spaceId, color: selectedColor });

  const handleConvertToTask = useCallback(
    async (item: EntityCommentListItem): Promise<void> => {
      if (convertingRef.current.has(item.id)) return;
      if (!taskWriteAccess.canWriteInSpace(item.spaceId)) return;
      convertingRef.current.add(item.id);
      setConvertingIds((prev) => new Set(prev).add(item.id));
      try {
        const docTitle = resolveDocumentDisplayTitle(
          { title: item.targetTitle },
          t("document.untitledPlaceholder"),
        );
        const quote = item.anchor?.quote ? item.anchor.quote.trim() : "";
        const safeExcerpt = resolveSafeTaskSourceExcerpt({
          sourceSpaceId: item.spaceId,
          targetSpaceId: item.spaceId,
          excerpt: quote || item.bodyMarkdown.trim(),
          sourceRef: docTitle,
        });
        const descriptionParts: string[] = [];
        if (safeExcerpt.excerpt) {
          descriptionParts.push(quote ? `> ${safeExcerpt.excerpt}` : safeExcerpt.excerpt);
        }
        if (quote && item.bodyMarkdown.trim().length > 0) {
          descriptionParts.push(item.bodyMarkdown.trim());
        }
        const res = await taskMutations.create.mutateAsync({
          input: {
            spaceId: item.spaceId,
            title: deriveTaskTitleFromHighlight(item, docTitle),
            descriptionMarkdown: descriptionParts.join("\n\n"),
            parseQuickSyntax: false,
          },
        });
        await Promise.all(inkadeInvalidations.taskChanged(queryClient, res.task?.id)).catch(
          () => undefined,
        );
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({
          message: t("mobile.library.highlightConvertedToast"),
          tone: "success",
          haptic: "none",
        });
      } catch (err) {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({
          message: formatErrorMessage(err, t, "mobile.library.highlightConvertFailedToast"),
          tone: "error",
        });
      } finally {
        convertingRef.current.delete(item.id);
        setConvertingIds((prev) => {
          const next = new Set(prev);
          next.delete(item.id);
          return next;
        });
      }
    },
    [hapticsEnabled, queryClient, showToast, t, taskMutations, taskWriteAccess],
  );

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
        canConvertToTask={taskWriteAccess.canWriteInSpace(item.spaceId)}
        isConverting={convertingIds.has(item.id)}
        onConvertToTask={(target) => {
          void handleConvertToTask(target);
        }}
      />
    ),
    [convertingIds, handleConvertToTask, i18n.language, spaceById, taskWriteAccess],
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
  layerLabel: { fontSize: 11, lineHeight: 14, fontWeight: "600", marginBottom: 4 },
  quoteBlock: { paddingHorizontal: 12, paddingVertical: 10 },
  quoteRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  quoteSwatchDot: { width: 7, height: 7, borderRadius: 3.5, marginTop: 8, flexShrink: 0 },
  quoteTextWrap: { flex: 1, minWidth: 0 },
  noteWrap: { paddingHorizontal: 10, paddingVertical: 8 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  metaItem: { flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0 },
  spaceDot: { width: 7, height: 7, borderRadius: 3.5 },
  docTitleMeta: { flex: 1, minWidth: 60, fontWeight: "500" },
});
