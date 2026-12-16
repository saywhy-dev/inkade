import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { InkadeI18nProvider } from "@inkade/i18n";
import { act } from "react";
import {
  createRoot,
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  type ActiveFilterRule,
  type FilterDimensionDefinition,
} from "./unified-filter-logic.ts";
import { UnifiedFilterChipsBarView } from "./UnifiedFilterChipsBar.tsx";

const DIMENSIONS: readonly FilterDimensionDefinition[] = [
  {
    id: "status",
    label: "Status",
    options: [{ value: "open", label: "Open" }],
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
});
