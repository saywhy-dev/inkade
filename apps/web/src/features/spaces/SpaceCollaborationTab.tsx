import {
  asProjectId,
  type CommentColor,
  type DocumentSummary,
  type EntityCommentListItem,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeDocuments, useInkadeEntityComments } from "@inkade/sdk/react";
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
import { useMemo } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { ViewLoadErrorCard } from "../shell/ViewLoadErrorCard.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { buildCollaborationGroups } from "./space-collaboration-groups.ts";
import type { SpaceCollabGroup } from "./types.ts";

const COMMENT_COLOR_DOT_CLASSES: Readonly<Record<CommentColor, string>> = {
  amber: "bg-amber-500",
  emerald: "bg-emerald-500",
  sky: "bg-sky-500",
  rose: "bg-rose-500",
  violet: "bg-violet-500",
  slate: "bg-slate-400",
};

function SpaceCollabCommentRow({
  comment,
  onOpenComment,
}: {
  readonly comment: EntityCommentListItem;
  readonly onOpenComment: () => void;
}): React.ReactElement {
  const quote = comment.anchor?.quote?.trim();
  const primaryText = comment.anchorKind === "text_quote" && quote ? quote : comment.bodyMarkdown;
  const secondaryNote = comment.anchorKind === "text_quote" && quote && comment.bodyMarkdown
    ? comment.bodyMarkdown
    : null;

  return (
    <button
      className="flex w-full cursor-pointer items-start gap-2 rounded-lg border border-border/50 bg-background/70 px-2.5 py-2 text-left text-xs transition-colors hover:border-border hover:bg-muted/40"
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
        <p className="line-clamp-2 text-foreground">{primaryText}</p>
        {secondaryNote ? (
          <p className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">{secondaryNote}</p>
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
  if (group.entityType === "task") {
    return <CheckSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (group.entityType === "project") {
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
}: {
  readonly group: SpaceCollabGroup;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();

  const openTarget = (commentId?: EntityCommentListItem["id"]): void => {
    if (group.documentId) {
      navigation.openDocument(group.documentId, commentId ? { comment: commentId } : undefined);
      return;
    }
    if (group.entityType === "project") {
      navigation.openProject(asProjectId(group.entityId));
      return;
    }
    navigation.openTasks();
  };

  return (
    <Card
      className="gap-2.5 p-3.5"
      data-testid={`space-collab-doc-${group.entityId}`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-2">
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
              onClick={() => useWorkspaceShellStore.getState().openSidePeek(group.documentId!)}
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
}

/**
 * Space Collaboration tab focused on document discussions and annotations.
 * AI activity lives in the secondary `/threads` ledger instead of being mirrored here.
 */
export function SpaceCollaborationTab({
  spaceId,
  pinnedDocuments = [],
}: SpaceCollaborationTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const docsQuery = useInkadeDocuments({ spaceId, limit: 200 });
  const commentsQuery = useInkadeEntityComments({ spaceId, status: "open", limit: 100 });

  const groups = useMemo(
    () =>
      buildCollaborationGroups({
        spaceId,
        spaceDocs: docsQuery.data ?? [],
        pinnedDocuments,
        bindings: [],
        comments: commentsQuery.data ?? [],
        untitledFallback: t("document.untitledPlaceholder"),
      }),
    [commentsQuery.data, docsQuery.data, pinnedDocuments, spaceId, t],
  );

  const isLoading = commentsQuery.isPending && !commentsQuery.data;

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

  if (commentsQuery.isError && groups.length === 0) {
    return (
      <ViewLoadErrorCard
        description={t("spaceHub.loadFailedDesc")}
        onRetry={() => {
          void commentsQuery.refetch();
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
          <EmptyContent>
            <Button onClick={() => navigation.openThreads()} size="sm" variant="outline">
              <SparklesIcon className="size-3.5" />
              <span>{t("spaceHub.viewSpaceAiActivity")}</span>
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    );
  }

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div
        className="mx-auto flex w-full max-w-4xl flex-col gap-3 p-4 lg:p-6"
        data-testid="space-collab-list"
      >
        <div className="flex justify-end">
          <Button onClick={() => navigation.openThreads()} size="xs" variant="ghost">
            <SparklesIcon className="size-3.5" />
            <span>{t("spaceHub.viewSpaceAiActivity")}</span>
          </Button>
        </div>
        {groups.map((group) => (
          <SpaceCollabGroupCard group={group} key={group.entityKey} />
        ))}
      </div>
    </ScrollArea>
  );
}
