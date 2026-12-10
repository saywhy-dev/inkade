import {
  asHighlightId,
  type AdeThreadBinding,
  type ArtifactSandboxTicket,
  type DocumentArtifactId,
  type DocumentId,
  type HighlightId,
  type ReaderMeasurePref,
  type ReaderPaperModePref,
  type SendHighlightToAgentResult,
  type Space,
  type SubmitArtifactCommentInput,
  type ViewQueryRequestInput,
  type ViewQueryResponse,
} from "@inkade/core";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import type {
  EditorSurfaceContextValue,
  EditorWorkspaceDocSummary,
} from "../../core/editor-surface-context.tsx";
import type { EditorContextMenuState } from "../menus/EditorContextMenu.tsx";
import { placeSelectionInTableCell } from "../menus/table-actions.ts";
import { syncDomMouseSelectionToProseMirror } from "./dom-selection-sync.ts";

export function resolveArticleMeasureClass(readerMeasure: ReaderMeasurePref): string {
  switch (readerMeasure) {
    case "full":
      return "max-w-none";
    case "65ch":
      return "max-w-[min(100%,var(--inkade-measure-narrow))]";
    case "88ch":
      return "max-w-[min(100%,var(--inkade-measure-wide))]";
    default:
      return "max-w-[min(100%,var(--inkade-measure-default))]";
  }
}

