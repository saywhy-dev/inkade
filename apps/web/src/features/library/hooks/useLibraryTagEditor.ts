import type { DocumentSummary } from "@inkade/core";
import { useCallback, useState } from "react";
import type { LibraryTagEditDialogProps } from "../components/LibraryTagEditDialog.tsx";

interface LibraryTagEditorMutation {
  readonly isPending: boolean;
  mutate: (
    input: { readonly docId: DocumentSummary["id"]; readonly addTags: string[]; readonly removeTags: string[] },
    options?: { readonly onSuccess?: () => void },
  ) => void;
}

interface LibraryTagEditorParams {
  readonly allWorkspaceTags: LibraryTagEditDialogProps["suggestions"];
  readonly quickUpdateTagsMutation: LibraryTagEditorMutation;
}

/** Diff the dialog's tag set against the doc's own tags so no-op commits close silently. */
function diffTagSets(
  current: readonly string[],
  next: readonly string[],
): { readonly addTags: string[]; readonly removeTags: string[] } {
  const currentLower = new Set(current.map((tag) => tag.toLowerCase()));
  const nextLower = new Set(next.map((tag) => tag.toLowerCase()));
  return {
    addTags: next.filter((tag) => !currentLower.has(tag.toLowerCase())),
    removeTags: current.filter((tag) => !nextLower.has(tag.toLowerCase())),
  };
}

/** Open/close state plus the fully-wired `LibraryTagEditDialog` props for the Library row menu. */
export function useLibraryTagEditor(params: LibraryTagEditorParams): {
  readonly props: LibraryTagEditDialogProps;
  readonly open: (doc: DocumentSummary) => void;
} {
  const { allWorkspaceTags, quickUpdateTagsMutation } = params;
  const [tagEditorDoc, setTagEditorDoc] = useState<DocumentSummary | null>(null);

  const open = useCallback((doc: DocumentSummary) => setTagEditorDoc(doc), []);
  const onOpenChange = useCallback((nextOpen: boolean) => {
    if (!nextOpen) setTagEditorDoc(null);
  }, []);

  const onCommit = useCallback(
    (nextTags: readonly string[]) => {
      if (!tagEditorDoc) return;
      const { addTags, removeTags } = diffTagSets(tagEditorDoc.tags, nextTags);
      if (addTags.length === 0 && removeTags.length === 0) {
        setTagEditorDoc(null);
        return;
      }
      quickUpdateTagsMutation.mutate(
        { docId: tagEditorDoc.id, addTags, removeTags },
        { onSuccess: () => setTagEditorDoc(null) },
      );
    },
    [quickUpdateTagsMutation, tagEditorDoc],
  );

  return {
    props: {
      doc: tagEditorDoc,
      suggestions: allWorkspaceTags,
      pending: quickUpdateTagsMutation.isPending,
      onOpenChange,
      onCommit,
    },
    open,
  };
}
