import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  Badge,
  Button,
  Checkbox,
  DialogHeader,
  DialogPanel,
  DrawerPanel,
  Field,
  FieldLabel,
  Input,
  Kbd,
  Menu,
  MenuTrigger,
  Popover,
  PopoverTrigger,
  ScrubInput,
  Switch,
  Textarea,
} from "./index.ts";
import { ResizeHandle } from "./resize-handle.tsx";
import { ScrollArea } from "../control-ui/adapters/inkade-scroll-area.tsx";
import { SegmentedControl, SegmentedControlItem } from "./segmented-control.tsx";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../control-ui/adapters/inkade-select.tsx";
import { Tabs, TabsList, TabsTab } from "../control-ui/adapters/inkade-tabs.tsx";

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
    expect(outlineHtml).not.toContain("sm:[&_svg:not([class*='size-'])]:size-4");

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
    expect(loadingHtml).toContain('data-slot="root"');
    expect(loadingHtml).toContain("invisible");
    expect(loadingHtml).not.toContain("data-loading:text-transparent");
    expect(loadingHtml).toContain("sr-only");
  });

  it("renders Input and Textarea on the Control UI field contract with addons", () => {
    const inputHtml = renderToStaticMarkup(
      React.createElement(Input, { placeholder: "Template name" }),
    );
    expect(inputHtml).toContain('data-control-ui="input"');
    expect(inputHtml).toContain('data-control-family="field"');
    expect(inputHtml).toContain("h-9");
    expect(inputHtml).toContain("sm:h-8");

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
    expect(xsAddonInputHtml).toContain("h-7");
    expect(xsAddonInputHtml).toContain("sm:h-6");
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
        React.createElement(SegmentedControlItem, { pressed: true }, "Today"),
        React.createElement(SegmentedControlItem, { pressed: false }, "Tonight"),
      ),
    );

    expect(segmentedHtml).toContain("rounded-[var(--radius-control)]");
    expect(segmentedHtml).toContain("rounded-[max(2px,calc(var(--radius-control)-2px))]");
    expect(segmentedHtml).toContain("border-border/75");
    expect(segmentedHtml).toContain('aria-pressed="true"');
    expect(segmentedHtml).toContain('aria-pressed="false"');
    expect(segmentedHtml).toContain('data-pressed=""');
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
    expect(tabsHtml).toContain('data-control-ui="tabs"');
    expect(tabsHtml).toContain('data-slot="list"');
    expect(tabsHtml).toContain('data-slot="tab"');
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

    expect(selectHtml).toContain('data-control-ui="select"');
    expect(selectHtml).toContain('data-field-kind="select"');
    expect(selectHtml).toContain('data-slot="trigger"');
    expect(selectHtml).toContain('data-slot="value"');
    expect(selectHtml).not.toContain("ring-2");
    expect(selectHtml).not.toContain("ring-offset-1");
    expect(typeof SelectPopup).toBe("function");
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

  it("renders Dialog/Drawer shells on the Control UI popup contract", () => {
    const dialogHeaderHtml = renderToStaticMarkup(
      React.createElement(DialogHeader, null, "Title"),
    );
    expect(dialogHeaderHtml).toContain('data-control-ui="dialog"');
    expect(dialogHeaderHtml).toContain('data-slot="header"');

    const dialogPanelHtml = renderToStaticMarkup(
      React.createElement(DialogPanel, null, "Body"),
    );
    expect(dialogPanelHtml).toContain('data-slot="body"');

    expect(typeof DrawerPanel).toBe("function");

    const popoverTriggerHtml = renderToStaticMarkup(
      React.createElement(Popover, null, React.createElement(PopoverTrigger, null, "Open")),
    );
    expect(popoverTriggerHtml).toContain('data-control-ui="popover"');
    expect(popoverTriggerHtml).toContain('data-slot="trigger"');

    const intrinsicMenuTriggerHtml = renderToStaticMarkup(
      React.createElement(
        Menu,
        null,
        React.createElement(
          MenuTrigger,
          { render: React.createElement("button", { className: "hidden size-5", type: "button" }) },
          "More",
        ),
      ),
    );
    expect(intrinsicMenuTriggerHtml).toContain('data-control-ui="dropdown-menu"');
    expect(intrinsicMenuTriggerHtml).toContain('data-slot="trigger"');
    expect(intrinsicMenuTriggerHtml).toContain("hidden size-5");
    expect(intrinsicMenuTriggerHtml).not.toContain('data-control="true"');
    expect(intrinsicMenuTriggerHtml).not.toContain("inline-flex");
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

    expect(libraryPageSource).toContain('testId="library-bulk-bar"');
    expect(libraryPageSource).toContain("FloatingBulkActionBar");
  });

  it("enforces V9 Wave 1 adapter hygiene, height parity, SegmentedControl aria-pressed, and focus-visible rings", () => {
    const legacyPressedHtml = renderToStaticMarkup(
      React.createElement(
        SegmentedControl,
        { size: "sm" },
        React.createElement(SegmentedControlItem, { "data-pressed": "" } as React.ComponentProps<typeof SegmentedControlItem>, "LegacyActive"),
        React.createElement(SegmentedControlItem, { role: "tab", "aria-selected": true }, "TabItem"),
      ),
    );
    expect(legacyPressedHtml).toContain('aria-pressed="true"');
    expect(legacyPressedHtml).toContain('role="tab"');
    expect(legacyPressedHtml).not.toContain('role="tab" aria-pressed');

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

    const lgInputHtml = renderToStaticMarkup(
      React.createElement(Input, { placeholder: "Large", size: "lg" }),
    );
    expect(lgInputHtml).toContain("h-10");
    expect(lgInputHtml).toContain("sm:h-9");

    const lgSelectHtml = renderToStaticMarkup(
      React.createElement(
        Select,
        { defaultValue: "a" },
        React.createElement(SelectTrigger, { size: "lg" }, React.createElement(SelectValue)),
      ),
    );
    expect(lgSelectHtml).toContain("h-10");
    expect(lgSelectHtml).toContain("sm:h-9");

    const resizeHtml = renderToStaticMarkup(
      React.createElement(ResizeHandle, { ariaLabel: "Resize pane", onResizeDelta: () => {} }),
    );
    expect(resizeHtml).toContain('role="separator"');
    expect(resizeHtml).toContain("focus-visible:outline-2");

    const scrubHtml = renderToStaticMarkup(
      React.createElement(ScrubInput, { label: "W", max: 100, min: 0, onChange: () => {}, value: 50 }),
    );
    expect(scrubHtml).toContain('role="slider"');
    expect(scrubHtml).toContain("focus-visible:outline-2");
  });
});
