import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { BUILTIN_CLIPPER_TEMPLATES } from "@inkade/clipper-core/templates/presets";
import { initInkadeI18n, zhCN } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { computeTemplateDiff } from "../../core/templates/diff.ts";
import { TEMPLATE_STARTER_BLUEPRINTS } from "./template-blueprints.ts";
import { TemplateDiffDialog } from "./TemplateDiffDialog.tsx";
import { TemplateDirectory } from "./TemplateDirectory.tsx";
import { TemplateDryRunTester } from "./TemplateDryRunTester.tsx";
import { useTemplateManagerState } from "./useTemplateManagerState.ts";

const DOM_GLOBAL_KEYS = [
  "window",
  "document",
  "navigator",
  "Node",
  "Element",
  "HTMLElement",
  "HTMLButtonElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "SVGElement",
  "KeyboardEvent",
  "MouseEvent",
  "PointerEvent",
  "Event",
  "FocusEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "matchMedia",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

class NoopResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function setupDom() {
  const previous = new Map<string, PropertyDescriptor | undefined>(
    DOM_GLOBAL_KEYS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://example.com/",
    pretendToBeVisual: true,
  });
  const win = dom.window;
  const matchMedia = (query: string): MediaQueryList =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList;

  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    SVGElement: win.SVGElement,
    KeyboardEvent: win.KeyboardEvent,
    MouseEvent: win.MouseEvent,
    PointerEvent: win.MouseEvent,
    Event: win.Event,
    FocusEvent: win.FocusEvent,
    MutationObserver: win.MutationObserver,
    ResizeObserver: NoopResizeObserver,
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    matchMedia,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }

  return {
    container: win.document.getElementById("root") as HTMLElement,
    doc: win.document,
    cleanup: () => {
      for (const key of DOM_GLOBAL_KEYS) {
        const descriptor = previous.get(key);
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as Record<string, unknown>)[key];
      }
      dom.window.close();
    },
  };
}

describe("Stage 5.4 C19 template diff preview & dry-run error display", () => {
  let dom: ReturnType<typeof setupDom> | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    initInkadeI18n("zh-CN");
    dom = setupDom();
    root = createRoot(dom.container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      root = null;
    }
    dom?.cleanup();
    dom = null;
  });

  test("TemplateDiffDialog displays added/modified/removed counts, changed fields, and allows cancel", () => {
    const first = BUILTIN_CLIPPER_TEMPLATES[0]!;
    const second = BUILTIN_CLIPPER_TEMPLATES[1]!;
    const diff = computeTemplateDiff([first, second], [{ ...first, name: "Updated First" }]);
    let canceled = 0;
    let confirmed = 0;

    act(() => {
      root?.render(
        <TemplateDiffDialog
          confirmLabel={zhCN.clipper.templateDiffConfirmResetBtn}
          description="Preview"
          diff={diff}
          importStrategy="merge"
          onCancel={() => {
            canceled += 1;
          }}
          onConfirm={() => {
            confirmed += 1;
          }}
          onImportStrategyChange={() => undefined}
          open
          title={zhCN.clipper.templateDiffResetTitle}
        />,
      );
    });

    const bodyText = dom!.doc.body.textContent ?? "";
    expect(bodyText).toContain(zhCN.clipper.templateDiffResetTitle);
    expect(bodyText).toContain("Updated First");
    expect(bodyText).toContain("name");
    expect(bodyText).toContain(second.name);

    const cancelBtn = Array.from(dom!.doc.body.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes(zhCN.common.cancel),
    );
    expect(cancelBtn).toBeDefined();
    act(() => {
      cancelBtn?.click();
    });
    expect(canceled).toBe(1);
    expect(confirmed).toBe(0);
  });

  test("TemplateDirectory localizes built-in template names and matches English search", () => {
    initInkadeI18n("en-US");
    act(() => {
      root?.render(
        <TemplateDirectory
          isDirty={false}
          onCreateFromBlueprint={() => undefined}
          onSelectTemplate={() => undefined}
          selectedId={BUILTIN_CLIPPER_TEMPLATES[0]!.id}
          templates={BUILTIN_CLIPPER_TEMPLATES}
        />,
      );
    });
    const text = dom!.container.textContent ?? "";
    expect(text).toContain("General Web Article");
    expect(text).not.toContain("通用网页文章");

    const search = dom!.container.querySelector<HTMLInputElement>('input[type="search"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        dom!.doc.defaultView!.HTMLInputElement.prototype,
        "value",
      )?.set?.call(search, "General Web Article");
      search.dispatchEvent(new dom!.doc.defaultView!.Event("input", { bubbles: true }));
    });
    const templateButtons = [
      ...dom!.container.querySelectorAll<HTMLButtonElement>("[data-template-id]"),
    ];
    expect(templateButtons).toHaveLength(1);
    expect(templateButtons[0]?.getAttribute("data-template-id")).toBe(
      BUILTIN_CLIPPER_TEMPLATES[0]!.id,
    );
    expect(templateButtons[0]?.textContent).toContain("General Web Article");
  });

  test("TemplateDryRunTester surfaces syntax error line and column prominently", () => {
    act(() => {
      root?.render(
        <TemplateDryRunTester
          onChangeTestUrl={() => undefined}
          onLoadActiveTab={() => undefined}
          open
          preview={{
            matched: null,
            plan: null,
            error: "tag {% if %} not closed, line: 4, col: 7",
          }}
          selectedTemplateId={BUILTIN_CLIPPER_TEMPLATES[0]!.id}
          testUrl="https://example.com"
        />,
      );
    });

    const err = dom!.container.querySelector('[data-testid="template-dry-run-error"]');
    expect(err).not.toBeNull();
    expect(err?.textContent).toContain("4");
    expect(err?.textContent).toContain("7");
  });

  test("useTemplateManagerState guards create, blueprint, import, and reset behind dirty confirmation", async () => {
    let api!: ReturnType<typeof useTemplateManagerState>;
    function Harness() {
      api = useTemplateManagerState({ client: null });
      return null;
    }
    act(() => {
      root?.render(<Harness />);
    });

    // Wait for initial reset effect so form matches selected template
    await act(async () => {
      await Promise.resolve();
    });

    // Mark form dirty
    act(() => {
      api.form.setValue("name", "Unsaved Edit", { shouldDirty: true });
    });
    expect(api.isDirty).toBe(true);

    const beforeCount = api.templates.length;

    await act(async () => {
      await api.handleCreateTemplate();
    });
    expect(api.pendingSwitchId).toBe("create");
    expect(api.templates.length).toBe(beforeCount);

    act(() => {
      api.handleCancelPendingAction();
    });
    expect(api.pendingSwitchId).toBeNull();

    await act(async () => {
      await api.handleCreateFromBlueprint(TEMPLATE_STARTER_BLUEPRINTS[0]!);
    });
    expect(api.pendingSwitchId).toBe("blueprint");
    expect(api.templates.length).toBe(beforeCount);

    act(() => {
      api.handleRequestResetBuiltins();
    });
    expect(api.pendingSwitchId).toBe("reset");
    expect(api.resetPreviewOpen).toBe(false);

    const fakeFile = new File(
      [JSON.stringify([BUILTIN_CLIPPER_TEMPLATES[0]])],
      "templates.json",
      { type: "application/json" },
    );
    await act(async () => {
      await api.handleImportJson({
        target: { files: [fakeFile], value: "templates.json" },
      } as unknown as React.ChangeEvent<HTMLInputElement>);
    });
    expect(api.pendingSwitchId).toBe("import");
    expect(api.pendingImport).toBeNull();
  });
});
