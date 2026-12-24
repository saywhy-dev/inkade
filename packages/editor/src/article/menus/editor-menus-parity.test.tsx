import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { InkadeI18nProvider, t } from "@inkade/i18n";
import { Editor, EditorContent } from "@tiptap/react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushEditorTasks, installEditorDomEnv, type EditorDomEnv } from "../../test-utils/dom-env.ts";
import { createArticleEditorExtensions } from "../extensions/create-extensions.ts";
import { buildArticleSlashCommands } from "../article-editor/slash-commands.tsx";
import { resolveSelectionBubbleFlipOptions } from "./BubbleMenuDrawers.tsx";
import { BubbleHighlightPanel } from "../../core/BubbleHighlightPanel.tsx";
import { BubbleMenuControls } from "./editor-bubble-menu-controls.tsx";
import { EditorContextMenu, resolveContextMenuPlacement } from "./EditorContextMenu.tsx";
import { resolveTableSubmenuPlacement } from "./editor-table-context-items.tsx";
import {
  resolveDesktopTableRailLayout,
  resolveMobileTablePillLayout,
} from "./table-edge-geometry.ts";
import { TableEdgeRailButtons } from "./TableEdgeRailButtons.tsx";
import { TriggerCommandMenu } from "./TriggerCommandMenu.tsx";
import type { BubbleMenuEditorState } from "./use-bubble-menu-editor-state.ts";

let domEnv: EditorDomEnv | null = null;
let editor: Editor | null = null;
let root: Root | null = null;

function createTableEditor(): Editor {
  const host = document.createElement("div");
  document.body.appendChild(host);
  editor = new Editor({
    element: host,
    extensions: createArticleEditorExtensions({
      emptyDocPlaceholder: "Write...",
      focusedLinePlaceholder: "Slash...",
      getBindingById: () => undefined,
    }),
    content: "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |",
    contentType: "markdown",
  });
  return editor;
}

const DEFAULT_BUBBLE_STATE: BubbleMenuEditorState = {
  blockLabelKey: "editor.bubbleTurnParagraph",
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  code: false,
  link: false,
  linkHref: "",
  highlight: false,
};

