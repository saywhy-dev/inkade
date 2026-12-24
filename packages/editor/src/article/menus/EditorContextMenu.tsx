"use client";

import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { EditorPopoverSurface, Separator, useOverlayDismiss } from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import { CheckSquareIcon, ExportIcon, ExternalLinkIcon, ListCheckIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { deriveExtractedDocTitle } from "../../core/editor-formatters.ts";
import type { PromoteChecklistToTaskHandler } from "../../core/task-embed-types.ts";
import { normalizeExternalUrl, parseInternalDocumentHref } from "../../core/url-utils.ts";
import { promoteChecklistItemToTask } from "../../task-embed/checklist-promote.ts";
import { EditorTableContextItems } from "./editor-table-context-items.tsx";

export interface EditorContextMenuState {
  readonly x: number;
  readonly y: number;
  readonly href: string | null;
  readonly wikilinkTarget: string | null;
  readonly inTable?: boolean | undefined;
  readonly inTaskItem?: boolean | undefined;
}

export interface EditorContextMenuProps {
  readonly editor: Editor;
  readonly menuState: EditorContextMenuState | null;
  readonly onClose: () => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onOpenWikilink?: ((target: string, event?: MouseEvent | React.MouseEvent) => void) | undefined;
  readonly onPromoteChecklistToTask?: PromoteChecklistToTaskHandler | undefined;
  readonly onExtractBlockToDocument?: ((payload: {
    readonly markdown: string;
    readonly titleHint: string;
    readonly replaceRange?: { readonly from: number; readonly to: number } | undefined;
  }) => void) | undefined;
}

interface ContextMenuPlacement {
  readonly left: number;
  readonly top: number;
  readonly maxHeight: number | undefined;
}

const SAFE_TOP_MARGIN = 12;
const SAFE_BOTTOM_MARGIN = 16;
const SAFE_SIDE_MARGIN = 12;
const DEFAULT_MENU_WIDTH = 224;

/** Detects narrow/coarse-pointer viewports that render the context menu as a bottom sheet. */
function isMobileContextMenuViewport(): boolean {
  if (typeof window === "undefined") return false;
  const isNarrow = window.innerWidth < 768;
  const isCoarse =
    typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  return isNarrow || isCoarse;
}

function useIsMobileContextMenu(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => isMobileContextMenuViewport());

  useEffect(() => {
    if (typeof window === "undefined") return;
    const sync = (): void => setIsMobile(isMobileContextMenuViewport());
    sync();
    window.addEventListener("resize", sync);
    const mql =
      typeof window.matchMedia === "function" ? window.matchMedia("(pointer: coarse)") : null;
    mql?.addEventListener?.("change", sync);
    return () => {
      window.removeEventListener("resize", sync);
      mql?.removeEventListener?.("change", sync);
    };
  }, []);

  return isMobile;
}

/**
 * Viewport-safe anchor for the desktop menu: applies top/bottom safe margins and flips upward
 * when there is insufficient room below the pointer so bottom delete items stay visible.
 */
export function resolveContextMenuPlacement(
  menuState: EditorContextMenuState,
  viewport?: { readonly width: number; readonly height: number },
  measured?: { readonly width: number; readonly height: number } | null,
): ContextMenuPlacement {
  const winWidth = viewport?.width ?? (typeof window === "undefined" ? 0 : window.innerWidth);
  const winHeight = viewport?.height ?? (typeof window === "undefined" ? 0 : window.innerHeight);
  if (winWidth <= 0 || winHeight <= 0) {
    return { left: menuState.x, top: menuState.y, maxHeight: undefined };
  }

  const width = measured?.width && measured.width > 0 ? measured.width : DEFAULT_MENU_WIDTH;
  const estHeight =
    measured?.height && measured.height > 0 ? measured.height : menuState.inTable ? 350 : 150;

  const left = Math.max(SAFE_SIDE_MARGIN, Math.min(menuState.x, winWidth - width - SAFE_SIDE_MARGIN));
  const spaceBelow = winHeight - SAFE_BOTTOM_MARGIN - menuState.y;
  const spaceAbove = menuState.y - SAFE_TOP_MARGIN;

  let top: number;
  if (estHeight <= spaceBelow) {
    top = Math.max(SAFE_TOP_MARGIN, menuState.y);
  } else if (spaceAbove > spaceBelow) {
    top = Math.max(SAFE_TOP_MARGIN, menuState.y - estHeight);
  } else {
    top = Math.max(SAFE_TOP_MARGIN, winHeight - SAFE_BOTTOM_MARGIN - estHeight);
  }

  return {
    left,
    top,
    maxHeight: Math.max(180, winHeight - top - SAFE_BOTTOM_MARGIN),
  };
}

