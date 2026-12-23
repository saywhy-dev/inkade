"use client";

import type { PersonalPromptTemplate, SelectionAnchor } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, EditorPopoverSurface, Input, isImeReactKeyEvent, ThinkingIndicator } from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import { CloseIcon, SendIcon, SparklesIcon, StopIcon, WandIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useRef, useState } from "react";
import { EditorPortal } from "../../core/EditorPortal.tsx";
import {
  AI_QUICK_INTENTS,
  AdeInlineResultBody,
  type IntentId,
  useAdeRewriteRunner,
  useFloatingSelectionMenuCoords,
} from "./AdeInlinePreviewPanel.tsx";
import { resolveEditorDomAnchor } from "./floating-menu-helpers.ts";
import type { InlineRewriteContextSnapshot } from "./inline-rewrite-transaction.ts";

export interface AdeInlineActionSelection {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

export interface AdeInlineActionMenuProps {
  readonly editor: Editor;
  readonly docTitle: string;
  readonly selectionRange: AdeInlineActionSelection;
  readonly workspaceId?: string | undefined;
  readonly documentId?: string | undefined;
  readonly expectedVersion?: number | undefined;
  readonly personalPrompts?: readonly PersonalPromptTemplate[] | undefined;
  readonly onAiRewrite?: ((payload: {
    readonly action: string;
    readonly prompt: string;
    readonly selectedText: string;
    readonly fullMarkdown: string;
  }) => Promise<string>) | undefined;
  readonly onAiRewriteStream?: ((payload: {
    readonly action: IntentId;
    readonly prompt: string;
    readonly selectedText: string;
    readonly fullMarkdown: string;
    readonly onDelta: (chunk: string, accumulated: string) => void;
    readonly signal: AbortSignal;
  }) => Promise<string>) | undefined;
  readonly onOpenAiSettings?: (() => void) | undefined;
  readonly onDispatchAde?: ((payload: {
    readonly anchor: SelectionAnchor;
    readonly instruction?: string | undefined;
  }) => void) | undefined;
  readonly onClose: () => void;
}

export function AdeInlineActionMenu({
  editor,
  docTitle,
  selectionRange,
  workspaceId,
  documentId,
  expectedVersion,
  personalPrompts,
  onAiRewrite,
  onAiRewriteStream,
  onOpenAiSettings,
  onDispatchAde,
  onClose,
}: AdeInlineActionMenuProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const floatingRef = useRef<HTMLDivElement>(null);
  const [prompt, setPrompt] = useState("");
  const initialContextRef = useRef<InlineRewriteContextSnapshot>({
    ...(workspaceId !== undefined ? { workspaceId } : {}),
    ...(documentId !== undefined ? { documentId } : {}),
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
  });
  const currentContext: InlineRewriteContextSnapshot = {
    ...(workspaceId !== undefined ? { workspaceId } : {}),
    ...(documentId !== undefined ? { documentId } : {}),
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
  };
  const hasAiHandler = Boolean(onAiRewriteStream || onAiRewrite);

  const runner = useAdeRewriteRunner({
    editor,
    selectionText: selectionRange.text,
    onAiRewrite,
    onAiRewriteStream,
    t,
  });
  const isRunning = runner.requestState.phase === "running";

  const handleClose = useCallback(() => {
    runner.abortActiveStream();
    onClose();
  }, [onClose, runner]);

  const coords = useFloatingSelectionMenuCoords(
    floatingRef,
    editor,
    selectionRange.to,
    handleClose,
  );

  const dispatchToAde = (instruction?: string): void => {
    if (!onDispatchAde) return;
    onDispatchAde({
      anchor: { quote: selectionRange.text.trim() || docTitle },
      instruction: instruction?.trim() || undefined,
    });
    handleClose();
  };

  const triggerAction = (action: IntentId, label: string): void => {
    if (!hasAiHandler) {
      dispatchToAde(label);
      return;
    }
    initialContextRef.current = currentContext;
    void runner.runAction(action, label);
  };

  const handleUndoApplied = (): void => {
    runner.resetRequestState();
    handleClose();
  };

  const content = (
    <EditorPopoverSurface
      className="fixed w-[min(26rem,calc(100vw-1.5rem))] gap-2.5 p-3"
      data-slot="ade-inline-action-menu"
      data-testid="editor-ade-action-menu"
      density="panel"
      style={
        coords
          ? { top: `${coords.y}px`, left: `${coords.x}px`, visibility: "visible" }
          : { top: "-9999px", left: "-9999px", visibility: "hidden" }
      }
      surfaceRef={floatingRef}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <WandIcon className="size-3.5 text-primary" />
          {hasAiHandler ? t("editor.aiMenuTitle") : t("editor.adeDispatchTitle")}
        </span>
        <Button aria-label={t("common.close")} onClick={handleClose} size="icon-xs" type="button" variant="ghost">
          <CloseIcon />
        </Button>
      </div>

      {!hasAiHandler && (
        <p className="text-[11px] leading-relaxed text-muted-foreground">{t("editor.adeDispatchDesc")}</p>
      )}

      <form
        className="flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          triggerAction("custom", prompt.trim());
        }}
      >
        <Input
          autoFocus
          className="flex-1"
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (isImeReactKeyEvent(e)) return;
            if (e.key === "Escape") {
              e.preventDefault();
              handleClose();
            }
          }}
          placeholder={t("editor.aiMenuPlaceholder")}
          size="sm"
          value={prompt}
        />
        {isRunning ? (
          <Button
            aria-label={t("editor.aiStopStreaming")}
            onClick={runner.stopToPreview}
            size="icon-sm"
            title={t("editor.aiStopStreaming")}
            type="button"
            variant="outline"
          >
            <StopIcon className="size-3.5" />
          </Button>
        ) : (
          <Button aria-label={hasAiHandler ? t("editor.aiMenuTitle") : t("editor.aiDispatchAde")} size="icon-sm" type="submit">
            {hasAiHandler ? <SparklesIcon /> : <SendIcon />}
          </Button>
        )}
      </form>

      <div className="flex flex-wrap gap-1">
        {AI_QUICK_INTENTS.map(({ id, labelKey }) => {
          const label = t(labelKey);
          return (
            <Button disabled={isRunning} key={id} onClick={() => triggerAction(id, label)} size="xs" type="button" variant="outline">
              {label}
            </Button>
          );
        })}
      </div>

      {personalPrompts && personalPrompts.length > 0 && (
        <div className="flex flex-col gap-1" data-testid="ai-personal-prompts-group">
          <span className="text-[10px] font-medium text-muted-foreground">
            {t("editor.aiPersonalPromptsLabel")}
          </span>
          <div className="flex flex-wrap gap-1">
            {personalPrompts.map((tpl) => (
              <Button
                data-testid={`ai-personal-prompt-chip-${tpl.id}`}
                disabled={isRunning}
                key={tpl.id}
                onClick={() => triggerAction("custom", tpl.prompt)}
                size="xs"
                title={tpl.prompt}
                type="button"
                variant="secondary"
              >
                {tpl.title}
              </Button>
            ))}
          </div>
        </div>
      )}

      {isRunning && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <ThinkingIndicator size="sm" />
          <span className="inkade-shimmer-text">{t("editor.aiRunning")}</span>
        </div>
      )}

      <AdeInlineResultBody
        currentContext={currentContext}
        editor={editor}
        initialContext={initialContextRef.current}
        onApplied={runner.markApplied}
        onClose={handleClose}
        onConflict={runner.markConflict}
        onDiscard={() => {
          runner.resetRequestState();
          handleClose();
        }}
        onOpenAiSettings={onOpenAiSettings}
        onRegenerate={triggerAction}
        onUndoApplied={handleUndoApplied}
        requestState={runner.requestState}
        selectionRange={selectionRange}
      />

      {onDispatchAde && (
        <div className="border-t border-border/60 -mx-3 -mb-3 px-3 py-2.5">
          <Button className="w-full justify-center" onClick={() => dispatchToAde(prompt)} size="xs" type="button" variant={hasAiHandler ? "secondary" : "default"}>
            <SendIcon />
            {t("editor.aiDispatchAde")}
          </Button>
        </div>
      )}
    </EditorPopoverSurface>
  );

  return (
    <EditorPortal anchor={resolveEditorDomAnchor(editor)}>
      {content}
    </EditorPortal>
  );
}
