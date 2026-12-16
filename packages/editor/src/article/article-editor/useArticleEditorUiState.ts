import { useCallback, useEffect, useRef, useState } from "react";

export type ArticleEditorPopoverKind = "wikilink" | "chip" | "template" | "image" | null;

export interface UseArticleEditorUiStateOptions {
  readonly incomingMarkdown: string;
  readonly controlledMode?: "rich" | "source" | undefined;
  readonly onModeChange?: ((next: "rich" | "source") => void) | undefined;
  readonly controlledShowToolbar?: boolean | undefined;
  readonly onShowToolbarChange?: ((show: boolean) => void) | undefined;
  readonly defaultShowToolbar: boolean;
  readonly controlledFindOpen?: boolean | undefined;
  readonly onFindOpenChange?: ((open: boolean) => void) | undefined;
}

export function useArticleEditorUiState({
  incomingMarkdown,
  controlledMode,
  onModeChange,
  controlledShowToolbar,
  onShowToolbarChange,
  defaultShowToolbar,
  controlledFindOpen,
  onFindOpenChange,
}: UseArticleEditorUiStateOptions) {
  const [uncontrolledFindOpen, setUncontrolledFindOpen] = useState(false);
  const effectiveFindOpen = controlledFindOpen ?? uncontrolledFindOpen;
  const setFindOpen = useCallback(
    (next: boolean) => {
      if (controlledFindOpen === undefined) setUncontrolledFindOpen(next);
      onFindOpenChange?.(next);
    },
    [controlledFindOpen, onFindOpenChange],
  );

  const [uncontrolledMode, setUncontrolledMode] = useState<"rich" | "source">("rich");
  const mode = controlledMode ?? uncontrolledMode;
  const setMode = useCallback(
    (next: "rich" | "source") => {
      if (controlledMode === undefined) setUncontrolledMode(next);
      onModeChange?.(next);
    },
    [controlledMode, onModeChange],
  );

  const [uncontrolledShowToolbar, setUncontrolledShowToolbar] = useState(defaultShowToolbar);
  const showToolbar = controlledShowToolbar ?? uncontrolledShowToolbar;
  const showToolbarCallbacksRef = useRef({ showToolbar, onShowToolbarChange });
  useEffect(() => {
    showToolbarCallbacksRef.current = { showToolbar, onShowToolbarChange };
  });

  const setShowToolbar = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      if (controlledShowToolbar === undefined) {
        setUncontrolledShowToolbar((prev) => {
          const resolved = typeof next === "function" ? next(prev) : next;
          showToolbarCallbacksRef.current.onShowToolbarChange?.(resolved);
          return resolved;
        });
        return;
      }
      const resolved =
        typeof next === "function" ? next(showToolbarCallbacksRef.current.showToolbar) : next;
      showToolbarCallbacksRef.current.onShowToolbarChange?.(resolved);
    },
    [controlledShowToolbar],
  );

  const [sourceDraft, setSourceDraft] = useState<string>(incomingMarkdown);
  const [activePopover, setActivePopover] = useState<ArticleEditorPopoverKind>(null);
  const [wikilinkFilter, setWikilinkFilter] = useState("");

  const setWikilinkOpen = useCallback(
    (open: boolean) => setActivePopover((prev) => (open ? "wikilink" : prev === "wikilink" ? null : prev)),
    [],
  );
  const setChipPopoverOpen = useCallback(
    (open: boolean) => setActivePopover((prev) => (open ? "chip" : prev === "chip" ? null : prev)),
    [],
  );
  const setTemplatePickerOpen = useCallback(
    (open: boolean) => setActivePopover((prev) => (open ? "template" : prev === "template" ? null : prev)),
    [],
  );
  const setImageDialogOpen = useCallback(
    (open: boolean) => setActivePopover((prev) => (open ? "image" : prev === "image" ? null : prev)),
    [],
  );

  return {
    effectiveFindOpen,
    setFindOpen,
    mode,
    setMode,
    showToolbar,
    setShowToolbar,
    sourceDraft,
    setSourceDraft,
    wikilinkOpen: activePopover === "wikilink",
    setWikilinkOpen,
    wikilinkFilter,
    setWikilinkFilter,
    chipPopoverOpen: activePopover === "chip",
    setChipPopoverOpen,
    templatePickerOpen: activePopover === "template",
    setTemplatePickerOpen,
    imageDialogOpen: activePopover === "image",
    setImageDialogOpen,
  };
}
