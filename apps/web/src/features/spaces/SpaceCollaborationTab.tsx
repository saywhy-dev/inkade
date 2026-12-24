import {
  asProjectId,
  asTaskId,
  COMMENT_ANCHOR_KINDS,
  COMMENT_STATUS_FILTERS,
  CORE_ENTITY_TYPES,
  type CommentColor,
  type DocumentSummary,
  type EntityCommentListItem,
  type SpaceCollabGroup,
  type SpaceId,
} from "@inkade/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { invalidateQueryKey } from "../../lib/query-invalidation.ts";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeDocuments,
  useInkadeEntityComments,
  useSessionCapabilities,
} from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Card,
  cn,
  DocumentKindIcon,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  ScrollArea,
  SEMANTIC_PALETTE,
  Skeleton,
} from "@inkade/ui";
import {
  ArrowUpRightIcon,
  CheckSquareIcon,
  FolderKanbanIcon,
  PanelRightOpenIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useMemo } from "react";
import { useWorkspaceThreadBindings } from "../../lib/useWorkspaceThreadBindings.ts";
import { InspectorLiveThreadCapsule } from "../docs/inspector/InspectorLiveThreadCapsule.tsx";
import { useReadOnlyMode } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { ViewLoadErrorCard } from "../shell/ViewLoadErrorCard.tsx";
import { buildCollaborationGroups } from "./space-collaboration-groups.ts";

const COMMENT_COLOR_DOT_CLASSES: Readonly<Record<CommentColor, string>> = {
  amber: SEMANTIC_PALETTE.amber.optionDotClass,
  emerald: SEMANTIC_PALETTE.emerald.optionDotClass,
  sky: SEMANTIC_PALETTE.blue.optionDotClass,
  rose: SEMANTIC_PALETTE.rose.optionDotClass,
  violet: SEMANTIC_PALETTE.violet.optionDotClass,
  slate: SEMANTIC_PALETTE.slate.optionDotClass,
};

function SpaceCollabCommentRow({
  comment,
  onOpenComment,
}: {
  readonly comment: EntityCommentListItem;
  readonly onOpenComment: () => void;
}): React.ReactElement {
  const quote = comment.anchor?.quote?.trim();
  const primaryText = comment.anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote && quote ? quote : comment.bodyMarkdown;
  const secondaryNote = comment.anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote && quote && comment.bodyMarkdown
    ? comment.bodyMarkdown
    : null;

  return (
    <button
      className="flex w-full cursor-pointer items-start gap-2 rounded-lg bg-muted/25 px-2.5 py-2 text-left text-xs transition-colors hover:bg-muted/45"
      data-testid={`collab-comment-${comment.id}`}
      onClick={onOpenComment}
      type="button"
    >
      <span
        aria-hidden="true"
        className={cn(
          "mt-1.5 size-2 shrink-0 rounded-full",
          COMMENT_COLOR_DOT_CLASSES[comment.color],
        )}
      />
      <div className="min-w-0 flex-1">
        <p className="line-clamp-2 text-foreground">
          <InkadeInlineMarkdown text={primaryText} />
        </p>
        {secondaryNote ? (
          <p className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
            <InkadeInlineMarkdown text={secondaryNote} />
          </p>
        ) : null}
      </div>
    </button>
  );
}

