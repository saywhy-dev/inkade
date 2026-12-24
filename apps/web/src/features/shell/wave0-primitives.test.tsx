import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import { InkadeI18nProvider, useInkadeTranslation } from "@inkade/i18n";
import { Button, EntityPickerPopover } from "@inkade/ui";
import { act } from "react";
import { GlobalShortcutsDrawer } from "../../components/GlobalShortcutsDrawer.tsx";
import {
  createRoot,
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  buildDocumentContextMenuEntries,
  buildSpaceContextMenuEntries,
  type DocumentContextMenuHandlers,
  type SpaceContextMenuHandlers,
} from "./EntityContextMenus.tsx";
import { EntityContextMenu } from "./EntityContextMenu.tsx";
import {
  type ActiveFilterRule,
  type FilterDimensionDefinition,
  toggleFilterRuleOperator,
  toggleFilterRuleValue,
  UnifiedFilterChipsBar,
} from "./UnifiedFilterBuilder.tsx";

const SAMPLE_DIMENSIONS: readonly FilterDimensionDefinition[] = [
  {
    id: "priority",
    label: "Priority",
    multiple: true,
    options: [
      { value: "high", label: "High" },
      { value: "medium", label: "Medium" },
      { value: "low", label: "Low" },
    ],
  },
  {
    id: "kind",
    label: "Kind",
    multiple: false,
    options: [
      { value: "article", label: "Article" },
      { value: "outline", label: "Outline" },
    ],
  },
];

const PICKER_OPTIONS = [
  { value: "eng", label: "Engineering" },
  { value: "design", label: "Design" },
  { value: "growth", label: "Growth" },
];

function typeInto(input: HTMLInputElement, value: string): void {
  act(() => {
    // Native setter bypasses React's value tracker so the controlled input really re-renders.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function pressKey(target: Element, key: string, init: KeyboardEventInit = {}): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...init }));
  });
}

/**
 * JSDOM gaps that Base UI's context-menu anchoring relies on: a `DOMRect` stub without `fromRect`,
 * and Node-realm `AbortController`/`AbortSignal` objects that jsdom's `addEventListener` rejects.
 * Both are bridged to the harness window for the duration of a context-menu test.
 */
function bridgeBaseUiAnchoring(domHarness: WebDomHarness): () => void {
  const globals = globalThis as unknown as Record<string, unknown>;
  const rectCtor = globals.DOMRect as { fromRect?: (rect: unknown) => unknown } | undefined;
  const previousFromRect = rectCtor?.fromRect;
  const hadFromRect = typeof previousFromRect === "function";
  if (rectCtor && !hadFromRect) {
    rectCtor.fromRect = () => ({
      x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0,
      toJSON: () => ({}),
    });
  }
  const bridgeKeys = ["AbortController", "AbortSignal", "EventTarget", "Event"] as const;
  const previous = bridgeKeys.map((key) => [key, globals[key]] as const);
  for (const key of bridgeKeys) {
    globals[key] = (domHarness.window as unknown as Record<string, unknown>)[key];
  }
  return () => {
    if (rectCtor && hadFromRect && previousFromRect) rectCtor.fromRect = previousFromRect;
    else if (rectCtor) delete rectCtor.fromRect;
    for (const [key, value] of previous) globals[key] = value;
  };
}

/** Translates the declarative context-menu entries so tests can assert real UI copy. */
function ContextMenuProbe(props: {
  readonly build: (t: ReturnType<typeof useInkadeTranslation>["t"]) => ReturnType<typeof buildSpaceContextMenuEntries>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <EntityContextMenu items={props.build(t)}>
      <span data-testid="context-menu-target">Right click me</span>
    </EntityContextMenu>
  );
}

async function openContextMenu(harness: WebDomHarness): Promise<HTMLElement> {
  const target = harness.container.querySelector('[data-testid="context-menu-target"]');
  expect(target).not.toBeNull();
  act(() => {
    target!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 2, cancelable: true }));
    target!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2, cancelable: true }));
  });
  return waitForCondition(() => harness.document.body.querySelector<HTMLElement>('[role="menu"]'), {
    label: "context menu popup",
  });
}

