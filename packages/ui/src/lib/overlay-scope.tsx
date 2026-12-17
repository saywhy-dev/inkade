"use client";

import { useSkin } from "@ctrl-ui/react/skin-provider";
import React, {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { isFixedLightInkadeSkin, isInkadeSkinId } from "../control-ui/skin-ids.ts";
import { useIconPack } from "../icons/context.tsx";
import { cn } from "./utils.ts";

export const INKADE_UI_OVERLAY_ATTR = "data-inkade-ui-overlay";

export interface InkadeSkinScopeValue {
  readonly skinId: string;
  readonly fixedLight: boolean;
  readonly iconPackId: string;
}

export const InkadeSkinScopeContext = createContext<InkadeSkinScopeValue | null>(null);
export const DEFAULT_COLLISION_PADDING = 12;

const InkadePaperScopeContext = createContext<boolean>(false);
export const InkadeModalDepthContext = createContext<number>(0);

export interface InkadeOverlayAnchorContextValue {
  readonly anchor: HTMLElement | null;
  readonly setAnchor: (el: HTMLElement | null) => void;
}

const InkadeOverlayAnchorContext = createContext<InkadeOverlayAnchorContextValue | null>(
  null,
);

export function InkadeOverlayAnchorProvider({
  anchor: explicitAnchor,
  children,
}: {
  readonly anchor?: InkadeElementRefOrTarget;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const parentCtx = useContext(InkadeOverlayAnchorContext);
  const [triggerAnchor, setTriggerAnchor] = useState<HTMLElement | null>(null);
  const resolvedExplicitAnchor = resolveElementTarget(explicitAnchor);
  const anchor = resolvedExplicitAnchor ?? triggerAnchor ?? parentCtx?.anchor ?? null;
  const value = useMemo(() => ({ anchor, setAnchor: setTriggerAnchor }), [anchor]);
  return <InkadeOverlayAnchorContext value={value}>{children}</InkadeOverlayAnchorContext>;
}

/**
 * Attaches an element callback ref to register an overlay trigger/anchor with the enclosing
 * `InkadeOverlayAnchorProvider`, allowing portaled popups/dialogs to inherit ancestor DOM scope
 * (`inkade-paper-sepia`, `data-skin`, modal depth) automatically even without an explicit `anchor`.
 */
export function useRegisterOverlayTriggerRef<T extends HTMLElement = HTMLElement>(
  forwardedRef?: React.Ref<T>,
): React.RefCallback<T> {
  const anchorCtx = useContext(InkadeOverlayAnchorContext);
  const setAnchor = anchorCtx?.setAnchor;
  return useCallback(
    (node: T | null) => {
      setAnchor?.(node);
      if (!forwardedRef) return;
      if (typeof forwardedRef === "function") {
        forwardedRef(node);
      } else {
        forwardedRef.current = node;
      }
    },
    [forwardedRef, setAnchor],
  );
}

export function InkadePaperScopeProvider({
  sepia = true,
  children,
}: {
  readonly sepia?: boolean | undefined;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const inherited = useContext(InkadePaperScopeContext);
  return (
    <InkadePaperScopeContext value={sepia || inherited}>{children}</InkadePaperScopeContext>
  );
}

export type InkadeElementRefOrTarget =
  | HTMLElement
  | null
  | React.RefObject<HTMLElement | null>
  | undefined;

function resolveElementTarget(target: InkadeElementRefOrTarget): HTMLElement | null {
  if (!target) return null;
  if (typeof HTMLElement !== "undefined" && target instanceof HTMLElement) {
    return target;
  }
  if (typeof Element !== "undefined" && target instanceof Element) {
    return target;
  }
  if (typeof target === "object" && "current" in target) {
    return target.current;
  }
  return null;
}

export interface UseSkinScopeAttributesOptions {
  readonly anchor?: InkadeElementRefOrTarget;
  readonly paperSepia?: boolean | undefined;
  readonly overlay?: boolean | undefined;
}

export interface InkadeSkinScopeAttributes {
  readonly "data-skin"?: string | undefined;
  readonly "data-fixed-light"?: "true" | undefined;
  readonly "data-icon-pack"?: string | undefined;
  readonly "data-inkade-ui-overlay"?: "true" | undefined;
  readonly className?: string | undefined;
}

export interface InkadeResolvedPortalScope {
  readonly skinId: string | undefined;
  readonly fixedLight: boolean;
  readonly iconPackId: string | undefined;
  readonly paperSepia: boolean;
  readonly modalDepth: number;
  readonly scopeAttrs: InkadeSkinScopeAttributes;
  readonly popupZStyle: React.CSSProperties | undefined;
}

const MODAL_ANCESTOR_SELECTOR = '[data-surface="modal"], [role="dialog"], [role="alertdialog"]';
const MODAL_Z_STRIDE = 10;

export function getStackedModalZIndices(
  modalDepth: number,
): { readonly backdropZIndex: number; readonly modalZIndex: number } | undefined {
  if (modalDepth <= 0) return undefined;
  return {
    backdropZIndex: 78 + modalDepth * MODAL_Z_STRIDE,
    modalZIndex: 80 + modalDepth * MODAL_Z_STRIDE,
  };
}

export function getStackedTooltipZStyle(modalDepth: number): React.CSSProperties | undefined {
  if (modalDepth <= 0) return undefined;
  return {
    "--z-tooltip": `max(var(--z-tooltip), ${95 + modalDepth * MODAL_Z_STRIDE})`,
  } as React.CSSProperties;
}

export interface InkadeSplitPortalScopeAttrs {
  readonly sepiaClassName: string | undefined;
  readonly dataAttrs: Omit<InkadeSkinScopeAttributes, "className">;
  readonly portalProps: Omit<InkadeSkinScopeAttributes, "data-inkade-ui-overlay">;
}

/**
 * Splits `useInkadePortalScope().scopeAttrs` into portal-root props (without `data-inkade-ui-overlay`,
 * since Base UI portals span backdrop + surface) and surface `dataAttrs` + `sepiaClassName`.
 */
export function splitInkadePortalScopeAttrs(
  scopeAttrs: InkadeSkinScopeAttributes,
): InkadeSplitPortalScopeAttrs {
  const { className: sepiaClassName, ...dataAttrs } = scopeAttrs;
  const { "data-inkade-ui-overlay": _overlayAttr, ...portalDataAttrs } = dataAttrs;
  return {
    sepiaClassName,
    dataAttrs,
    portalProps: {
      ...portalDataAttrs,
      ...(sepiaClassName ? { className: sepiaClassName } : {}),
    },
  };
}

export function resolveStackedModalStyles(
  modalDepth: number,
  style: React.CSSProperties | undefined,
  backdropBaseStyle: React.CSSProperties | undefined,
): {
  readonly backdropStyle: React.CSSProperties | undefined;
  readonly popupStyle: React.CSSProperties | undefined;
} {
  const stackedZ = getStackedModalZIndices(modalDepth);
  return {
    backdropStyle: stackedZ
      ? { ...backdropBaseStyle, zIndex: stackedZ.backdropZIndex }
      : backdropBaseStyle,
    popupStyle: stackedZ ? { zIndex: stackedZ.modalZIndex, ...style } : style,
  };
}

export function useInkadePortalScope(
  options: UseSkinScopeAttributesOptions = {},
): InkadeResolvedPortalScope {
  const skin = useSkin();
  const { packId } = useIconPack();
  const skinScopeCtx = useContext(InkadeSkinScopeContext);
  const paperScopeCtx = useContext(InkadePaperScopeContext);
  const modalDepthCtx = useContext(InkadeModalDepthContext);
  const rootAnchorCtx = useContext(InkadeOverlayAnchorContext);

  const resolvedAnchor =
    resolveElementTarget(options.anchor) ?? rootAnchorCtx?.anchor ?? null;

  const anchorSkin = resolvedAnchor?.closest("[data-skin]")?.getAttribute("data-skin") ?? undefined;
  const skinId = anchorSkin ?? skinScopeCtx?.skinId ?? (skin.id || undefined);

  const anchorFixedLightEl = resolvedAnchor?.closest('[data-fixed-light="true"]') ?? null;
  const fixedLight = Boolean(
    anchorFixedLightEl ||
      skinScopeCtx?.fixedLight ||
      (skinId && isInkadeSkinId(skinId) && isFixedLightInkadeSkin(skinId)),
  );

  const anchorIconPack =
    resolvedAnchor?.closest("[data-icon-pack]")?.getAttribute("data-icon-pack") ?? undefined;
  const iconPackId = anchorIconPack ?? skinScopeCtx?.iconPackId ?? packId ?? undefined;

  const paperSepia =
    options.paperSepia ??
    Boolean(paperScopeCtx || resolvedAnchor?.closest('.inkade-paper-sepia, [data-paper="sepia"]'));

  const modalAncestorDepth = resolvedAnchor?.closest(MODAL_ANCESTOR_SELECTOR) ? 1 : 0;
  const modalDepth = Math.max(modalDepthCtx, modalAncestorDepth);

  const overlayEnabled = options.overlay ?? true;

  const scopeAttrs = useMemo<InkadeSkinScopeAttributes>(
    () => ({
      ...(skinId ? { "data-skin": skinId } : {}),
      ...(fixedLight ? { "data-fixed-light": "true" as const } : {}),
      ...(iconPackId ? { "data-icon-pack": iconPackId } : {}),
      ...(overlayEnabled ? { [INKADE_UI_OVERLAY_ATTR]: "true" as const } : {}),
      ...(paperSepia ? { className: "inkade-paper-sepia" } : {}),
    }),
    [fixedLight, iconPackId, overlayEnabled, paperSepia, skinId],
  );

  const popupZStyle = useMemo<React.CSSProperties | undefined>(
    () =>
      modalDepth > 0
        ? ({
            "--z-popup": `calc(var(--z-modal) + ${(modalDepth - 1) * MODAL_Z_STRIDE + 1})`,
          } as React.CSSProperties)
        : undefined,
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
 * `data-inkade-ui-overlay`, and conditional `className="inkade-paper-sepia"`) so portaled or
 * floating surfaces outside `<InkadeSkinBoundary>` keep full skin, contrast, icon pack, sepia,
 * and Escape/outside-dismissal contracts intact.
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

const INKADE_OVERLAY_ANCESTOR_SELECTOR = [
  `[${INKADE_UI_OVERLAY_ATTR}="true"]`,
  '[data-inkade-portal="true"]',
  '[data-control-family="popup"]:not([data-slot="trigger"]):not([data-popup-part="backdrop"]):not([data-slot="backdrop"])',
  '[role="menu"]',
  '[role="listbox"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
].join(", ");

/**
 * Returns true when `node` (e.g. a blur `relatedTarget` or pointerdown target) resides inside an
 * active Inkade or Control UI overlay/portal surface so inline forms never treat clicking a portaled
 * Select/Menu/Suggestion list as an outside blur.
 */
export function isInsideInkadeOverlay(
  node: EventTarget | Node | null | undefined,
): boolean {
  if (!node || typeof Element === "undefined") return false;
  const element =
    node instanceof Element
      ? node
      : typeof Node !== "undefined" && node instanceof Node
        ? node.parentElement
        : null;
  if (!element) return false;
  const match = element.closest(INKADE_OVERLAY_ANCESTOR_SELECTOR);
  if (!match) return false;
  if (
    match.hasAttribute("hidden") ||
    match.hasAttribute("data-closed") ||
    match.hasAttribute("data-ending-style")
  ) {
    return false;
  }
  return true;
}
