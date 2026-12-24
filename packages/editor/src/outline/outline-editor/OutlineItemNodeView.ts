import { DAILY_VIEW_MODES, HUMAN_AGENT_ACTOR_TYPES } from "@inkade/core/pure";
import { inkadeI18n, t as translate } from "@inkade/i18n";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { EditorView, NodeView } from "@tiptap/pm/view";
import { cn } from "@inkade/ui";
import { countOutlineHiddenDescendants } from "../outline-diff-ops.ts";
import { getOutlineItemAttrs } from "../outline-schema.ts";
import { setupOutlineItemDnd } from "./outline-item-dnd.ts";
import { applyOutlineItemLayout, applyOutlineTodoControl } from "./outline-item-layout.ts";
import { getChildOutlineItems } from "./pm-helpers.ts";
import type { NodeViewActionBridge } from "./types.ts";

export class OutlineItemNodeView implements NodeView {
  readonly dom: HTMLDivElement;
  readonly contentDOM: HTMLDivElement;
  private node: PMNode;
  private readonly getPos: () => number | undefined;
  private readonly view: EditorView;
  private readonly bridge: NodeViewActionBridge;
  private readonly onDestroy: (() => void) | undefined;

  private readonly gutter: HTMLDivElement;
  private readonly gripBtn: HTMLButtonElement;
  private readonly chevronBtn: HTMLButtonElement;
  private readonly bulletBtn: HTMLButtonElement;
  private readonly bulletDot: HTMLSpanElement;
  private readonly touchMenuBtn: HTMLButtonElement;
  private readonly collapsedPill: HTMLButtonElement;
  private readonly todoBtn: HTMLButtonElement;
  private readonly guideBtn: HTMLButtonElement;
  private readonly dropTop: HTMLSpanElement;
  private readonly dropBottom: HTMLSpanElement;
  private readonly dropChild: HTMLSpanElement;

  private didDrag = false;
  private cleanDnd: (() => void) | null = null;
  private destroyed = false;
  private readonly handleLanguageChanged = (): void => {
    if (!this.destroyed) {
      this.syncDomFromNode(this.node);
    }
  };

