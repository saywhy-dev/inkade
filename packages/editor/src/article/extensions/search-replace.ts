import { type Editor, Extension } from "@tiptap/react";
import {
  createSearchReplacePlugin,
  dispatchViewClearSearch,
  dispatchViewFindNextMatch,
  dispatchViewFindPreviousMatch,
  dispatchViewSetSearchTerm,
  findSearchMatches,
  getSearchReplaceState,
  replaceActiveMatchTransaction,
  replaceAllMatchesTransaction,
  scrollActiveViewSearchMatchIntoView,
  searchReplacePluginKey,
  setSearchQueryTransaction,
  stepSearchMatchTransaction,
  type SearchMatchRange,
  type SearchReplacePluginState,
} from "../../core/prosemirror-search.ts";

export {
  createSearchReplacePlugin,
  findSearchMatches,
  getSearchReplaceState,
  replaceActiveMatchTransaction,
  replaceAllMatchesTransaction,
  searchReplacePluginKey,
  setSearchQueryTransaction,
  stepSearchMatchTransaction,
  type SearchMatchRange,
  type SearchReplacePluginState,
};

export function scrollActiveSearchMatchIntoView(editor: Editor): void {
  if (!editor.view) return;
  scrollActiveViewSearchMatchIntoView(editor.view, editor.state);
}

export function dispatchSetSearchTerm(
  editor: Editor,
  query: string,
  caseSensitive = false,
): void {
  dispatchViewSetSearchTerm(editor.view, query, caseSensitive, editor.state);
}

export function dispatchClearSearch(editor: Editor): void {
  dispatchViewClearSearch(editor.view, editor.state);
}

export function dispatchFindNextMatch(editor: Editor): boolean {
  return dispatchViewFindNextMatch(editor.view, editor.state);
}

export function dispatchFindPreviousMatch(editor: Editor): boolean {
  return dispatchViewFindPreviousMatch(editor.view, editor.state);
}

export function dispatchReplaceCurrentMatch(editor: Editor, replacement: string): boolean {
  const tr = replaceActiveMatchTransaction(editor.state, replacement);
  if (!tr) return false;
  editor.view.dispatch(tr);
  scrollActiveViewSearchMatchIntoView(editor.view, editor.state);
  return true;
}

export function dispatchReplaceAllMatches(editor: Editor, replacement: string): boolean {
  const tr = replaceAllMatchesTransaction(editor.state, replacement);
  if (!tr) return false;
  editor.view.dispatch(tr);
  return true;
}

export const InkadeSearchReplaceExtension = Extension.create({
  name: "inkadeSearchReplace",

  addProseMirrorPlugins() {
    return [createSearchReplacePlugin()];
  },
});
