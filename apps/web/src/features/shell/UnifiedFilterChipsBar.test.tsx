import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { InkadeI18nProvider } from "@inkade/i18n";
import { act, useState } from "react";
import {
  createRoot,
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { UnifiedFilterChipsBar } from "./UnifiedFilterBuilder.tsx";
import {
  type ActiveFilterRule,
  type FilterDimensionDefinition,
} from "./unified-filter-logic.ts";
import { UnifiedFilterChipsBarView } from "./UnifiedFilterChipsBar.tsx";

const DIMENSIONS: readonly FilterDimensionDefinition[] = [
  {
    id: "status",
    label: "Status",
    multiple: true,
    allowExclude: true,
    options: [
      { value: "open", label: "Open" },
      { value: "done", label: "Done" },
    ],
  },
];

const LOCKED_RULES: readonly ActiveFilterRule[] = [
  { dimensionId: "project", operator: "is_any_of", values: ["prj_1"] },
  { dimensionId: "space", operator: "is_any_of", values: ["spc_1"] },
];

describe("UnifiedFilterChipsBarView", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("hides the bar when only locked dimensions outside the current dimensions are active", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const root = createRoot(harness.container);

    act(() => {
      root.render(
        <InkadeI18nProvider>
          <UnifiedFilterChipsBarView
            dimensions={DIMENSIONS}
            lockedDimensionIds={["project", "space"]}
            onChangeRules={() => undefined}
            rules={LOCKED_RULES}
          />
        </InkadeI18nProvider>,
      );
    });

    expect(harness.container.querySelector('[data-testid="unified-filter-chips-bar"]')).toBeNull();

    act(() => {
      root.render(
        <InkadeI18nProvider>
          <UnifiedFilterChipsBarView
            dimensions={DIMENSIONS}
            lockedDimensionIds={["project", "space"]}
            onChangeRules={() => undefined}
            rules={[
              { dimensionId: "status", operator: "is_any_of", values: ["open"] },
              ...LOCKED_RULES,
            ]}
          />
        </InkadeI18nProvider>,
      );
    });

    expect(harness.container.querySelector('[data-testid="unified-filter-chips-bar"]')).not.toBeNull();
    expect(harness.container.querySelector('[data-filter-chip="status"]')).not.toBeNull();
    expect(harness.container.querySelector('[data-filter-chip="project"]')).toBeNull();
    expect(harness.container.querySelector('[data-filter-chip="space"]')).toBeNull();

    act(() => root.unmount());
  });

  it("renders removable fallback chips for unknown/obsolete dimensions and clears them on click", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const root = createRoot(harness.container);
    let currentRules: readonly ActiveFilterRule[] = [
      { dimensionId: "legacy_field", operator: "is", values: ["old_val"] },
      { dimensionId: "space", operator: "is", values: ["spc_locked"] },
    ];

    const renderBar = () => {
      act(() => {
        root.render(
          <InkadeI18nProvider>
            <UnifiedFilterChipsBarView
              dimensions={DIMENSIONS}
              lockedDimensionIds={["space"]}
              onChangeRules={(next) => {
                currentRules = next;
                renderBar();
              }}
              rules={currentRules}
            />
          </InkadeI18nProvider>,
        );
      });
    };

    renderBar();

    const bar = harness.container.querySelector('[data-testid="unified-filter-chips-bar"]');
    expect(bar).not.toBeNull();

    const unknownChip = harness.container.querySelector('[data-filter-chip="legacy_field"]');
    expect(unknownChip).not.toBeNull();
    expect(unknownChip?.getAttribute("data-filter-chip-unknown")).toBe("true");
    expect(unknownChip?.textContent).toContain("legacy_field");
    expect(unknownChip?.textContent).toContain("old_val");
    expect(harness.container.querySelector('[data-filter-chip="space"]')).toBeNull();

    const removeBtn = harness.container.querySelector<HTMLButtonElement>(
      '[data-filter-chip-remove="legacy_field"]',
    );
    expect(removeBtn).not.toBeNull();
    act(() => {
      removeBtn?.click();
    });

    expect(currentRules).toEqual([{ dimensionId: "space", operator: "is", values: ["spc_locked"] }]);
    expect(harness.container.querySelector('[data-testid="unified-filter-chips-bar"]')).toBeNull();

    act(() => root.unmount());
  });

  it("opens an inline editor popover when clicking a chip value region to edit values in place", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const root = createRoot(harness.container);
    let latestRules: readonly ActiveFilterRule[] = [];

    function Harness() {
      const [rules, setRules] = useState<readonly ActiveFilterRule[]>([
        { dimensionId: "status", operator: "is", values: ["open"] },
      ]);
      latestRules = rules;
      return (
        <InkadeI18nProvider>
          <UnifiedFilterChipsBar
            dimensions={DIMENSIONS}
            onChangeRules={setRules}
            rules={rules}
          />
        </InkadeI18nProvider>
      );
    }

    act(() => {
      root.render(<Harness />);
    });

    const valueBtn = harness.container.querySelector<HTMLButtonElement>(
      '[data-filter-chip-value="status"]',
    );
    expect(valueBtn).not.toBeNull();
    expect(valueBtn?.textContent).toContain("Open");

    act(() => {
      valueBtn?.click();
    });

    const inlineEditor = harness.document.body.querySelector(
      '[data-testid="unified-filter-inline-editor-status"]',
    );
    expect(inlineEditor).not.toBeNull();

    const doneOption = inlineEditor?.querySelector<HTMLButtonElement>('[data-filter-value="done"]');
    expect(doneOption?.getAttribute("role")).toBe("checkbox");
    expect(doneOption?.getAttribute("aria-checked")).toBe("false");

    act(() => {
      doneOption?.click();
    });

    expect(latestRules).toEqual([
      { dimensionId: "status", operator: "is_any_of", values: ["open", "done"] },
    ]);
    expect(valueBtn?.textContent).toContain("Open, Done");

    act(() => root.unmount());
  });

  it("opens a bottom Sheet without autoFocus when clicking + on narrow viewports (<640px)", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    Object.defineProperty(harness.window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
    const root = createRoot(harness.container);

    act(() => {
      root.render(
        <InkadeI18nProvider>
          <UnifiedFilterChipsBar
            dimensions={DIMENSIONS}
            onChangeRules={() => undefined}
            rules={[{ dimensionId: "status", operator: "is", values: ["open"] }]}
          />
        </InkadeI18nProvider>,
      );
    });

    const addBtn = harness.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Add filter"]',
    );
    expect(addBtn).not.toBeNull();
    act(() => {
      addBtn?.click();
    });

    const sheet = harness.document.body.querySelector(
      '[data-testid="unified-filter-chips-mobile-sheet"]',
    );
    expect(sheet).not.toBeNull();
    const input = sheet?.querySelector<HTMLInputElement>(
      '[data-testid="unified-filter-search-input"]',
    );
    expect(input).not.toBeNull();
    expect(input?.hasAttribute("autofocus")).toBe(false);
    expect(harness.document.activeElement).not.toBe(input);

    act(() => root.unmount());
  });
});
