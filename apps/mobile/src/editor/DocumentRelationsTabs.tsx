import {
  asDocumentId,
  COMMENT_STATUSES,
  stripLeadingDuplicateExcerptTitle,
  type DocumentId,
  type EntityCommentId,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type RelatedDocumentHit,
} from "@inkade/core";
import type { MobileCanvasTocHeading } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { ChatRoundDotsIcon } from "@solar-icons/react-native/linear/chat-round-dots";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { LinkIcon } from "@solar-icons/react-native/linear/link";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { StarsMinimalisticIcon } from "@solar-icons/react-native/linear/stars-minimalistic";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  MobileEmptyState,
  MobileRow,
  MobileSwitch,
  NativeInlineMarkdown,
  NativeRichText,
} from "../components/native/index.ts";
import { isEntityDiscussionComment } from "../features/library/library-helpers.ts";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

function CommentAnnotationCard({
  comment,
  isFocused,
  onLocateComment,
  onToggleResolveComment,
  onDeleteComment,
}: {
  readonly comment: EntityCommentRecord;
  readonly isFocused: boolean;
  readonly onLocateComment?: ((comment: EntityCommentRecord) => void) | undefined;
  readonly onToggleResolveComment?: ((comment: EntityCommentRecord) => void) | undefined;
  readonly onDeleteComment?: ((commentId: EntityCommentId) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const swatch = theme.colors.commentColors[comment.color] ?? theme.colors.commentColors.amber;
  const isResolved = comment.status === COMMENT_STATUSES.byKey.Resolved;
  const isDiscussion = isEntityDiscussionComment(comment);
  const quoteText = comment.anchor?.quote ?? "";

  return (
    <View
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
      {isDiscussion ? (
        <View
          testID={`annotation-discussion-badge-${comment.id}`}
          style={[
            styles.discussionHeader,
            { backgroundColor: swatch.bg, borderRadius: theme.radii.control },
          ]}
        >
          <ChatRoundDotsIcon size={15} color={swatch.border} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            style={[styles.discussionHeaderText, { color: theme.colors.foreground }]}
          >
            {t("document.discussionsTitle")}
          </Text>
        </View>
      ) : (
        <View
          style={[
            styles.quoteBox,
            { backgroundColor: swatch.bg, borderRadius: theme.radii.control },
          ]}
        >
          <View style={[styles.quoteSwatchDot, { backgroundColor: swatch.border }]} />
          <View style={styles.quoteContent}>
            <NativeInlineMarkdown text={quoteText} variant="prose" selectable />
          </View>
        </View>
      )}

      {comment.bodyMarkdown.trim().length > 0 ? (
        <View style={styles.noteWrap}>
          <NativeRichText markdown={comment.bodyMarkdown} usePaperPalette={false} />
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
          {onLocateComment && !isDiscussion && quoteText.trim().length > 0 ? (
            <Pressable
              testID={`annotation-locate-${comment.id}`}
              accessibilityRole="button"
              accessibilityLabel={t("mobile.doc.locateAnnotation")}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                onLocateComment(comment);
              }}
              style={styles.iconBtn}
            >
              <MagnifierIcon size={17} color={theme.colors.actionTint} />
            </Pressable>
          ) : null}

          {onToggleResolveComment ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                isResolved ? t("reader.reopenThread") : t("reader.resolveThread")
              }
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                onToggleResolveComment(comment);
              }}
              style={styles.iconBtn}
            >
              <CheckCircleIcon
                size={18}
                color={isResolved ? theme.colors.success : theme.colors.statusIconForeground}
              />
            </Pressable>
          ) : null}

          {onDeleteComment ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("reader.deleteHighlight")}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                onDeleteComment(comment.id);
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
}

export function TocTabView({
  headings,
  onSelectHeading,
  onClose,
}: {
  readonly headings: readonly MobileCanvasTocHeading[];
  readonly onSelectHeading: (headingId: string) => void;
  readonly onClose: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  if (headings.length === 0) {
    return <MobileEmptyState compact title={t("mobile.doc.tocEmpty")} />;
  }

  return (
    <View style={styles.rowsGroup}>
      {headings.map((heading, idx) => {
        const clampedLevel = Math.max(1, Math.min(heading.level, 4));
        const indent = (clampedLevel - 1) * 16;
        let fontWeight: "700" | "600" | "500" = "500";
        let fontSize = 14.5;
        if (clampedLevel === 1) {
          fontWeight = "700";
          fontSize = 16;
        } else if (clampedLevel === 2) {
          fontWeight = "600";
          fontSize = 15.5;
        } else if (clampedLevel === 3) {
          fontWeight = "500";
          fontSize = 15;
        }
        const textColor =
          clampedLevel >= 4 ? theme.colors.mutedForeground : theme.colors.foreground;

        return (
          <MobileRow
            key={`${heading.id}-${idx}`}
            testID={`doc-toc-heading-${heading.id}`}
            surface="popover"
            title={
              <Text
                numberOfLines={2}
                maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
                style={{
                  fontSize,
                  lineHeight: Math.round(fontSize * 1.4),
                  fontWeight,
                  color: textColor,
                }}
              >
                {heading.text}
              </Text>
            }
            accessibilityLabel={heading.text}
            showDivider={idx < headings.length - 1}
            style={{ paddingLeft: theme.spacing.screenX + indent, minHeight: 48 }}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onSelectHeading(heading.id);
              onClose();
            }}
          />
        );
      })}
    </View>
  );
}

