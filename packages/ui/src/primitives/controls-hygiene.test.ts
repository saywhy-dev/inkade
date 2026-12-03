import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Badge, Button, Checkbox, Field, FieldLabel, Input, Kbd, Switch, Textarea } from "./index.ts";
import { ScrollArea } from "./scroll-area.tsx";
import { SegmentedControl, SegmentedControlItem } from "./segmented-control.tsx";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./select.tsx";
import { Tabs, TabsList, TabsTab } from "./tabs.tsx";

describe("controls-hygiene", () => {
  it("renders Button with the Control UI variant/tone/size contract and a stable loading state", () => {
    const outlineHtml = renderToStaticMarkup(
      React.createElement(Button, { size: "xs", variant: "outline" }, "Edit"),
    );
    expect(outlineHtml).toContain('data-control-ui="button"');
    expect(outlineHtml).toContain('data-variant="surface"');
    expect(outlineHtml).toContain('data-tone="neutral"');
    expect(outlineHtml).toContain('data-size="xs"');
    expect(outlineHtml).toContain('type="button"');
    expect(outlineHtml).toContain("h-7");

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
    expect(iconHtml).toContain("size-7");

    const loadingHtml = renderToStaticMarkup(
      React.createElement(Button, { loading: true }, "Save"),
    );
    expect(loadingHtml).toContain('data-loading=""');
    expect(loadingHtml).toContain('aria-disabled="true"');
    expect(loadingHtml).toContain("disabled");
    expect(loadingHtml).toContain('data-control-ui="spinner"');
    expect(loadingHtml).toContain('data-slot="button-loading-indicator"');
    expect(loadingHtml).toContain("sr-only");
  });

  it("renders Input and Textarea on the Control UI field contract with addons", () => {
    const inputHtml = renderToStaticMarkup(
      React.createElement(Input, { placeholder: "Template name" }),
    );
    expect(inputHtml).toContain('data-control-ui="input"');
    expect(inputHtml).toContain('data-control-family="field"');
    expect(inputHtml).toContain("h-8.5");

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
    expect(xsAddonInputHtml).toContain("h-6.5");
    expect(xsAddonInputHtml).toContain('data-control-ui="input-group" data-control-family="field" data-field-kind="input-group" data-slot="addon"');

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
    expect(textareaHtml).toContain("field-sizing-content");
    expect(textareaHtml).not.toContain("has-focus-visible:ring-2");
    expect(textareaHtml).not.toContain("before:shadow");
  });

  it("renders SegmentedControl with concentric item radii, sm height parity, and single-stroke indicator", () => {
    const segmentedHtml = renderToStaticMarkup(
      React.createElement(
        SegmentedControl,
        { size: "sm" },
        React.createElement(SegmentedControlItem, { "aria-current": "page" }, "Today"),
        React.createElement(SegmentedControlItem, null, "Tonight"),
      ),
    );

    expect(segmentedHtml).toContain("rounded-[calc(var(--radius-md)-2px)]");
    expect(segmentedHtml).toContain("border-border/75");
    expect(segmentedHtml).toContain("sm:h-6");
    expect(segmentedHtml).toContain("sm:text-xs");
    expect(segmentedHtml).not.toContain("border-white/22");
    expect(segmentedHtml).not.toContain("inset_0_1px_0");
    expect(segmentedHtml).not.toContain("elevation-inset-field");
    expect(segmentedHtml).not.toContain("ring-1");
    expect(segmentedHtml).not.toContain("ring-2");
  });

  it("renders Tabs underline indicator and semantic dark Checkbox/Switch controls cleanly", () => {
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
    expect(tabsHtml).toContain("data-[orientation=horizontal]:h-0.5");
    expect(tabsHtml).toContain("sm:text-xs");
    expect(tabsHtml).not.toContain("hover:text-muted-foreground");

    const switchHtml = renderToStaticMarkup(
      React.createElement(Switch, { defaultChecked: true }),
    );
    expect(switchHtml).toContain('role="switch"');
    expect(switchHtml).toContain('aria-checked="true"');
    expect(switchHtml).toContain('data-control-ui="switch"');
    expect(switchHtml).toContain('data-slot="thumb"');
    expect(switchHtml).not.toContain("indigo-500");

    const badgeHtml = renderToStaticMarkup(
      React.createElement(Badge, { variant: "warning", size: "sm" }, "Beta"),
    );
    expect(badgeHtml).toContain('data-control-ui="badge"');
    expect(badgeHtml).toContain('data-color="yellow"');
    expect(badgeHtml).toContain('data-size="sm"');

    const checkboxHtml = renderToStaticMarkup(
      React.createElement(Checkbox, { defaultChecked: true }),
    );
    expect(checkboxHtml).toContain('role="checkbox"');
    expect(checkboxHtml).toContain('aria-checked="true"');
    expect(checkboxHtml).toContain('data-control-ui="checkbox"');
    expect(checkboxHtml).toContain('data-slot="indicator"');
    expect(checkboxHtml).not.toContain("border-white/42");
  });

  it("renders SelectTrigger cleanly without ring halo and preserves concentric menu-item & viewport contracts", () => {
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

    expect(selectHtml).toContain("var(--border-focus)");
    expect(selectHtml).not.toContain("ring-2");
    expect(selectHtml).not.toContain("ring-offset-1");
    expect(selectHtml).not.toContain("not-dark:bg-clip-padding");
    expect(selectHtml).not.toContain("before:shadow");
    expect(typeof SelectPopup).toBe("function");

    const primitivesDir = import.meta.dir;
    const selectSource = readFileSync(join(primitivesDir, "select.tsx"), "utf8");
    const menuSource = readFileSync(join(primitivesDir, "menu.tsx"), "utf8");
    const popoverSource = readFileSync(join(primitivesDir, "popover.tsx"), "utf8");

    expect(selectSource).toContain("rounded-[var(--radius-menu-item)]");
    expect(menuSource).toContain("rounded-[var(--radius-menu-item)]");
    expect(popoverSource).toContain("viewportClassName");
    expect(popoverSource).not.toContain("**:data-current:w-[");
  });

  it("enforces V4.4 Textarea grid display, Field 6px rhythm, Button Kbd foreground inheritance, and ScrollArea hooks", () => {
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
    expect(fieldHtml).toContain('data-control-ui="textarea"');
    expect(fieldHtml).not.toContain("inline-grid");

    const buttonWithKbdHtml = renderToStaticMarkup(
      React.createElement(Button, { size: "xs", variant: "default" }, React.createElement(Kbd, null, "K")),
    );
    expect(buttonWithKbdHtml).toContain("data-control-ui=kbd");
    expect(buttonWithKbdHtml).toContain('data-control-ui="kbd"');

    const scrollHtml = renderToStaticMarkup(
      React.createElement(
        ScrollArea,
        { onViewportScroll: () => {}, viewportClassName: "qa-vp" },
        React.createElement("div", null, "Body"),
      ),
    );
    expect(scrollHtml).toContain("qa-vp");
  });

  it("enforces V4.5 Popover content wrapper, Dialog/Drawer form flex containment, and Drawer Control UI contract", () => {
    const primitivesDir = import.meta.dir;
    const popoverSource = readFileSync(join(primitivesDir, "popover.tsx"), "utf8");
    const dialogSource = readFileSync(join(primitivesDir, "dialog.tsx"), "utf8");
    const drawerSource = readFileSync(join(primitivesDir, "drawer.tsx"), "utf8");

    expect(popoverSource).toContain('data-slot="popover-content"');
    expect(popoverSource).toContain("flex min-h-full w-full flex-col");

    expect(dialogSource).toContain("overflow-hidden");
    expect(dialogSource).toContain(
      "[&>form]:flex [&>form]:min-h-0 [&>form]:flex-1 [&>form]:flex-col",
    );
    expect(dialogSource).toContain('<ScrollArea className="min-h-0 flex-1"');

    expect(drawerSource).toContain(
      "[&>form]:flex [&>form]:min-h-0 [&>form]:flex-1 [&>form]:flex-col",
    );
    expect(drawerSource).toContain("data-nested-drawer-open:overflow-hidden");
    expect(drawerSource).not.toContain('"relative flex max-h-full min-h-0 w-full min-w-0 flex-col overflow-hidden');
    expect(drawerSource).toContain("min-h-0 flex-1 touch-auto");
    expect(drawerSource).toContain("export type DrawerSide =");
    expect(drawerSource).toContain("export type DrawerSurface =");
    expect(drawerSource).toContain("export type DrawerVariant =");
    expect(drawerSource).toContain("data-side={resolvedSide}");
    expect(drawerSource).toContain("data-surface={resolvedSurface}");
    expect(drawerSource).toContain("data-variant={variant}");
  });

  it("enforces mobile bulk-bar placement in DocumentListView", () => {
    const primitivesDir = import.meta.dir;
    const libraryPageSource = readFileSync(
      join(
        primitivesDir,
        "..",
        "..",
        "..",
        "..",
        "apps",
        "web",
        "src",
        "features",
        "library",
        "DocumentListView.tsx",
      ),
      "utf8",
    );

    expect(libraryPageSource).toContain('data-testid="library-bulk-bar"');
    expect(libraryPageSource).toContain("bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))]");
  });
});