function SpaceCollabEntityIcon({
  group,
}: {
  readonly group: SpaceCollabGroup;
}): React.ReactElement {
  if (group.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    return <CheckSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (group.entityType === CORE_ENTITY_TYPES.byKey.Project) {
    return <FolderKanbanIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  return (
    <DocumentKindIcon
      className="shrink-0 text-muted-foreground"
      kind={group.documentKind ?? "article"}
      size="xs"
    />
  );
}

function SpaceCollabGroupCard({
  group,
  isOperatorReadOnly,
  onMutationSuccess,
}: {
  readonly group: SpaceCollabGroup;
  readonly isOperatorReadOnly: boolean;
  readonly onMutationSuccess: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();

  const openTarget = (commentId?: EntityCommentListItem["id"]): void => {
    if (group.documentId) {
      navigation.openDocument(group.documentId, commentId ? { comment: commentId } : undefined);
      return;
    }
    if (group.entityType === CORE_ENTITY_TYPES.byKey.Project) {
      navigation.openProject(asProjectId(group.entityId));
      return;
    }
    navigation.openTasks(
      group.entityType === CORE_ENTITY_TYPES.byKey.Task
        ? { taskId: asTaskId(group.entityId), ...(commentId ? { commentId } : {}) }
        : undefined,
    );
  };

  return (
    <Card
      className="gap-2.5 p-3.5"
      data-testid={`space-collab-doc-${group.entityId}`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-2.5">
        <button
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-sm font-medium text-foreground hover:text-primary"
          onClick={() => openTarget()}
          type="button"
        >
          <SpaceCollabEntityIcon group={group} />
          <span className="truncate">{group.title}</span>
        </button>
        <div className="flex shrink-0 items-center gap-1">
          {group.documentId ? (
            <Button
              aria-label={t("document.openInSidePeek")}
              className="h-7 gap-1 px-2 text-xs"
              data-testid={`collab-side-peek-${group.documentId}`}
              onClick={() => navigation.openSidePeek(group.documentId!)}
              size="xs"
              type="button"
              variant="ghost"
            >
              <PanelRightOpenIcon className="size-3.5" />
              <span className="hidden sm:inline">{t("document.openInSidePeek")}</span>
            </Button>
          ) : null}
          <Button
            className="h-7 gap-1 px-2 text-xs"
            data-testid={`collab-open-doc-${group.entityId}`}
            onClick={() => openTarget()}
            size="xs"
            type="button"
            variant="outline"
          >
            <span>{t("common.contextOpen")}</span>
            <ArrowUpRightIcon className="size-3" />
          </Button>
        </div>
      </div>

      {group.threads.length > 0 ? (
        <div className="flex flex-col gap-1.5" data-testid={`collab-threads-${group.entityId}`}>
          {group.threads.map((binding) => (
            <InspectorLiveThreadCapsule
              binding={binding}
              compact
              isOperatorReadOnly={isOperatorReadOnly}
              key={binding.id}
              onMutationSuccess={onMutationSuccess}
              onOpenTarget={() => openTarget()}
            />
          ))}
        </div>
      ) : null}

      {group.comments.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {group.comments.map((comment) => (
            <SpaceCollabCommentRow
              comment={comment}
              key={comment.id}
              onOpenComment={() => openTarget(comment.id)}
            />
          ))}
        </div>
      ) : null}
    </Card>
  );
}

export interface SpaceCollaborationTabProps {
  readonly spaceId: SpaceId;
  readonly pinnedDocuments?: readonly DocumentSummary[] | undefined;
  readonly onBrowseDocs?: (() => void) | undefined;
}

/**
 * Space Collaboration tab uniting active ADE session capsules and open entity comments
 * inside the Space from the same backend source as `SpaceHubHeader` and `SpaceOverviewDrawer`.
 */
export function SpaceCollaborationTab({
  spaceId,
  pinnedDocuments = [],
  onBrowseDocs,
}: SpaceCollaborationTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const isReadOnly = useReadOnlyMode();
  const sessionCapabilities = useSessionCapabilities();
  const isOperatorReadOnly = Boolean(isReadOnly || sessionCapabilities.isOperatorReadOnly);

  const docsQuery = useInkadeDocuments({ spaceId, limit: 200 });
  const commentsQuery = useInkadeEntityComments({ spaceId, status: COMMENT_STATUS_FILTERS.byKey.Open, limit: 100 });
  const bindingsQuery = useWorkspaceThreadBindings({ spaceId });

  const handleMutationSuccess = useCallback(() => {
    void invalidateQueryKey(queryClient, inkadeQueryKeys.spaceSummary(spaceId));
  }, [queryClient, spaceId]);

  const groups = useMemo(
    () =>
      buildCollaborationGroups({
        spaceId,
        spaceDocs: docsQuery.data ?? [],
        pinnedDocuments,
        bindings: bindingsQuery.data ?? [],
        comments: commentsQuery.data ?? [],
        untitledFallback: t("document.untitledPlaceholder"),
      }),
    [bindingsQuery.data, commentsQuery.data, docsQuery.data, pinnedDocuments, spaceId, t],
  );

  const isLoading =
    (commentsQuery.isPending && !commentsQuery.data) ||
    (bindingsQuery.isPending && !bindingsQuery.data);

  if (isLoading) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-3 p-4 lg:p-6">
        {[1, 2, 3].map((idx) => (
          <div className="rounded-xl border border-border/70 bg-card p-4" key={idx}>
            <Skeleton className="mb-2 h-4 w-1/3" />
            <Skeleton className="h-10 w-full" />
          </div>
        ))}
      </div>
    );
  }

  if ((commentsQuery.isError || bindingsQuery.isError) && groups.length === 0) {
    return (
      <ViewLoadErrorCard
        description={t("spaceHub.loadFailedDesc")}
        onRetry={() => {
          void commentsQuery.refetch();
          void bindingsQuery.refetch();
        }}
        testId="space-collab-error"
        title={t("spaceHub.loadFailedTitle")}
      />
    );
  }

  if (groups.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <Empty
          className="w-full max-w-md py-12"
          data-testid="space-collab-empty"
          surface="dashed"
        >
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SparklesIcon />
            </EmptyMedia>
            <EmptyTitle>{t("spaceHub.emptyCollabTitle")}</EmptyTitle>
            <EmptyDescription>{t("spaceHub.emptyCollabDesc")}</EmptyDescription>
          </EmptyHeader>
          {onBrowseDocs ? (
            <EmptyContent>
              <Button data-testid="space-collab-empty-docs-cta" onClick={onBrowseDocs} size="sm" type="button" variant="outline">
                {t("spaceHub.backToDocsCta")}
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      </div>
    );
  }

  return (
    <ScrollArea className="min-h-0 flex-1" lockAxis="x">
      <div
        className="mx-auto flex w-full max-w-4xl flex-col gap-3 p-4 lg:p-6"
        data-testid="space-collab-list"
      >
        {groups.map((group) => (
          <SpaceCollabGroupCard
            group={group}
            isOperatorReadOnly={isOperatorReadOnly}
            key={group.entityKey}
            onMutationSuccess={handleMutationSuccess}
          />
        ))}
      </div>
    </ScrollArea>
  );
}
