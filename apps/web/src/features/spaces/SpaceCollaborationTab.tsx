import {
  asProjectId,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type CommentColor,
  type DocumentSummary,
  type EntityCommentListItem,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeDocuments,
  useInkadeEntityComments,
  useInkadeThreadBindings,
} from "@inkade/sdk/react";
import {
  Badge,
  Button,
  cn,
  DocumentKindIcon,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  ScrollArea,
  Skeleton,
} from "@inkade/ui";
import {
  ArrowUpRightIcon,
  BotIcon,
  CheckSquareIcon,
  FolderKanbanIcon,
  PanelRightOpenIcon,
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

type ThreadStatusBadgeVariant = "info" | "warning" | "secondary";

function resolveThreadStatusMeta(
  status: AdeThreadStatus,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): { readonly label: string; readonly variant: ThreadStatusBadgeVariant } {
  if (status === "running") {
    return { label: t("common.statusRunning"), variant: "info" };
  }
  if (status === "waiting_input") {
    return { label: t("common.statusWaitingInput"), variant: "warning" };
  }
  return { label: t("common.statusQueued"), variant: "secondary" };
}

function SpaceCollabThreadRow({
  binding,
}: {
  readonly binding: AdeThreadBinding;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const statusMeta = resolveThreadStatusMeta(binding.status, t);
  return (
    <div
      className="flex items-start justify-between gap-2 rounded-lg bg-muted/40 px-2.5 py-2 text-xs"
      data-testid={`collab-thread-${binding.id}`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <BotIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-foreground">{binding.title}</p>
          {binding.lastSummary ? (
            <p className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">
              {binding.lastSummary}
            </p>
          ) : null}
        </div>
      </div>
      <Badge className="shrink-0" size="sm" variant={statusMeta.variant}>
        {statusMeta.label}
      </Badge>
    </div>
  );
}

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
    <article
      className="flex flex-col gap-2.5 rounded-xl border border-border/70 bg-card p-3.5"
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

      {group.threads.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {group.threads.map((binding) => (
            <SpaceCollabThreadRow binding={binding} key={binding.id} />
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
    </article>
  );
}

export interface SpaceCollaborationTabProps {
  readonly spaceId: SpaceId;
  readonly pinnedDocuments?: readonly DocumentSummary[] | undefined;
}

/**
 * Space Collaboration tab aggregating active/waiting ADE thread bindings and open entity comments
 * grouped by target entity with one-click Open or Side Peek.
 */
export function SpaceCollaborationTab({
  spaceId,
  pinnedDocuments = [],
}: SpaceCollaborationTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const docsQuery = useInkadeDocuments({ spaceId, limit: 200 });
  const bindingsQuery = useInkadeThreadBindings({});
  const commentsQuery = useInkadeEntityComments({ spaceId, status: "open", limit: 100 });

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
    (bindingsQuery.isPending && !bindingsQuery.data) ||
    (commentsQuery.isPending && !commentsQuery.data);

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

  if ((bindingsQuery.isError || commentsQuery.isError) && groups.length === 0) {
    return (
      <ViewLoadErrorCard
        description={t("spaceHub.loadFailedDesc")}
        onRetry={() => {
          void bindingsQuery.refetch();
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
          className="w-full max-w-md rounded-xl border border-dashed py-12"
          data-testid="space-collab-empty"
        >
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <BotIcon />
            </EmptyMedia>
            <EmptyTitle>{t("spaceHub.emptyCollabTitle")}</EmptyTitle>
            <EmptyDescription>{t("spaceHub.emptyCollabDesc")}</EmptyDescription>
          </EmptyHeader>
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
        {groups.map((group) => (
          <SpaceCollabGroupCard group={group} key={group.entityKey} />
        ))}
      </div>
    </ScrollArea>
  );
}
