import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asPublicSiteId, asWorkspaceId, type PublicSite } from "@inkade/core";
import { act, useState, type ReactElement } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  createInitialGardenFormState,
  DigitalGardenFormFields,
  EMPTY_GARDEN_FORM,
  type GardenFormState,
} from "./DigitalGardenFormFields.tsx";

const SITE: PublicSite = {
  id: asPublicSiteId("site_form"),
  workspaceId: asWorkspaceId("ws_default"),
  slug: "garden-form",
  title: "Garden Form",
  subtitle: "Sub",
  sourceType: "space",
  sourceId: "spc_one",
  exposedFields: ["status"],
  enableRss: false,
  enabled: true,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

function setInputValue(input: HTMLInputElement, value: string): void {
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function Harness(): ReactElement {
  const [formState, setFormState] = useState<GardenFormState>(EMPTY_GARDEN_FORM);
  return (
    <DigitalGardenFormFields
      availableFields={[
        { key: "status", label: "Status" },
        { key: "priority", label: "Priority" },
      ]}
      formState={formState}
      matchedExistingSite={null}
      onPatch={(patch) => setFormState((prev) => ({ ...prev, ...patch }))}
      spaces={[]}
      onSwitchSourceType={(next) =>
        setFormState((prev) => ({
          ...prev,
          sourceType: next,
          sourceId: next === "space" ? "spc_one" : "sv_one",
          title: next === "space" ? "Space One" : "View One",
        }))
      }
      targetChoices={[
        { id: "spc_one", name: "Space One" },
        { id: "sv_one", name: "View One" },
      ]}
    />
  );
}

describe("DigitalGardenFormFields", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("derives initial state from an existing site or preset source", () => {
    expect(
      createInitialGardenFormState({
        matchedExistingSite: SITE,
        presetSource: null,
        activeSpaces: [],
        savedViews: [],
      }),
    ).toEqual({
      sourceType: "space",
      sourceId: "spc_one",
      title: "Garden Form",
      subtitle: "Sub",
      slug: "garden-form",
      slugTouched: true,
      exposedFields: ["status"],
      enableRss: false,
      enabled: true,
    });
    expect(
      createInitialGardenFormState({
        matchedExistingSite: null,
        presetSource: { sourceType: "saved_view", sourceId: "sv_one", suggestedTitle: "Preset" },
        activeSpaces: [{ id: "spc_one", name: "Space One" }],
        savedViews: [{ id: "sv_one", name: "View One" }],
      }),
    ).toMatchObject({ sourceType: "saved_view", sourceId: "sv_one", title: "Preset", slug: "preset" });
  });

  it("switches source type, edits title/slug/subtitle, toggles fields and RSS/enabled", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(<Harness />, { container: harness.container });
    try {
      const buttons = [...harness.container.querySelectorAll<HTMLButtonElement>("button")];
      const savedView = buttons.find((button) => button.textContent?.trim() === "Saved View");
      act(() => {
        savedView?.click();
      });
      expect(harness.container.textContent).toContain("View One");

      const title = harness.container.querySelector<HTMLInputElement>("#garden-title");
      setInputValue(title!, "My Garden");
      expect(harness.container.querySelector<HTMLInputElement>("#garden-slug")?.value).toBe("my-garden");
      const slug = harness.container.querySelector<HTMLInputElement>("#garden-slug");
      setInputValue(slug!, "custom-slug");
      const subtitle = harness.container.querySelector<HTMLInputElement>("#garden-subtitle");
      setInputValue(subtitle!, "Deep notes");

      const checkboxes = harness.container.querySelectorAll<HTMLElement>('[role="checkbox"]');
      act(() => {
        checkboxes[0]?.click();
      });
      expect(harness.container.textContent).toContain("Priority");

      const switches = harness.container.querySelectorAll<HTMLElement>('[role="switch"]');
      act(() => {
        switches[0]?.click();
        switches[1]?.click();
      });
      expect(harness.container.querySelector<HTMLInputElement>("#garden-title")?.value).toBe(
        "My Garden",
      );
    } finally {
      await handle.unmount();
    }
  });
});
