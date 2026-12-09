export interface ContextualWikilinkEditorHandle {
  readonly flushMarkdown: () => string;
  readonly insertAtTrigger?: ((input: { readonly text: string }) => boolean) | undefined;
}

export interface ContextualWikilinkInsertResult {
  /** The markdown to persist, already containing the new wikilink. */
  readonly markdown: string;
  /** True when ProseMirror was the source of truth (the next editor emit cannot revert it). */
  readonly insertedInEditor: boolean;
}

/**
 * Inserts a contextual wikilink into the document currently open in the editor.
 *
 * Appending to `draftMarkdown` while the article editor is mounted is not enough: ProseMirror keeps
 * its own document, so the next debounced emit overwrites the server with the editor body and the
 * link silently disappears. In edit mode the link must go through the editor command, then be
 * flushed so the save carries it.
 */
export function insertContextualWikilink(params: {
  readonly editing: boolean;
  readonly editor: ContextualWikilinkEditorHandle | null;
  readonly currentMarkdown: string;
  readonly title: string;
}): ContextualWikilinkInsertResult {
  const { editing, editor, currentMarkdown, title } = params;
  if (editing && editor) {
    const inserted = editor.insertAtTrigger?.({ text: `[[${title}]]` }) ?? false;
    if (inserted) {
      return { markdown: editor.flushMarkdown(), insertedInEditor: true };
    }
    return {
      markdown: appendWikilink(editor.flushMarkdown() || currentMarkdown, title),
      insertedInEditor: false,
    };
  }
  return { markdown: appendWikilink(currentMarkdown, title), insertedInEditor: false };
}

function appendWikilink(base: string, title: string): string {
  const trimmed = base.trimEnd();
  return trimmed ? `${trimmed}\n\n[[${title}]]\n` : `[[${title}]]\n`;
}
