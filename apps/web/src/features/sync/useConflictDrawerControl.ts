import { useCallback, useState } from "react";

export interface ConflictDrawerControl {
  readonly conflictDrawerOpen: boolean;
  readonly focusedConflictMutationId: string | null;
  readonly setConflictDrawerOpen: (open: boolean) => void;
  readonly openConflictMutation: (mutationId: string) => void;
}

/** Owns the single global conflict drawer and the document-scoped mutation it should focus. */
export function useConflictDrawerControl(): ConflictDrawerControl {
  const [conflictDrawerOpen, setConflictDrawerOpenState] = useState(false);
  const [focusedConflictMutationId, setFocusedConflictMutationId] = useState<string | null>(null);
  const setConflictDrawerOpen = useCallback((open: boolean) => {
    setConflictDrawerOpenState(open);
    if (!open) setFocusedConflictMutationId(null);
  }, []);
  const openConflictMutation = useCallback((mutationId: string) => {
    setFocusedConflictMutationId(mutationId);
    setConflictDrawerOpenState(true);
  }, []);
  return { conflictDrawerOpen, focusedConflictMutationId, setConflictDrawerOpen, openConflictMutation };
}
