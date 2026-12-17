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
import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  MobileButton,
  MobileCard,
  MobileChip,
  MobileInput,
  NativeRichText,
} from "../../components/native/index.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface TaskDetailCommentsSectionProps {
  readonly taskId: TaskId;
  readonly spaceId: SpaceId;
  readonly visible: boolean;
  readonly focusedCommentId?: EntityCommentId | null | undefined;
}

/**
 * Task comments list and reply composer inside `TaskDetailSheet`, wired to
 * `useInkadeEntityComments` and `useLocalFirstEntityCommentMutations`.
 */
export function TaskDetailCommentsSection({
  taskId,
  spaceId,
  visible,
  focusedCommentId = null,
}: TaskDetailCommentsSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const queryClient = useQueryClient();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const [replyTargetId, setReplyTargetId] = useState<EntityCommentId | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const commentsQuery = useInkadeEntityComments(
    { targetType: "task", targetId: taskId },
    { enabled: visible && isConnected },
  );
  const commentMutations = useLocalFirstEntityCommentMutations();

  const comments: readonly EntityCommentRecord[] = commentsQuery.data ?? [];
  const hasFocusedTarget = Boolean(focusedCommentId);
  const missingFocusedComment =
    hasFocusedTarget &&
    !commentsQuery.isLoading &&
    !commentsQuery.isError &&
    !comments.some((comment) => comment.id === focusedCommentId);

  const activeReplyTarget =
    comments.find((c) => c.id === (replyTargetId ?? focusedCommentId)) ??
    comments[comments.length - 1] ??
    null;

  const isSubmitting =
    commentMutations.reply.isPending || commentMutations.create.isPending;

  const handleSubmitReply = async (): Promise<void> => {
    const clean = replyDraft.trim();
    if (!clean || isSubmitting) return;
    try {
      if (activeReplyTarget) {
        await commentMutations.reply.mutateAsync({
          commentId: activeReplyTarget.id,
          spaceId,
          targetType: "task",
          targetId: taskId,
          input: {
            bodyMarkdown: clean,
            authorType: "human",
          },
        });
      } else {
        await commentMutations.create.mutateAsync({
          spaceId,
          input: {
            targetType: "task",
            targetId: taskId,
            anchorKind: "entity",
            bodyMarkdown: clean,
            authorType: "human",
          },
        });
      }
      setReplyDraft("");
      setReplyTargetId(null);
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      await queryClient
        .invalidateQueries({ queryKey: inkadeQueryKeys.entityComments({ targetType: "task", targetId: taskId }) })
        .catch(() => undefined);
      showToast({ message: t("mobile.tasks.commentReplySuccess"), tone: "success" });
    } catch {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: t("mobile.tasks.commentReplyFailed"), tone: "error" });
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

      {!commentsQuery.isLoading && !commentsQuery.isError && comments.length === 0 ? (
        <Text
          testID="task-detail-comments-empty"
          maxFontSizeMultiplier={1.25}
          style={[styles.emptyText, { color: theme.colors.mutedForeground }]}
        >
          {t("mobile.tasks.commentsEmpty")}
        </Text>
      ) : null}

      {comments.map((comment) => {
        const isFocused = focusedCommentId === comment.id;
        const isReplying = activeReplyTarget?.id === comment.id && replyTargetId === comment.id;
        return (
          <View
            key={comment.id}
            testID={`task-detail-comment-${comment.id}`}
            accessibilityState={{ selected: isFocused }}
          >
            <MobileCard
              surface={isFocused ? "trough" : "canvas"}
              padding={12}
              style={[
                styles.commentCard,
                isFocused ? { borderColor: theme.colors.actionTint } : undefined,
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
              <MobileButton
                testID={`task-detail-comment-reply-btn-${comment.id}`}
                variant="ghost"
                size="compact"
                label={t("mobile.tasks.commentReplySubmit")}
                onPress={() => setReplyTargetId(comment.id)}
              />
            </View>
            <NativeRichText markdown={comment.bodyMarkdown} usePaperPalette={false} />
            {isReplying ? (
              <View style={styles.replyingChipRow}>
                <MobileChip
                  label={comment.authorName}
                  selected
                  onPress={() => setReplyTargetId(null)}
                />
              </View>
            ) : null}
            </MobileCard>
          </View>
        );
      })}

      <View style={styles.composerRow}>
        <MobileInput
          testID="task-detail-comment-reply-input"
          value={replyDraft}
          onChangeText={setReplyDraft}
          placeholder={t("mobile.tasks.commentReplyPlaceholder")}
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
          label={t("mobile.tasks.commentReplySubmit")}
          onPress={() => void handleSubmitReply()}
        />
      </View>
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
  commentNoticeCard: { padding: 12, borderWidth: StyleSheet.hairlineWidth },
  commentAuthor: { fontWeight: "600" },
  replyingChipRow: { flexDirection: "row" },
  composerRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 2 },
  composerInput: { flex: 1, minWidth: 0 },
});
