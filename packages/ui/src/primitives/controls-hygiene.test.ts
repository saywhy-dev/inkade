import { InkadeI18nProvider } from "@inkade/i18n";
import { describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { Card } from "../control-ui/adapters/inkade-card.tsx";
import { CommandDialog } from "../control-ui/adapters/inkade-command.tsx";
import {
  Dialog,
  DialogFooter,
  DialogPopup,
} from "../control-ui/adapters/inkade-dialog.tsx";
import {
  Drawer,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
} from "../control-ui/adapters/inkade-drawer.tsx";
import { ScrollArea } from "../control-ui/adapters/inkade-scroll-area.tsx";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../control-ui/adapters/inkade-select.tsx";
import { Spinner } from "../control-ui/adapters/inkade-spinner.tsx";
import { Tabs, TabsList, TabsTab } from "../control-ui/adapters/inkade-tabs.tsx";
import { Autocomplete, AutocompleteInput } from "./autocomplete.tsx";
import {
  Badge,
  Button,
  Checkbox,
  ContextMenu,
  ContextMenuItem,
  CopyButton,
  DialogHeader,
  DialogPanel,
  DropIndicator,
  Field,
  FieldLabel,
  FilterChip,
  Input,
  Kbd,
  Menu,
  MenuTrigger,
  Popover,
  PopoverTrigger,
  ScrubInput,
  StatusDot,
  Switch,
  TaskCheckbox,
  Textarea,
} from "./index.ts";
import { ResizeHandle } from "./resize-handle.tsx";
import { SegmentedControl, SegmentedControlItem } from "./segmented-control.tsx";
import { TagChipsInput } from "../composites/TagChipsInput.tsx";

describe("controls semantic & ARIA contracts", () => {
  it("maps Button variants, tones, icon-only, and loading disabled/ARIA states", () => {
    const outlineHtml = renderToStaticMarkup(
      React.createElement(Button, { size: "xs", variant: "outline" }, "Edit"),
    );
    expect(outlineHtml).toContain('data-control-ui="button"');
    expect(outlineHtml).toContain('data-variant="surface"');
    expect(outlineHtml).toContain('data-inkade-variant="outline"');
    expect(outlineHtml).toContain('data-tone="neutral"');
    expect(outlineHtml).toContain('data-size="xs"');
    expect(outlineHtml).toContain('type="button"');
    expect(outlineHtml).toContain("[&amp;&gt;svg]:-mx-0.5");

    const secondaryHtml = renderToStaticMarkup(
      React.createElement(Button, { size: "xs", variant: "secondary" }, "Selected"),
    );
    expect(secondaryHtml).toContain('data-variant="surface"');
    expect(secondaryHtml).toContain('data-inkade-variant="secondary"');
    expect(secondaryHtml).toContain('data-tone="neutral"');

    const primaryHtml = renderToStaticMarkup(
      React.createElement(Button, { variant: "default" }, "Save"),
    );
    expect(primaryHtml).toContain('data-variant="solid"');
    expect(primaryHtml).toContain('data-tone="primary"');

    const dangerHtml = renderToStaticMarkup(
      React.createElement(Button, { variant: "destructive" }, "Delete"),
    );
    expect(dangerHtml).toContain('data-variant="solid"');
    expect(dangerHtml).toContain('data-tone="danger"');

    const iconHtml = renderToStaticMarkup(
      React.createElement(Button, { size: "icon-xs", variant: "ghost", "aria-label": "Close" }, "x"),
    );
    expect(iconHtml).toContain('data-icon-only="true"');
    expect(iconHtml).toContain('aria-label="Close"');

    const loadingHtml = renderToStaticMarkup(
      React.createElement(Button, { loading: true }, "Save"),
    );
    expect(loadingHtml).toContain('data-loading=""');
    expect(loadingHtml).toContain('aria-disabled="true"');
    expect(loadingHtml).toContain("disabled");
    expect(loadingHtml).toContain('data-control-ui="spinner"');
    expect(loadingHtml).toContain('data-slot="button-loading-indicator"');
    expect(loadingHtml).toContain("size-[var(--cui-button-icon)]");
  });

  it("wires Input and Textarea semantic field slots, addons, unstyled and native size props", () => {
    const inputHtml = renderToStaticMarkup(
      React.createElement(Input, { placeholder: "Template name" }),
    );
    expect(inputHtml).toContain('data-control-ui="input"');
    expect(inputHtml).toContain('data-control-family="field"');

    const xsAddonInputHtml = renderToStaticMarkup(
      React.createElement(Input, {
        placeholder: "Filter...",
        size: "xs",
        startAddon: React.createElement("span", null, "#"),
        endAddon: React.createElement("button", { type: "button" }, "x"),
      }),
    );
    expect(xsAddonInputHtml).toContain('data-control-ui="input-group"');
    expect(xsAddonInputHtml).toContain('data-slot="addon"');
    expect(xsAddonInputHtml).toContain('data-size="xs"');
    expect(xsAddonInputHtml).toContain("ps-0");
    expect(xsAddonInputHtml).toContain("pe-0");
    expect(xsAddonInputHtml).toContain('px-0');

    const unstyledHtml = renderToStaticMarkup(
      React.createElement(Input, { unstyled: true, placeholder: "Inline" }),
    );
    expect(unstyledHtml).toContain('data-slot="input"');
    expect(unstyledHtml).not.toContain('data-control-ui="input"');

    const numericSizeHtml = renderToStaticMarkup(
      React.createElement(Input, { nativeInput: true, size: 4 }),
    );
    expect(numericSizeHtml).toContain('size="4"');

    const textareaHtml = renderToStaticMarkup(
      React.createElement(Textarea, { placeholder: "Notes" }),
    );
    expect(textareaHtml).toContain('data-control-ui="textarea"');
    expect(textareaHtml).toContain('data-field-kind="textarea"');
  });

  it("syncs SegmentedControlItem pressed/data-pressed/aria-pressed and preserves tab role semantics", () => {
    const segmentedHtml = renderToStaticMarkup(
      React.createElement(
        SegmentedControl,
        { size: "sm" },
        React.createElement(SegmentedControlItem, { pressed: true }, "Today"),
        React.createElement(SegmentedControlItem, { pressed: false }, "Tonight"),
      ),
    );
    expect(segmentedHtml).toContain('aria-pressed="true"');
    expect(segmentedHtml).toContain('aria-pressed="false"');
    expect(segmentedHtml).toContain('data-pressed=""');

    const roleAwareHtml = renderToStaticMarkup(
      React.createElement(
        SegmentedControl,
        { size: "sm" },
        React.createElement(
          SegmentedControlItem,
          { "data-pressed": "" } as React.ComponentProps<typeof SegmentedControlItem>,
          "LegacyActive",
        ),
        React.createElement(SegmentedControlItem, { role: "tab", "aria-selected": true }, "TabItem"),
      ),
    );
    expect(roleAwareHtml).toContain('aria-pressed="true"');
    expect(roleAwareHtml).toContain('role="tab"');
    expect(roleAwareHtml).not.toContain('role="tab" aria-pressed');
    expect(roleAwareHtml).not.toContain("dark:border-white/");
    expect(roleAwareHtml).not.toContain("dark:bg-black/");
    expect(roleAwareHtml).toContain("h-7");
    expect(roleAwareHtml).toContain("sm:h-6");

    const xsSegmentedHtml = renderToStaticMarkup(
      React.createElement(
        SegmentedControl,
        { size: "xs" },
        React.createElement(SegmentedControlItem, { pressed: true }, "Xs"),
      ),
    );
    expect(xsSegmentedHtml).toContain('data-size="xs"');
    expect(xsSegmentedHtml).toContain("h-6");
    expect(xsSegmentedHtml).toContain("sm:h-5");

    const mdSegmentedHtml = renderToStaticMarkup(
      React.createElement(
        SegmentedControl,
        { size: "md" },
        React.createElement(SegmentedControlItem, { pressed: true }, "Md"),
      ),
    );
    expect(mdSegmentedHtml).toContain('data-size="md"');
    expect(mdSegmentedHtml).toContain("h-8");
    expect(mdSegmentedHtml).toContain("sm:h-7");
  });

  it("exposes ARIA roles and Control UI data contracts on Tabs, Switch, Checkbox, Badge, Select, Field, and Popups", () => {
    const tabsHtml = renderToStaticMarkup(
      React.createElement(
        Tabs,
        { defaultValue: "threads" },
        React.createElement(
          TabsList,
          { size: "sm", variant: "underline" },
          React.createElement(TabsTab, { value: "threads" }, "Threads"),
          React.createElement(TabsTab, { value: "backlinks" }, "Backlinks"),
        ),
      ),
    );
    expect(tabsHtml).toContain('data-control-ui="tabs"');
    expect(tabsHtml).toContain('data-slot="list"');
    expect(tabsHtml).toContain('data-slot="tab"');

    const switchHtml = renderToStaticMarkup(
      React.createElement(Switch, { defaultChecked: true }),
    );
    expect(switchHtml).toContain('role="switch"');
    expect(switchHtml).toContain('aria-checked="true"');
    expect(switchHtml).toContain('data-control-ui="switch"');

    const checkboxHtml = renderToStaticMarkup(
      React.createElement(Checkbox, { defaultChecked: true }),
    );
    expect(checkboxHtml).toContain('role="checkbox"');
    expect(checkboxHtml).toContain('aria-checked="true"');
    expect(checkboxHtml).toContain('data-control-ui="checkbox"');

    const badgeHtml = renderToStaticMarkup(
      React.createElement(Badge, { variant: "warning", size: "sm" }, "Beta"),
    );
    expect(badgeHtml).toContain('data-control-ui="badge"');
    expect(badgeHtml).toContain('data-color="yellow"');
    expect(badgeHtml).toContain('data-size="sm"');

    const xsBadgeHtml = renderToStaticMarkup(
      React.createElement(Badge, { size: "xs", variant: "outline" }, "Dense"),
    );
    expect(xsBadgeHtml).toContain('data-inkade-size="sm"');
    const mdBadgeHtml = renderToStaticMarkup(
      React.createElement(Badge, { size: "md", variant: "outline" }, "Hero"),
    );
    expect(mdBadgeHtml).toContain('data-inkade-size="lg"');

    const xsSelectHtml = renderToStaticMarkup(
      React.createElement(
        Select,
        { defaultValue: "article" },
        React.createElement(
          SelectTrigger,
          { size: "xs" },
          React.createElement(SelectValue, { placeholder: "Kind" }),
        ),
      ),
    );
    expect(xsSelectHtml).toContain("h-7 text-xs sm:h-6");

    const autoClearHtml = renderToStaticMarkup(
      React.createElement(
        Autocomplete,
        { defaultValue: "hello" },
        React.createElement(AutocompleteInput, { showClear: true, showTrigger: true, size: "sm" }),
      ),
    );
    expect(autoClearHtml).toContain("size-7 sm:size-6");
    expect(autoClearHtml).toContain("focus-visible:outline-[var(--border-focus)]");
    const clearMatch = autoClearHtml.match(/<button[^>]*data-slot="autocomplete-clear"[^>]*>/);
    expect(clearMatch?.[0]).toBeDefined();
    expect(clearMatch?.[0] ?? "").not.toContain("has-[+[data-slot=autocomplete-clear]]:hidden");

    const selectHtml = renderToStaticMarkup(
      React.createElement(
        Select,
        { defaultValue: "article" },
        React.createElement(
          SelectTrigger,
          null,
          React.createElement(SelectValue, { placeholder: "Kind" }),
        ),
        React.createElement(
          SelectPopup,
          null,
          React.createElement(SelectItem, { value: "article" }, "article"),
        ),
      ),
    );
    expect(selectHtml).toContain('data-control-ui="select"');
    expect(selectHtml).toContain('data-field-kind="select"');
    expect(selectHtml).toContain('data-slot="trigger"');

    const arbitraryHeightSelectHtml = renderToStaticMarkup(
      React.createElement(
        Select,
        { defaultValue: "article" },
        React.createElement(
          SelectTrigger,
          { size: "sm", className: "h-[28px]" },
          React.createElement(SelectValue, { placeholder: "Kind" }),
        ),
      ),
    );
    expect(arbitraryHeightSelectHtml).toContain("h-[28px]");
    expect(arbitraryHeightSelectHtml).not.toMatch(/\bh-8\b/);
    expect(arbitraryHeightSelectHtml).not.toContain("sm:h-7");

    const responsiveArbitraryHeightSelectHtml = renderToStaticMarkup(
      React.createElement(
        Select,
        { defaultValue: "article" },
        React.createElement(
          SelectTrigger,
          { size: "sm", className: "md:h-[30px]" },
          React.createElement(SelectValue, { placeholder: "Kind" }),
        ),
      ),
    );
    expect(responsiveArbitraryHeightSelectHtml).toContain("md:h-[30px]");
    expect(responsiveArbitraryHeightSelectHtml).not.toMatch(/\bh-8\b/);
    expect(responsiveArbitraryHeightSelectHtml).not.toContain("sm:h-7");

    const fieldHtml = renderToStaticMarkup(
      React.createElement(
        Field,
        null,
        React.createElement(FieldLabel, null, "Notes"),
        React.createElement(Textarea, { placeholder: "Notes" }),
      ),
    );
    expect(fieldHtml).toContain('data-control-ui="field"');
    expect(fieldHtml).toContain('data-slot="label"');

    const kbdHtml = renderToStaticMarkup(
      React.createElement(Button, { size: "xs", variant: "default" }, React.createElement(Kbd, null, "K")),
    );
    expect(kbdHtml).toContain('data-control-ui="kbd"');

    const dialogHeaderHtml = renderToStaticMarkup(
      React.createElement(DialogHeader, null, "Title"),
    );
    expect(dialogHeaderHtml).toContain('data-control-ui="dialog"');
    expect(dialogHeaderHtml).toContain('data-slot="header"');

    const dialogPanelHtml = renderToStaticMarkup(
      React.createElement(DialogPanel, null, "Body"),
    );
    expect(dialogPanelHtml).toContain('data-slot="body"');
    expect(dialogPanelHtml).toContain('data-padding="default"');
    expect(dialogPanelHtml).not.toMatch(/\spadding="/);

    const dialogPanelCompactHtml = renderToStaticMarkup(
      React.createElement(DialogPanel, { padding: "compact" }, "Compact"),
    );
    expect(dialogPanelCompactHtml).toContain('data-padding="compact"');
    expect(dialogPanelCompactHtml).not.toMatch(/\spadding="/);

    const dialogPanelNoneHtml = renderToStaticMarkup(
      React.createElement(DialogPanel, { padding: "none" }, "Flush"),
    );
    expect(dialogPanelNoneHtml).toContain('data-padding="none"');
    expect(dialogPanelNoneHtml).not.toMatch(/\spadding="/);

    const popoverTriggerHtml = renderToStaticMarkup(
      React.createElement(Popover, null, React.createElement(PopoverTrigger, null, "Open")),
    );
    expect(popoverTriggerHtml).toContain('data-control-ui="popover"');

    const menuTriggerHtml = renderToStaticMarkup(
      React.createElement(
        Menu,
        null,
        React.createElement(
          MenuTrigger,
          { render: React.createElement("button", { type: "button", "aria-label": "More actions" }) },
          "More",
        ),
      ),
    );
    expect(menuTriggerHtml).toContain('data-control-ui="dropdown-menu"');
    expect(menuTriggerHtml).toContain('data-slot="trigger"');
    expect(menuTriggerHtml).not.toContain('data-control="true"');

    const contextMenuDangerHtml = renderToStaticMarkup(
      React.createElement(
        ContextMenu,
        null,
        React.createElement(ContextMenuItem, { variant: "destructive" }, "Delete"),
      ),
    );
    expect(contextMenuDangerHtml).toContain('data-control-ui="context-menu"');
    expect(contextMenuDangerHtml).toContain('data-popup-kind="context-menu"');
    expect(contextMenuDangerHtml).toContain('data-slot="item"');
    expect(contextMenuDangerHtml).toContain('data-tone="danger"');

    const scrollHtml = renderToStaticMarkup(
      React.createElement(
        ScrollArea,
        { opticalFade: true, overscrollContain: true, fill: true, viewportClassName: "qa-clean-vp" },
        React.createElement("div", null, "Content"),
      ),
    );
    expect(scrollHtml).toContain("qa-clean-vp");
    expect(scrollHtml).not.toContain("opticalFade");
    expect(scrollHtml).not.toContain("overscrollContain");
    expect(scrollHtml).not.toContain('data-scrollbar-gutter="stable"');

    const lockedScrollHtml = renderToStaticMarkup(
      React.createElement(
        ScrollArea,
        { lockAxis: "x" },
        React.createElement("div", null, "Content"),
      ),
    );
    expect(lockedScrollHtml).toContain('data-scrollbar-gutter="auto"');
    expect(lockedScrollHtml).not.toContain('data-scrollbar-gutter="stable"');

    const autoGutterScrollHtml = renderToStaticMarkup(
      React.createElement(
        ScrollArea,
        { lockAxis: "x", scrollbarGutter: "auto" },
        React.createElement("div", null, "Content"),
      ),
    );
    expect(autoGutterScrollHtml).toContain('data-scrollbar-gutter="auto"');

    const spinnerLgHtml = renderToStaticMarkup(
      React.createElement(Spinner, { size: "lg" }),
    );
    expect(spinnerLgHtml).toContain("items-center justify-center shrink-0");
    expect(spinnerLgHtml).toContain("[&amp;&gt;[data-slot=indicator]]:size-full");
    expect(spinnerLgHtml).toContain("size-6");

    const customSpinnerHtml = renderToStaticMarkup(
      React.createElement(Spinner, { className: "size-3.5 text-primary" }),
    );
    expect(customSpinnerHtml).toContain("size-3.5");
    expect(customSpinnerHtml).not.toContain("size-4");

    const footerBareHtml = renderToStaticMarkup(
      React.createElement(DialogFooter, { variant: "bare" }, "Actions"),
    );
    expect(footerBareHtml).toContain('data-variant="bare"');
    expect(footerBareHtml).toContain("border-t-0 bg-transparent pt-0");

    const footerDefaultHtml = renderToStaticMarkup(
      React.createElement(DialogFooter, null, "Actions"),
    );
    expect(footerDefaultHtml).toContain('data-variant="default"');
    expect(footerDefaultHtml).toContain("border-t border-[var(--inkade-divider)] py-3");

    const embeddedCardHtml = renderToStaticMarkup(
      React.createElement(Card, { surface: "embedded" }, "Nested"),
    );
    expect(embeddedCardHtml).toContain("--cui-card-padding-block");
    expect(embeddedCardHtml).toContain("--cui-card-padding-inline");

    const dropHtml = renderToStaticMarkup(
      React.createElement(DropIndicator, {
        insetEnd: 8,
        insetStart: 22,
        orientation: "horizontal",
        placement: "before",
      }),
    );
    expect(dropHtml).toContain("inkade-drop-indicator");
    expect(dropHtml).toContain('data-slot="drop-indicator"');
    expect(dropHtml).toContain('data-orientation="horizontal"');
    expect(dropHtml).toContain('data-placement="before"');
    expect(dropHtml).toContain("left:22px");
    expect(dropHtml).toContain("right:8px");

    const verticalDropHtml = renderToStaticMarkup(
      React.createElement(DropIndicator, {
        orientation: "vertical",
        placement: "standalone",
      }),
    );
    expect(verticalDropHtml).toContain('data-orientation="vertical"');
    expect(verticalDropHtml).toContain('data-placement="standalone"');
    expect(verticalDropHtml).toContain("h-full");

    const resizeHtml = renderToStaticMarkup(
      React.createElement(ResizeHandle, { ariaLabel: "Resize pane", onResizeDelta: () => {} }),
    );
    expect(resizeHtml).toContain('role="separator"');
    expect(resizeHtml).toContain('aria-label="Resize pane"');

    const scrubHtml = renderToStaticMarkup(
      React.createElement(ScrubInput, { label: "W", max: 100, min: 0, onChange: () => {}, value: 50 }),
    );
    expect(scrubHtml).toContain('role="slider"');

    const tagChipsHtml = renderToStaticMarkup(
      React.createElement(TagChipsInput, { onChange: () => {}, tags: ["alpha"] }),
    );
    expect(tagChipsHtml).toContain('role="combobox"');
    expect(tagChipsHtml).toContain('data-inkade-field="surface"');
    expect(tagChipsHtml).not.toContain('data-control="true"');
    expect(tagChipsHtml).not.toContain("focus-within:ring-");
  });

  it("renders StatusDot, FilterChip, and TaskCheckbox semantic/ARIA attributes", () => {
    const dotHtml = renderToStaticMarkup(
      React.createElement(StatusDot, { pulse: true, size: "xs", tone: "info" }),
    );
    expect(dotHtml).toContain('data-slot="status-dot"');
    expect(dotHtml).toContain('data-size="xs"');
    expect(dotHtml).toContain('data-tone="info"');
    expect(dotHtml).toContain("bg-info");
    expect(dotHtml).not.toContain("bg-blue-500");
    expect(dotHtml).toContain('data-motion-essential="pulse"');

    const successDotHtml = renderToStaticMarkup(
      React.createElement(StatusDot, { size: "sm", tone: "success" }),
    );
    expect(successDotHtml).toContain("bg-success");
    expect(successDotHtml).not.toContain("bg-emerald-500");

    const copyHtml = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "zh-CN",
        children: React.createElement(CopyButton, { value: "abc" }),
      }),
    );
    expect(copyHtml).toContain("text-success-text");
    expect(copyHtml).not.toContain("text-emerald-");

    const chipHtml = renderToStaticMarkup(
      React.createElement(FilterChip, {
        active: true,
        count: 4,
        shape: "rounded",
        children: "Active",
      }),
    );
    expect(chipHtml).toContain('data-slot="filter-chip"');
    expect(chipHtml).toContain('data-active="true"');
    expect(chipHtml).toContain('aria-pressed="true"');
    expect(chipHtml).toContain('data-touch-expand="true"');
    expect(chipHtml).toContain(">4<");

    const checkHtml = renderToStaticMarkup(
      React.createElement(TaskCheckbox, {
        ariaLabel: "Toggle task",
        checked: true,
        variant: "complete",
      }),
    );
    expect(checkHtml).toContain('data-slot="task-checkbox"');
    expect(checkHtml).toContain('role="checkbox"');
    expect(checkHtml).toContain('aria-checked="true"');
    expect(checkHtml).toContain('data-state="checked"');

    const decorativeHtml = renderToStaticMarkup(
      React.createElement(TaskCheckbox, {
        checked: false,
        decorative: true,
        variant: "subtask",
      }),
    );
    expect(decorativeHtml.startsWith("<span ")).toBe(true);
    expect(decorativeHtml).toContain('aria-hidden="true"');
    expect(decorativeHtml).not.toContain("<button");
  });

  it("wires Drawer/Dialog data-padding, DrawerHeader data-bordered, and popup data-has-close-button without leaking DOM padding", async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "http://localhost/",
    });
    if (!("getAnimations" in dom.window.Element.prototype)) {
      Object.defineProperty(dom.window.Element.prototype, "getAnimations", {
        value: () => [],
        configurable: true,
      });
    }
    const pendingRafTimers = new Set<number>();
    const globals: Record<string, unknown> = {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      Node: dom.window.Node,
      Element: dom.window.Element,
      HTMLElement: dom.window.HTMLElement,
      SVGElement: dom.window.SVGElement,
      MutationObserver: dom.window.MutationObserver,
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
      ResizeObserver: class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previousGlobals: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(globals)) {
      previousGlobals[key] = (globalThis as Record<string, unknown>)[key];
      (globalThis as Record<string, unknown>)[key] = value;
    }

    const container = dom.window.document.getElementById("root") as HTMLElement;
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          React.createElement(
            React.Fragment,
            null,
            React.createElement(
              Drawer,
              { open: true, side: "right" },
              React.createElement(
                DrawerPopup,
                { showCloseButton: true, id: "drawer-with-close" },
                React.createElement(DrawerHeader, { bordered: true, id: "drawer-header-bordered" }, "Title"),
                React.createElement(DrawerPanel, { padding: "compact", id: "drawer-panel-compact" }, "Body"),
              ),
            ),
            React.createElement(
              Drawer,
              { open: true, side: "right" },
              React.createElement(
                DrawerPopup,
                { showCloseButton: false, id: "drawer-no-close" },
                React.createElement(DrawerHeader, { id: "drawer-header-plain" }, "Title"),
                React.createElement(DrawerPanel, { padding: "none", id: "drawer-panel-none" }, "Body"),
              ),
            ),
            React.createElement(
              Drawer,
              { open: true, side: "bottom" },
              React.createElement(
                DrawerPopup,
                { showBar: false, id: "drawer-bottom-no-bar" },
                React.createElement(DrawerPanel, { padding: "none" }, "Body"),
              ),
            ),
            React.createElement(
              Drawer,
              { open: true, side: "bottom" },
              React.createElement(
                DrawerPopup,
                { showBar: true, id: "drawer-bottom-with-bar" },
                React.createElement(DrawerPanel, { padding: "none" }, "Body"),
              ),
            ),
            React.createElement(
              Dialog,
              { open: true },
              React.createElement(
                DialogPopup,
                { showCloseButton: true, id: "dialog-with-close" },
                React.createElement(DialogPanel, { padding: "compact", id: "dialog-panel-compact" }, "Body"),
              ),
            ),
            React.createElement(
              Dialog,
              { open: true },
              React.createElement(
                DialogPopup,
                { showCloseButton: false, id: "dialog-no-close" },
                React.createElement(DialogPanel, { padding: "none", id: "dialog-panel-none" }, "Body"),
              ),
            ),
            React.createElement(InkadeI18nProvider, {
              locale: "zh-CN",
              children: React.createElement(
                CommandDialog,
                { open: true },
                React.createElement("div", { id: "cmd-body" }, "Items"),
              ),
            }),
            React.createElement(
              Select,
              { open: true, defaultValue: "a" },
              React.createElement(SelectTrigger, null, React.createElement(SelectValue, null)),
              React.createElement(
                SelectPopup,
                { id: "select-popup-gutter" },
                React.createElement(SelectItem, { value: "a" }, "Alpha"),
              ),
            ),
          ),
        );
        await Promise.resolve();
      });

      const doc = dom.window.document;
      const drawerWithClose = doc.getElementById("drawer-with-close");
      const drawerNoClose = doc.getElementById("drawer-no-close");
      const headerBordered = doc.getElementById("drawer-header-bordered");
      const headerPlain = doc.getElementById("drawer-header-plain");
      const drawerCompact = doc.getElementById("drawer-panel-compact");
      const drawerNone = doc.getElementById("drawer-panel-none");
      const dialogWithClose = doc.getElementById("dialog-with-close");
      const dialogNoClose = doc.getElementById("dialog-no-close");
      const dialogCompact = doc.getElementById("dialog-panel-compact");
      const dialogNone = doc.getElementById("dialog-panel-none");

      expect(drawerWithClose?.getAttribute("data-has-close-button")).toBe("true");
      expect(drawerNoClose?.getAttribute("data-has-close-button")).toBeNull();
      expect(doc.querySelector('#drawer-bottom-no-bar [data-slot="handle"]')).toBeNull();
      expect(doc.querySelector('#drawer-bottom-with-bar [data-slot="handle"]')).not.toBeNull();
      expect(headerBordered?.getAttribute("data-bordered")).toBe("true");
      expect(headerPlain?.getAttribute("data-bordered")).toBeNull();
      expect(drawerCompact?.getAttribute("data-padding")).toBe("compact");
      expect(drawerCompact?.getAttribute("padding")).toBeNull();
      expect(drawerNone?.getAttribute("data-padding")).toBe("none");
      expect(drawerNone?.getAttribute("padding")).toBeNull();
      expect(dialogWithClose?.getAttribute("data-has-close-button")).toBe("true");
      expect(dialogNoClose?.getAttribute("data-has-close-button")).toBeNull();
      expect(dialogCompact?.getAttribute("data-padding")).toBe("compact");
      expect(dialogCompact?.getAttribute("padding")).toBeNull();
      expect(dialogNone?.getAttribute("data-padding")).toBe("none");
      expect(dialogNone?.getAttribute("padding")).toBeNull();
      const cmdRoot = doc.querySelector('[data-control-ui="command"][data-slot="dialog-root"]');
      expect(cmdRoot).not.toBeNull();
      expect(doc.body.textContent).toContain("命令面板");
      expect(doc.body.textContent).toContain("搜索要执行的命令…");
      expect(doc.body.textContent).not.toContain("Command palette");
      const selectScroll = doc.querySelector('#select-popup-gutter [data-scrollbar-gutter]');
      expect(selectScroll?.getAttribute("data-scrollbar-gutter")).toBe("stable");
    } finally {
      for (const id of pendingRafTimers) {
        dom.window.clearTimeout(id);
      }
      pendingRafTimers.clear();
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
      dom.window.close();
      for (const [key, value] of Object.entries(previousGlobals)) {
        (globalThis as Record<string, unknown>)[key] = value;
      }
    }
  });
});