describe("Wave 0 shared UX primitives", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("promotes filter operator from is -> is_any_of on multi-select and toggles exclusion cleanly", () => {
    const dim = SAMPLE_DIMENSIONS[0]!;
    let rules: readonly ActiveFilterRule[] = [];

    rules = toggleFilterRuleValue(rules, dim, "high");
    expect(rules).toEqual([{ dimensionId: "priority", operator: "is", values: ["high"] }]);

    rules = toggleFilterRuleValue(rules, dim, "medium");
    expect(rules).toEqual([
      { dimensionId: "priority", operator: "is_any_of", values: ["high", "medium"] },
    ]);

    rules = toggleFilterRuleOperator(rules, "priority");
    expect(rules[0]?.operator).toBe("is_not");

    rules = toggleFilterRuleOperator(rules, "priority");
    expect(rules[0]?.operator).toBe("is_any_of");

    rules = toggleFilterRuleValue(rules, dim, "high");
    expect(rules).toEqual([{ dimensionId: "priority", operator: "is", values: ["medium"] }]);

    rules = toggleFilterRuleValue(rules, dim, "medium");
    expect(rules).toEqual([]);
  });

  it("renders zero chrome for UnifiedFilterChipsBar when no rules are active, and renders interactive chips when active", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const root = createRoot(harness.container);
    let currentRules: readonly ActiveFilterRule[] = [];
    let saved = 0;

    act(() => {
      root.render(
        <InkadeI18nProvider>
          <UnifiedFilterChipsBar
            dimensions={SAMPLE_DIMENSIONS}
            onChangeRules={(next) => {
              currentRules = next;
            }}
            onSaveView={() => {
              saved += 1;
            }}
            rules={currentRules}
          />
        </InkadeI18nProvider>,
      );
    });
    expect(harness.container.querySelector('[data-testid="unified-filter-chips-bar"]')).toBeNull();

    currentRules = [
      { dimensionId: "priority", operator: "is_any_of", values: ["high", "medium"] },
    ];
    act(() => {
      root.render(
        <InkadeI18nProvider>
          <UnifiedFilterChipsBar
            dimensions={SAMPLE_DIMENSIONS}
            onChangeRules={(next) => {
              currentRules = next;
            }}
            onSaveView={() => {
              saved += 1;
            }}
            rules={currentRules}
          />
        </InkadeI18nProvider>,
      );
    });

    const chipsBar = harness.container.querySelector('[data-testid="unified-filter-chips-bar"]');
    expect(chipsBar?.textContent).toContain("Priority");

    const opBtn = harness.container.querySelector<HTMLButtonElement>('[data-filter-chip-op="priority"]');
    expect(opBtn?.textContent).toBe("is any of");
    act(() => {
      opBtn?.click();
    });
    expect(currentRules[0]?.operator).toBe("is_not");

    const removeBtn = harness.container.querySelector<HTMLButtonElement>(
      '[data-filter-chip-remove="priority"]',
    );
    act(() => {
      removeBtn?.click();
    });
    expect(currentRules).toEqual([]);
    expect(saved).toBe(0);

    act(() => root.unmount());
  });

  it("filters EntityPickerPopover options as the user types and selects with ArrowDown + Enter", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const root = createRoot(harness.container);
    const selected: string[] = [];

    act(() => {
      root.render(
        <InkadeI18nProvider>
          <EntityPickerPopover
            onChange={(val) => selected.push(val)}
            open
            options={PICKER_OPTIONS}
            testId="space-picker"
            trigger={<Button type="button">Pick</Button>}
            value="eng"
          />
        </InkadeI18nProvider>,
      );
    });

    const input = harness.document.querySelector<HTMLInputElement>('[data-testid="space-picker"] input');
    expect(input).not.toBeNull();
    expect(harness.document.querySelectorAll("[data-picker-option]").length).toBe(3);

    typeInto(input!, "gro");
    const visible = [...harness.document.querySelectorAll("[data-picker-option]")].map((el) =>
      el.getAttribute("data-picker-option"),
    );
    expect(visible).toEqual(["growth"]);

    pressKey(input!, "ArrowDown");
    pressKey(input!, "Enter");
    expect(selected).toEqual(["growth"]);

    act(() => root.unmount());
  });

  it("returns focus to the picker container when clearing the type-to-filter query", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const root = createRoot(harness.container);

    act(() => {
      root.render(
        <InkadeI18nProvider>
          <EntityPickerPopover
            onChange={() => undefined}
            open
            options={PICKER_OPTIONS}
            searchMode="auto"
            searchThreshold={5}
            testId="type-filter-picker"
            trigger={<Button type="button">Pick</Button>}
            value={null}
          />
        </InkadeI18nProvider>,
      );
    });

    const container = harness.document.querySelector<HTMLElement>(
      '[data-testid="type-filter-picker"]',
    )!;
    expect(container).not.toBeNull();
    pressKey(container, "g");
    const clear = harness.document.querySelector<HTMLButtonElement>(
      '[data-testid="type-filter-picker-type-filter"] button',
    )!;
    expect(clear).not.toBeNull();
    act(() => {
      clear.click();
    });
    expect(harness.document.activeElement).toBe(container);

    act(() => root.unmount());
  });

  it("selects an option with the 1..9 digit quick-pick affordance", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const root = createRoot(harness.container);
    const selected: string[] = [];

    act(() => {
      root.render(
        <InkadeI18nProvider>
          <EntityPickerPopover
            onChange={(val) => selected.push(val)}
            open
            options={PICKER_OPTIONS}
            testId="digit-picker"
            trigger={<Button type="button">Pick</Button>}
            value={null}
          />
        </InkadeI18nProvider>,
      );
    });

    const input = harness.document.querySelector<HTMLInputElement>('[data-testid="digit-picker"] input');
    pressKey(input!, "2");
    expect(selected).toEqual(["design"]);

    act(() => root.unmount());
  });

  it("calls onCreateOption with the typed query when no option matches", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const root = createRoot(harness.container);
    const created: string[] = [];

    act(() => {
      root.render(
        <InkadeI18nProvider>
          <EntityPickerPopover
            multiple
            onChange={() => undefined}
            onCreateOption={(query) => created.push(query)}
            open
            options={PICKER_OPTIONS}
            testId="tag-picker"
            trigger={<Button type="button">Pick</Button>}
            values={[]}
          />
        </InkadeI18nProvider>,
      );
    });

    const input = harness.document.querySelector<HTMLInputElement>('[data-testid="tag-picker"] input');
    typeInto(input!, "research");
    const createOption = harness.document.querySelector<HTMLButtonElement>('[data-testid="picker-create-option"]');
    expect(createOption?.textContent).toContain("research");
    act(() => {
      createOption?.click();
    });
    expect(created).toEqual(["research"]);

    act(() => root.unmount());
  });

  it("renders a document context menu, exposes every verb, and fires the clicked action", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const calls: string[] = [];
    const space = makeTestSpace({ id: asSpaceId("spc_menu"), name: "Menu Space" });

    const handle = await renderWithApp(
      <ContextMenuProbe
        build={(t) => {
          const handlers: DocumentContextMenuHandlers = {
            doc: {
              id: asDocumentId("doc_menu"),
              title: "Menu Document",
              spaceId: space.id,
              pinned: false,
            },
            spaces: [space],
            onOpen: () => calls.push("open"),
            onMoveSpace: (spaceId) => calls.push(`move:${spaceId}`),
            onTogglePin: () => calls.push("pin"),
            onCopyLink: () => calls.push("copy-link"),
            onCopyMarkdown: () => calls.push("copy-md"),
            onShare: () => calls.push("share"),
            onExportMd: () => calls.push("export-md"),
            onTrash: () => calls.push("trash"),
          };
          return buildDocumentContextMenuEntries(handlers, t);
        }}
      />,
      { container: harness.container },
    );

    const restore = bridgeBaseUiAnchoring(harness);
    try {
      const menu = await openContextMenu(harness);
      expect(menu.textContent).toContain("Open");
      expect(menu.textContent).toContain("Move to Space");
      expect(menu.textContent).toContain("Copy");
      expect(menu.textContent).toContain("Share");
      expect(menu.textContent).toContain("Move to Trash");

      const openItem = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (item) => item.textContent?.trim().startsWith("Open"),
      );
      act(() => {
        openItem?.click();
      });
      expect(calls).toContain("open");
    } finally {
      restore();
      await handle.unmount();
    }
  });

  it("builds the sidebar space context menu with document, schema, publish and archive verbs", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const calls: string[] = [];
    const space = makeTestSpace({ id: asSpaceId("spc_ctx"), name: "Ctx Space" });

    const handle = await renderWithApp(
      <ContextMenuProbe
        build={(t) => {
          const handlers: SpaceContextMenuHandlers = {
            space,
            onCreateDoc: () => calls.push("new-doc"),
            onEditSpace: () => calls.push("edit"),
            onOpenFieldSchema: () => calls.push("schema"),
            onPublishGarden: () => calls.push("publish"),
            onArchiveSpace: () => calls.push("archive"),
          };
          return buildSpaceContextMenuEntries(handlers, t);
        }}
      />,
      { container: harness.container },
    );

    const restore = bridgeBaseUiAnchoring(harness);
    try {
      const menu = await openContextMenu(harness);
      expect(menu.textContent).toContain("New document here");
      expect(menu.textContent).toContain("Field schema");
      expect(menu.textContent).toContain("Publish Digital Garden");
      expect(menu.textContent).toContain("Archive Space");

      const schemaItem = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (item) => item.textContent?.includes("Field schema"),
      );
      act(() => {
        schemaItem?.click();
      });
      expect(calls).toEqual(["schema"]);
    } finally {
      restore();
      await handle.unmount();
    }
  });

  it("returns no space entries in read-only mode", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const root = createRoot(harness.container);
    let entryCount = -1;

    function Probe(): React.ReactElement {
      const { t } = useInkadeTranslation();
      entryCount = buildSpaceContextMenuEntries(
        { space: makeTestSpace({ id: asSpaceId("spc_ro"), name: "RO" }), isReadOnly: true, onCreateDoc: () => undefined },
        t,
      ).length;
      return <span>probe</span>;
    }

    act(() => {
      root.render(
        <InkadeI18nProvider>
          <Probe />
        </InkadeI18nProvider>,
      );
    });
    expect(entryCount).toBe(0);
    act(() => root.unmount());
  });

  it("renders GlobalShortcutsDrawer as a right-side searchable drawer including editor shortcuts", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(<GlobalShortcutsDrawer onOpenChange={() => undefined} open />, {
      container: harness.container,
    });

    try {
      const drawer = document.querySelector('[data-testid="global-shortcuts-drawer"]');
      expect(drawer).not.toBeNull();
      expect(drawer?.textContent).toContain("Editor & Outliner");
      expect(drawer?.textContent).toContain("Review & Diff");
    } finally {
      await handle.unmount();
    }
  });
});
