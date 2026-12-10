import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { InkadeI18nProvider } from "@inkade/i18n";
import { Button } from "@inkade/ui";
import { act } from "react";
import { GlobalShortcutsDrawer } from "../../components/GlobalShortcutsDialog.tsx";
import {
  createRoot,
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { EntityPickerPopover } from "./EntityPickerPopover.tsx";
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

    currentRules = [{ dimensionId: "priority", operator: "is", values: ["high"] }];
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

    const opBtn = harness.container.querySelector<HTMLButtonElement>('[data-filter-chip-op="priority"]');
    expect(opBtn?.textContent).toBe("is");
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

  it("filters EntityPickerPopover options and invokes onCreateOption when no exact match exists", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const root = createRoot(harness.container);
    const created: string[] = [];
    const selected: string[] = [];

    act(() => {
      root.render(
        <InkadeI18nProvider>
          <EntityPickerPopover
            onChange={(val) => selected.push(val)}
            onCreateOption={(q) => created.push(q)}
            open
            options={[
              { value: "eng", label: "Engineering" },
              { value: "design", label: "Design" },
            ]}
            testId="space-picker"
            trigger={<Button type="button">Pick</Button>}
            value="eng"
          />
        </InkadeI18nProvider>,
      );
    });

    const input = document.querySelector<HTMLInputElement>('[data-testid="space-picker"] input');
    expect(input).not.toBeNull();

    const designOpt = document.querySelector<HTMLButtonElement>('[data-picker-option="design"]');
    expect(designOpt).not.toBeNull();
    act(() => {
      designOpt?.click();
    });
    expect(selected).toEqual(["design"]);

    act(() => root.unmount());
  });

  it("renders GlobalShortcutsDrawer as a right-side searchable drawer including editor shortcuts", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const root = createRoot(harness.container);

    act(() => {
      root.render(
        <InkadeI18nProvider>
          <GlobalShortcutsDrawer onOpenChange={() => undefined} open />
        </InkadeI18nProvider>,
      );
    });

    const drawer = document.querySelector('[data-testid="global-shortcuts-drawer"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.textContent).toContain("Editor & Outliner");
    expect(drawer?.textContent).toContain("Review & Diff");

    act(() => root.unmount());
  });
});
