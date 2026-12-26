import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asProjectId,
  asSpaceId,
  asWorkspaceId,
  type EntityCommentListItem,
  type EntityPropertySchema,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestProject,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../test-utils/render-with-app.tsx";
import { ProjectCustomPropertiesSection } from "./ProjectCustomPropertiesSection.tsx";
import { ProjectDiscussionSection } from "./ProjectDiscussionSection.tsx";
import { ProjectSettingsDrawer } from "./ProjectSettingsDrawer.tsx";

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

function clickEl(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    if (el instanceof HTMLElement) {
      el.click();
    } else {
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    }
  });
}

const SPACE_ID = asSpaceId("spc_research");
const OTHER_SPACE_ID = asSpaceId("spc_other");
const PROJECT_ID = asProjectId("prj_cov_1");
const OTHER_PROJECT_ID = asProjectId("prj_other");

const WORKSPACE_SCHEMA: EntityPropertySchema = {
  id: asEntityPropertySchemaId("eps_ws"),
  workspaceId: asWorkspaceId("ws_default"),
  spaceId: SPACE_ID,
  entityType: "project",
  scopeType: "workspace",
  scopeId: null,
  fields: [
    { key: "owner", label: "Owner", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "website", label: "Website", type: "url", options: [], showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "budget", label: "Budget", type: "number", options: [], numberFormat: "plain", showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "approved", label: "Approved", type: "checkbox", options: [], showInTable: true, showInCard: true, requiredByAgent: false },
    {
      key: "stage",
      label: "Stage",
      type: "select",
      options: [
        { value: "alpha", label: "Alpha" },
        { value: "beta", label: "Beta" },
      ],
      showInTable: true,
      showInCard: true,
      requiredByAgent: false,
    },
    { key: "launch", label: "Launch", type: "date", options: [], showInTable: true, showInCard: true, requiredByAgent: false },
  ],
  schemaVersion: 1,
  updatedAt: WEB_TEST_ISO,
};

const SPACE_SCHEMA: EntityPropertySchema = {
  ...WORKSPACE_SCHEMA,
  id: asEntityPropertySchemaId("eps_spc"),
  scopeType: "space",
  scopeId: SPACE_ID,
  fields: [
    { key: "owner", label: "Space Owner", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false },
  ],
};

const PROJECT_SCHEMA: EntityPropertySchema = {
  ...WORKSPACE_SCHEMA,
  id: asEntityPropertySchemaId("eps_prj"),
  scopeType: "project",
  scopeId: PROJECT_ID,
  fields: [
    { key: "owner", label: "Project Owner", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false },
  ],
};

const IGNORED_OTHER_SCHEMA: EntityPropertySchema = {
  ...WORKSPACE_SCHEMA,
  id: asEntityPropertySchemaId("eps_other"),
  scopeType: "space",
  scopeId: OTHER_SPACE_ID,
  fields: [
    { key: "ignored", label: "Ignored", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false },
  ],
};

const IGNORED_OTHER_PROJECT_SCHEMA: EntityPropertySchema = {
  ...WORKSPACE_SCHEMA,
  id: asEntityPropertySchemaId("eps_other_prj"),
  scopeType: "project",
  scopeId: OTHER_PROJECT_ID,
  fields: [
    { key: "ignoredPrj", label: "IgnoredPrj", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false },
  ],
};

