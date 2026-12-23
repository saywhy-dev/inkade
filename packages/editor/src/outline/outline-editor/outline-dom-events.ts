import {
  asOutlineNodeId,
  parseIndentedMarkdownToOutlineEntries,
  parseOutlineBlockDeepLink,
  TRIGGER_KINDS,
} from "@inkade/core/pure";
import { Fragment } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import type React from "react";
import { parseInternalDocHref } from "../../reader/article-reader/reader-utils.ts";
import {
  createClientTempNodeId,
  isMultiLineOutlinePaste,
  parsedEntriesToProseMirrorItems,
} from "../outline-diff-ops.ts";
import { getOutlineItemAttrs, outlineSchema } from "../outline-schema.ts";
import { findEnclosingOutlineItem, findNoteInItem, getChildOutlineItems } from "./pm-helpers.ts";
import type { ActiveTrigger, HoverPreviewState, OutlineLatestState, OutlineTriggerItem } from "./types.ts";

export function handleOutlinePaste(
  view: EditorView,
  event: ClipboardEvent,
  latestRef: React.RefObject<OutlineLatestState>,
  scheduleFlush: (immediate?: boolean) => void,
): boolean {
  if (latestRef.current.readOnly) return false;
  const plain = event.clipboardData?.getData("text/plain") ?? "";
  if (!isMultiLineOutlinePaste(plain)) return false;

  const entries = parseIndentedMarkdownToOutlineEntries(plain);
  if (entries.length === 0) return false;

  const pmItems = parsedEntriesToProseMirrorItems(entries, outlineSchema);
  if (pmItems.length === 0) return false;

  event.preventDefault();
  const info = findEnclosingOutlineItem(view.state.selection.$from);
  if (!info) return false;

  const currentEmpty =
    info.item.child(0).textContent.trim().length === 0 &&
    getChildOutlineItems(info.item).length === 0 &&
    !findNoteInItem(info.item, info.itemPos);

  let tr = view.state.tr;
  if (currentEmpty && pmItems[0]) {
    const first = pmItems[0];
    const replaced = first.type.create(
      {
        ...first.attrs,
        nodeId: getOutlineItemAttrs(info.item.attrs).nodeId ?? createClientTempNodeId(),
      },
      first.content,
    );
    tr = tr.replaceWith(
      info.itemPos,
      info.itemPos + info.item.nodeSize,
      Fragment.fromArray([replaced, ...pmItems.slice(1)]),
    );
  } else {
    tr = tr.insert(info.itemPos + info.item.nodeSize, Fragment.fromArray(pmItems));
  }

  view.dispatch(tr);
  scheduleFlush(true);
  return true;
}

interface OutlineClickRule {
  readonly attr: string;
  readonly handle: (value: string, event: MouseEvent, latest: OutlineLatestState) => boolean;
}

const OUTLINE_CLICK_RULES: readonly OutlineClickRule[] = [
  {
    attr: "data-outline-tag",
    handle: (tag, event, latest) => {
      if (!latest.onClickTag) return false;
      event.preventDefault();
      latest.onClickTag(tag);
      return true;
    },
  },
  {
    attr: "data-wikilink",
    handle: (docKey, event, latest) => {
      if (!latest.onOpenDocument) return false;
      event.preventDefault();
      latest.onOpenDocument(docKey);
      return true;
    },
  },
  {
    attr: "data-block-ref",
    handle: (rawRefId, event, latest) => {
      const refId = asOutlineNodeId(rawRefId);
      if (latest.activeById.has(refId)) {
        event.preventDefault();
        latest.setFocusRootId(refId);
        return true;
      }
      if (latest.onOpenMirroredSource) {
        event.preventDefault();
        latest.onOpenMirroredSource(refId);
        return true;
      }
      return false;
    },
  },
  {
    attr: "data-inkade-pdf-citation",
    handle: (uri, event, latest) => {
      if (!latest.onOpenPdfCitation) return false;
      event.preventDefault();
      latest.onOpenPdfCitation(uri);
      return true;
    },
  },
  {
    attr: "data-inkade-doc-block",
    handle: (uri, event, latest) => {
      event.preventDefault();
      if (latest.onOpenBlockDeepLink) {
        latest.onOpenBlockDeepLink(uri);
        return true;
      }
      const parsed = parseOutlineBlockDeepLink(uri);
      if (parsed && latest.onOpenDocument) {
        latest.onOpenDocument(parsed.docId);
        return true;
      }
      return false;
    },
  },
  {
    attr: "data-external-url",
    handle: (url, event, latest) => {
      const matchedDocId = parseInternalDocHref(url);
      if (matchedDocId && latest.onOpenDocument) {
        event.preventDefault();
        latest.onOpenDocument(matchedDocId);
        return true;
      }
      if (event.metaKey || event.ctrlKey || latest.readOnly) {
        event.preventDefault();
        window.open(url, "_blank", "noopener,noreferrer");
        return true;
      }
      return false;
    },
  },
];

