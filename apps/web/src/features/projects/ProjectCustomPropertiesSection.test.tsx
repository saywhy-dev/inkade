import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asEntityPropertySchemaId,
  asProjectId,
  asSpaceId,
  asWorkspaceId,
  type EntityPropertySchema,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestProject, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { ProjectCustomPropertiesSection } from "./ProjectCustomPropertiesSection.tsx";

function setInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value");
  act(() => {
    descriptor?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function blurInput(input: HTMLInputElement): void {
  act(() => {
    input.focus();
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
}

const SCHEMA: EntityPropertySchema = {
  id: asEntityPropertySchemaId("eps_project_props"),
  workspaceId: asWorkspaceId("ws_default"),
  spaceId: asSpaceId("spc_research"),
  entityType: "project",
  scopeType: "workspace",
  scopeId: null,
  fields: [
    {
      key: "client",
      label: "Client",
      type: "text",
      options: [],
      showInTable: true,
      showInCard: true,
      requiredByAgent: false,
    },
    {
      key: "budget",
      label: "Budget",
      type: "number",
      options: [],
      numberFormat: "plain",
      showInTable: true,
      showInCard: true,
      requiredByAgent: false,
    },
  ],
  schemaVersion: 1,
  updatedAt: WEB_TEST_ISO,
};

describe("ProjectCustomPropertiesSection batching", () => {
  let harness: WebDomHarness;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness.cleanup();
  });

  async function mount(onUpdateProperties: (next: Record<string, unknown>) => Promise<void>) {
    harness = installWebDomHarness({ locale: "en-US" });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "project" }), [SCHEMA]);
    const project = makeTestProject({
      id: asProjectId("prj_props"),
      properties: { client: "Acme" },
    });
    rendered = await renderWithApp(
      <ProjectCustomPropertiesSection
        onOpenSchemaDialog={() => undefined}
        onUpdateProperties={onUpdateProperties}
        project={project}
        readonly={false}
      />,
      { client: createTestInkadeClient(), container: harness.container, queryClient },
    );
    return waitForCondition(
      () => harness.container.querySelector<HTMLInputElement>('input[type="text"]'),
      { label: "project property text input" },
    );
  }

  it("commits a text field once on blur instead of on every keystroke", async () => {
    const calls: Record<string, unknown>[] = [];
    const input = await mount((next) => {
      calls.push(next);
      return Promise.resolve();
    });

    setInputValue(input, "Acme Corporation");
    setInputValue(input, "Acme Corporation Ltd");
    expect(calls).toEqual([]);

    blurInput(input);
    await waitForCondition(() => calls.length === 1, { label: "single batched commit" });
    expect(calls).toEqual([{ client: "Acme Corporation Ltd" }]);
  });

  it("rolls the draft back and reports an error when the batch save fails", async () => {
    let shouldFail = true;
    const calls: Record<string, unknown>[] = [];
    const input = await mount((next) => {
      calls.push(next);
      return shouldFail ? Promise.reject(new Error("offline")) : Promise.resolve();
    });

    setInputValue(input, "Draft Client");
    blurInput(input);
    await waitForCondition(
      () => harness.container.textContent?.includes("Could not save this property"),
      { label: "property save error surfaced" },
    );
    expect(input.value).toBe("Acme");

    shouldFail = false;
    setInputValue(input, "Retry Client");
    blurInput(input);
    await waitForCondition(() => calls.length === 2, { label: "retry commit" });
    await waitForCondition(
      () => !harness.container.textContent?.includes("Could not save this property"),
      { label: "property save error cleared" },
    );
    expect(input.value).toBe("Retry Client");
  });
});
