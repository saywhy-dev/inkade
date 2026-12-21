import { sanitizeSerializedMarkdown } from "@inkade/core/pure";
import { extractToc } from "@inkade/core/editor-lite";
import type { AdeThreadBinding, SelectionAnchor } from "@inkade/core";
import type { Editor } from "@tiptap/react";
import type { InkadeTranslate } from "../../core/editor-formatters.ts";
import type { QuickCreateTaskEmbedHandler } from "../../core/task-embed-types.ts";
import type { SlashCommandItem } from "../types.ts";
import {
  buildBlockSlashCommands,
  buildKnowledgeSlashCommands,
  buildListSlashCommands,
  buildTextSlashCommands,
} from "./article-slash-command-groups.tsx";

export { computeArticleTriggerItems } from "./article-trigger-candidates.ts";

export interface BuildArticleSlashCommandsOptions {
  readonly editor: Editor;
  readonly t: InkadeTranslate;
  readonly docTitle: string;
  readonly bindings: readonly AdeThreadBinding[];
  readonly onOpenImageDialog: () => void;
  readonly onOpenTemplatePicker: () => void;
  readonly onOpenChipPicker: () => void;
  readonly onInsertBindingChip: (binding: AdeThreadBinding) => void;
  readonly onDispatchAde?: ((payload: { readonly anchor: SelectionAnchor }) => void) | undefined;
  readonly onQuickCreateTask?: QuickCreateTaskEmbedHandler | undefined;
}

/**
 * Linear-parity Slash catalog: 19 default commands in 4 groups
 * (5 text / 3 lists / 6 blocks & media / 5 knowledge & extensions).
 * Search stays fuzzy across ids, labels, descriptions and keywords, so `/inline`, `/formula`,
 * `/col`, `/artifact`, `/task` and friends still recall the closest block without extra menu rows.
 */
export function buildArticleSlashCommands({
  editor,
  t,
  onOpenImageDialog,
  onQuickCreateTask,
}: BuildArticleSlashCommandsOptions): readonly SlashCommandItem[] {
  return [
    ...buildTextSlashCommands({ editor, t }),
    ...buildListSlashCommands({ editor, t }),
    ...buildBlockSlashCommands({ editor, t, onOpenImageDialog }),
    ...buildKnowledgeSlashCommands({ editor, t, onQuickCreateTask }),
  ];
}

export function extractArticleDocToc(
  mode: "rich" | "source",
  sourceDraft: string,
  editor: Editor | null,
) {
  const currentMd =
    mode === "source"
      ? sourceDraft
      : editor
        ? sanitizeSerializedMarkdown(editor.getMarkdown())
        : sourceDraft;
  return extractToc(currentMd);
}