/** Opens the right-clicked link/wikilink target through the host callback before closing. */
function activateContextMenuLink(
  menuState: EditorContextMenuState,
  handlers: Pick<EditorContextMenuProps, "onClose" | "onOpenDocument" | "onOpenWikilink">,
  event: React.MouseEvent,
): void {
  const { onClose, onOpenDocument, onOpenWikilink } = handlers;
  if (menuState.wikilinkTarget && onOpenWikilink) {
    onOpenWikilink(menuState.wikilinkTarget, event);
    onClose();
    return;
  }
  if (!menuState.href) {
    onClose();
    return;
  }
  const internalId = parseInternalDocumentHref(menuState.href);
  if (internalId && onOpenDocument) {
    onOpenDocument(internalId);
    onClose();
    return;
  }
  const safeUrl = normalizeExternalUrl(menuState.href);
  if (safeUrl && typeof window !== "undefined") {
    window.open(safeUrl, "_blank", "noopener,noreferrer");
  }
  onClose();
}

function EditorContextNonTableItems({
  editor,
  menuState,
  isMobile,
  hasLinkTarget,
  onClose,
  onOpenDocument,
  onOpenWikilink,
  onPromoteChecklistToTask,
  onExtractBlockToDocument,
}: {
  readonly editor: Editor;
  readonly menuState: EditorContextMenuState;
  readonly isMobile: boolean;
  readonly hasLinkTarget: boolean;
  readonly onClose: () => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onOpenWikilink?: ((target: string, event?: MouseEvent | React.MouseEvent) => void) | undefined;
  readonly onPromoteChecklistToTask?: PromoteChecklistToTaskHandler | undefined;
  readonly onExtractBlockToDocument?: EditorContextMenuProps["onExtractBlockToDocument"];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { from, to, empty } = editor.state.selection;
  const itemClass = isMobile
    ? "flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-[var(--radius-menu-item)] px-2.5 py-1.5 text-left text-[13px] text-foreground transition-colors active:bg-accent"
    : "flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent";

  return (
    <>
      {hasLinkTarget && (
        <button
          className={itemClass}
          onClick={(event) =>
            activateContextMenuLink(menuState, { onClose, onOpenDocument, onOpenWikilink }, event)
          }
          role="menuitem"
          type="button"
        >
          <ExternalLinkIcon className="size-3.5 text-primary" />
          <span>{t("editor.contextOpenLink")}</span>
        </button>
      )}

      {!menuState.inTable ? (
        <button
          className={itemClass}
          onClick={() => {
            editor.chain().focus().toggleTaskList().run();
            onClose();
          }}
          role="menuitem"
          type="button"
        >
          <CheckSquareIcon className="size-3.5 text-muted-foreground" />
          <span>{t("editor.contextConvertToTask")}</span>
        </button>
      ) : null}

      {menuState.inTaskItem && onPromoteChecklistToTask ? (
        <button
          className={itemClass}
          data-testid="context-promote-checklist-btn"
          onClick={() => {
            onClose();
            void promoteChecklistItemToTask(editor, onPromoteChecklistToTask).catch(() => {
              /* intentional-fallback: caller handles task promotion error toast */
            });
          }}
          role="menuitem"
          type="button"
        >
          <ListCheckIcon className="size-3.5 text-primary" />
          <span>{t("editor.inkadeTaskPromoteAction")}</span>
        </button>
      ) : null}

      {onExtractBlockToDocument && !empty && (
        <button
          className={itemClass}
          onClick={() => {
            const quote = editor.state.doc.textBetween(from, to, "\n").trim();
            if (quote) {
              onExtractBlockToDocument({
                markdown: quote,
                titleHint: deriveExtractedDocTitle(quote),
                replaceRange: { from, to },
              });
            }
            onClose();
          }}
          role="menuitem"
          type="button"
        >
          <ExportIcon className="size-3.5 text-muted-foreground" />
          <span>{t("editor.contextExtractSelection")}</span>
        </button>
      )}
    </>
  );
}

/**
 * Contextual action menu for table cells, links, wikilinks, and active text selections:
 * renders as a viewport-safe popover with nested submenus on desktop, and as a touch-friendly
 * bottom sheet (`max-h-[68dvh]` + mobile bottom-bar clearance) on mobile/coarse viewports.
 */
export function EditorContextMenu({
  editor,
  menuState,
  onClose,
  onOpenDocument,
  onOpenWikilink,
  onPromoteChecklistToTask,
  onExtractBlockToDocument,
}: EditorContextMenuProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const isMobile = useIsMobileContextMenu();
  const [measured, setMeasured] = useState<{
    readonly key: string;
    readonly width: number;
    readonly height: number;
  } | null>(null);

  const menuKey = menuState ? `${menuState.x}:${menuState.y}:${menuState.inTable ? 1 : 0}` : "";

  useEffect(() => {
    if (!menuState || !menuRef.current) return;
    const items = menuRef.current.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])');
    items[0]?.focus();
  }, [menuKey, menuState]);

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest('[data-slot="editor-context-menu-submenu"]')) return;
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    const container = menuRef.current;
    if (!container) return;
    const items = Array.from(
      container.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'),
    ).filter((el) => !el.closest('[data-slot="editor-context-menu-submenu"]'));
    if (items.length === 0) return;
    event.preventDefault();
    const currentIdx = target ? items.indexOf(target) : -1;
    let nextIdx = 0;
    if (event.key === "ArrowDown") nextIdx = (currentIdx + 1) % items.length;
    else if (event.key === "ArrowUp") nextIdx = (currentIdx - 1 + items.length) % items.length;
    else if (event.key === "End") nextIdx = items.length - 1;
    items[nextIdx]?.focus();
  };

  useLayoutEffect(() => {
    if (!menuState || isMobile || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    setMeasured((prev) =>
      prev && prev.key === menuKey && prev.width === rect.width && prev.height === rect.height
        ? prev
        : { key: menuKey, width: rect.width, height: rect.height },
    );
  }, [isMobile, menuKey, menuState]);

  useOverlayDismiss({
    open: Boolean(menuState),
    onClose,
    surfaceRef: menuRef,
  });

  if (!menuState) return null;

  const { empty } = editor.state.selection;
  const hasLinkTarget = Boolean(menuState.href || menuState.wikilinkTarget);
  const hasExtractTarget = Boolean(onExtractBlockToDocument) && !empty;

  const menuContent = (
    <>
      {menuState.inTable ? (
        <EditorTableContextItems editor={editor} isMobile={isMobile} onClose={onClose} />
      ) : null}

      {menuState.inTable && (hasLinkTarget || hasExtractTarget) ? (
        <Separator className="my-1" role="separator" />
      ) : null}

      <EditorContextNonTableItems
        editor={editor}
        hasLinkTarget={hasLinkTarget}
        isMobile={isMobile}
        menuState={menuState}
        onClose={onClose}
        onExtractBlockToDocument={onExtractBlockToDocument}
        onOpenDocument={onOpenDocument}
        onOpenWikilink={onOpenWikilink}
        onPromoteChecklistToTask={onPromoteChecklistToTask}
      />
    </>
  );

  if (isMobile) {
    return (
      <div className="fixed inset-0 z-[var(--z-popup)]" data-inkade-ui-overlay="true">
        <div
          aria-hidden="true"
          className="fixed inset-0 bg-black/40 backdrop-blur-[1px]"
          data-testid="editor-context-menu-scrim"
          onClick={onClose}
          onMouseDown={(event) => event.preventDefault()}
        />
        <EditorPopoverSurface
          aria-label={t("document.editorContextMenuAria")}
          className="fixed inset-x-0 bottom-0 z-[calc(var(--z-popup)+1)] max-h-[68dvh] w-full max-w-none overflow-y-auto rounded-t-2xl rounded-b-none border-x-0 border-b-0 bg-popover/98 px-2 pt-2 pb-[calc(env(safe-area-inset-bottom)+4.5rem)] shadow-[var(--inkade-shadow-overlay)] backdrop-blur-md"
          data-layout="bottom-sheet"
          data-slot="editor-context-menu"
          density="menu"
          onKeyDown={handleMenuKeyDown}
          role="menu"
          surfaceRef={menuRef}
        >
          <div aria-hidden="true" className="mx-auto mb-2 h-1 w-9 shrink-0 rounded-full bg-muted-foreground/30" />
          {menuContent}
        </EditorPopoverSurface>
      </div>
    );
  }

  const activeMeasured = measured && measured.key === menuKey ? measured : null;
  const placement = resolveContextMenuPlacement(menuState, undefined, activeMeasured);

  return (
    <EditorPopoverSurface
      aria-label={t("document.editorContextMenuAria")}
      className="fixed z-[var(--z-popup)] w-56 overflow-y-auto"
      data-layout="desktop-popover"
      data-slot="editor-context-menu"
      density="menu"
      onKeyDown={handleMenuKeyDown}
      role="menu"
      style={{
        left: `${placement.left}px`,
        top: `${placement.top}px`,
        ...(placement.maxHeight ? { maxHeight: `${placement.maxHeight}px` } : {}),
      }}
      surfaceRef={menuRef}
    >
      {menuContent}
    </EditorPopoverSurface>
  );
}
