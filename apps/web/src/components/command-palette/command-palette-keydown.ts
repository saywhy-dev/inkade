import type React from "react";
import { isImeReactKeyEvent } from "../../lib/shortcuts.ts";
import {
  type CommandPaletteProps,
  type CommandSearchMode,
  getEntryDocumentTarget,
  type InternalCommandPaletteEntry,
} from "./command-palette-types.tsx";
import { SEMANTIC_SEARCH_MODES } from "@inkade/core";

export interface CommandPaletteKeyDownContext {
  readonly query: string;
  readonly searchMode: CommandSearchMode;
  readonly activeEntry: InternalCommandPaletteEntry | null;
  readonly untitledLabel: string;
  readonly hasSubPanel: boolean;
  readonly onSubPanelBack?: (() => void) | undefined;
  readonly onOpenChange: (open: boolean) => void;
  readonly onTabAction?: CommandPaletteProps["onTabAction"];
  readonly onBackspaceEmpty?: CommandPaletteProps["onBackspaceEmpty"];
  readonly onSearchModeChange?: CommandPaletteProps["onSearchModeChange"];
  readonly onOpenInSplit?: CommandPaletteProps["onOpenInSplit"];
  readonly onOpenInSidePeek?: CommandPaletteProps["onOpenInSidePeek"];
  readonly onDispatchAde?: CommandPaletteProps["onDispatchAde"];
}

type KeydownEvent = React.KeyboardEvent<HTMLDivElement>;

function hasNoModifier(event: KeydownEvent): boolean {
  return !event.metaKey && !event.ctrlKey && !event.altKey;
}

function consume(event: KeydownEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

/** `Esc` while a second-level panel is open returns to the root list. */
function handleSubPanelEscape(event: KeydownEvent, ctx: CommandPaletteKeyDownContext): boolean {
  if (event.key !== "Escape" || !ctx.hasSubPanel || !ctx.onSubPanelBack) return false;
  consume(event);
  ctx.onSubPanelBack();
  return true;
}

/** Empty-query Backspace or ArrowLeft closes the sub-panel first, then delegates to host. */
function handleEmptyQueryBackspace(event: KeydownEvent, ctx: CommandPaletteKeyDownContext): boolean {
  const isBackKey = event.key === "Backspace" || event.key === "ArrowLeft";
  if (!isBackKey || ctx.query.length > 0 || !hasNoModifier(event)) return false;
  if (ctx.hasSubPanel && ctx.onSubPanelBack) {
    consume(event);
    ctx.onSubPanelBack();
    return true;
  }
  if (event.key === "Backspace" && ctx.onBackspaceEmpty?.()) {
    consume(event);
    return true;
  }
  return false;
}

function handleTabAction(event: KeydownEvent, ctx: CommandPaletteKeyDownContext): boolean {
  if (event.key !== "Tab" || event.shiftKey || !hasNoModifier(event) || !ctx.onTabAction) return false;
  const targetEntry = ctx.activeEntry && ctx.activeEntry.entryType !== "url-clip" ? ctx.activeEntry : null;
  if (!ctx.onTabAction(targetEntry)) return false;
  consume(event);
  return true;
}

/** `Cmd/Ctrl+Shift+K` flips between hybrid semantic and exact keyword search. */
function handleSearchModeToggle(event: KeydownEvent, ctx: CommandPaletteKeyDownContext): boolean {
  const isToggleShortcut =
    (event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "k";
  if (!isToggleShortcut || !ctx.onSearchModeChange) return false;
  consume(event);
  ctx.onSearchModeChange(ctx.searchMode === SEMANTIC_SEARCH_MODES.byKey.Hybrid ? "keyword" : "hybrid");
  return true;
}

/** Enter opens; Shift+Enter opens in split pane; Alt+Enter opens in side peek; Cmd/Ctrl+Enter dispatches to ADE. */
function handleEnterKey(event: KeydownEvent, ctx: CommandPaletteKeyDownContext): boolean {
  if (event.key !== "Enter" || ctx.hasSubPanel) return false;
  const targetDoc = getEntryDocumentTarget(ctx.activeEntry, ctx.untitledLabel);
  if (!targetDoc) return false;
  if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && ctx.onOpenInSidePeek) {
    consume(event);
    ctx.onOpenChange(false);
    ctx.onOpenInSidePeek(targetDoc.documentId);
    return true;
  }
  if (event.shiftKey && hasNoModifier(event) && ctx.onOpenInSplit) {
    consume(event);
    ctx.onOpenChange(false);
    ctx.onOpenInSplit(targetDoc.documentId);
    return true;
  }
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && ctx.onDispatchAde) {
    consume(event);
    ctx.onOpenChange(false);
    ctx.onDispatchAde(targetDoc.documentId, targetDoc.title);
    return true;
  }
  return false;
}

export function handleCommandPaletteKeyDown(event: KeydownEvent, ctx: CommandPaletteKeyDownContext): void {
  if (isImeReactKeyEvent(event)) return;
  if (handleSubPanelEscape(event, ctx)) return;
  if (handleEmptyQueryBackspace(event, ctx)) return;
  if (ctx.hasSubPanel) return;
  if (handleTabAction(event, ctx)) return;
  if (handleSearchModeToggle(event, ctx)) return;
  handleEnterKey(event, ctx);
}
