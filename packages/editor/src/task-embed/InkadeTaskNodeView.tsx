"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { Columns2Icon, TrashIcon } from "@inkade/ui/icons";
import { Button } from "@inkade/ui/primitives";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import type React from "react";
import { useEditorSurface } from "../core/editor-surface-context.tsx";
import { readStringAttr } from "../core/extensions/markdown-node-helpers.ts";
import type { TaskEmbedDisplayMode } from "@inkade/core";
import { InkadeTaskBlock } from "./InkadeTaskBlock.tsx";
import type { InkadeTaskExtensionOptions } from "./inkade-task-extension.ts";
import { TASK_EMBED_DISPLAY_MODES } from "@inkade/core";

function normalizeDisplayAttr(raw: unknown): TaskEmbedDisplayMode | undefined {
  if (typeof raw !== "string") return undefined;
  const val = raw.trim().toLowerCase();
  if (val === "card" || val === "compact" || val === "inline") {
    return val;
  }
  return undefined;
}

export function InkadeTaskNodeView({
  deleteNode,
  extension,
  node,
  selected,
  updateAttributes,
}: ReactNodeViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const surface = useEditorSurface();
  const opts = extension.options as InkadeTaskExtensionOptions;

  const taskId = readStringAttr(node.attrs, "taskId");
  const fallbackTitle = readStringAttr(node.attrs, "title");
  const display = normalizeDisplayAttr(node.attrs?.display) ?? "card";
  const hasValidTaskId = taskId.trim().length > 0;

  const resolvedTask = hasValidTaskId
    ? opts.resolveTask?.(taskId) ??
      surface.resolveTask?.(taskId) ??
      surface.embeddedTaskSnapshots?.[taskId] ??
      null
    : null;

  const onToggleComplete = opts.onToggleTaskComplete ?? surface.onToggleTaskComplete;
  const onOpenTask = opts.onOpenTask ?? surface.onOpenTask;
  const onOpenBinding = opts.onOpenBinding ?? surface.onOpenBinding;

  const headerExtra = !surface.readOnly ? (
    <div className="flex items-center gap-0.5">
      {hasValidTaskId ? (
        <Button
          aria-label={t("editor.inkadeTaskSwitchDisplayAria")}
          onClick={() =>
            updateAttributes({ display: display === TASK_EMBED_DISPLAY_MODES.byKey.Compact ? "card" : "compact" })
          }
          size="icon-xs"
          title={t("editor.inkadeTaskSwitchDisplayAria")}
          type="button"
          variant="ghost"
        >
          <Columns2Icon className="size-3.5" />
        </Button>
      ) : null}
      <Button
        aria-label={t("common.delete")}
        className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive-text"
        onClick={deleteNode}
        size="icon-xs"
        title={t("common.delete")}
        type="button"
        variant="ghost"
      >
        <TrashIcon className="size-3.5" />
      </Button>
    </div>
  ) : null;

  return (
    <NodeViewWrapper
      className={selected ? "rounded-xl ring-2 ring-primary/35 ring-offset-1" : undefined}
      contentEditable={false}
      data-type="inkade-task"
    >
      <InkadeTaskBlock
        bindings={surface.bindings}
        display={display}
        fallbackTitle={fallbackTitle}
        headerExtra={headerExtra}
        onOpenBinding={onOpenBinding}
        onOpenTask={onOpenTask}
        onToggleComplete={onToggleComplete}
        readOnly={surface.readOnly}
        task={resolvedTask}
        taskId={taskId}
      />
    </NodeViewWrapper>
  );
}
