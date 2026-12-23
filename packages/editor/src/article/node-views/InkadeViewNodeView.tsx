"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { CheckIcon, Code2Icon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { Button, Textarea } from "@inkade/ui";
import { InkadeViewBlock } from "../../core/blocks/InkadeViewBlock.tsx";
import { useEditorSurface } from "../../core/editor-surface-context.tsx";

export function InkadeViewNodeView({
  deleteNode,
  node,
  selected,
  updateAttributes,
}: ReactNodeViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    workspaceDocs,
    spaces,
    readOnly,
    onQueryInkadeView,
    embeddedViewSnapshots,
    onOpenDocument,
    onOpenWikilink,
  } = useEditorSurface();
  const rawYaml = String(node.attrs?.rawYaml ?? "");
  const [editingYaml, setEditingYaml] = useState(false);
  const [draftYaml, setDraftYaml] = useState(rawYaml);

  const snapshot =
    embeddedViewSnapshots?.[rawYaml] ?? embeddedViewSnapshots?.[rawYaml.trim()] ?? undefined;

  const cancelYamlEdit = (): void => {
    setDraftYaml(rawYaml);
    setEditingYaml(false);
  };

  return (
    <NodeViewWrapper
      className={selected ? "rounded-xl ring-2 ring-primary/35 ring-offset-1" : undefined}
      contentEditable={false}
      data-type="inkade-view"
    >
      <InkadeViewBlock
        embeddedSnapshot={snapshot}
        headerExtra={
          !readOnly ? (
            <div className="flex items-center gap-1">
              <Button
                aria-label={t("editor.inkadeViewEditYaml")}
                onClick={() => {
                  if (editingYaml) {
                    cancelYamlEdit();
                  } else {
                    setDraftYaml(rawYaml);
                    setEditingYaml(true);
                  }
                }}
                size="icon-xs"
                title={t("editor.inkadeViewEditYaml")}
                type="button"
                variant={editingYaml ? "secondary" : "ghost"}
              >
                <Code2Icon className="size-3.5" />
              </Button>
              <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border" />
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
          ) : null
        }
        onOpenDocument={onOpenDocument}
        onOpenWikilink={onOpenWikilink}
        onQueryInkadeView={onQueryInkadeView}
        rawYaml={rawYaml}
        spaces={spaces}
        workspaceDocs={workspaceDocs}
      />

      {!readOnly && editingYaml && (
        <div
          className="mb-3 flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-2.5"
          data-testid="inkade-view-yaml-editor"
          onKeyDown={(e) => {
            if (e.key === "Escape" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              cancelYamlEdit();
              return;
            }
            e.stopPropagation();
          }}
        >
          <Textarea
            aria-label={t("editor.inkadeViewEditYaml")}
            autoFocus
            className="min-h-24 font-mono text-xs"
            onChange={(e) => setDraftYaml(e.target.value)}
            placeholder={t("editor.inkadeViewYamlPlaceholder")}
            value={draftYaml}
          />
          <div className="flex justify-end gap-1.5">
            <Button
              data-testid="inkade-view-yaml-cancel"
              onClick={cancelYamlEdit}
              size="xs"
              type="button"
              variant="ghost"
            >
              <span>{t("common.cancel")}</span>
            </Button>
            <Button
              data-testid="inkade-view-yaml-apply"
              onClick={() => {
                updateAttributes({ rawYaml: draftYaml.trimEnd() });
                setEditingYaml(false);
              }}
              size="xs"
              type="button"
            >
              <CheckIcon className="size-3" />
              <span>{t("editor.inkadeViewApplyYaml")}</span>
            </Button>
          </div>
        </div>
      )}
    </NodeViewWrapper>
  );
}
