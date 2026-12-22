import {
  AGENT_APPROVAL_DECISIONS,
  formatRelativeTime,
  resolveDocumentDisplayTitle,
  type AdeThreadBinding,
  type AgentApprovalDecision,
  type AuditBatchId,
  type DocumentSummary,
  type EntityRef,
  type Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ChatRoundDotsIcon } from "@solar-icons/react-native/linear/chat-round-dots";
import { CloseCircleIcon } from "@solar-icons/react-native/linear/close-circle";
import { DangerTriangleIcon } from "@solar-icons/react-native/linear/danger-triangle";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { MobileButton, MobileRow } from "../../components/native/index.ts";
import {
  canRetryThreadBinding,
  resolveBindingEndActionKind,
} from "../../components/threads/threads-helpers.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  InboxApprovalControls,
  InboxBindingScopeShield,
} from "./InboxApprovalControls.tsx";
import { InboxConflictCard } from "./InboxConflictCard.tsx";
import type {
  MobileInboxApprovalEntry,
  MobileInboxBriefingFailureEntry,
  MobileInboxCommentReplyEntry,
  MobileInboxConflictEntry,
  MobileInboxDigestEntry,
  MobileInboxFailedBindingEntry,
  MobileInboxPendingEntry,
} from "./inbox-helpers.ts";
import {
  formatInboxHumanLabel,
  formatInboxSnoozeWakeTime,
  formatMobileBriefingError,
} from "./inbox-helpers.ts";

const LEADING_ICON_SIZE = 18;

export interface InboxPendingRowProps {
  readonly entry: MobileInboxPendingEntry;
  readonly locale: string;
  readonly hapticsEnabled: boolean;
  readonly spaces?: readonly Space[] | undefined;
  readonly viewerUserId?: string | null | undefined;
  readonly isOperatorReadOnly?: boolean | undefined;
  readonly isFocused?: boolean | undefined;
  readonly onPressIn?: (() => void) | undefined;
  readonly onApproveBinding?: ((binding: AdeThreadBinding, note?: string) => void) | undefined;
  readonly onAdjustBinding?: ((binding: AdeThreadBinding, note: string) => void) | undefined;
  readonly onRejectBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onUndoBindingApproval?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onRetryBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onArchiveBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onCancelBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenConflict?: ((entry: MobileInboxConflictEntry) => void) | undefined;
  readonly onOpenDigest?: ((doc: DocumentSummary) => void) | undefined;
  readonly onOpenDigestDiff?: ((doc: DocumentSummary) => void) | undefined;
  readonly onUndoDigestBatch?: ((batchId: AuditBatchId) => void) | undefined;
  readonly onUnsnooze?: ((doc: DocumentSummary) => void) | undefined;
  readonly onOpenCommentReply?: ((entry: MobileInboxCommentReplyEntry) => void) | undefined;
  readonly onOpenTarget?:
    | ((target: EntityRef, options?: { readonly reviewDiff?: boolean | undefined }) => void)
    | undefined;
}

function RowActions({ children }: { readonly children: React.ReactNode }): React.ReactElement {
  return <View style={styles.actionsRow}>{children}</View>;
}

function resolveApprovalDecidedLabel(
  decision: AgentApprovalDecision | null | undefined,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (decision === AGENT_APPROVAL_DECISIONS.byKey.Adjusted) return t("agentControl.resolvedAdjusted");
  if (decision === AGENT_APPROVAL_DECISIONS.byKey.Approved) return t("mobile.threads.approvalApplied");
  return t("mobile.threads.approvalRejected");
}