describe("ProjectCustomPropertiesSection, ProjectDiscussionSection, and ProjectSettingsDrawer coverage", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("merges schemas by scope precedence and exercises text, url, number, checkbox, select, date, IME Enter, and clear paths", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "project" }), [
      PROJECT_SCHEMA,
      IGNORED_OTHER_SCHEMA,
      IGNORED_OTHER_PROJECT_SCHEMA,
      SPACE_SCHEMA,
      WORKSPACE_SCHEMA,
    ]);
    const calls: Record<string, unknown>[] = [];
    const schemaBtnClicks: number[] = [];
    const project = makeTestProject({
      id: PROJECT_ID,
      spaceId: SPACE_ID,
      properties: {
        owner: "Alice",
        website: "https://example.com",
        budget: 42,
        approved: false,
        stage: "alpha",
        launch: "2026-12-26",
        nested: { ignore: true },
      },
    });

    rendered = await renderWithApp(
      <ProjectCustomPropertiesSection
        onOpenSchemaDialog={() => {
          schemaBtnClicks.push(1);
        }}
        onUpdateProperties={(next) => {
          calls.push(next);
          return Promise.resolve();
        }}
        project={project}
        readonly={false}
      />,
      { client: createTestInkadeClient(), container: harness.container, queryClient },
    );

    await waitForCondition(
      () => harness!.container.textContent?.includes("Project Owner") ?? false,
      { label: "merged project schema fields rendered" },
    );
    expect(harness.container.textContent).not.toContain("IgnoredPrj");

    // Open schema dialog button
    clickEl(harness.container.querySelector('[data-testid="project-schema-btn"]'));
    expect(schemaBtnClicks).toHaveLength(1);

    // Checkbox toggle updates boolean property
    const checkbox = harness.container.querySelector<HTMLElement>('[role="checkbox"]');
    expect(checkbox).not.toBeNull();
    clickEl(checkbox);
    await waitForCondition(() => calls.some((c) => c.approved === true), { label: "checkbox toggled" });

    // Number input commits parsed number, clears on empty string
    const numInput = harness.container.querySelector<HTMLInputElement>('input[type="number"]');
    expect(numInput).not.toBeNull();
    setInputValue(numInput!, "120");
    blurInput(numInput!);
    await waitForCondition(() => calls.some((c) => c.budget === 120), { label: "number committed" });

    setInputValue(numInput!, "");
    blurInput(numInput!);
    await waitForCondition(
      () => calls.some((c) => !("budget" in c)),
      { label: "empty number deletes key" },
    );

    // Non-IME Enter blurs and commits URL; IME Enter is ignored
    const urlInput = harness.container.querySelector<HTMLInputElement>('input[type="url"]');
    expect(urlInput).not.toBeNull();
    setInputValue(urlInput!, "https://inkade.dev");
    act(() => {
      urlInput!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: true }));
    });
    expect(calls.some((c) => c.website === "https://inkade.dev")).toBe(false);

    act(() => {
      urlInput!.focus();
      urlInput!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      urlInput!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    await waitForCondition(
      () => calls.some((c) => c.website === "https://inkade.dev"),
      { label: "url committed on Enter" },
    );

    // Same trimmed value does not emit another update
    const prevCount = calls.length;
    const textInput = harness.container.querySelector<HTMLInputElement>('input[type="text"]');
    expect(textInput).not.toBeNull();
    setInputValue(textInput!, "  Alice  ");
    blurInput(textInput!);
    expect(calls).toHaveLength(prevCount);

    // Empty schema shows empty message; readonly hides schema button
    await rendered.unmount();
    rendered = null;
    const emptyQc = createTestQueryClient();
    emptyQc.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "project" }), []);
    rendered = await renderWithApp(
      <ProjectCustomPropertiesSection
        onOpenSchemaDialog={() => undefined}
        onUpdateProperties={() => Promise.resolve()}
        project={project}
        readonly
      />,
      { client: createTestInkadeClient(), container: harness.container, queryClient: emptyQc },
    );
    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="project-properties-section"]') !== null,
      { label: "empty readonly properties section" },
    );
    expect(harness.container.querySelector('[data-testid="project-schema-btn"]')).toBeNull();
  });

  it("renders ProjectDiscussionSection comments, submits non-empty comments, ignores IME Enter, and hides form when readonly", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const project = makeTestProject({ id: PROJECT_ID, spaceId: SPACE_ID });
    const existingComment: EntityCommentListItem = {
      id: asEntityCommentId("cmt_1"),
      workspaceId: project.workspaceId,
      spaceId: SPACE_ID,
      targetType: "project",
      targetId: PROJECT_ID,
      parentId: null,
      anchorKind: "entity",
      color: "amber",
      anchor: null,
      bodyMarkdown: "Initial design note",
      status: "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: "usr_alice",
      authorName: "Alice",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
      deletedAt: null,
    };
    const createdBodies: string[] = [];
    let failCreate = false;
    const client = createTestInkadeClient();
    client.comments.list = () => Promise.resolve([existingComment]);
    client.comments.create = (input) => {
      if (failCreate) return Promise.reject(new Error("comment failed"));
      const body = input.bodyMarkdown ?? "";
      createdBodies.push(body);
      return Promise.resolve({
        ...existingComment,
        id: asEntityCommentId("cmt_2"),
        bodyMarkdown: body,
      });
    };

    rendered = await renderWithApp(
      <ProjectDiscussionSection project={project} readonly={false} />,
      { client, container: harness.container },
    );

    await waitForCondition(
      () => harness!.container.textContent?.includes("Initial design note") ?? false,
      { label: "existing comment rendered" },
    );
    expect(harness.container.textContent).toContain("Alice");

    const input = harness.container.querySelector<HTMLInputElement>("input");
    expect(input).not.toBeNull();
    setInputValue(input!, "   ");
    const submitBtn = harness.container.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(submitBtn?.disabled).toBe(true);

    setInputValue(input!, "Looks solid");
    act(() => {
      input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
    });
    expect(createdBodies).toEqual([]);

    const form = harness.container.querySelector("form");
    expect(form).not.toBeNull();
    act(() => {
      form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await waitForCondition(() => createdBodies.length === 1, { label: "comment submitted" });
    expect(createdBodies).toEqual(["Looks solid"]);
    await waitForCondition(() => input!.value === "", { label: "comment draft cleared" });

    // Error path settles cleanly
    failCreate = true;
    setInputValue(input!, "Will fail");
    act(() => {
      form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await waitForCondition(() => input!.value === "Will fail", { label: "draft kept on error" });

    // Readonly hides form
    await rendered.unmount();
    rendered = null;
    rendered = await renderWithApp(
      <ProjectDiscussionSection project={project} readonly />,
      { client, container: harness.container },
    );
    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="project-comments-section"]') !== null,
      { label: "readonly discussion section" },
    );
    expect(harness.container.querySelector("form")).toBeNull();
  });

  it("renders ProjectSettingsDrawer with archive, advanced guidance toggle, and delete confirmation", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: SPACE_ID, name: "Research" });
    const doc = makeTestDoc({ id: asDocumentId("doc_prd_1"), spaceId: SPACE_ID, title: "PRD Doc" });
    const project = makeTestProject({
      id: PROJECT_ID,
      spaceId: SPACE_ID,
      name: "Cov Project",
      keyPrefix: "COV",
      descriptionDocId: doc.id,
      archivedAt: null,
      version: 3,
    });
    const patched: unknown[] = [];
    let deletedCount = 0;
    let onDeletedCalls = 0;
    const client = createTestInkadeClient();
    client.comments.list = () => Promise.resolve([]);
    client.projects.getGuidance = () =>
      Promise.resolve({
        layers: [],
        rejections: [],
        dropped: [],
        totalTokens: 0,
        maxTokensPerLayer: 1500,
        maxTotalTokens: 6000,
        renderedMarkdown: "",
      });
    client.projects.delete = () => {
      deletedCount += 1;
      return Promise.resolve({ deleted: true, id: PROJECT_ID });
    };

    rendered = await renderWithApp(
      <ProjectSettingsDrawer
        onDeleted={() => {
          onDeletedCalls += 1;
        }}
        onOpenChange={() => undefined}
        onOpenSchemaDialog={() => undefined}
        onPatchProject={(patch) => {
          patched.push(patch);
          return Promise.resolve({ project: { ...project, version: 4, archivedAt: WEB_TEST_ISO } });
        }}
        open
        project={project}
        readonly={false}
        space={space}
        spaceArticles={[doc]}
      />,
      { client, container: harness.container },
    );

    await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="project-settings-drawer"]') !== null,
      { label: "settings drawer open" },
    );
    expect(harness.document.body.querySelector('[data-testid="project-settings-key-prefix"]')?.textContent).toContain("COV");
    expect(harness.document.body.querySelector('[data-testid="project-unbind-main-doc-hint"]')).not.toBeNull();

    // Toggle advanced guidance disclosure
    clickEl(harness.document.body.querySelector('[data-testid="project-advanced-guidance-toggle"]'));

    // Click Archive button
    const archiveBtn = [...harness.document.body.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Archive"),
    );
    expect(archiveBtn).toBeDefined();
    clickEl(archiveBtn);
    await waitForCondition(() => patched.length === 1, { label: "archive patch dispatched" });

    // Open Delete confirm dialog and confirm
    clickEl(harness.document.body.querySelector('[data-testid="project-delete-btn"]'));
    const confirmDialog = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="project-delete-confirm"]'),
      { label: "delete confirm dialog" },
    );
    const confirmBtn = [...confirmDialog.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Delete"),
    );
    expect(confirmBtn).toBeDefined();
    clickEl(confirmBtn);
    await waitForCondition(() => deletedCount === 1 && onDeletedCalls === 1, {
      label: "project deleted callback fired",
    });
  });
});
