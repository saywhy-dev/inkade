"use client";

import {
  cn,
  InkadePortal,
  useSkinScopeAttributes,
  type InkadePortalProps,
  type InkadeSkinScopeAttributes,
} from "@inkade/ui";
import type React from "react";
import { useEffect, useLayoutEffect, useState } from "react";

export type EditorPortalAnchor =
  | HTMLElement
  | Element
  | null
  | React.RefObject<HTMLElement | null>
  | undefined;

export interface EditorPortalProps
  extends Omit<InkadePortalProps, "anchor" | "children"> {
  readonly anchor?: EditorPortalAnchor;
  readonly children: React.ReactNode;
}

function toHtmlElement(node: Element | HTMLElement | null | undefined): HTMLElement | null {
  if (!node) return null;
  if (typeof HTMLElement !== "undefined" && node instanceof HTMLElement) {
    return node;
  }
  return node.parentElement;
}

function isRefObjectAnchor(
  anchor: EditorPortalAnchor,
): anchor is React.RefObject<HTMLElement | null> {
  return Boolean(anchor && typeof anchor === "object" && "current" in anchor);
}

function resolveAnchorElement(anchor: EditorPortalAnchor): HTMLElement | null {
  if (!anchor) return null;
  if (isRefObjectAnchor(anchor)) {
    return toHtmlElement(anchor.current);
  }
  return toHtmlElement(anchor);
}

/**
 * Resolves full Inkade skin/contrast/icon-pack/sepia/overlay scope attributes for a given editor DOM anchor.
 */
export function useEditorSkinScopeAttributes(
  anchor: EditorPortalAnchor,
  options?: { readonly overlay?: boolean | undefined; readonly paperSepia?: boolean | undefined },
): InkadeSkinScopeAttributes {
  const resolvedAnchor = resolveAnchorElement(anchor);
  return useSkinScopeAttributes({
    anchor: resolvedAnchor,
    overlay: options?.overlay,
    paperSepia: options?.paperSepia,
  });
}

/**
 * Unified editor portal backed by `@inkade/ui`'s `<InkadePortal>`, ensuring every
 * editor floating menu, popover, marquee overlay, and node meta portal inherits scoped
 * `data-skin`, `data-fixed-light`, `data-icon-pack`, `inkade-paper-sepia`, and `data-inkade-ui-overlay`.
 */
export function EditorPortal({
  anchor,
  paperSepia,
  className,
  children,
  ...rest
}: EditorPortalProps): React.ReactElement | null {
  const isRef = isRefObjectAnchor(anchor);
  const [refAnchorEl, setRefAnchorEl] = useState<HTMLElement | null>(() =>
    isRef ? toHtmlElement(anchor.current) : null,
  );

  useLayoutEffect(() => {
    if (!isRef) return;
    const next = toHtmlElement(anchor.current);
    setRefAnchorEl((prev) => (prev === next ? prev : next));
  }, [anchor, isRef]);

  // Parent container refs attach after child layout effects in the same commit; re-read post-commit.
  useEffect(() => {
    if (!isRef) return;
    const next = toHtmlElement(anchor.current);
    setRefAnchorEl((prev) => (prev === next ? prev : next));
  }, [anchor, isRef]);

  const resolvedAnchor: HTMLElement | null = isRef ? refAnchorEl : resolveAnchorElement(anchor);

  return (
    <InkadePortal
      {...rest}
      anchor={resolvedAnchor}
      className={cn("contents", className)}
      paperSepia={paperSepia}
    >
      {children}
    </InkadePortal>
  );
}
