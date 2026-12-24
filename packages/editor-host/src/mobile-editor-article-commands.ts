import { slugifyTitle } from "@inkade/core/pure";
import type {
  MobileCanvasSelectionState,
  MobileCanvasTrigger,
  MobileEditorCommand,
} from "@inkade/core/pure";
import {
  createEmptyArticleSelectionState,
  type ArticleEditorHandle,
  type ArticleTriggerInsertInput,
  type ExecuteArticleCommandOptions,
} from "@inkade/editor/article";

function blurDocumentActiveElement(): void {
  if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
}

export function executeArticleCommand(
  handle: ArticleEditorHandle | null,
  command: MobileEditorCommand,
  payload?: Readonly<Record<string, unknown>>,
  options?: ExecuteArticleCommandOptions,
): boolean {
  if (handle) {
    return handle.executeCommand(command, payload, options);
  }
  if (command === "focus") {
    return false;
  }
  if (command === "blur") {
    blurDocumentActiveElement();
    return true;
  }
  return false;
}

export function insertTextAtArticleTrigger(
  handle: ArticleEditorHandle | null,
  input: ArticleTriggerInsertInput,
): boolean {
  return handle ? handle.insertAtTrigger(input) : false;
}

export function readArticleSelectionState(
  handle: ArticleEditorHandle | null,
  isDirty: boolean,
): MobileCanvasSelectionState {
  return handle ? handle.getSelectionState(isDirty) : createEmptyArticleSelectionState(isDirty);
}

export function detectArticleTriggerFromHandle(
  handle: ArticleEditorHandle | null,
): MobileCanvasTrigger | null {
  return handle ? handle.detectActiveTrigger() : null;
}

/**
 * Scrolls to a heading by exact `id` (Read Mode `rehype-slug`) or by matching
 * slugified heading text in order (Edit Mode TipTap headings without DOM `id`s).
 */
export function scrollToHeadingInContainer(
  container: HTMLElement | null,
  headingId: string,
): boolean {
  const trimmed = headingId.trim();
  if (!trimmed) return false;

  const byId = typeof document !== "undefined" ? document.getElementById(trimmed) : null;
  if (byId && (!container || container.contains(byId))) {
    byId.scrollIntoView?.({ behavior: "smooth", block: "start" });
    return true;
  }

  if (!container) return false;
  const headings = container.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6");
  const seenSlugs = new Map<string, number>();

  for (const el of headings) {
    if (el.id === trimmed) {
      el.scrollIntoView?.({ behavior: "smooth", block: "start" });
      return true;
    }
    const baseSlug = slugifyTitle(el.textContent?.trim() || "section") || "section";
    const count = seenSlugs.get(baseSlug) ?? 0;
    seenSlugs.set(baseSlug, count + 1);
    const candidateSlug = count === 0 ? baseSlug : `${baseSlug}-${count}`;
    if (candidateSlug === trimmed) {
      el.scrollIntoView?.({ behavior: "smooth", block: "start" });
      return true;
    }
  }

  return false;
}
