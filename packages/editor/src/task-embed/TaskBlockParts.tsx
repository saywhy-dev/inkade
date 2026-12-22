"use client";

import type { AdeThreadBinding, TaskEmbedDisplayMode } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { AlertCircleIcon, CheckSquareIcon, HostBrandIcon, SparklesIcon } from "@inkade/ui/icons";
import { InlineCallout } from "@inkade/ui/composites";
import { Badge, cn } from "@inkade/ui/primitives";
import type React from "react";
import {
  TASK_BLOCK_CARD_MIN_HEIGHT_CLASS,
  TASK_BLOCK_COMPACT_MIN_HEIGHT_CLASS,
  TASK_BLOCK_OUTER_MARGIN_CLASS,
} from "../core/block-geometry.ts";
import type { TaskEmbedSummary } from "../core/task-embed-types.ts";
import { ADE_THREAD_STATUSES } from "@inkade/core/pure";
import { TASK_EMBED_DISPLAY_MODES } from "@inkade/core/editor-lite";

export function TaskInvalidIdNotice({
  fallbackTitle,
  headerExtra,
  className,
}: {
  readonly fallbackTitle: string;
  readonly headerExtra?: React.ReactNode;
  readonly className?: string | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <InlineCallout
      actions={headerExtra}
      className={cn("not-typeset justify-between rounded-[var(--radius-card)] px-3 py-2", TASK_BLOCK_OUTER_MARGIN_CLASS, TASK_BLOCK_COMPACT_MIN_HEIGHT_CLASS, className)}
      icon={<AlertCircleIcon />}
      role="alert"
      testId="inkade-task-invalid"
      title={<span className="truncate">{fallbackTitle || t("editor.inkadeTaskInvalidId")}</span>}
      tone="warning"
    />
  );
}

export function TaskMissingFallbackCard({
  taskId,
  fallbackTitle,
  display,
  headerExtra,
  className,
}: {
  readonly taskId: string;
  readonly fallbackTitle: string;
  readonly display: TaskEmbedDisplayMode;
  readonly headerExtra?: React.ReactNode;
  readonly className?: string | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isCompact = display === TASK_EMBED_DISPLAY_MODES.byKey.Compact || display === TASK_EMBED_DISPLAY_MODES.byKey.Inline;
  return (
    <div
      className={cn(
        "not-typeset flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] border border-border/80 bg-muted/35 px-3 py-2 text-xs text-muted-foreground",
        TASK_BLOCK_OUTER_MARGIN_CLASS,
        isCompact ? TASK_BLOCK_COMPACT_MIN_HEIGHT_CLASS : TASK_BLOCK_CARD_MIN_HEIGHT_CLASS,
        className,
      )}
      data-task-display={display}
      data-task-id={taskId}
      data-task-state="missing"
      data-testid="inkade-task-fallback"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        <CheckSquareIcon className="size-3.5 shrink-0 text-muted-foreground/80" />
        <span className="truncate font-medium text-foreground/85">{fallbackTitle || taskId}</span>
        {fallbackTitle && (
          <Badge className="font-mono text-[10px]" size="sm" variant="outline">
            {taskId}
          </Badge>
        )}
        <Badge size="sm" variant="secondary">
          <AlertCircleIcon className="size-3 shrink-0" />
          <span>{t("editor.inkadeTaskMissing")}</span>
        </Badge>
      </div>
      {headerExtra}
    </div>
  );
}

export function TaskDelegateCapsule({
  task,
  delegatedBinding,
  onOpenBinding,
}: {
  readonly task: TaskEmbedSummary;
  readonly delegatedBinding: AdeThreadBinding | null;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
}): React.ReactElement | null {
  if (delegatedBinding) {
    const isRunning = delegatedBinding.status === ADE_THREAD_STATUSES.byKey.Running;
    const isWaiting = delegatedBinding.status === ADE_THREAD_STATUSES.byKey.WaitingInput;
    const dotClass = isRunning
      ? "bg-ade-running inkade-ade-pulse"
      : isWaiting
        ? "bg-ade-waiting"
        : "bg-muted-foreground/60";
    if (onOpenBinding) {
      return (
        <button
          className="inline-flex max-w-44 cursor-pointer items-center gap-1 rounded-full border border-border/80 bg-muted/50 px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-accent"
          data-testid="inkade-task-delegate-capsule"
          onClick={(e) => {
            e.stopPropagation();
            onOpenBinding(delegatedBinding);
          }}
          type="button"
        >
          <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", dotClass)} />
          <HostBrandIcon className="size-3 shrink-0" kind={delegatedBinding.adeKind} variant="mono" />
          <span className="truncate">{delegatedBinding.title}</span>
        </button>
      );
    }
    return (
      <Badge className="max-w-44" data-testid="inkade-task-delegate-capsule" size="sm" variant="outline">
        <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", dotClass)} />
        <HostBrandIcon className="size-3 shrink-0" kind={delegatedBinding.adeKind} variant="mono" />
        <span className="truncate">{delegatedBinding.title}</span>
      </Badge>
    );
  }

  if (task.delegatedBindingId) {
    return (
      <Badge className="font-mono" data-testid="inkade-task-delegate-capsule" size="sm" variant="outline">
        <SparklesIcon className="size-3 shrink-0" />
        <span>{task.delegatedBindingId}</span>
      </Badge>
    );
  }

  return null;
}