export function handleOutlineClick(
  event: MouseEvent,
  latestRef: React.RefObject<OutlineLatestState>,
): boolean {
  const target = event.target;
  if (!(target instanceof Element)) return false;

  for (const rule of OUTLINE_CLICK_RULES) {
    const el = target.closest(`[${rule.attr}]`);
    const value = el?.getAttribute(rule.attr);
    if (value && rule.handle(value, event, latestRef.current)) {
      return true;
    }
  }
  return false;
}

const HOVER_PREVIEW_RULES: ReadonlyArray<{
  readonly attr: string;
  readonly kind: HoverPreviewState["kind"];
}> = [
  { attr: "data-wikilink", kind: TRIGGER_KINDS.byKey.Wikilink },
  { attr: "data-block-ref", kind: TRIGGER_KINDS.byKey.Blockref },
];

export function handleOutlineTriggerKeyDown(params: {
  readonly view: EditorView;
  readonly event: KeyboardEvent;
  readonly activeTriggerRef: React.RefObject<ActiveTrigger | null>;
  readonly triggerSelectionRef: React.RefObject<{
    readonly items: readonly OutlineTriggerItem[];
    readonly index: number;
    readonly apply: (itemIndex: number) => void;
  }>;
  readonly setTriggerIndex: React.Dispatch<React.SetStateAction<number>>;
  readonly setActiveTrigger: React.Dispatch<React.SetStateAction<ActiveTrigger | null>>;
}): boolean {
  const { view, event, activeTriggerRef, triggerSelectionRef, setTriggerIndex, setActiveTrigger } = params;
  if (view.composing || event.isComposing || event.keyCode === 229 || !activeTriggerRef.current) {
    return false;
  }
  const { items, index, apply } = triggerSelectionRef.current;
  if (event.key === "ArrowDown" && items.length > 0) {
    event.preventDefault();
    setTriggerIndex((prev) => (prev + 1) % items.length);
    return true;
  }
  if (event.key === "ArrowUp" && items.length > 0) {
    event.preventDefault();
    setTriggerIndex((prev) => (prev - 1 + items.length) % items.length);
    return true;
  }
  if ((event.key === "Enter" || event.key === "Tab") && items.length > 0) {
    event.preventDefault();
    apply(Math.min(index, items.length - 1));
    return true;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    setActiveTrigger(null);
    return true;
  }
  return false;
}

export function resolveOutlineHoverPreview(target: EventTarget | null): HoverPreviewState | null {
  if (!(target instanceof Element)) return null;
  for (const rule of HOVER_PREVIEW_RULES) {
    const el = target.closest(`[${rule.attr}]`);
    const value = el?.getAttribute(rule.attr);
    if (el && value) {
      return { kind: rule.kind, target: value, rect: el.getBoundingClientRect() };
    }
  }
  return null;
}
