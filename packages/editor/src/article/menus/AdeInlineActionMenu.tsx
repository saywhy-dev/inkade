"use client";

import type { SelectionAnchor } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, EditorPopoverSurface, Input, ThinkingIndicator } from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { MagicWand2Icon } from "@solar-icons/react/linear/magic-wand-2";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { StopIcon } from "@solar-icons/react/linear/stop";
import type React from "react";
import { useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AI_QUICK_INTENTS,
  AdeInlineResultBody,
  type IntentId,
  useAdeRewriteRunner,
  useFloatingSelectionMenuCoords,
} from "./AdeInlinePreviewPanel.tsx";
import { getActiveInkadeSkin } from "./floating-menu-helpers.ts";

export interface AdeInlineActionSelection {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

export interface AdeInlineActionMenuProps {
  readonly editor: Editor;
  readonly docTitle: string;
  readonly selectionRange: AdeInlineActionSelection;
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
  onAiRewrite,
  onAiRewriteStream,
  onOpenAiSettings,
  onDispatchAde,
  onClose,
}: AdeInlineActionMenuProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const floatingRef = useRef<HTMLDivElement>(null);
  const [prompt, setPrompt] = useState("");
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
    void runner.runAction(action, label);
  };

  const content = (
    <EditorPopoverSurface
      className="fixed w-[26rem] gap-2.5 p-3"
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
          <MagicWand2Icon className="size-3.5 text-primary" />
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
            {hasAiHandler ? <SparklesIcon /> : <PlaneIcon />}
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

      {isRunning && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <ThinkingIndicator size="sm" />
          <span className="inkade-shimmer-text">{t("editor.aiRunning")}</span>
        </div>
      )}

      <AdeInlineResultBody
        editor={editor}
        onClose={handleClose}
        onDiscard={() => {
          runner.resetRequestState();
          handleClose();
        }}
        onOpenAiSettings={onOpenAiSettings}
        onRegenerate={triggerAction}
        requestState={runner.requestState}
        selectionRange={selectionRange}
      />

      {onDispatchAde && (
        <div className="border-t border-border/60 pt-2">
          <Button className="w-full justify-center" onClick={() => dispatchToAde(prompt)} size="xs" type="button" variant={hasAiHandler ? "secondary" : "default"}>
            <PlaneIcon />
            {t("editor.aiDispatchAde")}
          </Button>
        </div>
      )}
    </EditorPopoverSurface>
  );

  if (typeof document === "undefined") return content;
  return createPortal(<div className="contents" data-skin={getActiveInkadeSkin()}>{content}</div>, document.body);
}
