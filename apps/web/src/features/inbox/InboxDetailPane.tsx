import { BRIDGE_SESSION_STATUSES, formatRelativeTime, type BridgeSessionRecord } from "@inkade/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { useInkadeBridgeSessions } from "@inkade/client-runtime";
import { useInkadeClient } from "@inkade/sdk/react";
import { Badge, Button, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@inkade/ui";
import { ArrowLeftIcon, ChatIcon, ExternalLinkIcon, InboxIcon } from "@inkade/ui/icons";
import React, { useCallback } from "react";
import { openInboxDocument, openInboxEntityTarget } from "./inbox-binding-helpers.ts";
import { isExceptionInboxItem } from "./inbox-kind-registry.ts";
import { InboxDetailSkeleton } from "./InboxSkeletons.tsx";
import { InboxDocumentDetail } from "./InboxDocumentDetail.tsx";
import { InboxThreadDetail } from "./InboxThreadDetail.tsx";
import { InboxTriageMetaControls } from "./InboxTriageMetaControls.tsx";
import type { useInboxTriage } from "./useInboxTriage.ts";

export interface InboxDetailPaneProps {
  readonly triage: ReturnType<typeof useInboxTriage>;
}

function InboxDetailDocumentBridge({
  triage,
  selectedItem,
  metaControls,
}: {
  readonly triage: ReturnType<typeof useInboxTriage>;
  readonly selectedItem: Extract<NonNullable<ReturnType<typeof useInboxTriage>["selectedItem"]>, { kind: "digest" | "clip" }>;
  readonly metaControls: React.ReactNode;
}): React.ReactElement {
  const client = useInkadeClient();
  const handleIssueArtifactTicket = useCallback(
    (artifactId: Parameters<typeof client.artifacts.issueSandboxTicket>[0]) =>
      client.artifacts.issueSandboxTicket(artifactId),
    [client],
  );
  const handleSubmitArtifactComment = useCallback(
    (
      artifactId: Parameters<typeof client.artifacts.submitComment>[0],
      input: Parameters<typeof client.artifacts.submitComment>[1],
    ) => client.artifacts.submitComment(artifactId, input),
    [client],
  );
  const handleOpenSecuritySettings = useCallback(() => {
    triage.navigation.openSettings?.("security");
  }, [triage.navigation]);

  return (
    <InboxDocumentDetail
      allDocs={triage.allDocs}
      applyReviewPending={triage.applyReviewMutation.isPending}
      archiveOutPending={triage.archiveOutMutation.isPending}
      convertPending={triage.convertToArticleMutation.isPending}
      detailError={triage.selectedDocDetailQuery.isError}
      detailPending={triage.selectedDocDetailQuery.isPending}
      effectiveTheme={triage.effectiveTheme}
      fullDoc={triage.selectedFullDoc}
      handoffPending={triage.handoffMutation.isPending}
      hasReviewDiff={triage.hasReviewDiff}
      inboxSpaceId={triage.inboxSpaceId}
      isReadOnly={triage.isReadOnly}
      item={selectedItem}
      latestReviewRevision={triage.latestReviewRevision}
      markReadPending={triage.markReadMutation.isPending}
      metaControls={metaControls}
      moveMenuOpen={triage.moveMenuOpen}
      onApplyReview={(doc, resolvedMarkdown) => {
        if (!triage.isReadOnly) {
          triage.applyReviewMutation.mutate({ doc, resolvedMarkdown });
        }
      }}
      onArchiveOut={(doc) => {
        if (!triage.isReadOnly) {
          triage.archiveOutMutation.mutate(doc);
        }
      }}
      onBackToQueue={triage.backToQueueAndRestoreFocus}
      onConvertToArticle={(doc) => {
        if (!triage.isReadOnly) {
          triage.convertToArticleMutation.mutate(doc);
        }
      }}
      onDispatchTarget={(target) => {
        if (!triage.isReadOnly) {
          triage.setDispatchTarget(target);
        }
      }}
      onDismissRollbackConflict={() => triage.setRollbackConflictPrompt(null)}
      onHandoff={(doc, input) => {
        if (!triage.isReadOnly) {
          triage.handoffMutation.mutate({ doc, input });
        }
      }}
      onIssueArtifactTicket={handleIssueArtifactTicket}
      onMarkRead={(docId) => {
        if (!triage.isReadOnly) {
          triage.markReadMutation.mutate(docId);
        }
      }}
      onMoveMenuOpenChange={triage.setMoveMenuOpen}
      onMoveToSpace={(doc, spaceId) => {
        if (!triage.isReadOnly) {
          triage.moveToSpaceMutation.mutate({ doc, spaceId });
        }
      }}
      onOpenDocument={(docId) => openInboxDocument(triage.navigation, docId)}
      onOpenDocumentDiff={(docId) =>
        openInboxDocument(triage.navigation, docId, { reviewDiff: true })
      }
      onOpenSecuritySettings={handleOpenSecuritySettings}
      onOpenWikilink={triage.handleOpenWikilink}
      onRetryDetail={() => void triage.selectedDocDetailQuery.refetch()}
      onSaveQuickEdit={
        triage.isReadOnly
          ? undefined
          : (doc, patch) => triage.saveQuickEditMutation.mutateAsync({ doc, ...patch }).then(() => undefined)
      }
      onSaveTriageNote={
        triage.isReadOnly
          ? undefined
          : (doc, noteMarkdown) =>
              triage.saveTriageNoteMutation
                .mutateAsync({ docId: doc.id, noteMarkdown, expectedVersion: doc.version })
                .then(() => undefined)
      }
      onSubmitArtifactComment={handleSubmitArtifactComment}
      onTrash={(docId) => {
        if (!triage.isReadOnly) {
          triage.trashMutation.mutate(docId);
        }
      }}
      onUndoBatch={
        triage.isReadOnly
          ? undefined
          : (batchId, force) => triage.undoBatchMutation.mutate({ batchId, force })
      }
      previousReviewRevision={triage.previousReviewRevision}
      quickUpdatePending={triage.saveQuickEditMutation.isPending}
      reviewRevisionsPending={triage.reviewRevisionsQuery.isPending}
      rollbackConflictPrompt={triage.rollbackConflictPrompt}
      shortcutsAllowed={!triage.dispatchTarget && !triage.moveMenuOpen && !triage.snoozePopoverOpen}
      spaces={triage.spaces}
      targetSpaces={triage.targetSpaces}
      trashPending={triage.trashMutation.isPending}
      triageNotePending={triage.saveTriageNoteMutation.isPending}
      undoBatchPending={triage.undoBatchMutation.isPending}
    />
  );
}

function InboxCommentReplyDetail({
  item,
  onBackToQueue,
  onOpenTarget,
}: {
  readonly item: Extract<
    NonNullable<ReturnType<typeof useInboxTriage>["selectedItem"]>,
    { kind: "comment_reply" }
  >;
  readonly onBackToQueue: () => void;
  readonly onOpenTarget: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const { commentReply } = item;

  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-y-auto bg-background"
      data-testid="inbox-comment-reply-detail"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            className="md:hidden"
            onClick={onBackToQueue}
            size="xs"
            type="button"
            variant="ghost"
          >
            <ArrowLeftIcon className="size-3.5" />
            <span>{t("inbox.backToQueue")}</span>
          </Button>
          <Badge size="sm" variant="secondary">
            <ChatIcon className="size-3" />
            <span>{t("inbox.kindCommentReply")}</span>
          </Badge>
          <span className="truncate text-xs font-medium text-foreground">
            {commentReply.authorName}
          </span>
          <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
            {formatRelativeTime(commentReply.updatedAt, { locale })}
          </span>
        </div>
        <Button
          data-testid="inbox-comment-reply-open-btn"
          onClick={onOpenTarget}
          size="xs"
          type="button"
        >
          <ExternalLinkIcon className="size-3.5" />
          <span>{t("inbox.openCommentTarget")}</span>
        </Button>
      </div>
      <div className="flex flex-col gap-3 px-5 py-4">
        <h2 className="text-base font-semibold tracking-tight text-foreground">
          {commentReply.targetTitle}
        </h2>
        {commentReply.quote ? (
          <blockquote className="border-l-2 border-border pl-3 text-xs leading-relaxed text-muted-foreground">
            {commentReply.quote}
          </blockquote>
        ) : null}
        <div
          className="whitespace-pre-wrap text-sm leading-relaxed text-foreground"
          data-testid="inbox-comment-reply-body"
        >
          <InkadeInlineMarkdown interactive={false} text={commentReply.bodyMarkdown} />
        </div>
      </div>
    </div>
  );
}

const EMPTY_INBOX_BRIDGE_SESSIONS: readonly BridgeSessionRecord[] = [];

export function InboxDetailPane({ triage }: InboxDetailPaneProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { selectedItem } = triage;
  const isConflictSelected = selectedItem?.kind === "conflict";
  const bridgeSessionsQuery = useInkadeBridgeSessions(
    { status: BRIDGE_SESSION_STATUSES.byKey.Online },
    { enabled: isConflictSelected && !triage.isReadOnly },
  );
  const onlineBridgeSessions = bridgeSessionsQuery.data ?? EMPTY_INBOX_BRIDGE_SESSIONS;

  if (!selectedItem) {
    if (triage.isLoadingAll) return <InboxDetailSkeleton />;
    return (
      <Empty className="h-full py-10" density="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <InboxIcon />
          </EmptyMedia>
          <EmptyTitle>{t("inbox.selectItemTitle")}</EmptyTitle>
          <EmptyDescription>{t("inbox.selectItemDesc")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const metaControls = !triage.isReadOnly ? (
    <InboxTriageMetaControls
      customSnoozeDate={triage.customSnoozeDate}
      item={selectedItem}
      onCustomSnoozeDateChange={triage.setCustomSnoozeDate}
      onResetCustomSnoozeDate={() => triage.setCustomSnoozeDate("")}
      onSnooze={(untilIso) => triage.snoozeItemMutation.mutate({ item: selectedItem, untilIso })}
      onSnoozePopoverOpenChange={triage.setSnoozePopoverOpen}
      onToggleUnread={() => triage.toggleUnreadMutation.mutate(selectedItem)}
      snoozePending={triage.snoozeItemMutation.isPending}
      snoozePopoverOpen={triage.snoozePopoverOpen}
      todayStr={triage.todayStr}
      unreadPending={triage.toggleUnreadMutation.isPending}
    />
  ) : null;

  if (isExceptionInboxItem(selectedItem)) {
    return (
      <InboxThreadDetail
        approvePending={triage.approveBindingMutation.isPending}
        archivePending={triage.archiveBindingMutation.isPending}
        cancelPending={triage.cancelBindingMutation.isPending}
        cancelingBindingId={triage.cancelingBindingId}
        dismissBriefingPending={triage.dismissBriefingMutation.isPending}
        docTitlesRecord={triage.docTitlesRecord}
        docsById={triage.docsById}
        isReadOnly={triage.isReadOnly}
        item={selectedItem}
        metaControls={metaControls}
        onlineBridgeSessions={onlineBridgeSessions}
        onApprove={
          triage.isReadOnly
            ? () => Promise.resolve(undefined)
            : (vars) => triage.approveBindingMutation.mutateAsync(vars)
        }
        onArchiveBinding={(bindingId) => {
          if (!triage.isReadOnly) {
            triage.archiveBindingMutation.mutate(bindingId);
          }
        }}
        onBackToQueue={triage.backToQueueAndRestoreFocus}
        onCancelBinding={
          triage.isReadOnly
            ? undefined
            : (bindingId) => triage.cancelBindingMutation.mutate(bindingId)
        }
        onChangeSteeringDraft={(bindingId, text) =>
          triage.setSteeringDraftById((prev) => ({ ...prev, [bindingId]: text }))
        }
        onDismissBriefing={
          triage.isReadOnly
            ? undefined
            : (runId) => triage.dismissBriefingMutation.mutate(runId)
        }
        onOpenDocument={(docId, docOptions) => {
          if (docOptions?.reviewDiff) {
            openInboxDocument(triage.navigation, docId, docOptions);
            return;
          }
          triage.navigation.openSidePeek(docId, docOptions);
        }}
        onOpenDocumentDiff={(docId, docOptions) =>
          openInboxDocument(triage.navigation, docId, { ...docOptions, reviewDiff: true })
        }
        onOpenEntityTarget={(target, docOptions) =>
          openInboxEntityTarget(triage.navigation, target, docOptions)
        }
        onReleaseBinding={
          triage.isReadOnly
            ? undefined
            : (bindingId) => triage.releaseBindingMutation.mutate(bindingId)
        }
        onRetryBinding={(bindingId) => {
          if (!triage.isReadOnly) {
            triage.retryBindingMutation.mutate(bindingId);
          }
        }}
        onRetryBriefing={
          triage.isReadOnly
            ? undefined
            : (jobId, itemId) => triage.retryBriefingMutation.mutate({ jobId, itemId })
        }
        onSteer={(vars) => {
          if (!triage.isReadOnly) {
            triage.steerBindingMutation.mutate(vars);
          }
        }}
        onToggleSteeringMode={(bindingId, nextMode) =>
          triage.setSteeringModeById((prev) => ({ ...prev, [bindingId]: nextMode }))
        }
        onUndoApproval={
          triage.isReadOnly
            ? () => Promise.resolve(undefined)
            : (binding) => triage.undoApprovalMutation.mutateAsync(binding)
        }
        releasePending={triage.releaseBindingMutation.isPending}
        retryBriefingPending={triage.retryBriefingMutation.isPending}
        retryPending={triage.retryBindingMutation.isPending}
        steerPending={triage.steerBindingMutation.isPending}
        steeringDraftById={triage.steeringDraftById}
        steeringModeById={triage.steeringModeById}
      />
    );
  }

  if (selectedItem.kind === "comment_reply") {
    const { commentReply } = selectedItem;
    return (
      <InboxCommentReplyDetail
        item={selectedItem}
        onBackToQueue={triage.backToQueueAndRestoreFocus}
        onOpenTarget={() =>
          openInboxEntityTarget(
            triage.navigation,
            { entityType: commentReply.targetType, entityId: commentReply.targetId },
            { comment: commentReply.commentId },
          )
        }
      />
    );
  }

  return (
    <InboxDetailDocumentBridge metaControls={metaControls} selectedItem={selectedItem} triage={triage} />
  );
}
