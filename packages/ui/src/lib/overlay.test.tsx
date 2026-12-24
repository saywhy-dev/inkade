import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import type React from "react";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SkinProvider } from "@ctrl-ui/react/skin-provider";
import {
  AlertDialog,
  AlertDialogPopup,
  CommandDialog,
  CommandInput,
  CommandList,
  ConfirmActionDialog,
  ContextMenu,
  ContextMenuItem,
  ContextMenuPopup,
  ContextMenuTrigger,
  createInkadeSkin,
  Dialog,
  DialogPopup,
  Drawer,
  DrawerPanel,
  DrawerPopup,
  InkadeOverlayAnchorProvider,
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
  ContextMenuCheckboxItem,
  Popover,
  PopoverPopup,
  PreviewCard,
  PreviewCardPopup,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  ToastProvider,
  toastManager,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../index.ts";
import { IconPackProvider, loadIconPack } from "../icons/packs.tsx";
import { Autocomplete, AutocompleteItem, AutocompleteList, AutocompletePopup } from "../primitives/autocomplete.tsx";
import { hasActiveOverlayInDom, hasActivePopupMenuInDom } from "./shortcuts.ts";
import {
  InkadePaperScopeProvider,
  InkadePortal,
  isInsideInkadeOverlay,
  useOverlayDismiss,
  useSkinScopeAttributes,
} from "./overlay.ts";
import {
  getStackedModalZIndices,
  INKADE_PAPER_ATTR,
  INKADE_PAPER_SEPIA_SCOPE_CLASS,
  INKADE_PAPER_SEPIA_SURFACE_CLASS,
} from "./overlay-scope-core.tsx";

describe("useOverlayDismiss", () => {
  let dom: JSDOM;
  let activeRoot: Root | null = null;
  const previousGlobals: Record<string, unknown> = {};
  const pendingRafTimers = new Set<number>();

  beforeEach(() => {
    dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "http://localhost/",
    });
    if (!("getAnimations" in dom.window.Element.prototype)) {
      Object.defineProperty(dom.window.Element.prototype, "getAnimations", {
        value: () => [],
        configurable: true,
      });
    }
    const globals: Record<string, unknown> = {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      Node: dom.window.Node,
      Element: dom.window.Element,
      HTMLElement: dom.window.HTMLElement,
      SVGElement: dom.window.SVGElement,
      MutationObserver: dom.window.MutationObserver,
      DOMRect: class MockDomRect {
        x: number;
        y: number;
        width: number;
        height: number;
        top: number;
        left: number;
        right: number;
        bottom: number;
        constructor(x = 0, y = 0, width = 0, height = 0) {
          this.x = x;
          this.y = y;
          this.width = width;
          this.height = height;
          this.top = y;
          this.left = x;
          this.right = x + width;
          this.bottom = y + height;
        }
        static fromRect(rect?: { x?: number; y?: number; width?: number; height?: number }): MockDomRect {
          return new MockDomRect(rect?.x ?? 0, rect?.y ?? 0, rect?.width ?? 0, rect?.height ?? 0);
        }
        toJSON() {
          return {
            x: this.x,
            y: this.y,
            width: this.width,
            height: this.height,
            top: this.top,
            left: this.left,
            right: this.right,
            bottom: this.bottom,
          };
        }
      },
      ResizeObserver: class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
      MouseEvent: dom.window.MouseEvent,
      KeyboardEvent: dom.window.KeyboardEvent,
      Event: dom.window.Event,
      getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        const id = dom.window.setTimeout(() => {
          pendingRafTimers.delete(id);
          cb(Date.now());
        }, 0);
        pendingRafTimers.add(id);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        pendingRafTimers.delete(id);
        dom.window.clearTimeout(id);
      },
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
      previousGlobals[key] = (globalThis as Record<string, unknown>)[key];
      (globalThis as Record<string, unknown>)[key] = value;
    }
  });

  afterEach(async () => {
    for (const id of pendingRafTimers) {
      dom.window.clearTimeout(id);
    }
    pendingRafTimers.clear();
    if (activeRoot) {
      await act(async () => {
        activeRoot?.unmount();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      activeRoot = null;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    dom.window.close();
    for (const [key, value] of Object.entries(previousGlobals)) {
      (globalThis as Record<string, unknown>)[key] = value;
    }
  });

  it("ignores clicks and Escape inside nested Base UI popups while still stopping Escape propagation when closing itself", () => {
    const container = dom.window.document.getElementById("root") as HTMLElement;
    activeRoot = createRoot(container);
    let closeCount = 0;

    function Probe({ showNestedPopup }: { readonly showNestedPopup: boolean }): React.ReactElement {
      const surfaceRef = useRef<HTMLDivElement | null>(null);
      useOverlayDismiss({
        open: true,
        onClose: () => {
          closeCount += 1;
        },
        surfaceRef,
      });
      return (
        <div>
          <div data-testid="outer-surface" ref={surfaceRef}>
            Outer Overlay
          </div>
          {showNestedPopup ? (
            <div data-control-family="popup" data-testid="nested-popup" role="listbox">
              <button data-testid="nested-option" type="button">
                Nested Option
              </button>
            </div>
          ) : null}
          <div data-control-family="popup" data-slot="backdrop" data-testid="backdrop-el" />
          <div data-testid="outside-el">Outside</div>
        </div>
      );
    }

    act(() => {
      activeRoot!.render(<Probe showNestedPopup={true} />);
    });

    const nestedOption = dom.window.document.querySelector('[data-testid="nested-option"]')!;
    act(() => {
      nestedOption.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true, cancelable: true }));
    });
    expect(closeCount).toBe(0);

    let outerKeydownSeen = 0;
    const onParentEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") outerKeydownSeen += 1;
    };
    dom.window.document.addEventListener("keydown", onParentEscape);

    act(() => {
      dom.window.document.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(closeCount).toBe(0);
    expect(outerKeydownSeen).toBe(1);

    act(() => {
      activeRoot!.render(<Probe showNestedPopup={false} />);
    });

    act(() => {
      dom.window.document.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(closeCount).toBe(1);
    expect(outerKeydownSeen).toBe(1);

    const backdrop = dom.window.document.querySelector('[data-testid="backdrop-el"]')!;
    act(() => {
      backdrop.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true, cancelable: true }));
    });
    expect(closeCount).toBe(2);

    dom.window.document.removeEventListener("keydown", onParentEscape);
  });

  it("ignores passive toast/tooltip/hover-card/preview-card popups when deciding Escape and outside dismissal", () => {
    const container = dom.window.document.getElementById("root") as HTMLElement;
    activeRoot = createRoot(container);
    let closeCount = 0;

    function Probe(): React.ReactElement {
      const surfaceRef = useRef<HTMLDivElement | null>(null);
      useOverlayDismiss({
        open: true,
        onClose: () => {
          closeCount += 1;
        },
        surfaceRef,
      });
      return (
        <div>
          <div data-testid="outer-surface" ref={surfaceRef}>
            Outer Overlay
          </div>
          <div
            data-control-family="popup"
            data-popup-kind="tooltip"
            data-testid="passive-tooltip"
            role="dialog"
          >
            Passive Tooltip
          </div>
          <div
            data-control-family="popup"
            data-popup-kind="hover-card"
            data-testid="passive-hover-card"
            role="listbox"
          >
            Passive Hover Card
          </div>
        </div>
      );
    }

    act(() => {
      activeRoot!.render(<Probe />);
    });

    act(() => {
      dom.window.document.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(closeCount).toBe(1);

    const tooltip = dom.window.document.querySelector('[data-testid="passive-tooltip"]')!;
    act(() => {
      tooltip.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true, cancelable: true }));
    });
    expect(closeCount).toBe(2);

    act(() => {
      dom.window.document.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(closeCount).toBe(3);
  });

  it("propagates data-skin, data-icon-pack, data-inkade-ui-overlay, inkade-paper-sepia, and modal-safe z-index through InkadePortal, useSkinScopeAttributes, and all Control UI overlay adapters", async () => {
    await loadIconPack("lucide");
    const container = dom.window.document.getElementById("root") as HTMLElement;
    activeRoot = createRoot(container);
    const linearSkin = createInkadeSkin({ id: "linear" });
    let capturedAttrs: Record<string, unknown> = {};

    function ScopeReader(): React.ReactElement {
      capturedAttrs = { ...useSkinScopeAttributes() };
      return <div data-testid="scope-reader" {...capturedAttrs} />;
    }

    act(() => {
      activeRoot!.render(
        <IconPackProvider packId="lucide">
          <SkinProvider skin={linearSkin}>
            <InkadePaperScopeProvider>
              <ScopeReader />
              <InkadePortal testId="inkade-portal-el">
                <span>Portaled Child</span>
              </InkadePortal>
              <ToastProvider>
                <div />
              </ToastProvider>
              <Dialog open>
                <DialogPopup data-testid="adapter-dialog">
                  <Popover open>
                    <PopoverPopup data-testid="adapter-popover">Nested Popover</PopoverPopup>
                  </Popover>
                  <Select defaultValue="a" open>
                    <SelectTrigger aria-label="Pick item">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup data-testid="adapter-select">
                      <SelectItem value="a">A</SelectItem>
                    </SelectPopup>
                  </Select>
                </DialogPopup>
              </Dialog>
              <AlertDialog open>
                <AlertDialogPopup data-testid="adapter-alert">Alert</AlertDialogPopup>
              </AlertDialog>
              <Drawer open position="right">
                <DrawerPopup data-inkade-overlay-owner="side-peek-drawer" data-testid="adapter-drawer">
                  <DrawerPanel data-testid="drawer-panel-visible" scroll="visible">
                    Body
                  </DrawerPanel>
                </DrawerPopup>
              </Drawer>
              <Menu open>
                <MenuPopup data-testid="adapter-menu">
                  <MenuItem>Item</MenuItem>
                  <MenuCheckboxItem checked data-testid="menu-checkbox-item">
                    Show details
                  </MenuCheckboxItem>
                </MenuPopup>
              </Menu>
              <ContextMenu open>
                <ContextMenuTrigger>Trigger</ContextMenuTrigger>
                <ContextMenuPopup data-testid="adapter-context-menu">
                  <ContextMenuItem>Action</ContextMenuItem>
                  <ContextMenuCheckboxItem checked data-testid="context-menu-checkbox-item">
                    Pinned
                  </ContextMenuCheckboxItem>
                </ContextMenuPopup>
              </ContextMenu>
              <CommandDialog open>
                <CommandInput />
                <CommandList />
              </CommandDialog>
              <TooltipProvider>
                <Tooltip open>
                  <TooltipTrigger>Hover</TooltipTrigger>
                  <TooltipContent data-testid="adapter-tooltip">Hint</TooltipContent>
                </Tooltip>
              </TooltipProvider>
              <PreviewCard open>
                <PreviewCardPopup data-testid="adapter-preview">Preview</PreviewCardPopup>
              </PreviewCard>
              <Autocomplete items={["alpha"]} open>
                <AutocompletePopup data-testid="adapter-autocomplete">
                  <AutocompleteList>
                    <AutocompleteItem value="alpha">alpha</AutocompleteItem>
                  </AutocompleteList>
                </AutocompletePopup>
              </Autocomplete>
            </InkadePaperScopeProvider>
          </SkinProvider>
        </IconPackProvider>,
      );
    });

    expect(capturedAttrs).toEqual({
      "data-skin": "linear",
      "data-icon-pack": "lucide",
      "data-paper": "sepia",
      "data-inkade-ui-overlay": "true",
      className: `${INKADE_PAPER_SEPIA_SCOPE_CLASS} ${INKADE_PAPER_SEPIA_SURFACE_CLASS}`,
    });

    const expectedOverlays = [
      "inkade-portal-el",
      "adapter-dialog",
      "adapter-popover",
      "adapter-select",
      "adapter-alert",
      "adapter-drawer",
      "adapter-menu",
      "adapter-context-menu",
      "adapter-tooltip",
      "adapter-preview",
      "adapter-autocomplete",
    ];
    for (const id of expectedOverlays) {
      const node = dom.window.document.querySelector(`[data-testid="${id}"]`);
      expect(node).not.toBeNull();
      expect(node?.getAttribute("data-skin")).toBe("linear");
      expect(node?.getAttribute("data-fixed-light")).toBeNull();
      expect(node?.getAttribute("data-icon-pack")).toBe("lucide");
      expect(node?.getAttribute(INKADE_PAPER_ATTR)).toBe("sepia");
      expect(node?.getAttribute("data-inkade-ui-overlay")).toBe("true");
      expect(node?.classList.contains(INKADE_PAPER_SEPIA_SCOPE_CLASS)).toBe(true);
      expect(node?.classList.contains(INKADE_PAPER_SEPIA_SURFACE_CLASS)).toBe(true);
    }

    // Toast viewport must carry full scope attributes too (and never count as active popup menu)
    const toastViewport = dom.window.document.querySelector('[data-popup-kind="toast"][data-slot="viewport"]');
    expect(toastViewport?.getAttribute("data-skin")).toBe("linear");
    expect(toastViewport?.getAttribute("data-fixed-light")).toBeNull();
    expect(toastViewport?.getAttribute("data-icon-pack")).toBe("lucide");
    expect(toastViewport?.getAttribute(INKADE_PAPER_ATTR)).toBe("sepia");
    expect(toastViewport?.classList.contains(INKADE_PAPER_SEPIA_SCOPE_CLASS)).toBe(true);
    expect(toastViewport?.classList.contains(INKADE_PAPER_SEPIA_SURFACE_CLASS)).toBe(true);
    toastManager.close("non-existent");

    // CommandDialog delegates to adapted DialogPopup so [cmdk-root] sits inside scoped dialog surface
    const cmdRoot = dom.window.document.querySelector("[cmdk-root]");
    expect(cmdRoot?.closest('[data-popup-kind="dialog"]')?.getAttribute("data-skin")).toBe("linear");

    // Popover & Select inside Dialog lift --z-popup above modal layer
    const nestedPopoverPos = dom.window.document
      .querySelector('[data-testid="adapter-popover"]')
      ?.closest<HTMLElement>("[style*='--z-popup']");
    expect(nestedPopoverPos?.style.getPropertyValue("--z-popup")).toBe("calc(var(--z-modal) + 1)");
    const nestedSelectPos = dom.window.document
      .querySelector('[data-testid="adapter-select"]')
      ?.closest<HTMLElement>("[style*='--z-popup']");
    expect(nestedSelectPos?.style.getPropertyValue("--z-popup")).toBe("calc(var(--z-modal) + 1)");

    // DrawerPanel scroll="visible" exposes horizontal & vertical visible classes cleanly
    const drawerPanel = dom.window.document.querySelector('[data-testid="drawer-panel-visible"]');
    expect(drawerPanel?.getAttribute("data-scroll")).toBe("visible");
    expect(drawerPanel?.className).toContain("overflow-visible");

    // isInsideInkadeOverlay handles overlays, text nodes, closed surfaces, triggers, and null
    const selectPopup = dom.window.document.querySelector('[data-testid="adapter-select"]')!;
    expect(isInsideInkadeOverlay(selectPopup)).toBe(true);
    expect(isInsideInkadeOverlay(selectPopup.firstChild)).toBe(true);
    expect(isInsideInkadeOverlay(dom.window.document.querySelector('[data-slot="trigger"]'))).toBe(false);
    expect(isInsideInkadeOverlay(null)).toBe(false);

    // MenuCheckboxItem and ContextMenuCheckboxItem place check indicator at trailing end
    const menuCheckItem = dom.window.document.querySelector('[data-testid="menu-checkbox-item"]');
    expect(menuCheckItem?.getAttribute("data-inkade-checkbox-align")).toBe("end");
    expect(menuCheckItem?.lastElementChild?.className).toContain("ms-auto");

    const contextCheckItem = dom.window.document.querySelector('[data-testid="context-menu-checkbox-item"]');
    expect(contextCheckItem?.getAttribute("data-inkade-checkbox-align")).toBe("end");
    expect(contextCheckItem?.lastElementChild?.className).toContain("ms-auto");
  });

  it("keeps ToastProvider and TooltipContent from falsely triggering hasActivePopupMenuInDom and respects excludeOwnerId", () => {
    const container = dom.window.document.getElementById("root") as HTMLElement;
    activeRoot = createRoot(container);

    act(() => {
      activeRoot!.render(
        <ToastProvider>
          <TooltipProvider>
            <Tooltip open>
              <TooltipTrigger>Trigger</TooltipTrigger>
              <TooltipContent>Passive hint</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </ToastProvider>,
      );
    });

    expect(hasActivePopupMenuInDom()).toBe(false);
    expect(hasActiveOverlayInDom()).toBe(false);

    act(() => {
      activeRoot!.render(
        <Drawer open position="right">
          <DrawerPopup data-inkade-overlay-owner="side-peek-drawer">
            <DrawerPanel scroll="none">Side peek</DrawerPanel>
          </DrawerPopup>
        </Drawer>,
      );
    });

    expect(hasActiveOverlayInDom()).toBe(true);
    expect(hasActiveOverlayInDom("side-peek-drawer")).toBe(false);
    expect(dom.window.document.querySelector('[data-scroll="none"]')?.className).toContain("overflow-hidden");
  });

  it("steps stacked modal z-indices and lifts nested Select/Popover/Tooltip above modalDepth >= 2", () => {
    const container = dom.window.document.getElementById("root") as HTMLElement;
    activeRoot = createRoot(container);

    act(() => {
      activeRoot!.render(
        <TooltipProvider>
          <Dialog open>
            <DialogPopup data-testid="outer-dialog">
              <Drawer open position="right">
                <DrawerPopup data-testid="stacked-drawer">Drawer</DrawerPopup>
              </Drawer>
              <Dialog open>
                <DialogPopup data-testid="stacked-dialog">
                  <Popover open>
                    <PopoverPopup data-testid="stacked-popover">Stacked Popover</PopoverPopup>
                  </Popover>
                  <Select defaultValue="a" open>
                    <SelectTrigger aria-label="Stacked pick">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup data-testid="stacked-select">
                      <SelectItem value="a">A</SelectItem>
                    </SelectPopup>
                  </Select>
                  <Tooltip open>
                    <TooltipTrigger>Stacked Hint</TooltipTrigger>
                    <TooltipContent data-testid="stacked-tooltip">Hint</TooltipContent>
                  </Tooltip>
                  <InkadePortal testId="stacked-portal">
                    <span>Portal inside stacked dialog</span>
                  </InkadePortal>
                  <AlertDialog open>
                    <AlertDialogPopup data-testid="stacked-alert">Alert</AlertDialogPopup>
                  </AlertDialog>
                </DialogPopup>
              </Dialog>
            </DialogPopup>
          </Dialog>
        </TooltipProvider>,
      );
    });

    const outerDialog = dom.window.document.querySelector<HTMLElement>('[data-testid="outer-dialog"]');
    expect(outerDialog?.style.zIndex).toBe("");

    const stackedDrawerViewport = dom.window.document
      .querySelector<HTMLElement>('[data-testid="stacked-drawer"]')
      ?.closest<HTMLElement>('[data-popup-kind="drawer"][data-slot="viewport"]');
    expect(stackedDrawerViewport?.style.zIndex).toBe("90");

    const stackedDialog = dom.window.document.querySelector<HTMLElement>('[data-testid="stacked-dialog"]');
    expect(stackedDialog?.style.zIndex).toBe("90");

    const stackedPopoverPos = dom.window.document
      .querySelector('[data-testid="stacked-popover"]')
      ?.closest<HTMLElement>("[style*='--z-popup']");
    expect(stackedPopoverPos?.style.getPropertyValue("--z-popup")).toBe("calc(var(--z-modal) + 11)");

    const stackedSelectPos = dom.window.document
      .querySelector('[data-testid="stacked-select"]')
      ?.closest<HTMLElement>("[style*='--z-popup']");
    expect(stackedSelectPos?.style.getPropertyValue("--z-popup")).toBe("calc(var(--z-modal) + 11)");

    const stackedPortal = dom.window.document.querySelector<HTMLElement>('[data-testid="stacked-portal"]');
    expect(stackedPortal?.style.getPropertyValue("--z-popup")).toBe("calc(var(--z-modal) + 11)");

    const stackedTooltipPos = dom.window.document
      .querySelector('[data-testid="stacked-tooltip"]')
      ?.closest<HTMLElement>("[style*='--z-tooltip']");
    expect(stackedTooltipPos?.style.getPropertyValue("--z-tooltip")).toBe("max(var(--z-tooltip), 115)");

    const stackedAlert = dom.window.document.querySelector<HTMLElement>('[data-testid="stacked-alert"]');
    expect(stackedAlert?.style.zIndex).toBe("100");

    expect(getStackedModalZIndices(0)).toBeUndefined();
    expect(getStackedModalZIndices(1)).toEqual({ backdropZIndex: 88, modalZIndex: 90 });
    expect(getStackedModalZIndices(2)).toEqual({ backdropZIndex: 98, modalZIndex: 100 });
  });

  it("propagates [data-paper=sepia] via InkadePortal SSOT, elevates ToastViewport above stacked modals, and flips/clamps TagChipsInput suggestions within viewport bounds", async () => {
    const { TagChipsInput } = await import("../composites/TagChipsInput.tsx");
    const { ToastProvider } = await import("../control-ui/adapters/inkade-toast.tsx");
    const sepiaHost = dom.window.document.createElement("div");
    sepiaHost.setAttribute("data-paper", "sepia");
    dom.window.document.body.appendChild(sepiaHost);

    const prevInnerWidth = dom.window.innerWidth;
    const prevInnerHeight = dom.window.innerHeight;
    Object.defineProperty(dom.window, "innerWidth", { value: 360, configurable: true });
    Object.defineProperty(dom.window, "innerHeight", { value: 400, configurable: true });

    const container = dom.window.document.getElementById("root") as HTMLElement;
    activeRoot = createRoot(container);

    try {
      act(() => {
        activeRoot!.render(
          <ToastProvider>
            <InkadePortal anchor={sepiaHost} testId="data-paper-sepia-portal">
              <span>Sepia data-attr child</span>
            </InkadePortal>
            <TagChipsInput
              onChange={() => {}}
              suggestions={[
                { tag: "design", count: 5 },
                { tag: "architecture", count: 3 },
              ]}
              tags={[]}
            />
          </ToastProvider>,
        );
      });

      const sepiaPortal = dom.window.document.querySelector<HTMLElement>(
        '[data-testid="data-paper-sepia-portal"]',
      );
      expect(sepiaPortal?.classList.contains("inkade-paper-sepia")).toBe(true);

      const toastViewport = dom.window.document.querySelector<HTMLElement>(
        '[data-popup-kind="toast"][data-slot="viewport"]',
      );
      expect(toastViewport?.className).toContain("z-[calc(var(--z-toast)+40)]");

      const fieldSurface = dom.window.document.querySelector<HTMLElement>(
        '[data-inkade-field="surface"]',
      )!;
      fieldSurface.getBoundingClientRect = () => new DOMRect(260, 350, 90, 32);

      const input = fieldSurface.querySelector<HTMLInputElement>("input")!;
      act(() => {
        input.focus();
      });

      const suggestionsPortal = dom.window.document
        .querySelector('[role="listbox"]')
        ?.closest<HTMLElement>('[data-inkade-portal="true"]');
      expect(suggestionsPortal).not.toBeNull();
      // Near bottom (y=350 of 400): flips above via `bottom`, not `top`.
      expect(suggestionsPortal?.style.bottom).toBe("54px");
      expect(suggestionsPortal?.style.top).toBe("");
      // Near right edge (x=260, width clamped to 180 on 360px viewport): left clamped to 360 - 180 - 8 = 172px.
      expect(suggestionsPortal?.style.left).toBe("172px");
      expect(suggestionsPortal?.style.width).toBe("180px");
    } finally {
      Object.defineProperty(dom.window, "innerWidth", { value: prevInnerWidth, configurable: true });
      Object.defineProperty(dom.window, "innerHeight", { value: prevInnerHeight, configurable: true });
      sepiaHost.remove();
    }
  });

  it("propagates TooltipPrimitive.Portal attrs, defaults MenuSubPopup inline-end & MenuPopup start, and scopes triggerless dialogs via anchor/provider", async () => {
    const iconPack = await loadIconPack("lucide");
    const linearSkin = createInkadeSkin({ id: "linear" });
    const sepiaAnchor = dom.window.document.createElement("div");
    sepiaAnchor.className = "inkade-paper-sepia";
    sepiaAnchor.setAttribute("data-skin", "linear");
    sepiaAnchor.setAttribute("data-fixed-light", "true");
    sepiaAnchor.setAttribute("data-icon-pack", "lucide");
    dom.window.document.body.appendChild(sepiaAnchor);

    const container = dom.window.document.getElementById("root") as HTMLElement;
    activeRoot = createRoot(container);

    try {
      act(() => {
        activeRoot!.render(
          <IconPackProvider initialPack={iconPack} packId="lucide">
            <SkinProvider skin={linearSkin}>
              <InkadePaperScopeProvider sepia>
                <TooltipProvider>
                  <Tooltip open>
                    <TooltipTrigger>Trigger</TooltipTrigger>
                    <TooltipContent data-testid="scoped-tooltip">Tooltip body</TooltipContent>
                  </Tooltip>
                </TooltipProvider>
                <Menu open>
                  <MenuTrigger>Open menu</MenuTrigger>
                  <MenuPopup data-testid="default-menu-popup">
                    <MenuItem>First</MenuItem>
                    <MenuSub open>
                      <MenuSubTrigger>Submenu</MenuSubTrigger>
                      <MenuSubPopup data-testid="default-submenu-popup">
                        <MenuItem>Child</MenuItem>
                      </MenuSubPopup>
                    </MenuSub>
                  </MenuPopup>
                </Menu>
                <PreviewCard open>
                  <PreviewCardPopup
                    collisionAvoidance={{ side: "flip", align: "shift" }}
                    collisionBoundary={sepiaAnchor}
                    collisionPadding={16}
                    data-testid="passed-preview"
                    side="right"
                  >
                    Preview body
                  </PreviewCardPopup>
                </PreviewCard>
                <Autocomplete items={["alpha"]} open>
                  <AutocompletePopup
                    collisionAvoidance={{ side: "flip", align: "shift" }}
                    collisionBoundary={sepiaAnchor}
                    collisionPadding={16}
                    data-testid="passed-autocomplete"
                    side="top"
                  >
                    <AutocompleteList>
                      <AutocompleteItem value="alpha">alpha</AutocompleteItem>
                    </AutocompleteList>
                  </AutocompletePopup>
                </Autocomplete>
              </InkadePaperScopeProvider>
            </SkinProvider>
          </IconPackProvider>,
        );
      });

      const tooltipPopup = dom.window.document.querySelector('[data-testid="scoped-tooltip"]');
      const tooltipPositioner = tooltipPopup?.closest('[data-slot="positioner"]');
      const tooltipPortal = tooltipPositioner?.parentElement;
      expect(tooltipPortal?.getAttribute("data-skin")).toBe("linear");
      expect(tooltipPortal?.getAttribute("data-fixed-light")).toBeNull();
      expect(tooltipPortal?.getAttribute("data-icon-pack")).toBe("lucide");
      expect(tooltipPortal?.classList.contains("inkade-paper-sepia")).toBe(true);

      const menuPopup = dom.window.document.querySelector('[data-testid="default-menu-popup"]');
      expect(menuPopup?.getAttribute("data-align")).toBe("start");
      const subMenuPopup = dom.window.document.querySelector('[data-testid="default-submenu-popup"]');
      expect(subMenuPopup?.getAttribute("data-side")).toBe("inline-end");
      expect(subMenuPopup?.getAttribute("data-align")).toBe("start");

      act(() => {
        activeRoot!.render(
          <IconPackProvider initialPack={iconPack} packId="lucide">
            <SkinProvider skin={linearSkin}>
              <ConfirmActionDialog
                anchor={sepiaAnchor}
                onConfirm={() => {}}
                onOpenChange={() => {}}
                open
                testId="triggerless-confirm"
                title="Confirm delete"
              />
              <InkadeOverlayAnchorProvider anchor={sepiaAnchor}>
                <Dialog open>
                  <DialogPopup data-testid="triggerless-dialog">Controlled body</DialogPopup>
                </Dialog>
              </InkadeOverlayAnchorProvider>
            </SkinProvider>
          </IconPackProvider>,
        );
      });

      const confirmPopup = dom.window.document.querySelector('[data-testid="triggerless-confirm"]');
      expect(confirmPopup?.getAttribute("data-skin")).toBe("linear");
      expect(confirmPopup?.classList.contains("inkade-paper-sepia")).toBe(true);

      const controlledDialog = dom.window.document.querySelector('[data-testid="triggerless-dialog"]');
      expect(controlledDialog?.getAttribute("data-skin")).toBe("linear");
      expect(controlledDialog?.getAttribute(INKADE_PAPER_ATTR)).toBe("sepia");
      expect(controlledDialog?.classList.contains(INKADE_PAPER_SEPIA_SCOPE_CLASS)).toBe(true);
      expect(controlledDialog?.classList.contains("inkade-paper-sepia")).toBe(true);
      expect(controlledDialog?.className).not.toContain("top-[12vh]");
    } finally {
      sepiaAnchor.remove();
    }
  });

  it("forwards DrawerPopup surface variants and explicit paperSepia scope without inheriting an outer provider", () => {
    const container = dom.window.document.getElementById("root") as HTMLElement;
    activeRoot = createRoot(container);
    for (const surface of ["popover", "card", "background", "sidebar"] as const) {
      act(() => {
        activeRoot!.render(
          <Drawer open position="right">
            <DrawerPopup
              data-testid={`drawer-${surface}`}
              paperSepia={surface === "sidebar"}
              surface={surface}
            >
              <DrawerPanel>Body</DrawerPanel>
            </DrawerPopup>
          </Drawer>,
        );
      });
      const drawerEl = dom.window.document.querySelector(`[data-testid="drawer-${surface}"]`);
      expect(drawerEl?.getAttribute("data-surface-variant")).toBe(surface);
      if (surface === "sidebar") {
        expect(drawerEl?.getAttribute(INKADE_PAPER_ATTR)).toBe("sepia");
        expect(drawerEl?.classList.contains(INKADE_PAPER_SEPIA_SCOPE_CLASS)).toBe(true);
        expect(drawerEl?.classList.contains(INKADE_PAPER_SEPIA_SURFACE_CLASS)).toBe(true);
      } else {
        expect(drawerEl?.getAttribute(INKADE_PAPER_ATTR)).toBeNull();
        expect(drawerEl?.classList.contains(INKADE_PAPER_SEPIA_SCOPE_CLASS)).toBe(false);
      }
    }
  });

  it("does not treat non-modal floating Popover dialogs as modal ancestors for nested Select popups", async () => {
    const { MODAL_ANCESTOR_SELECTOR } = await import("./overlay-scope-core.tsx");
    const floatingDialog = dom.window.document.createElement("div");
    floatingDialog.setAttribute("role", "dialog");
    floatingDialog.setAttribute("data-surface", "floating");
    const floatingPopover = dom.window.document.createElement("div");
    floatingPopover.setAttribute("role", "dialog");
    floatingPopover.setAttribute("data-popup-kind", "popover");
    const modalDialog = dom.window.document.createElement("div");
    modalDialog.setAttribute("role", "dialog");
    expect(floatingDialog.matches(MODAL_ANCESTOR_SELECTOR)).toBe(false);
    expect(floatingPopover.matches(MODAL_ANCESTOR_SELECTOR)).toBe(false);
    expect(modalDialog.matches(MODAL_ANCESTOR_SELECTOR)).toBe(true);

    const container = dom.window.document.getElementById("root") as HTMLElement;
    activeRoot = createRoot(container);
    act(() => {
      activeRoot!.render(
        <Popover open>
          <PopoverPopup data-testid="outer-popover">
            <Select defaultValue="a" open>
              <SelectTrigger aria-label="Group">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup data-testid="nested-popover-select">
                <SelectItem value="a">Alpha</SelectItem>
              </SelectPopup>
            </Select>
          </PopoverPopup>
        </Popover>,
      );
    });
    const nestedSelectPos = dom.window.document
      .querySelector('[data-testid="nested-popover-select"]')
      ?.closest<HTMLElement>("[style*='--z-popup']");
    expect(nestedSelectPos).toBeNull();
  });
});
