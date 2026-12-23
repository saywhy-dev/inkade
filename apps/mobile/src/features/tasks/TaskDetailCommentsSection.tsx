import type {
  EntityCommentId,
  EntityCommentRecord,
  SpaceId,
  TaskId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeEntityComments,
  useLocalFirstEntityCommentMutations,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import React, { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileButton,
  MobileCard,
  MobileChip,
  MobileInput,
  NativeRichText,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { COMMENT_ANCHOR_KINDS, COMMENT_AUTHOR_TYPES, CORE_ENTITY_TYPES } from "@inkade/core";

export interface TaskDetailCommentsSectionProps {
  readonly taskId: TaskId;
  readonly spaceId: SpaceId;
  readonly visible: boolean;
  readonly focusedCommentId?: EntityCommentId | null | undefined;
  readonly onFocusedCommentLayout?: ((yOffset: number) => void) | undefined;
}

function TaskCommentsStatusNotice({
  isLoading,
  isError,
  hasComments,
  missingFocusedComment,
  onRetry,
}: {
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly hasComments: boolean;
  readonly missingFocusedComment: boolean;
  readonly onRetry: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  return (
    <>
      {missingFocusedComment ? (
        <View
          testID="task-detail-comment-missing"
          style={[
            styles.commentNoticeCard,
            {
              backgroundColor: theme.colors.warningSubtle,
              borderColor: theme.colors.warning,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          <Text
            maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
            style={{
              fontSize: theme.typography.bodySecondary.fontSize,
              lineHeight: theme.typography.bodySecondary.lineHeight,
              color: theme.colors.foreground,
            }}
          >
            {t("tasks.commentNotFoundNotice")}
          </Text>
        </View>
      ) : null}

      {isLoading ? (
        <View testID="task-detail-comments-loading" style={styles.stateRow}>
          <ActivityIndicator size="small" color={theme.colors.actionTint} />
        </View>
      ) : null}

      {isError && !isLoading ? (
        <View
          testID="task-detail-comments-error"
          style={[
            styles.commentNoticeCard,
            {
              backgroundColor: theme.colors.subtleSurface,
              borderColor: theme.colors.destructive,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          <Text
            maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
            style={{
              fontSize: theme.typography.bodySecondary.fontSize,
              lineHeight: theme.typography.bodySecondary.lineHeight,
              color: theme.colors.destructive,
            }}
          >
            {t("mobile.tasks.commentsLoadFailed")}
          </Text>
          <MobileButton
            testID="task-detail-comments-retry-btn"
            variant="outline"
            size="compact"
            label={t("common.retry")}
            onPress={onRetry}
          />
        </View>
      ) : null}

      {!isLoading && !isError && !hasComments ? (
        <Text
          testID="task-detail-comments-empty"
          maxFontSizeMultiplier={1.25}
          style={[styles.emptyText, { color: theme.colors.mutedForeground }]}
        >
          {t("mobile.tasks.commentsEmpty")}
        </Text>
      ) : null}
    </>
  );
}

/**
 * Task comments list and reply composer inside `MobileTaskDetailScreen`, wired to
 * `useInkadeEntityComments` and `useLocalFirstEntityCommentMutations`.
 */
export function TaskDetailCommentsSection({
  taskId,
  spaceId,
  visible,
  focusedCommentId = null,
  onFocusedCommentLayout,
}: TaskDetailCommentsSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const queryClient = useQueryClient();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const [replyTargetId, setReplyTargetId] = useState<EntityCommentId | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const commentAccess = useMobileWriteAccess({ spaceId, entityType: "entity_comment" });
  const canWriteComment = commentAccess.canAppendInSpace(spaceId);
  const commentsQuery = useInkadeEntityComments(
    { targetType: CORE_ENTITY_TYPES.byKey.Task, targetId: taskId },
    { enabled: visible && isConnected },
  );
  const commentMutations = useLocalFirstEntityCommentMutations();

  useEffect(() => {
    setReplyTargetId(null);
    setReplyDraft("");
  }, [taskId]);

  const comments: readonly EntityCommentRecord[] = commentsQuery.data ?? [];
  const hasFocusedTarget = Boolean(focusedCommentId);
  const missingFocusedComment =
    hasFocusedTarget &&
    !commentsQuery.isLoading &&
    !commentsQuery.isError &&
    !comments.some((comment) => comment.id === focusedCommentId);

  const activeReplyTarget = replyTargetId
    ? (comments.find((c) => c.id === replyTargetId) ?? null)
    : null;

  const isSubmitting =
    commentMutations.reply.isPending || commentMutations.create.isPending;

  const handleSubmitReply = async (): Promise<void> => {
    const clean = replyDraft.trim();
    if (!clean || isSubmitting || !canWriteComment) return;
    const isReply = activeReplyTarget !== null;
    try {
      if (activeReplyTarget) {
        await commentMutations.reply.mutateAsync({
          commentId: activeReplyTarget.id,
          spaceId,
          targetType: CORE_ENTITY_TYPES.byKey.Task,
          targetId: taskId,
          input: {
            bodyMarkdown: clean,
            authorType: COMMENT_AUTHOR_TYPES.byKey.Human,
          },
        });
      } else {
        await commentMutations.create.mutateAsync({
          spaceId,
          input: {
            targetType: CORE_ENTITY_TYPES.byKey.Task,
            targetId: taskId,
            anchorKind: COMMENT_ANCHOR_KINDS.byKey.Entity,
            bodyMarkdown: clean,
            authorType: COMMENT_AUTHOR_TYPES.byKey.Human,
          },
        });
      }
      setReplyDraft("");
      setReplyTargetId(null);
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      await queryClient
        .invalidateQueries({ queryKey: inkadeQueryKeys.entityComments({ targetType: CORE_ENTITY_TYPES.byKey.Task, targetId: taskId }) })
        .catch(() => undefined);
      showToast({
        message: t(
          isReply
            ? MOBILE_NATIVE_I18N_KEYS.tasks.commentReplySuccess
            : MOBILE_NATIVE_I18N_KEYS.tasks.commentAdded,
        ),
        tone: "success",
      });
    } catch (error) {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    }
  };

  return (
    <MobileCard testID="task-detail-comments-section" surface="elevated" padding={14} style={styles.sectionCard}>
      <Text
        maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
        style={[
          styles.sectionLabel,
          {
            fontSize: theme.typography.caption.fontSize,
            lineHeight: theme.typography.caption.lineHeight,
            color: theme.colors.mutedForeground,
          },
        ]}
      >
        {t("mobile.tasks.commentsTitle")}
      </Text>

      <TaskCommentsStatusNotice
        isLoading={commentsQuery.isLoading}
        isError={commentsQuery.isError}
        hasComments={comments.length > 0}
        missingFocusedComment={missingFocusedComment}
        onRetry={() => void commentsQuery.refetch()}
      />

      {comments.map((comment, idx) => {
        const isFocused = focusedCommentId === comment.id;
        const isReplying = activeReplyTarget?.id === comment.id;
        return (
          <View
            key={comment.id}
            testID={`task-detail-comment-${comment.id}`}
            accessibilityState={{ selected: isFocused }}
            onLayout={
              isFocused && onFocusedCommentLayout
                ? (event) => onFocusedCommentLayout(event.nativeEvent.layout.y)
                : undefined
            }
            style={[
              styles.commentCard,
              isFocused
                ? {
                    backgroundColor: theme.colors.trough,
                    borderColor: theme.colors.actionTint,
                    borderWidth: StyleSheet.hairlineWidth,
                    borderRadius: theme.radii.control,
                    padding: 10,
                  }
                : undefined,
              !isFocused && idx < comments.length - 1
                ? {
                    borderBottomWidth: StyleSheet.hairlineWidth,
                    borderBottomColor: theme.colors.hairline,
                    paddingBottom: 10,
                  }
                : undefined,
            ]}
          >
            <View style={styles.commentHeaderRow}>
              <Text
                maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                style={[
                  styles.commentAuthor,
                  {
                    fontSize: theme.typography.caption.fontSize,
                    lineHeight: theme.typography.caption.lineHeight,
                    color: isFocused ? theme.colors.actionTint : theme.colors.mutedForeground,
                  },
                ]}
              >
                {comment.authorName}
              </Text>
              {canWriteComment ? (
                <MobileButton
                  testID={`task-detail-comment-reply-btn-${comment.id}`}
                  variant="ghost"
                  size="compact"
                  label={t(MOBILE_NATIVE_I18N_KEYS.tasks.commentReplySubmit)}
                  onPress={() => setReplyTargetId(isReplying ? null : comment.id)}
                />
              ) : null}
            </View>
            <NativeRichText markdown={comment.bodyMarkdown} usePaperPalette={false} />
            {isReplying ? (
              <View style={styles.replyingChipRow}>
                <MobileChip
                  testID={`task-detail-comment-replying-chip-${comment.id}`}
                  label={comment.authorName}
                  selected
                  onPress={() => setReplyTargetId(null)}
                />
              </View>
            ) : null}
          </View>
        );
      })}

      {canWriteComment ? (
        <View style={styles.composerRow}>
          <MobileInput
            testID="task-detail-comment-reply-input"
            value={replyDraft}
            onChangeText={setReplyDraft}
            placeholder={t(
              activeReplyTarget
                ? MOBILE_NATIVE_I18N_KEYS.tasks.commentReplyPlaceholder
                : MOBILE_NATIVE_I18N_KEYS.tasks.commentPlaceholder,
            )}
            returnKeyType="send"
            onSubmitEditing={() => void handleSubmitReply()}
            style={styles.composerInput}
          />
          <MobileButton
            testID="task-detail-comment-reply-submit"
            variant="primary"
            size="compact"
            loading={isSubmitting}
            disabled={replyDraft.trim().length === 0 || isSubmitting}
            label={t(
              activeReplyTarget
                ? MOBILE_NATIVE_I18N_KEYS.tasks.commentReplySubmit
                : MOBILE_NATIVE_I18N_KEYS.tasks.commentSubmit,
            )}
            onPress={() => void handleSubmitReply()}
          />
        </View>
      ) : null}
    </MobileCard>
  );
}

const styles = StyleSheet.create({
  sectionCard: { gap: 10 },
  sectionLabel: { fontWeight: "600" },
  emptyText: { fontSize: 13.5, lineHeight: 19 },
  commentCard: { gap: 6 },
  commentHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  commentNoticeCard: { padding: 12, borderWidth: StyleSheet.hairlineWidth, gap: 8, alignItems: "flex-start" },
  stateRow: { paddingVertical: 8, alignItems: "center" },
  commentAuthor: { fontWeight: "600" },
  replyingChipRow: { flexDirection: "row" },
  composerRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 2 },
  composerInput: { flex: 1, minWidth: 0 },
});
