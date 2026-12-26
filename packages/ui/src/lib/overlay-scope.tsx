"use client";

import { useSkin } from "@ctrl-ui/react/skin-provider";
import React, { useContext, useLayoutEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  getStackedPopupZStyle,
  INKADE_PAPER_ATTR,
  INKADE_PAPER_SEPIA_SCOPE_CLASS,
  INKADE_PAPER_SEPIA_SURFACE_CLASS,
  INKADE_UI_OVERLAY_ATTR,
  type InkadeElementRefOrTarget,
  InkadeIconPackScopeContext,
  InkadeModalDepthContext,
  InkadeOverlayAnchorContext,
  InkadePaperScopeContext,
  type InkadeResolvedPortalScope,
  type InkadeSkinScopeAttributes,
  InkadeSkinScopeContext,
  type InkadeSkinScopeValue,
  MODAL_ANCESTOR_SELECTOR,
  resolveElementTarget,
  type UseSkinScopeAttributesOptions,
} from "./overlay-scope-core.tsx";
import { cn } from "./utils.ts";

const DEFAULT_ICON_PACK_ID = "solar-linear";

/**
 * Reads a nested DOM override (`data-skin` / `data-icon-pack`) on the anchor's ancestor chain,
 * skipping this portal's own `<InkadeSkinBoundary>` element so dynamic switches read the fresh
 * React context value instead of a pre-commit stale DOM attribute.
 */
function readNestedBoundaryAttr(
  anchor: HTMLElement | null,
  attr: "data-skin" | "data-icon-pack",
  skinScopeCtx: InkadeSkinScopeValue | null,
): string | undefined {
  const el = anchor?.closest(`[${attr}]`) ?? null;
  if (!el) return undefined;
  const ownBoundary = skinScopeCtx?.boundaryRef?.current;
  const isOwnBoundary = ownBoundary
    ? el === ownBoundary
    : el.hasAttribute("data-inkade-skin-boundary");
  return isOwnBoundary ? undefined : (el.getAttribute(attr) ?? undefined);
}

export function useInkadePortalScope(
  options: UseSkinScopeAttributesOptions = {},
): InkadeResolvedPortalScope {
  const skin = useSkin();
  const iconPackScopeCtx = useContext(InkadeIconPackScopeContext);
  const skinScopeCtx = useContext(InkadeSkinScopeContext);
  const paperScopeCtx = useContext(InkadePaperScopeContext);
  const modalDepthCtx = useContext(InkadeModalDepthContext);
  const rootAnchorCtx = useContext(InkadeOverlayAnchorContext);

  const resolvedAnchor =
    resolveElementTarget(options.anchor) ?? rootAnchorCtx?.anchor ?? null;

  const anchorSkin = readNestedBoundaryAttr(resolvedAnchor, "data-skin", skinScopeCtx);
  const skinId = anchorSkin ?? skinScopeCtx?.skinId ?? (skin.id || undefined);

  const anchorFixedLightEl = resolvedAnchor?.closest('[data-fixed-light="true"]') ?? null;
  const fixedLight = Boolean(anchorFixedLightEl);

  const anchorIconPack = readNestedBoundaryAttr(resolvedAnchor, "data-icon-pack", skinScopeCtx);
  const iconPackId =
    anchorIconPack ?? skinScopeCtx?.iconPackId ?? iconPackScopeCtx ?? DEFAULT_ICON_PACK_ID;

  const paperSepia =
    options.paperSepia ??
    Boolean(
      paperScopeCtx ||
        resolvedAnchor?.closest(
          `.${INKADE_PAPER_SEPIA_SCOPE_CLASS}, .${INKADE_PAPER_SEPIA_SURFACE_CLASS}, [${INKADE_PAPER_ATTR}="sepia"]`,
        ),
    );

  const modalAncestorDepth = resolvedAnchor?.closest(MODAL_ANCESTOR_SELECTOR) ? 1 : 0;
  const modalDepth = Math.max(modalDepthCtx, modalAncestorDepth);

  const overlayEnabled = options.overlay ?? true;

  const scopeAttrs = useMemo<InkadeSkinScopeAttributes>(
    () => ({
      ...(skinId ? { "data-skin": skinId } : {}),
      ...(fixedLight ? { "data-fixed-light": "true" as const } : {}),
      ...(iconPackId ? { "data-icon-pack": iconPackId } : {}),
      ...(overlayEnabled ? { [INKADE_UI_OVERLAY_ATTR]: "true" as const } : {}),
      ...(paperSepia
        ? {
            [INKADE_PAPER_ATTR]: "sepia" as const,
            // Carry variable-only scope class so prose.css never paints unrounded square portal backgrounds;
            // keep the legacy marker class alongside it for downstream DOM scope queries.
            className: `${INKADE_PAPER_SEPIA_SCOPE_CLASS} ${INKADE_PAPER_SEPIA_SURFACE_CLASS}`,
          }
        : {}),
    }),
    [fixedLight, iconPackId, overlayEnabled, paperSepia, skinId],
  );

  const popupZStyle = useMemo<React.CSSProperties | undefined>(
    () => getStackedPopupZStyle(modalDepth),
    [modalDepth],
  );

  return {
    skinId,
    fixedLight,
    iconPackId,
    paperSepia,
    modalDepth,
    scopeAttrs,
    popupZStyle,
  };
}