  constructor(
    node: PMNode,
    view: EditorView,
    getPos: () => number | undefined,
    bridge: NodeViewActionBridge,
    onDestroy?: () => void,
  ) {
    this.node = node;
    this.getPos = getPos;
    this.view = view;
    this.bridge = bridge;
    this.onDestroy = onDestroy;

    this.dom = document.createElement("div");
    this.dom.className = "inkade-pm-item relative rounded-lg transition-colors";
    this.dom.setAttribute("data-outline-item", "true");
    this.dom.setAttribute("role", "treeitem");

    this.dom.addEventListener("mouseover", (e) => {
      const target = e.target;
      if (target instanceof Element && target.closest("[data-outline-item]") === this.dom) {
        this.dom.setAttribute("data-row-hover", "true");
      } else {
        this.dom.removeAttribute("data-row-hover");
      }
    });
    this.dom.addEventListener("mouseleave", () => {
      this.dom.removeAttribute("data-row-hover");
    });

    this.dropTop = document.createElement("span");
    this.dropTop.setAttribute("aria-hidden", "true");
    this.dropTop.setAttribute("data-orientation", "horizontal");
    this.dropTop.setAttribute("data-placement", "before");
    this.dropTop.setAttribute("data-slot", "drop-indicator");
    this.dropTop.className =
      "inkade-drop-indicator pointer-events-none absolute inset-x-2 -top-px z-20 hidden";
    this.dropBottom = document.createElement("span");
    this.dropBottom.setAttribute("aria-hidden", "true");
    this.dropBottom.setAttribute("data-orientation", "horizontal");
    this.dropBottom.setAttribute("data-placement", "after");
    this.dropBottom.setAttribute("data-slot", "drop-indicator");
    this.dropBottom.className =
      "inkade-drop-indicator pointer-events-none absolute inset-x-2 -bottom-px z-20 hidden";
    this.dropChild = document.createElement("span");
    this.dropChild.className =
      "pointer-events-none absolute inset-y-1 right-1 left-7 hidden rounded-md border-2 border-dashed border-primary/65";
    this.dom.append(this.dropTop, this.dropBottom, this.dropChild);

    const gutter = document.createElement("div");
    this.gutter = gutter;
    gutter.className = "absolute top-[5px] left-0 z-10 flex items-center gap-0.5 select-none";
    gutter.setAttribute("data-outline-gutter", "true");
    gutter.contentEditable = "false";

    this.gripBtn = document.createElement("button");
    this.gripBtn.type = "button";
    this.gripBtn.tabIndex = -1;
    this.gripBtn.setAttribute("data-outline-handle", "true");
    this.gripBtn.setAttribute("aria-haspopup", "menu");
    this.gripBtn.className =
      // Touch/mobile only: the 16px drag handle is below the 24px minimum target size, so on
      // narrow or coarse-pointer viewports it takes a real 24x24 layout box (the icon stays
      // 14px). Growing the box instead of an `::after` halo keeps the handle 1:1: the chevron
      // sits in the next flex slot, so nothing overlaps and no neighbour loses its taps.
      "inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground/55 opacity-0 transition-[opacity,background-color,color] duration-[var(--duration-quick)] hover:bg-accent hover:text-foreground active:cursor-grabbing max-md:min-h-6 max-md:min-w-6 pointer-coarse:min-h-6 pointer-coarse:min-w-6";
    this.gripBtn.innerHTML =
      '<svg class="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="5" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="19" r="1"/></svg>';
    const openNodeMenuForTarget = (anchor: Element) => (e: MouseEvent): void => {
      if (this.bridge.readOnly()) return;
      const pos = this.getPos();
      if (pos === undefined) return;
      e.preventDefault();
      e.stopPropagation();
      const anchorRect = anchor.getBoundingClientRect();
      const bulletRight = this.bulletBtn.getBoundingClientRect().right;
      const rect = e.type === "contextmenu" && e.clientX > 0
        ? new DOMRect(Math.max(e.clientX + 10, bulletRight + 8), e.clientY + 4, 1, 1)
        : new DOMRect(Math.max(anchorRect.left, bulletRight + 4), anchorRect.top, anchorRect.width, anchorRect.height);
      const attrs = getOutlineItemAttrs(this.node.attrs);
      this.bridge.onOpenNodeMenu(pos, attrs.nodeId, attrs.sourceBindingId, rect);
    };
    this.gripBtn.addEventListener("click", (e) => {
      if (!this.didDrag) openNodeMenuForTarget(this.gripBtn)(e);
    });
    this.gripBtn.addEventListener("contextmenu", openNodeMenuForTarget(this.gripBtn));

    this.chevronBtn = document.createElement("button");
    this.chevronBtn.type = "button";
    this.chevronBtn.tabIndex = -1;
    this.chevronBtn.setAttribute("data-touch-expand", "true");
    this.chevronBtn.className =
      "inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-[transform,background-color,color] duration-[var(--duration-quick)] ease-[var(--ease-out-strong)] hover:bg-muted hover:text-foreground";
    this.chevronBtn.innerHTML =
      '<svg class="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>';
    this.chevronBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const pos = this.getPos();
      if (pos !== undefined) this.bridge.onToggleCollapse(pos);
    });

    this.bulletBtn = document.createElement("button");
    this.bulletBtn.type = "button";
    this.bulletBtn.tabIndex = -1;
    this.bulletBtn.setAttribute("data-touch-expand", "true");
    this.bulletBtn.className =
      "inkade-bullet-halo inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full transition-[background-color,box-shadow,transform] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] hover:bg-muted";
    this.bulletDot = document.createElement("span");
    this.bulletDot.setAttribute("data-outline-bullet-dot", "true");
    this.bulletDot.className = "size-1.5 rounded-full bg-foreground/65 transition-colors";
    this.bulletBtn.appendChild(this.bulletDot);
    this.bulletBtn.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const id = getOutlineItemAttrs(this.node.attrs).nodeId;
      if (id) this.bridge.onZoomIn(id);
    });
    this.bulletBtn.addEventListener("contextmenu", openNodeMenuForTarget(this.bulletBtn));

    this.collapsedPill = document.createElement("button");
    this.collapsedPill.type = "button";
    this.collapsedPill.tabIndex = -1;
    this.collapsedPill.contentEditable = "false";
    this.collapsedPill.setAttribute("data-outline-collapsed-pill", "true");
    this.collapsedPill.setAttribute("data-touch-expand", "true");
    this.collapsedPill.className =
      "inkade-outline-collapsed-pill inline-flex min-h-6 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border/80 bg-muted/75 px-[9px] py-0.5 text-[12.5px] leading-none font-medium tabular-nums text-muted-foreground transition-colors duration-[var(--duration-quick)] ease-[var(--ease-out-strong)] hover:border-primary/40 hover:bg-brand-subtle hover:text-brand-subtle-foreground";
    this.collapsedPill.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    this.collapsedPill.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const pos = this.getPos();
      if (pos !== undefined) this.bridge.onToggleCollapse(pos);
    });

    this.todoBtn = document.createElement("button");
    this.todoBtn.type = "button";
    this.todoBtn.tabIndex = -1;
    this.todoBtn.setAttribute("data-touch-expand", "true");
    this.todoBtn.setAttribute("role", "checkbox");
    this.todoBtn.className =
      "ml-1 hidden size-4 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-foreground/45 bg-background transition-colors hover:border-primary";
    this.todoBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const pos = this.getPos();
      if (pos !== undefined && !this.bridge.readOnly()) {
        this.bridge.onToggleTodo(pos);
      }
    });

    gutter.append(this.gripBtn, this.chevronBtn, this.bulletBtn, this.todoBtn);

    this.guideBtn = document.createElement("button");
    this.guideBtn.type = "button";
    this.guideBtn.tabIndex = -1;
    this.guideBtn.contentEditable = "false";
    this.guideBtn.setAttribute("data-outline-guide", "true");
    this.guideBtn.className =
      "group/guide absolute top-6 bottom-1 left-[38px] z-10 hidden w-3 cursor-pointer items-stretch justify-center select-none";
    const guideLine = document.createElement("span");
    guideLine.className =
      "h-full w-px bg-border/80 transition-[width,background-color] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] group-hover/guide:w-[1.5px] group-hover/guide:bg-primary/65";
    this.guideBtn.appendChild(guideLine);
    this.guideBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const pos = this.getPos();
      if (pos !== undefined) this.bridge.onToggleCollapse(pos);
    });

    this.contentDOM = document.createElement("div");
    this.contentDOM.className = "inkade-pm-content min-w-0 flex flex-col";

    this.touchMenuBtn = document.createElement("button");
    this.touchMenuBtn.type = "button";
    this.touchMenuBtn.tabIndex = -1;
    this.touchMenuBtn.contentEditable = "false";
    this.touchMenuBtn.setAttribute("data-outline-menu-trigger", "true");
    this.touchMenuBtn.setAttribute("aria-haspopup", "menu");
    this.touchMenuBtn.className =
      "inkade-outline-touch-menu absolute top-[3px] right-1 z-10 hidden size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground/80 select-none transition-colors hover:bg-accent hover:text-foreground active:bg-accent";
    this.touchMenuBtn.innerHTML =
      '<svg class="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>';
    this.touchMenuBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    this.touchMenuBtn.addEventListener("click", openNodeMenuForTarget(this.touchMenuBtn));

    this.dom.append(gutter, this.guideBtn, this.contentDOM, this.touchMenuBtn);
    this.syncDomFromNode(node);
    this.setupDnd();
    inkadeI18n.on("languageChanged", this.handleLanguageChanged);
  }

  private setupDnd(): void {
    this.cleanDnd = setupOutlineItemDnd({
      dom: this.dom,
      gripBtn: this.gripBtn,
      dropTop: this.dropTop,
      dropBottom: this.dropBottom,
      dropChild: this.dropChild,
      nodeId: getOutlineItemAttrs(this.node.attrs).nodeId,
      bridge: this.bridge,
      setDidDrag: (dragging) => {
        this.didDrag = dragging;
      },
    });
  }

  private syncDomFromNode(node: PMNode): void {
    this.node = node;
    const attrs = getOutlineItemAttrs(node.attrs);
    const childItems = getChildOutlineItems(node);
    const hasChildren = childItems.length > 0;
    const hiddenCount = attrs.collapsed ? countOutlineHiddenDescendants(node) : 0;

    if (attrs.nodeId) this.dom.setAttribute("data-node-id", attrs.nodeId);
    else this.dom.removeAttribute("data-node-id");

    this.dom.setAttribute("data-collapsed", String(attrs.collapsed));
    this.dom.setAttribute("data-checked", attrs.checked === null ? "null" : String(attrs.checked));
    this.dom.setAttribute("data-author-type", attrs.authorType);
    if (attrs.sourceBindingId) {
      this.dom.setAttribute("data-source-binding-id", attrs.sourceBindingId);
    } else {
      this.dom.removeAttribute("data-source-binding-id");
    }

    if (hasChildren) {
      this.dom.setAttribute("aria-expanded", String(!attrs.collapsed));
      this.contentDOM.setAttribute("role", "group");
    } else {
      this.dom.removeAttribute("aria-expanded");
      this.contentDOM.removeAttribute("role");
    }

    const isReadOnly = this.bridge.readOnly();
    const isMobileCanvas =
      typeof document !== "undefined" && document.documentElement.dataset.mobileEditor === "true";
    const viewMode = this.bridge.getViewMode();
    const pos = this.getPos();
    const safePos =
      pos === undefined
        ? null
        : Math.min(Math.max(pos + 1, 1), this.view.state.doc.content.size);
    const isDocumentTopLevel =
      viewMode === DAILY_VIEW_MODES.byKey.Document && safePos !== null && this.view.state.doc.resolve(safePos).depth === 1;
    this.dom.setAttribute("data-document-top-level", String(isDocumentTopLevel));

    this.gripBtn.style.display = isReadOnly || isMobileCanvas ? "none" : "inline-flex";
    this.gripBtn.title = translate("outline.nodeActionsMenu");
    this.gripBtn.setAttribute("aria-label", translate("outline.nodeActionsMenu"));

    this.touchMenuBtn.style.display = isReadOnly ? "none" : "";
    this.touchMenuBtn.title = translate("outline.nodeActionsTitle");
    this.touchMenuBtn.setAttribute("aria-label", translate("outline.nodeActionsTitle"));

    this.chevronBtn.style.visibility = hasChildren ? "visible" : "hidden";
    this.chevronBtn.style.transform = hasChildren && !attrs.collapsed ? "rotate(90deg)" : "";
    this.chevronBtn.setAttribute(
      "aria-label",
      attrs.collapsed ? translate("outline.expandSubtree") : translate("outline.collapseSubtree"),
    );

    const isMirrored = Boolean(attrs.mirrorOfNodeId);
    this.dom.setAttribute("data-mirrored", isMirrored ? "true" : "false");
    this.bulletBtn.title = translate("outline.zoomIntoNode");
    this.bulletBtn.setAttribute("aria-label", translate("outline.zoomIntoNode"));
    this.bulletBtn.setAttribute("data-collapsed", String(attrs.collapsed && hasChildren));
    this.bulletBtn.classList.toggle("bg-brand-subtle", attrs.collapsed && hasChildren);
    this.bulletBtn.classList.toggle("border", isMirrored);
    this.bulletBtn.classList.toggle("border-dashed", isMirrored);
    this.bulletBtn.classList.toggle("border-info/75", isMirrored);
    let dotToneClass = "bg-foreground/65";
    if (attrs.authorType === HUMAN_AGENT_ACTOR_TYPES.byKey.Agent) {
      dotToneClass = "bg-info";
    } else if (attrs.collapsed && hasChildren) {
      dotToneClass = "bg-primary";
    }
    this.bulletDot.className = cn(
      "transition-colors",
      isMirrored ? "size-1.5 rotate-45 rounded-[1px] bg-info" : cn("size-1.5 rounded-full", dotToneClass),
    );

    const showCollapsedPill = attrs.collapsed && hiddenCount > 0;
    this.dom.setAttribute("data-has-collapsed-pill", showCollapsedPill ? "true" : "false");
    if (showCollapsedPill) {
      this.collapsedPill.textContent = translate("outline.hiddenDescendantsBadge", {
        count: hiddenCount,
      });
      const hiddenTitle = translate("outline.hiddenDescendantsTitle", {
        count: hiddenCount,
      });
      this.collapsedPill.title = hiddenTitle;
      this.collapsedPill.setAttribute("aria-label", hiddenTitle);
      this.collapsedPill.setAttribute("data-hidden-count", String(hiddenCount));
      if (this.collapsedPill.parentNode !== this.dom) {
        this.dom.appendChild(this.collapsedPill);
      }
    } else if (this.collapsedPill.parentNode) {
      this.collapsedPill.remove();
    }

    const todoAriaLabel = attrs.checked
      ? translate("outline.todoMarkIncompleteAria")
      : translate("outline.todoMarkCompleteAria");
    applyOutlineTodoControl(this.todoBtn, attrs.checked, todoAriaLabel);
    applyOutlineItemLayout({
      dom: this.dom,
      contentDOM: this.contentDOM,
      guideBtn: this.guideBtn,
      collapsed: attrs.collapsed,
      hasChildren,
      isReadOnly,
      isMobileCanvas,
      hasTodo: attrs.checked !== null,
      guideAriaLabel: translate("outline.collapseGuideAria"),
      isDocumentTopLevel,
    });
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    const prevId = getOutlineItemAttrs(this.node.attrs).nodeId;
    const nextId = getOutlineItemAttrs(node.attrs).nodeId;
    this.syncDomFromNode(node);
    if (prevId !== nextId) {
      this.cleanDnd?.();
      this.cleanDnd = null;
      this.setupDnd();
    }
    return true;
  }

  stopEvent(event: Event): boolean {
    const target = event.target;
    if (
      target instanceof Element &&
      (target.closest('[data-outline-handle="true"]') ||
        target.closest('[data-outline-menu-trigger="true"]') ||
        target.closest('[data-outline-collapsed-pill="true"]') ||
        target.closest(".inkade-pm-meta-host"))
    ) {
      return true;
    }
    if (
      event.type === "dragstart" ||
      event.type === "drag" ||
      event.type === "dragenter" ||
      event.type === "dragover" ||
      event.type === "dragleave" ||
      event.type === "drop" ||
      event.type === "dragend"
    ) {
      return true;
    }
    return false;
  }

  ignoreMutation(mutation: MutationRecord | { type: "selection"; target: Node }): boolean {
    if (mutation.type === "selection") return false;
    const target = mutation.target;
    if (target instanceof Element && target.closest('[data-outline-collapsed-pill="true"]')) {
      return true;
    }
    if (target instanceof Node && !this.contentDOM.contains(target)) {
      return true;
    }
    if (mutation.type === "attributes" && target === this.contentDOM) {
      return true;
    }
    return false;
  }

  syncReadOnly(): void {
    this.syncDomFromNode(this.node);
  }

  destroy(): void {
    this.destroyed = true;
    inkadeI18n.off("languageChanged", this.handleLanguageChanged);
    this.cleanDnd?.();
    this.cleanDnd = null;
    this.onDestroy?.();
  }
}
