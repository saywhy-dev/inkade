import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { SelectItem } from "../control-ui/adapters/inkade-select.tsx";
import { FilterSelect, OptionalSelect, type SelectOption } from "./optional-select.tsx";

type SpaceKey = "personal" | "work";

const SPACE_OPTIONS: readonly SelectOption<SpaceKey>[] = [
  { value: "personal", label: "Personal" },
  { value: "work", label: "Work" },
];

describe("OptionalSelect & FilterSelect", () => {
  it("renders emptyLabel and allLabel when value is null without exposing sentinel strings in trigger text", () => {
    const optionalHtml = renderToStaticMarkup(
      <OptionalSelect<SpaceKey>
        emptyLabel="No space"
        onValueChange={() => {}}
        options={SPACE_OPTIONS}
        testId="opt-space"
        value={null}
      />,
    );
    expect(optionalHtml).toContain('data-testid="opt-space"');
    expect(optionalHtml).toContain("No space");
    expect(optionalHtml).not.toContain(">__none__<");

    const filterHtml = renderToStaticMarkup(
      <FilterSelect<SpaceKey>
        allLabel="All spaces"
        onValueChange={() => {}}
        options={SPACE_OPTIONS}
        testId="flt-space"
        value={null}
      />,
    );
    expect(filterHtml).toContain('data-testid="flt-space"');
    expect(filterHtml).toContain("All spaces");
    expect(filterHtml).not.toContain(">__all__<");
  });

  it("renders muted placeholder instead of action emptyLabel in closed trigger when placeholder is provided", () => {
    const optionalHtml = renderToStaticMarkup(
      <OptionalSelect<SpaceKey>
        emptyLabel="Clear"
        onValueChange={() => {}}
        options={SPACE_OPTIONS}
        placeholder="Select a space..."
        testId="opt-placeholder"
        value={null}
      />,
    );
    expect(optionalHtml).toContain("Select a space...");
    expect(optionalHtml).toContain("text-muted-foreground");
    expect(optionalHtml).not.toContain(">Clear<");

    const filterHtml = renderToStaticMarkup(
      <FilterSelect<SpaceKey>
        allLabel="All spaces"
        onValueChange={() => {}}
        options={SPACE_OPTIONS}
        placeholder="All spaces"
        testId="flt-placeholder"
        value={null}
      />,
    );
    expect(filterHtml).toContain("All spaces");
    expect(filterHtml).not.toContain("text-muted-foreground");
  });

  it("renders the matching option label when a non-null value is selected", () => {
    const html = renderToStaticMarkup(
      <OptionalSelect<SpaceKey>
        emptyLabel="No space"
        onValueChange={() => {}}
        options={SPACE_OPTIONS}
        testId="opt-selected"
        value="work"
      />,
    );
    expect(html).toContain("Work");
    expect(html).not.toContain("No space");
  });

  it("supports size, disabled, ariaLabel, and custom SelectItem children", () => {
    const html = renderToStaticMarkup(
      <FilterSelect<SpaceKey>
        allLabel="All spaces"
        ariaLabel="Filter by space"
        disabled
        onValueChange={() => {}}
        size="sm"
        testId="flt-custom"
        value={null}
      >
        <SelectItem value="personal">Personal</SelectItem>
      </FilterSelect>,
    );
    expect(html).toContain('aria-label="Filter by space"');
    expect(html).toContain('data-size="sm"');
    expect(html).toContain("disabled");
    expect(html).toContain("All spaces");
  });

  it("supports the xs size aligned with the Button/Input xs height and text-xs ramp", () => {
    const html = renderToStaticMarkup(
      <FilterSelect<SpaceKey>
        allLabel="All spaces"
        onValueChange={() => {}}
        size="xs"
        testId="flt-xs"
        value={null}
      />,
    );
    expect(html).toContain("h-7");
    expect(html).toContain("sm:h-6");
    expect(html).toContain("text-xs");
    expect(html).not.toContain("sm:h-7");
  });

  it("lets explicit h-6 and h-8 heights override responsive sm sizing on the trigger", () => {
    const html = renderToStaticMarkup(
      <div>
        <FilterSelect<SpaceKey>
          allLabel="All spaces"
          className="h-8 w-24 text-xs"
          onValueChange={() => {}}
          size="sm"
          testId="flt-h8"
          value={null}
        />
        <FilterSelect<SpaceKey>
          allLabel="All spaces"
          className="h-6 w-24 text-[11px]"
          onValueChange={() => {}}
          size="sm"
          testId="flt-h6"
          value={null}
        />
      </div>,
    );
    expect(html).toContain("h-8");
    expect(html).toContain("h-6");
    expect(html).not.toContain("sm:h-7");
  });

  describe("DOM sentinel state encapsulation", () => {
    let dom: JSDOM;
    const previousGlobals: Record<string, unknown> = {};

    beforeAll(() => {
      dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
        url: "http://localhost/",
      });
      const globals: Record<string, unknown> = {
        window: dom.window,
        document: dom.window.document,
        navigator: dom.window.navigator,
        Node: dom.window.Node,
        Element: dom.window.Element,
        HTMLElement: dom.window.HTMLElement,
        MutationObserver: dom.window.MutationObserver,
        IS_REACT_ACT_ENVIRONMENT: true,
      };
      for (const [key, value] of Object.entries(globals)) {
        previousGlobals[key] = (globalThis as Record<string, unknown>)[key];
        (globalThis as Record<string, unknown>)[key] = value;
      }
    });

    afterAll(() => {
      dom.window.close();
      for (const [key, value] of Object.entries(previousGlobals)) {
        (globalThis as Record<string, unknown>)[key] = value;
      }
    });

    it("bridges null values to Base UI sentinels internally while presenting clean labels", () => {
      const container = dom.window.document.getElementById("root") as HTMLElement;
      const root = createRoot(container);

      act(() => {
        root.render(
          <div>
            <OptionalSelect<SpaceKey>
              emptyLabel="No space"
              onValueChange={() => {}}
              options={SPACE_OPTIONS}
              testId="dom-opt"
              value={null}
            />
            <FilterSelect<SpaceKey>
              allLabel="All spaces"
              onValueChange={() => {}}
              options={SPACE_OPTIONS}
              testId="dom-flt"
              value="personal"
            />
          </div>,
        );
      });

      const optTrigger = container.querySelector('[data-testid="dom-opt"]') as HTMLButtonElement;
      const fltTrigger = container.querySelector('[data-testid="dom-flt"]') as HTMLButtonElement;
      const inputs = Array.from(container.querySelectorAll<HTMLInputElement>("input"));

      expect(optTrigger.textContent).toContain("No space");
      expect(fltTrigger.textContent).toContain("Personal");
      expect(inputs.map((i) => i.value)).toEqual(["__none__", "personal"]);

      act(() => {
        root.unmount();
      });
    });
  });
});