function ApprovalRow({
  entry,
  locale,
  spaces,
  isOperatorReadOnly,
  isFocused,
  onApproveBinding,
  onAdjustBinding,
  onRejectBinding,
  onUndoBindingApproval,
  onCancelBinding,
  onOpenTarget,
  onPressIn,
}: {
  readonly entry: MobileInboxApprovalEntry;
  readonly locale: string;
  readonly spaces?: readonly Space[] | undefined;
  readonly viewerUserId?: string | null | undefined;
  readonly isOperatorReadOnly?: boolean | undefined;
  readonly isFocused?: boolean | undefined;
  readonly onApproveBinding?: ((binding: AdeThreadBinding, note?: string) => void) | undefined;
  readonly onAdjustBinding?: ((binding: AdeThreadBinding, note: string) => void) | undefined;
  readonly onRejectBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onUndoBindingApproval?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onCancelBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenTarget?:
    | ((target: EntityRef, options?: { readonly reviewDiff?: boolean | undefined }) => void)
    | undefined;
  readonly onPressIn?: (() => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const approval = entry.binding.pendingApproval;
  const decided = Boolean(approval?.decision);
  const title = approval?.question || approval?.action || entry.binding.title;
  const decidedLabel = resolveApprovalDecidedLabel(approval?.decision, t);

  return (
    <MobileRow
      testID={`inbox-approval-${entry.binding.id}`}
      density="card"
      inset="screen"
      surface="canvas"
      selected={isFocused}
      leading={<DangerTriangleIcon size={LEADING_ICON_SIZE} color={theme.colors.warning} />}
      alignLeadingToTop
      title={title}
      meta={[
        {
          key: "kind",
          label: decided ? decidedLabel : t("mobile.inbox.approvalWaitingLabel"),
          tone: decided ? "success" : "warning",
        },
        {
          key: "time",
          label: formatRelativeTime(entry.sortAt, { locale }),
          tone: "default",
        },
      ]}
      onPressIn={onPressIn}
      onPress={onOpenTarget ? () => onOpenTarget(entry.binding.target) : undefined}
      subtitle={
        <InboxApprovalControls
          binding={entry.binding}
          spaces={spaces}
          isOperatorReadOnly={isOperatorReadOnly}
          onApproveBinding={onApproveBinding}
          onAdjustBinding={onAdjustBinding}
          onRejectBinding={onRejectBinding}
          onUndoBindingApproval={onUndoBindingApproval}
          onCancelBinding={onCancelBinding}
          onOpenTarget={onOpenTarget}
        />
      }
    />
  );
}

function FailedBindingRow({
  entry,
  locale,
  spaces,
  isOperatorReadOnly,
  isFocused,
  onRetryBinding,
  onArchiveBinding,
  onCancelBinding,
  onOpenTarget,
  onPressIn,
}: {
  readonly entry: MobileInboxFailedBindingEntry;
  readonly locale: string;
  readonly spaces?: readonly Space[] | undefined;
  readonly viewerUserId?: string | null | undefined;
  readonly isOperatorReadOnly?: boolean | undefined;
  readonly isFocused?: boolean | undefined;
  readonly onRetryBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onArchiveBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onCancelBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenTarget?:
    | ((target: EntityRef, options?: { readonly reviewDiff?: boolean | undefined }) => void)
    | undefined;
  readonly onPressIn?: (() => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const endAction = resolveBindingEndActionKind(entry.binding.status);
  return (
    <MobileRow
      testID={`inbox-failed-${entry.binding.id}`}
      density="card"
      inset="screen"
      surface="canvas"
      selected={isFocused}
      leading={<CloseCircleIcon size={LEADING_ICON_SIZE} color={theme.colors.destructive} />}
      alignLeadingToTop
      title={entry.title}
      subtitle={
        <View style={styles.stack}>
          <InboxBindingScopeShield binding={entry.binding} spaces={spaces} />
          <Text
            numberOfLines={2}
            maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
            style={[styles.bodyText, { color: theme.colors.mutedForeground }]}
          >
            {entry.subtitle}
          </Text>
          <RowActions>
            {canRetryThreadBinding(entry.binding) && onRetryBinding ? (
              <MobileButton
                testID={`inbox-retry-${entry.binding.id}`}
                size="sm"
                compact
                variant="tonal"
                disabled={Boolean(isOperatorReadOnly)}
                label={t("mobile.threads.retryRun")}
                onPress={() => onRetryBinding(entry.binding)}
              />
            ) : null}
            {endAction === "stop" && onCancelBinding ? (
              <MobileButton
                testID={`inbox-stop-${entry.binding.id}`}
                size="sm"
                compact
                variant="ghost"
                disabled={Boolean(isOperatorReadOnly)}
                label={t("tasks.delegateStopBtn")}
                onPress={() => onCancelBinding(entry.binding)}
              />
            ) : null}
            {endAction === "remove" && onArchiveBinding ? (
              <MobileButton
                testID={`inbox-archive-binding-${entry.binding.id}`}
                size="sm"
                compact
                variant="ghost"
                disabled={Boolean(isOperatorReadOnly)}
                label={t("common.remove")}
                onPress={() => onArchiveBinding(entry.binding)}
              />
            ) : null}
          </RowActions>
        </View>
      }
      meta={[
        { key: "kind", label: t("mobile.inbox.failedBindingLabel"), tone: "destructive" },
        { key: "time", label: formatRelativeTime(entry.sortAt, { locale }), tone: "default" },
      ]}
      onPressIn={onPressIn}
      onPress={onOpenTarget ? () => onOpenTarget(entry.binding.target) : undefined}
    />
  );
}

function BriefingFailureRow({
  entry,
  locale,
}: {
  readonly entry: MobileInboxBriefingFailureEntry;
  readonly locale: string;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  return (
    <MobileRow
      testID={`inbox-briefing-failed-${entry.briefingRun.id}`}
      density="card"
      inset="screen"
      surface="canvas"
      leading={<DangerTriangleIcon size={LEADING_ICON_SIZE} color={theme.colors.destructive} />}
      alignLeadingToTop
      title={entry.title}
      subtitle={formatMobileBriefingError(
        entry.briefingRun.errorMessage ?? entry.subtitle,
        t("inbox.briefingFailedTitle"),
        t,
      )}
      meta={[
        { key: "kind", label: t("mobile.inbox.briefingFailureLabel"), tone: "destructive" },
        { key: "time", label: formatRelativeTime(entry.sortAt, { locale }), tone: "default" },
      ]}
    />
  );
}

function DigestRow({
  entry,
  locale,
  isOperatorReadOnly,
  onOpenDigest,
  onOpenDigestDiff,
  onUndoDigestBatch,
  onUnsnooze,
  onPressIn,
}: {
  readonly entry: MobileInboxDigestEntry;
  readonly locale: string;
  readonly isOperatorReadOnly?: boolean | undefined;
  readonly onOpenDigest?: ((doc: DocumentSummary) => void) | undefined;
  readonly onOpenDigestDiff?: ((doc: DocumentSummary) => void) | undefined;
  readonly onUndoDigestBatch?: ((batchId: AuditBatchId) => void) | undefined;
  readonly onUnsnooze?: ((doc: DocumentSummary) => void) | undefined;
  readonly onPressIn?: (() => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isSnoozed = entry.bucket === "snoozed" && Boolean(entry.snoozedUntil);
  const wakeTime = entry.snoozedUntil
    ? formatInboxSnoozeWakeTime(entry.snoozedUntil, locale)
    : null;
  const openDiff = onOpenDigestDiff ?? onOpenDigest;
  return (
    <MobileRow
      testID={`inbox-digest-${entry.doc.id}`}
      density="card"
      inset="screen"
      surface="canvas"
      leading={<DocumentTextIcon size={LEADING_ICON_SIZE} color={theme.colors.actionTint} />}
      alignLeadingToTop
      unreadDot={entry.unread}
      title={resolveDocumentDisplayTitle(entry.doc, t("document.untitledPlaceholder"))}
      subtitle={
        <View style={styles.stack}>
          <Text
            numberOfLines={2}
            maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
            style={[styles.bodyText, { color: theme.colors.mutedForeground }]}
          >
            {entry.batchSummary || entry.doc.excerpt}
          </Text>
          {isSnoozed && wakeTime ? (
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[styles.bodyText, { color: theme.colors.warning }]}
            >
              {t("mobile.inbox.snoozedUntil", { time: wakeTime })}
            </Text>
          ) : null}
          <RowActions>
            {entry.batchId && onUndoDigestBatch ? (
              <MobileButton
                testID={`inbox-undo-digest-${entry.doc.id}`}
                size="sm"
                compact
                variant="tonal"
                disabled={Boolean(isOperatorReadOnly)}
                label={t("mobile.inbox.undoDigestAction")}
                onPress={() => onUndoDigestBatch(entry.batchId as AuditBatchId)}
              />
            ) : null}
            {openDiff ? (
              <MobileButton
                testID={`inbox-digest-diff-${entry.doc.id}`}
                size="sm"
                compact
                variant="tonal"
                label={t("reader.viewDiff")}
                onPress={() => openDiff(entry.doc)}
              />
            ) : null}
            {isSnoozed && onUnsnooze ? (
              <MobileButton
                testID={`inbox-unsnooze-${entry.doc.id}`}
                size="sm"
                compact
                variant="ghost"
                disabled={Boolean(isOperatorReadOnly)}
                label={t("mobile.inbox.unsnoozeAction")}
                onPress={() => onUnsnooze(entry.doc)}
              />
            ) : null}
          </RowActions>
        </View>
      }
      meta={[
        { key: "kind", label: t("mobile.inbox.agentDigestTitle"), tone: "accent" },
        { key: "time", label: formatRelativeTime(entry.sortAt, { locale }), tone: "default" },
      ]}
      onPressIn={onPressIn}
      onPress={onOpenDigest ? () => onOpenDigest(entry.doc) : undefined}
    />
  );
}

function CommentReplyRow({
  entry,
  locale,
  viewerUserId,
  onOpenCommentReply,
  onPressIn,
}: {
  readonly entry: MobileInboxCommentReplyEntry;
  readonly locale: string;
  readonly viewerUserId?: string | null | undefined;
  readonly onOpenCommentReply?: ((entry: MobileInboxCommentReplyEntry) => void) | undefined;
  readonly onPressIn?: (() => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const open = onOpenCommentReply ? () => onOpenCommentReply(entry) : undefined;
  const authorLabel =
    viewerUserId && entry.reply.authorId === viewerUserId
      ? t("mobile.inbox.meLabel")
      : formatInboxHumanLabel(entry.reply.authorName, t("mobile.inbox.commentReplyTitle"));
  const displayTitle = formatInboxHumanLabel(entry.title, authorLabel);
  return (
    <MobileRow
      testID={`inbox-comment-${entry.reply.id}`}
      density="card"
      inset="screen"
      surface="canvas"
      leading={<ChatRoundDotsIcon size={LEADING_ICON_SIZE} color={theme.colors.actionTint} />}
      alignLeadingToTop
      unreadDot={entry.unread}
      title={displayTitle}
      subtitle={
        <View style={styles.stack}>
          <Text
            numberOfLines={2}
            maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
            style={[styles.bodyText, { color: theme.colors.mutedForeground }]}
          >
            {entry.subtitle}
          </Text>
          {open ? (
            <RowActions>
              <MobileButton
                testID={`inbox-comment-open-${entry.reply.id}`}
                size="sm"
                compact
                variant="tonal"
                label={t("mobile.inbox.openOriginal")}
                onPress={open}
              />
            </RowActions>
          ) : null}
        </View>
      }
      meta={[
        { key: "kind", label: t("mobile.inbox.commentReplyTitle"), tone: "accent" },
        { key: "author", label: authorLabel, tone: "default" },
        { key: "time", label: formatRelativeTime(entry.sortAt, { locale }), tone: "default" },
      ]}
      onPressIn={onPressIn}
      onPress={open}
    />
  );
}

export function InboxPendingRow({
  entry,
  locale,
  spaces,
  viewerUserId,
  isOperatorReadOnly,
  isFocused,
  onPressIn,
  onApproveBinding,
  onAdjustBinding,
  onRejectBinding,
  onUndoBindingApproval,
  onRetryBinding,
  onArchiveBinding,
  onCancelBinding,
  onOpenConflict,
  onOpenDigest,
  onOpenDigestDiff,
  onUndoDigestBatch,
  onUnsnooze,
  onOpenCommentReply,
  onOpenTarget,
}: InboxPendingRowProps): React.ReactElement {
  switch (entry.kind) {
    case "approval":
      return (
        <ApprovalRow
          entry={entry}
          locale={locale}
          spaces={spaces}
          isOperatorReadOnly={isOperatorReadOnly}
          isFocused={isFocused}
          onPressIn={onPressIn}
          onApproveBinding={onApproveBinding}
          onAdjustBinding={onAdjustBinding}
          onRejectBinding={onRejectBinding}
          onUndoBindingApproval={onUndoBindingApproval}
          onCancelBinding={onCancelBinding}
          onOpenTarget={onOpenTarget}
        />
      );
    case "failed_binding":
      return (
        <FailedBindingRow
          entry={entry}
          locale={locale}
          spaces={spaces}
          isOperatorReadOnly={isOperatorReadOnly}
          isFocused={isFocused}
          onPressIn={onPressIn}
          onRetryBinding={onRetryBinding}
          onArchiveBinding={onArchiveBinding}
          onCancelBinding={onCancelBinding}
          onOpenTarget={onOpenTarget}
        />
      );
    case "conflict":
      return (
        <InboxConflictCard
          entry={entry}
          locale={locale}
          isOperatorReadOnly={isOperatorReadOnly}
          isFocused={isFocused}
          onPressIn={onPressIn}
          onOpenConflict={onOpenConflict}
          onCancelBinding={onCancelBinding}
          onArchiveBinding={onArchiveBinding}
          onOpenTarget={onOpenTarget}
        />
      );
    case "briefing_failed":
      return <BriefingFailureRow entry={entry} locale={locale} />;
    case "digest":
      return (
        <DigestRow
          entry={entry}
          locale={locale}
          isOperatorReadOnly={isOperatorReadOnly}
          onPressIn={onPressIn}
          onOpenDigest={onOpenDigest}
          onOpenDigestDiff={onOpenDigestDiff}
          onUndoDigestBatch={onUndoDigestBatch}
          onUnsnooze={onUnsnooze}
        />
      );
    case "comment_reply":
      return (
        <CommentReplyRow
          entry={entry}
          locale={locale}
          viewerUserId={viewerUserId}
          onPressIn={onPressIn}
          onOpenCommentReply={onOpenCommentReply}
        />
      );
  }
}

const styles = StyleSheet.create({
  stack: { gap: 6 },
  bodyText: { fontSize: 14, lineHeight: 20 },
  actionsRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
});