export function AnnotationsTabView({
  comments,
  focusedCommentId,
  onLocateComment,
  onToggleResolveComment,
  onDeleteComment,
}: {
  readonly comments: readonly EntityCommentRecord[];
  readonly focusedCommentId?: string | null | undefined;
  readonly onLocateComment?: ((comment: EntityCommentRecord) => void) | undefined;
  readonly onToggleResolveComment?: ((comment: EntityCommentRecord) => void) | undefined;
  readonly onDeleteComment?: ((commentId: EntityCommentId) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (comments.length === 0) {
    return <MobileEmptyState compact title={t("mobile.library.highlightsEmpty")} />;
  }
  return (
    <View style={styles.cardsGap}>
      {comments.map((comment) => (
        <CommentAnnotationCard
          key={comment.id}
          comment={comment}
          isFocused={focusedCommentId === comment.id}
          onLocateComment={onLocateComment}
          onToggleResolveComment={onToggleResolveComment}
          onDeleteComment={onDeleteComment}
        />
      ))}
    </View>
  );
}

export function BacklinksTabView({
  backlinks,
  docTitleById,
  onClose,
  onNavigateDocument,
}: {
  readonly backlinks: readonly EntityLinkRecord[];
  readonly docTitleById: ReadonlyMap<string, string>;
  readonly onClose: () => void;
  readonly onNavigateDocument: (documentId: DocumentId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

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
    <View style={styles.rowsGroup}>
      {backlinks.map((link, idx) => {
        const sourceTitle =
          docTitleById.get(link.srcId) ??
          link.anchor?.anchorText ??
          link.dstUnresolvedKey ??
          t("common.untitled");
        const snippet = link.anchor?.contextSnippet ?? link.anchor?.quote ?? "";
        return (
          <MobileRow
            key={link.id}
            surface="popover"
            style={styles.topAlignedRow}
            title={sourceTitle}
            subtitle={
              snippet.trim() ? (
                <NativeInlineMarkdown
                  text={snippet}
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
              onNavigateDocument(asDocumentId(link.srcId));
            }}
          />
        );
      })}
    </View>
  );
}

export function RelatedDocsTabView({
  filteredRelated,
  hideSameTag,
  onChangeHideSameTag,
  onClose,
  onNavigateDocument,
}: {
  readonly filteredRelated: readonly RelatedDocumentHit[];
  readonly hideSameTag: boolean;
  readonly onChangeHideSameTag: (next: boolean) => void;
  readonly onClose: () => void;
  readonly onNavigateDocument: (documentId: DocumentId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  return (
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
        <MobileSwitch
          testID="doc-related-hide-same-tag-switch"
          value={hideSameTag}
          onValueChange={onChangeHideSameTag}
          accessibilityLabel={t("mobile.doc.hideSameTag")}
        />
      </View>

      {filteredRelated.length === 0 ? (
        <MobileEmptyState compact title={t("inspector.relatedDocsEmpty")} />
      ) : (
        <View style={styles.rowsGroup}>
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
}

const styles = StyleSheet.create({
  rowsGroup: { gap: 2 },
  relatedTabBody: { gap: 12 },
  hideSameTagRow: {
    minHeight: 48,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  hideSameTagLabel: { flex: 1, fontSize: 14.5, lineHeight: 20, fontWeight: "500" },
  topAlignedRow: { alignItems: "flex-start" },
  topAlignedLeading: { marginTop: 2 },
  similarityText: { fontSize: 13, lineHeight: 18, fontWeight: "600", marginTop: 2 },
  cardsGap: { gap: 12, paddingBottom: 8 },
  highlightCard: { padding: 12, gap: 10 },
  discussionHeader: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  discussionHeaderText: { fontSize: 12.5, lineHeight: 16, fontWeight: "600" },
  quoteBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  quoteSwatchDot: { width: 8, height: 8, borderRadius: 4, marginTop: 7, flexShrink: 0 },
  quoteContent: { flex: 1 },
  noteWrap: { paddingHorizontal: 2 },
  highlightFooter: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  resolvedBadge: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
  highlightActions: { flexDirection: "row", alignItems: "center", gap: 4 },
  iconBtn: { minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center" },
});
