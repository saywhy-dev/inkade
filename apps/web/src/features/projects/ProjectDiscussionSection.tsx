import type { EntityCommentRecord, ProjectRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCreateEntityCommentMutation, useInkadeEntityComments } from "@inkade/client-runtime";
import { Button, Input } from "@inkade/ui";
import { ChatIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { formatTimestamp } from "../shell/dates.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { isImeReactKeyEvent } from "../../lib/shortcuts.ts";
import { COMMENT_ANCHOR_KINDS, CORE_ENTITY_TYPES } from "@inkade/core";

export function ProjectDiscussionSection({
  project,
  readonly,
}: {
  readonly project: ProjectRecord;
  readonly readonly: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const commentsQuery = useInkadeEntityComments({ targetType: CORE_ENTITY_TYPES.byKey.Project, targetId: project.id });
  const createComment = useCreateEntityCommentMutation({
    onSuccess: () => setDraft(""),
    onError: (err) => inkadeNotifier.error(t("document.commentFailed"), err),
  });
  const [draft, setDraft] = useState("");
  const comments: readonly EntityCommentRecord[] = commentsQuery.data ?? [];

  const handleSubmit = (event: React.FormEvent): void => {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed) return;
    createComment.mutate({
      targetType: CORE_ENTITY_TYPES.byKey.Project,
      targetId: project.id,
      anchorKind: COMMENT_ANCHOR_KINDS.byKey.Entity,
      bodyMarkdown: trimmed,
    });
  };

  return (
    <section className="flex flex-col gap-3" data-testid="project-comments-section">
      <div className="flex items-center gap-2">
        <ChatIcon className="size-4 text-muted-foreground" />
        <h2 className="text-sm font-semibold text-foreground">{t("projects.commentsTitle")}</h2>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">{comments.length}</span>
      </div>

      {comments.length > 0 ? (
        <div className="flex flex-col gap-2">
          {comments.map((c) => (
            <div className="rounded-lg border border-border/50 bg-background/70 px-3 py-2 text-xs" key={c.id}>
              <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span className="font-medium text-foreground">{c.authorName}</span>
                <span>{formatTimestamp(c.createdAt, { variant: "local-date" })}</span>
              </div>
              <p className="whitespace-pre-wrap text-foreground">{c.bodyMarkdown}</p>
            </div>
          ))}
        </div>
      ) : null}

      {!readonly ? (
        <form className="flex items-center gap-2" onSubmit={handleSubmit}>
          <Input
            aria-label={t("projects.commentPlaceholder")}
            className="min-w-0 flex-1"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && isImeReactKeyEvent(e)) e.preventDefault();
            }}
            placeholder={t("projects.commentPlaceholder")}
            size="sm"
            value={draft}
          />
          <Button disabled={!draft.trim()} loading={createComment.isPending} size="sm" type="submit" variant="secondary">
            {t("projects.commentSubmit")}
          </Button>
        </form>
      ) : null}
    </section>
  );
}
