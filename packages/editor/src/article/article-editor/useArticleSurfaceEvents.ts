import type { EffectiveTheme } from "@inkade/core/pure";
import { parseWikilinkInner, READER_MEASURES } from "@inkade/core/pure";
import type {
  AdeThreadBinding,
  ArtifactSandboxTicket,
  DocumentArtifactId,
  DocumentId,
  EntityCommentId,
  ReaderMeasurePref,
  ReaderPaperModePref,
  Space,
  SubmitArtifactCommentInput,
  ViewQueryRequestInput,
  ViewQueryResponse,
} from "@inkade/core";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import type {
  EditorSurfaceContextValue,
  EditorWorkspaceDocSummary,
  TagColorResolver,
} from "../../core/editor-surface-context.tsx";
import {
  readCommentMarkId,
  type DispatchEntityCommentResult,
} from "../../core/marginalia-helpers.ts";
import type { TaskEmbedSummary } from "../../core/task-embed-types.ts";
import type { EditorContextMenuState } from "../menus/EditorContextMenu.tsx";
import {
  placeSelectionInTableCell,
  placeSelectionInTaskItem,
} from "../menus/table-actions.ts";
import { syncDomMouseSelectionToProseMirror } from "./dom-selection-sync.ts";

export function resolveArticleMeasureClass(readerMeasure: ReaderMeasurePref): string {
  switch (readerMeasure) {
    case READER_MEASURES.byKey.Full:
      return "max-w-none";
    case READER_MEASURES.byKey.V65ch:
      return "max-w-[min(100%,var(--inkade-measure-narrow))]";
    case READER_MEASURES.byKey.V88ch:
      return "max-w-[min(100%,var(--inkade-measure-wide))]";
    default:
      return "max-w-[min(100%,var(--inkade-measure-default))]";
  }
}

