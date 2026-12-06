"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { NotebookIcon } from "@solar-icons/react/linear/notebook";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import { Button } from "@inkade/ui";
import { RichMarkdownComposer } from "../../composer/RichMarkdownComposer.tsx";
import { InkadeRichText } from "../../render/InkadeRichText.tsx";
import { useEditorSurface } from "../../core/editor-surface-context.tsx";

export function InkadeSpeakerNoteNodeView({
  deleteNode,
  node,
  selected,
  updateAttributes,
}: ReactNodeViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { onOpenDocument, onOpenWikilink, readOnly, spaces, workspaceDocs } = useEditorSurface();
  const note = String(node.attrs?.note ?? "");

  return (
    <NodeViewWrapper
      className={
        selected
          ? "my-2 rounded-lg border border-dashed border-primary/50 bg-muted/45 px-3 py-2 text-xs ring-2 ring-primary/25"
          : "my-2 rounded-lg border border-dashed border-border/80 bg-muted/35 px-3 py-2 text-xs"
      }
      contentEditable={false}
      data-inkade-speaker-note="true"
      data-type="inkade-speaker-note"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-medium text-muted-foreground">
          <NotebookIcon className="size-3.5 text-primary/80" />
          <span>{t("editor.speakerNoteLabel")}</span>
        </span>
        {!readOnly && (
          <Button
            aria-label={t("editor.removeSpeakerNote")}
            onClick={deleteNode}
            size="icon-xs"
            title={t("editor.removeSpeakerNote")}
            type="button"
            variant="ghost"
          >
            <TrashBinMinimalisticIcon className="size-3" />
          </Button>
        )}
      </div>
      {readOnly ? (
        <InkadeRichText
          className="text-foreground/85"
          compact
          markdown={note}
          onOpenDocument={onOpenDocument ? (id) => onOpenDocument(id) : undefined}
          onOpenWikilink={onOpenWikilink}
        />
      ) : (
        <div
          onKeyDown={(event) => {
            event.stopPropagation();
          }}
        >
          <RichMarkdownComposer
            ariaLabel={t("editor.speakerNoteLabel")}
            minRows={2}
            onChange={(next) => updateAttributes({ note: next })}
            onOpenDocument={onOpenDocument ? (id) => onOpenDocument(id) : undefined}
            onOpenWikilink={onOpenWikilink}
            placeholder={t("editor.speakerNotePlaceholder")}
            preset="composer"
            spaces={spaces}
            value={note}
            workspaceDocs={workspaceDocs}
          />
        </div>
      )}
    </NodeViewWrapper>
  );
}