describe("Article editor Linear-parity menus & table edge geometry", () => {
  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "zh-CN" });
  });

  afterEach(async () => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    editor?.destroy();
    editor = null;
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("caps table context menu at <=10 Level-1 items with delete visible, flips upward on desktop, and renders bottom sheet with inline accordion on mobile", async () => {
    const ed = createTableEditor();
    root = createRoot(domEnv!.container);

    // Desktop placement flips upward near bottom and submenu flips left near right edge
    const flippedUp = resolveContextMenuPlacement(
      { x: 1350, y: 840, href: null, wikilinkTarget: null, inTable: true },
      { width: 1440, height: 900 },
      { width: 224, height: 340 },
    );
    expect(flippedUp.top).toBe(500);
    expect(flippedUp.left).toBe(1440 - 224 - 12);

    const submenuLeft = resolveTableSubmenuPlacement(
      { left: 1180, right: 1404, top: 620 },
      { width: 1440, height: 900 },
      6,
    );
    expect(submenuLeft.left).toBe(1180 - 176 - 4);

    // Desktop Level-1 render: <= 10 items, delete actions immediately present
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    await act(async () => {
      root!.render(
        <EditorContextMenu
          editor={ed}
          menuState={{ x: 200, y: 200, href: null, wikilinkTarget: null, inTable: true }}
          onClose={() => undefined}
        />,
      );
      await Promise.resolve();
    });

    const desktopMenu = document.querySelector('[data-slot="editor-context-menu"]')!;
    expect(desktopMenu.getAttribute("data-layout")).toBe("desktop-popover");
    const level1Items = desktopMenu.querySelectorAll('[role="menuitem"]');
    expect(level1Items.length).toBeLessThanOrEqual(10);
    expect(desktopMenu.textContent).toContain("删除表格");
    expect(desktopMenu.textContent).toContain("移动");
    expect(desktopMenu.textContent).toContain("格式与排序");

    // Mobile (<768px): renders bottom sheet with safe bottom clearance & inline accordion submenu
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    await act(async () => {
      window.dispatchEvent(new window.Event("resize"));
      await Promise.resolve();
    });

    const mobileSheet = document.querySelector('[data-slot="editor-context-menu"]')!;
    expect(mobileSheet.getAttribute("data-layout")).toBe("bottom-sheet");
    expect(mobileSheet.className).toContain("max-h-[68dvh]");
    expect(mobileSheet.className).toContain("pb-[calc(env(safe-area-inset-bottom)+4.5rem)]");
    expect(document.querySelector('[data-testid="editor-context-menu-scrim"]')).toBeTruthy();

    const moveTrigger = mobileSheet.querySelector<HTMLButtonElement>('[data-testid="table-submenu-move"]')!;
    await act(async () => {
      moveTrigger.click();
      await Promise.resolve();
    });
    const inlineSubmenu = mobileSheet.querySelector('[data-slot="editor-context-menu-submenu"]');
    expect(inlineSubmenu).toBeTruthy();
    expect(inlineSubmenu?.textContent).toContain("上移行");
  });

  it("stops Escape propagation on EditorContextMenu so enclosing drawers stay open", async () => {
    const ed = createTableEditor();
    root = createRoot(domEnv!.container);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    let closedCount = 0;
    let outerEscCount = 0;
    const onOuterKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") outerEscCount += 1;
    };
    window.addEventListener("keydown", onOuterKeyDown);
    try {
      await act(async () => {
        root!.render(
          <EditorContextMenu
            editor={ed}
            menuState={{ x: 200, y: 200, href: null, wikilinkTarget: null, inTable: true }}
            onClose={() => {
              closedCount += 1;
            }}
          />,
        );
        await Promise.resolve();
      });

      const escEvent = new window.KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      await act(async () => {
        document.dispatchEvent(escEvent);
        await Promise.resolve();
      });

      expect(closedCount).toBe(1);
      expect(outerEscCount).toBe(0);
    } finally {
      window.removeEventListener("keydown", onOuterKeyDown);
    }
  });

  it("renders mobile compact touch pill bar without overlapping right scrollbar, and docks desktop right controls when overflowing", async () => {
    const mobileAbove = resolveMobileTablePillLayout(
      {
        wrapperLeft: 16,
        wrapperTop: 180,
        wrapperRight: 374,
        wrapperBottom: 360,
        containerTop: 52,
        containerRight: 376,
        hasHorizontalOverflow: true,
      },
      { width: 390, height: 844 },
    );
    expect(mobileAbove.placement).toBe("above");
    expect(mobileAbove.top).toBe(144);
    expect(mobileAbove.left).toBe(16);

    const mobileFlushTop = resolveMobileTablePillLayout(
      {
        wrapperLeft: 16,
        wrapperTop: 60,
        wrapperRight: 374,
        wrapperBottom: 240,
        containerTop: 52,
        containerRight: 376,
        hasHorizontalOverflow: true,
      },
      { width: 390, height: 844 },
    );
    expect(mobileFlushTop.placement).toBe("below");
    expect(mobileFlushTop.top).toBe(246);

    const desktopOverflow = resolveDesktopTableRailLayout(
      { left: 100, top: 200, right: 1180, bottom: 420, width: 1080, height: 220 },
      {
        wrapperLeft: 100,
        wrapperTop: 200,
        wrapperRight: 900,
        wrapperBottom: 420,
        containerTop: 50,
        containerRight: 1380,
        hasHorizontalOverflow: true,
      },
      { width: 1440, height: 900 },
    );
    expect(desktopOverflow.showRightRail).toBe(false);

    const desktopNormal = resolveDesktopTableRailLayout(
      { left: 260, top: 200, right: 980, bottom: 420, width: 720, height: 220 },
      {
        wrapperLeft: 260,
        wrapperTop: 200,
        wrapperRight: 980,
        wrapperBottom: 420,
        containerTop: 50,
        containerRight: 1380,
        hasHorizontalOverflow: false,
      },
      { width: 1440, height: 900 },
    );
    expect(desktopNormal.showRightRail).toBe(true);
    expect(desktopNormal.rightRailLeft).toBe(984);

    root = createRoot(domEnv!.container);
    await act(async () => {
      root!.render(
        <TableEdgeRailButtons
          bounds={{
            wrapperLeft: 16,
            wrapperTop: 180,
            wrapperRight: 374,
            wrapperBottom: 360,
            containerTop: 52,
            containerRight: 376,
            hasHorizontalOverflow: true,
          }}
          isTouchOrNarrow={true}
          onAddColumn={() => undefined}
          onAddRow={() => undefined}
          onOpenMenu={() => undefined}
          rect={{ left: 16, top: 180, right: 620, bottom: 360, width: 604, height: 180 }}
          viewport={{ width: 390, height: 844 }}
        />,
      );
      await Promise.resolve();
    });

    const pillBar = domEnv!.container.querySelector('[data-testid="table-touch-pill-bar"]')!;
    expect(pillBar).toBeTruthy();
    expect(pillBar.getAttribute("data-layout")).toBe("touch-pill");
    expect(pillBar.querySelectorAll("button")).toHaveLength(3);

    await act(async () => {
      root!.render(
        <TableEdgeRailButtons
          bounds={{
            wrapperLeft: 100,
            wrapperTop: 200,
            wrapperRight: 900,
            wrapperBottom: 420,
            containerTop: 50,
            containerRight: 1380,
            hasHorizontalOverflow: true,
          }}
          isTouchOrNarrow={false}
          onAddColumn={() => undefined}
          onAddRow={() => undefined}
          onOpenMenu={() => undefined}
          rect={{ left: 100, top: 200, right: 1180, bottom: 420, width: 1080, height: 220 }}
          viewport={{ width: 1440, height: 900 }}
        />,
      );
      await Promise.resolve();
    });
    expect(domEnv!.container.querySelector('[data-testid="table-edge-top-dock"]')).toBeTruthy();
  });

  it("renders spacious BubbleHighlightPanel, crisp SVG strikethrough icon, and top-flip boundary", async () => {
    const ed = createTableEditor();
    root = createRoot(domEnv!.container);

    const flipOpts = resolveSelectionBubbleFlipOptions(ed.view.dom, document.body);
    expect(flipOpts.boundary).toEqual([ed.view.dom, document.body]);
    expect(flipOpts.crossAxis).toBe(false);

    let appliedNote = "";
    await act(async () => {
      root!.render(
        <>
          <BubbleHighlightPanel
            color="amber"
            onApply={(_color, note) => {
              appliedNote = note;
            }}
            onClear={() => undefined}
            onClose={() => undefined}
            onColorChange={() => undefined}
            onCreateComment={() => undefined}
          />
          <BubbleMenuControls
            currentBlockLabel="正文"
            drawerKind="closed"
            editor={ed}
            editorState={DEFAULT_BUBBLE_STATE}
            onOpenAiMenu={() => undefined}
            setDrawer={() => undefined}
          />
        </>,
      );
      await Promise.resolve();
    });

    const panel = domEnv!.container.querySelector('[data-slot="editor-bubble-highlight-panel"]')!;
    expect(panel.className).toContain("w-[min(21rem,calc(100vw-2rem))]");
    const textarea = panel.querySelector("textarea")!;
    expect(textarea).toBeTruthy();
    expect(textarea.className).toContain("w-full");
    expect(panel.textContent).toContain("保存批注");

    const form = panel.querySelector("form")!;
    await act(async () => {
      const valueDescriptor = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      );
      valueDescriptor?.set?.call(textarea, "Linear craft note");
      textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
      form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(appliedNote).toBe("Linear craft note");

    const strikeBtn = domEnv!.container.querySelector('button[aria-label="删除线"]')!;
    const strikeSvg = strikeBtn.querySelector("svg");
    expect(strikeSvg).toBeTruthy();
    expect(strikeSvg?.querySelectorAll("path")).toHaveLength(2);
    expect(strikeSvg?.querySelectorAll("line")).toHaveLength(1);
  });

  it("keeps BubbleHighlightPanel color swatches from submitting on ArrowRight when submitOnColorClick is true", async () => {
    const ed = createTableEditor();
    root = createRoot(domEnv!.container);
    const applied: string[] = [];

    await act(async () => {
      root!.render(
        <BubbleHighlightPanel
          color="amber"
          onApply={(color) => {
            applied.push(color);
          }}
          onColorChange={() => undefined}
          onClose={() => undefined}
          submitOnColorClick
        />,
      );
      await Promise.resolve();
    });

    const panel = domEnv!.container.querySelector('[data-slot="editor-bubble-highlight-panel"]')!;
    const radios = [...panel.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios).toHaveLength(6);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");

    act(() => {
      radios[0]?.dispatchEvent(
        new domEnv!.window.KeyboardEvent("keydown", {
          key: "ArrowRight",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(applied).toEqual([]);
    expect(domEnv!.document.activeElement).toBe(radios[1] ?? null);
    expect(radios[1]?.tabIndex).toBe(0);
    expect(radios[0]?.tabIndex).toBe(-1);

    act(() => {
      radios[1]?.click();
    });
    expect(applied).toEqual(["rose"]);
    expect(ed).toBeTruthy();
  });

  it("renders Linear compact single-line Slash rows without descriptions or heavy legend footer", async () => {
    const ed = createTableEditor();
    const commands = buildArticleSlashCommands({
      editor: ed,
      t,
      docTitle: "Doc",
      bindings: [],
      onOpenImageDialog: () => undefined,
      onOpenTemplatePicker: () => undefined,
      onOpenChipPicker: () => undefined,
      onInsertBindingChip: () => undefined,
    }).map((cmd) => ({ triggerKind: "slash" as const, ...cmd }));

    root = createRoot(domEnv!.container);
    await act(async () => {
      root!.render(
        <TriggerCommandMenu
          creatingMentionDoc={false}
          editor={ed}
          items={commands}
          onHoverIndex={() => undefined}
          onSelectIndex={() => undefined}
          selectedIdx={0}
          triggerMatch={{ kind: "slash", query: "", rangeFrom: 0, rangeTo: 1 }}
        />,
      );
      await Promise.resolve();
    });

    const menu = document.querySelector('[data-testid="editor-trigger-menu"]')!;
    expect(menu).toBeTruthy();
    const scrollBox = menu.querySelector(
      '[data-slot="floating-trigger-scroll"] [data-scroll-area-viewport]',
    )!;
    expect(scrollBox.className).toContain("max-h-[min(460px,62vh)]");
    expect(menu.textContent).not.toContain("插入 3×3 Markdown 表格");
    expect(menu.textContent).not.toContain("Esc");
  });

  it("keeps CalloutNodeView kind chevron visible on touch/coarse pointers and omits text label on table touch menu trigger", async () => {
    editor = new Editor({
      extensions: createArticleEditorExtensions({
        emptyDocPlaceholder: "Write...",
        focusedLinePlaceholder: "Slash...",
        getBindingById: () => undefined,
      }),
      content: "> [!note]\n> Touch test body",
      contentType: "markdown",
    });

    root = createRoot(domEnv!.container);
    await act(async () => {
      root!.render(
        <InkadeI18nProvider locale="zh-CN">
          <EditorContent editor={editor} />
          <TableEdgeRailButtons
            bounds={{
              wrapperLeft: 16,
              wrapperTop: 180,
              wrapperRight: 374,
              wrapperBottom: 360,
              containerTop: 52,
              containerRight: 374,
              hasHorizontalOverflow: false,
            }}
            isTouchOrNarrow
            onAddColumn={() => undefined}
            onAddRow={() => undefined}
            onOpenMenu={() => undefined}
            rect={{ left: 16, top: 180, right: 374, bottom: 360, width: 358, height: 180 }}
            viewport={{ width: 390, height: 844 }}
          />
        </InkadeI18nProvider>,
      );
      await flushEditorTasks();
    });

    const calloutChevron = domEnv!.container.querySelector(".inkade-callout button svg:last-of-type");
    expect(calloutChevron?.getAttribute("class") ?? "").toContain("pointer-coarse:opacity-75");
    expect(calloutChevron?.getAttribute("class") ?? "").toContain("[@media(hover:none)]:opacity-75");
    const menuTrigger = domEnv!.container.querySelector('[data-testid="table-edge-menu-trigger"]')!;
    expect(menuTrigger.textContent?.trim()).toBe("");
  });

  it("supports keyboard navigation and ArrowRight/ArrowLeft table submenu control on desktop EditorContextMenu", async () => {
    const ed = createTableEditor();
    root = createRoot(domEnv!.container);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    await act(async () => {
      root!.render(
        <EditorContextMenu
          editor={ed}
          menuState={{ x: 200, y: 200, href: null, wikilinkTarget: null, inTable: true }}
          onClose={() => undefined}
        />,
      );
      await Promise.resolve();
    });

    const menu = document.querySelector<HTMLElement>('[data-slot="editor-context-menu"]')!;
    expect(menu.getAttribute("aria-label")).toBeTruthy();
    const moveTrigger = menu.querySelector<HTMLButtonElement>('[data-testid="table-submenu-move"]')!;
    await act(async () => {
      moveTrigger.focus();
      moveTrigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    const submenu = document.querySelector<HTMLElement>('[data-slot="editor-context-menu-submenu"]');
    expect(submenu).not.toBeNull();
    const firstSubItem = submenu?.querySelector<HTMLButtonElement>('[role="menuitem"]');
    expect(firstSubItem).toBeTruthy();
    expect(document.activeElement).toBe(firstSubItem ?? null);
    await act(async () => {
      firstSubItem!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(document.querySelector('[data-slot="editor-context-menu-submenu"]')).toBeNull();
    expect(document.activeElement).toBe(moveTrigger);
  });
});