export interface UseArticleSurfaceEventsOptions {
  readonly editorRef: React.RefObject<Editor | null>;
  readonly readOnly: boolean;
  readonly theme: "light" | "dark";
  readonly paperMode: ReaderPaperModePref;
  readonly workspaceDocs: readonly EditorWorkspaceDocSummary[];
  readonly spaces: readonly Pick<Space, "id" | "name" | "color" | "icon">[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly embeddedViewSnapshots?: Readonly<Record<string, ViewQueryResponse>> | undefined;
  readonly onOpenBindingRef: React.RefObject<((binding: AdeThreadBinding) => void) | undefined>;
  readonly onOpenWikilink?: ((target: string, event?: React.MouseEvent) => void) | undefined;
  readonly onOpenDocument?: ((docId: DocumentId, publicShareToken?: string | null) => void) | undefined;
  readonly onCreateMissingDoc?: ((title: string) => void) | undefined;
  readonly onQueryInkadeView?: ((spec: ViewQueryRequestInput) => Promise<ViewQueryResponse>) | undefined;
  readonly onIssueArtifactTicket?: ((artifactId: DocumentArtifactId) => Promise<ArtifactSandboxTicket>) | undefined;
  readonly onSubmitArtifactComment?: ((artifactId: DocumentArtifactId, input: SubmitArtifactCommentInput) => Promise<SendHighlightToAgentResult>) | undefined;
  readonly onOpenSecuritySettings?: (() => void) | undefined;
  readonly onSelectHighlight?: ((highlightId: HighlightId) => void) | undefined;
}

interface ArticleSurfaceHandlerDeps {
  readonly editorRef: React.RefObject<Editor | null>;
  readonly readOnly: boolean;
  readonly isMarqueeDraggingRef: React.RefObject<boolean>;
  readonly setHoveredHighlightId: React.Dispatch<React.SetStateAction<HighlightId | null>>;
  readonly setContextMenuState: React.Dispatch<
    React.SetStateAction<EditorContextMenuState | null>
  >;
  readonly onSelectHighlight?: ((highlightId: HighlightId) => void) | undefined;
}

/**
 * DOM surface event handlers for the article editor root. Extracted from the hook so the
 * pointer/focus choreography below stays readable and independently auditable.
 */
function createArticleSurfaceHandlers({
  editorRef,
  readOnly,
  isMarqueeDraggingRef,
  setHoveredHighlightId,
  setContextMenuState,
  onSelectHighlight,
}: ArticleSurfaceHandlerDeps) {
  return {
    /**
     * Hands DOM focus (and the caret) to the ProseMirror view in the SAME tick as the pointer press.
     *
     * Browsers transfer focus to a `contenteditable` body ~15–60ms after `mousedown` (120ms+ on heavy
     * documents). During that window `document.activeElement` is still the document title `<h1>` and
     * its selection is collapsed to offset 0, so a fast first keystroke/IME event is applied to the
     * title at the START of the text. Focusing the view from React's capture phase (which runs before
     * ProseMirror's own mousedown handler) closes that window deterministically.
     */
    onMouseDownCapture: (e: React.MouseEvent) => {
      const activeEditor = editorRef.current;
      if (readOnly || !activeEditor || activeEditor.isDestroyed) return;
      const view = activeEditor.view;
      if (view.hasFocus()) return;
      const target = e.target as HTMLElement | null;
      // Never steal focus from editor chrome (overlays, popovers, code-block headers, inputs).
      if (
        target?.closest(
          "[data-inkade-ui-overlay='true'], [contenteditable='false'], input, textarea, button, [role='menu']",
        )
      ) {
        return;
      }
      view.focus();
    },
    onClick: (e: React.MouseEvent) => {
      const targetEl = (e.target as HTMLElement | null)?.closest<HTMLElement>(
        "mark[data-highlight-id]",
      );
      if (targetEl) {
        const hlId = targetEl.getAttribute("data-highlight-id");
        if (hlId && hlId.trim().length > 0) {
          onSelectHighlight?.(asHighlightId(hlId));
        }
      }
    },
    onContextMenu: (e: React.MouseEvent) => {
      const activeEditor = editorRef.current;
      if (readOnly || !activeEditor) return;
      const el = e.target as HTMLElement | null;
      const linkEl = el?.closest<HTMLAnchorElement>("a[href]");
      const wikiEl = el?.closest<HTMLElement>('[data-type="inkade-wikilink"]');
      const cellEl = el?.closest<HTMLElement>("td, th") ?? null;
      const inTable = Boolean(cellEl);
      const hasSelection = !activeEditor.state.selection.empty;
      if (!linkEl && !wikiEl && !inTable && !hasSelection) return;
      e.preventDefault();
      if (cellEl) {
        placeSelectionInTableCell(activeEditor, cellEl, e.clientX, e.clientY);
      }
      setContextMenuState({
        x: e.clientX,
        y: e.clientY,
        href: linkEl?.getAttribute("href") ?? null,
        wikilinkTarget: wikiEl?.getAttribute("data-target") ?? null,
        inTable,
      });
    },
    onMouseLeave: () => {
      setHoveredHighlightId((prev) => (prev === null ? prev : null));
    },
    onMouseOver: (e: React.MouseEvent) => {
      const targetEl = (e.target as HTMLElement | null)?.closest<HTMLElement>(
        "mark[data-highlight-id]",
      );
      const hlId = targetEl?.getAttribute("data-highlight-id")?.trim();
      const nextId = hlId ? asHighlightId(hlId) : null;
      setHoveredHighlightId((prev) => (prev === nextId ? prev : nextId));
    },
    onMouseUp: () =>
      syncDomMouseSelectionToProseMirror(
        editorRef.current,
        readOnly,
        isMarqueeDraggingRef.current,
      ),
  };
}

export function useArticleSurfaceEvents({
  editorRef,
  readOnly,
  theme,
  paperMode,
  workspaceDocs,
  spaces,
  bindings,
  embeddedViewSnapshots,
  onOpenBindingRef,
  onOpenWikilink,
  onOpenDocument,
  onCreateMissingDoc,
  onQueryInkadeView,
  onIssueArtifactTicket,
  onSubmitArtifactComment,
  onOpenSecuritySettings,
  onSelectHighlight,
}: UseArticleSurfaceEventsOptions) {
  const [hoveredHighlightId, setHoveredHighlightId] = useState<HighlightId | null>(null);
  const [contextMenuState, setContextMenuState] = useState<EditorContextMenuState | null>(null);
  const [isMarqueeDragging, setIsMarqueeDragging] = useState(false);
  const isMarqueeDraggingRef = useRef(false);

  const handleMarqueeDraggingChange = useCallback((dragging: boolean) => {
    isMarqueeDraggingRef.current = dragging;
    setIsMarqueeDragging(dragging);
  }, []);

  const surfaceContextValue = useMemo<EditorSurfaceContextValue>(
    () => ({
      theme,
      paperMode,
      readOnly,
      workspaceDocs,
      spaces,
      bindings,
      onOpenBinding: (binding: AdeThreadBinding) => onOpenBindingRef.current?.(binding),
      onOpenWikilink,
      onOpenDocument,
      onCreateMissingDoc,
      onQueryInkadeView,
      embeddedViewSnapshots,
      onIssueArtifactTicket,
      onSubmitArtifactComment,
      onOpenSecuritySettings,
    }),
    [
      bindings,
      embeddedViewSnapshots,
      onCreateMissingDoc,
      onIssueArtifactTicket,
      onOpenBindingRef,
      onOpenDocument,
      onOpenSecuritySettings,
      onOpenWikilink,
      onQueryInkadeView,
      onSubmitArtifactComment,
      paperMode,
      readOnly,
      spaces,
      theme,
      workspaceDocs,
    ],
  );

  const surfaceHandlers = createArticleSurfaceHandlers({
    editorRef,
    readOnly,
    isMarqueeDraggingRef,
    setHoveredHighlightId,
    setContextMenuState,
    onSelectHighlight,
  });

  return {
    hoveredHighlightId,
    contextMenuState,
    setContextMenuState,
    isMarqueeDragging,
    handleMarqueeDraggingChange,
    surfaceContextValue,
    surfaceHandlers,
  };
}
