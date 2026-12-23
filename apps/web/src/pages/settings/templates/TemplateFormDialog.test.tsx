import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asEntityPropertySchemaId,
  asSpaceId,
  asTemplateId,
  asWorkspaceId,
  type DocumentTemplate,
  type UpsertEntityPropertySchemaInput,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../../test-utils/render-with-app.tsx";
import { TemplateFormDialog } from "./TemplateFormDialog.tsx";

function setInputValue(input: HTMLInputElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function makeTemplate(overrides: Partial<DocumentTemplate> = {}): DocumentTemplate {
  return {
    id: asTemplateId("tpl_schema_1"),
    workspaceId: asWorkspaceId("ws_default"),
    name: "RFC Template",
    kind: "article",
    description: "Template description",
    contentMarkdown: "# {{title}}",
    isDefaultDaily: false,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    ...overrides,
  };
}

describe("TemplateFormDialog template property schema", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("renders TemplateSchemaSection when spaces is empty and saves template schemas with spaceId: null", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const template = makeTemplate();
    const upsertCalls: UpsertEntityPropertySchemaInput[] = [];
    const client = createTestInkadeClient();
    client.propertySchemas.list = () => Promise.resolve([]);
    client.propertySchemas.upsert = (input) => {
      upsertCalls.push(input);
      return Promise.resolve({
        id: asEntityPropertySchemaId("eps_tpl_1"),
        workspaceId: template.workspaceId,
        spaceId: input.spaceId ?? null,
        entityType: input.entityType ?? "document",
        scopeType: input.scopeType ?? "template",
        scopeId: input.scopeId ?? template.id,
        fields: input.fields.map((field) => ({
          ...field,
          options: field.options ?? [],
          showInTable: field.showInTable ?? true,
          showInCard: field.showInCard ?? true,
          requiredByAgent: field.requiredByAgent ?? false,
        })),
        schemaVersion: 1,
        updatedAt: WEB_TEST_ISO,
      });
    };
    const queryClient = createTestQueryClient();

    const view = await renderWithApp(
      <TemplateFormDialog
        editingTemplate={template}
        onOpenChange={() => undefined}
        onSubmit={() => undefined}
        open
        pending={false}
        spaces={[]}
      />,
      { container: harness.container, client, queryClient },
    );
    try {
      const editor = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="space-schema-editor"]'),
        { label: "template schema editor rendered with empty spaces" },
      );
      expect(harness.document.body.textContent).toContain(enUS.schema.templateSectionTitle);

      const addBtn = Array.from(editor.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
        btn.textContent?.includes(enUS.schema.addFieldButton),
      );
      expect(addBtn).toBeDefined();
      await act(async () => {
        addBtn?.click();
        await Promise.resolve();
      });

      const labelInput = await waitForCondition(
        () =>
          editor.querySelector<HTMLInputElement>(
            `input[aria-label="${enUS.schema.fieldLabelLabel}"]`,
          ),
        { label: "schema field label input rendered" },
      );
      const keyInput = editor.querySelector<HTMLInputElement>(
        `input[aria-label="${enUS.schema.fieldKeyLabel}"]`,
      );
      expect(labelInput).not.toBeNull();
      expect(keyInput).not.toBeNull();
      setInputValue(labelInput, "Review Stage");
      setInputValue(keyInput!, "review_stage");

      const saveBtn = Array.from(editor.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
        btn.textContent?.includes(enUS.schema.saveSchemaButton),
      );
      expect(saveBtn).toBeDefined();
      await act(async () => {
        saveBtn?.click();
        await Promise.resolve();
      });

      await waitForCondition(() => (upsertCalls.length === 1 ? true : null), {
        label: "template schema upsert called",
      });
      expect(upsertCalls[0]).toMatchObject({
        entityType: "document",
        scopeType: "template",
        scopeId: template.id,
        spaceId: null,
      });
    } finally {
      await queryClient.cancelQueries();
      await view.unmount();
    }
  });

  it("does not bind template schemas to spaces[0].id when spaces are present", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const template = makeTemplate({ id: asTemplateId("tpl_schema_2") });
    const upsertCalls: UpsertEntityPropertySchemaInput[] = [];
    const client = createTestInkadeClient();
    client.propertySchemas.list = () => Promise.resolve([]);
    client.propertySchemas.upsert = (input) => {
      upsertCalls.push(input);
      return Promise.resolve({
        id: asEntityPropertySchemaId("eps_tpl_2"),
        workspaceId: template.workspaceId,
        spaceId: input.spaceId ?? null,
        entityType: input.entityType ?? "document",
        scopeType: input.scopeType ?? "template",
        scopeId: input.scopeId ?? template.id,
        fields: [],
        schemaVersion: 1,
        updatedAt: WEB_TEST_ISO,
      });
    };
    const queryClient = createTestQueryClient();

    const view = await renderWithApp(
      <TemplateFormDialog
        editingTemplate={template}
        onOpenChange={() => undefined}
        onSubmit={() => undefined}
        open
        pending={false}
        spaces={[makeTestSpace({ id: asSpaceId("spc_first_unwanted"), name: "First Space" })]}
      />,
      { container: harness.container, client, queryClient },
    );
    try {
      const editor = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="space-schema-editor"]'),
        { label: "template schema editor rendered with non-empty spaces" },
      );
      const saveBtn = Array.from(editor.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
        btn.textContent?.includes(enUS.schema.saveSchemaButton),
      );
      await act(async () => {
        saveBtn?.click();
        await Promise.resolve();
      });

      await waitForCondition(() => (upsertCalls.length === 1 ? true : null), {
        label: "template schema upsert called with null spaceId",
      });
      expect(upsertCalls[0]?.spaceId).toBeNull();
      expect(upsertCalls[0]?.scopeType).toBe("template");
      expect(upsertCalls[0]?.scopeId).toBe(template.id);
    } finally {
      await queryClient.cancelQueries();
      await view.unmount();
    }
  });
});