export interface UseArticleSurfaceEventsOptions {
  readonly editorRef: React.RefObject<Editor | null>;
  readonly readOnly: boolean;
  readonly theme: EffectiveTheme;
  readonly paperMode: ReaderPaperModePref;
  readonly workspaceDocs: readonly EditorWorkspaceDocSummary[];
  readonly spaces: readonly Pick<Space, "id" | "name" | "color" | "icon">[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly embeddedViewSnapshots?: Readonly<Record<string, ViewQueryResponse>> | undefined;
  readonly resolveTask?: ((taskId: string) => TaskEmbedSummary | null | undefined) | undefined;
  readonly embeddedTaskSnapshots?: Readonly<Record<string, TaskEmbedSummary>> | undefined;
  readonly onToggleTaskComplete?: ((taskId: string, nextCompleted: boolean) => void | Promise<unknown>) | undefined;
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
  readonly onOpenBindingRef: React.RefObject<((binding: AdeThreadBinding) => void) | undefined>;
  readonly onOpenWikilink?: ((target: string, event?: MouseEvent | React.MouseEvent) => void) | undefined;
  readonly onOpenDocument?: ((docId: DocumentId, publicShareToken?: string | null) => void) | undefined;
  readonly onCreateMissingDoc?: ((title: string) => void) | undefined;
  readonly resolveTagColor?: TagColorResolver | undefined;
  readonly onQueryInkadeView?: ((spec: ViewQueryRequestInput) => Promise<ViewQueryResponse>) | undefined;
  readonly onIssueArtifactTicket?: ((artifactId: DocumentArtifactId) => Promise<ArtifactSandboxTicket>) | undefined;
  readonly onSubmitArtifactComment?: ((artifactId: DocumentArtifactId, input: SubmitArtifactCommentInput) => Promise<DispatchEntityCommentResult>) | undefined;
  readonly onOpenSecuritySettings?: (() => void) | undefined;
  readonly onSelectComment?: ((commentId: EntityCommentId) => void) | undefined;
}

interface ArticleSurfaceHandlerDeps {
  readonly editorRef: React.RefObject<Editor | null>;
  readonly readOnly: boolean;
  readonly isMarqueeDraggingRef: React.RefObject<boolean>;
  readonly setHoveredCommentId: React.Dispatch<React.SetStateAction<EntityCommentId | null>>;
  readonly setContextMenuState: React.Dispatch<
    React.SetStateAction<EditorContextMenuState | null>
  >;
  readonly onSelectComment?: ((commentId: EntityCommentId) => void) | undefined;
}

/**
 * DOM surface event handlers for the article editor root.
 */
function createArticleSurfaceHandlers({
  editorRef,
  readOnly,
  isMarqueeDraggingRef,
  setHoveredCommentId,
  setContextMenuState,
  onSelectComment,
}: ArticleSurfaceHandlerDeps) {
  return {
    onMouseDownCapture: (e: React.MouseEvent) => {
      const activeEditor = editorRef.current;
      if (readOnly || !activeEditor || activeEditor.isDestroyed) return;
      const view = activeEditor.view;
      if (view.hasFocus()) return;
      const target = e.target as HTMLElement | null;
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
        "mark[data-comment-id], mark[data-highlight-id]",
      );
      const commentId = readCommentMarkId(targetEl ?? null);
      if (commentId) {
        onSelectComment?.(commentId);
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
      const taskItemEl = el?.closest<HTMLElement>('[data-type="taskItem"], li[data-checked]') ?? null;
      const inTaskItem = Boolean(taskItemEl) || activeEditor.isActive("taskItem");
      const hasSelection = !activeEditor.state.selection.empty;
      if (!linkEl && !wikiEl && !inTable && !inTaskItem && !hasSelection) return;
      e.preventDefault();
      if (cellEl) {
        placeSelectionInTableCell(activeEditor, cellEl, e.clientX, e.clientY);
      } else if (taskItemEl) {
        placeSelectionInTaskItem(activeEditor, taskItemEl, e.clientX, e.clientY);
      }
      const rawWikilinkTarget = wikiEl?.getAttribute("data-target") ?? null;
      const wikilinkTarget = rawWikilinkTarget
        ? (parseWikilinkInner(rawWikilinkTarget)?.fullTarget ??
          (rawWikilinkTarget.split("|")[0]?.trim() || rawWikilinkTarget))
        : null;
      setContextMenuState({
        x: e.clientX,
        y: e.clientY,
        href: linkEl?.getAttribute("href") ?? null,
        wikilinkTarget,
        inTable,
        inTaskItem,
      });
    },
    onMouseLeave: () => {
      setHoveredCommentId((prev) => (prev === null ? prev : null));
    },
    onMouseOver: (e: React.MouseEvent) => {
      const targetEl = (e.target as HTMLElement | null)?.closest<HTMLElement>(
        "mark[data-comment-id], mark[data-highlight-id]",
      );
      const nextId = readCommentMarkId(targetEl ?? null);
      setHoveredCommentId((prev) => (prev === nextId ? prev : nextId));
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
  resolveTask,
  embeddedTaskSnapshots,
  onToggleTaskComplete,
  onOpenTask,
  onOpenBindingRef,
  onOpenWikilink,
  onOpenDocument,
  onCreateMissingDoc,
  resolveTagColor,
  onQueryInkadeView,
  onIssueArtifactTicket,
  onSubmitArtifactComment,
  onOpenSecuritySettings,
  onSelectComment,
}: UseArticleSurfaceEventsOptions) {
  const [hoveredCommentId, setHoveredCommentId] = useState<EntityCommentId | null>(null);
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
      resolveTagColor,
      onQueryInkadeView,
      embeddedViewSnapshots,
      resolveTask,
      embeddedTaskSnapshots,
      onToggleTaskComplete,
      onOpenTask,
      onIssueArtifactTicket,
      onSubmitArtifactComment,
      onOpenSecuritySettings,
    }),
    [
      bindings,
      embeddedTaskSnapshots,
      embeddedViewSnapshots,
      onCreateMissingDoc,
      onIssueArtifactTicket,
      onOpenBindingRef,
      onOpenDocument,
      onOpenSecuritySettings,
      onOpenTask,
      onOpenWikilink,
      onQueryInkadeView,
      onSubmitArtifactComment,
      onToggleTaskComplete,
      paperMode,
      readOnly,
      resolveTask,
      resolveTagColor,
      spaces,
      theme,
      workspaceDocs,
    ],
  );

  const surfaceHandlers = createArticleSurfaceHandlers({
    editorRef,
    readOnly,
    isMarqueeDraggingRef,
    setHoveredCommentId,
    setContextMenuState,
    onSelectComment,
  });

  return {
    hoveredCommentId,
    contextMenuState,
    setContextMenuState,
    isMarqueeDragging,
    handleMarqueeDraggingChange,
    surfaceContextValue,
    surfaceHandlers,
  };
}