/**
 * Returns DOM-safe skin scope attributes (`data-skin`, `data-fixed-light`, `data-icon-pack`,
 * `data-paper="sepia"`, `data-inkade-ui-overlay`, and variable-only sepia scope classes) so portaled or
 * floating surfaces outside `<InkadeSkinBoundary>` keep full skin, contrast, icon pack, sepia,
 * and Escape/outside-dismissal contracts intact without painting unrounded portal backdrops.
 */
export function useSkinScopeAttributes(
  options?: UseSkinScopeAttributesOptions,
): InkadeSkinScopeAttributes {
  return useInkadePortalScope(options).scopeAttrs;
}

export interface InkadePortalProps {
  readonly children: React.ReactNode;
  readonly container?: InkadeElementRefOrTarget;
  readonly anchor?: InkadeElementRefOrTarget;
  readonly paperSepia?: boolean | undefined;
  readonly overlay?: boolean | undefined;
  readonly surface?: "floating" | "modal" | undefined;
  readonly className?: string | undefined;
  readonly style?: React.CSSProperties | undefined;
  readonly testId?: string | undefined;
  readonly role?: React.AriaRole | undefined;
  readonly "aria-label"?: string | undefined;
  readonly "data-inkade-overlay-owner"?: string | undefined;
  readonly "data-popup-kind"?: string | undefined;
  readonly ref?: React.Ref<HTMLDivElement> | undefined;
}

/**
 * Unified portal wrapper that mounts overlays inside `container` (defaulting to `document.body`)
 * while propagating Inkade skin/icon-pack/fixed-light/sepia/overlay scope and modal-safe `--z-popup`.
 */
export function InkadePortal({
  children,
  container,
  anchor,
  paperSepia,
  overlay = true,
  surface = "floating",
  className,
  style,
  testId,
  role,
  "aria-label": ariaLabel,
  "data-inkade-overlay-owner": overlayOwner,
  "data-popup-kind": popupKind,
  ref,
}: InkadePortalProps): React.ReactElement | null {
  const { scopeAttrs, popupZStyle } = useInkadePortalScope({
    anchor,
    paperSepia,
    overlay,
  });
  const [mountedTarget, setMountedTarget] = useState<HTMLElement | null>(() => {
    if (typeof document === "undefined") return null;
    return resolveElementTarget(container) ?? document.body;
  });

  useLayoutEffect(() => {
    if (typeof document === "undefined") return;
    const target = resolveElementTarget(container) ?? document.body;
    setMountedTarget((prev) => (prev === target ? prev : target));
  }, [container]);

  if (!mountedTarget) return null;

  const { className: sepiaClassName, ...dataAttrs } = scopeAttrs;
  const mergedStyle: React.CSSProperties | undefined =
    surface !== "modal" && popupZStyle
      ? { ...popupZStyle, ...style }
      : style;

  return createPortal(
    <div
      {...dataAttrs}
      aria-label={ariaLabel}
      className={cn(sepiaClassName, className)}
      data-inkade-overlay-owner={overlayOwner}
      data-inkade-portal="true"
      data-popup-kind={popupKind}
      data-surface={surface}
      data-testid={testId}
      ref={ref}
      role={role}
      style={mergedStyle}
    >
      {children}
    </div>,
    mountedTarget,
  );
}
