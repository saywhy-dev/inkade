import type { Page } from "@playwright/test";
import {
  asProjectId,
  asSpaceId,
  createClientDeterministicId,
  ID_PREFIXES,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPullResponse,
  type SyncPushResponse,
} from "../packages/core/src/index.ts";
import {
  apiJson,
  expect,
  test,
  uniqueSuffix,
} from "./fixtures.ts";

async function setTaskStatusFilter(page: Page, status: "open" | "completed" | "all"): Promise<void> {
  await page.getByTestId("tasks-filter-trigger").click();
  await page.locator('[data-filter-dimension="status"]').click();
  await page.locator(`[data-filter-value="${status}"]`).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("unified-filter-dimensions")).toBeHidden();
}

async function ensureProjectGuidanceExpanded(page: Page): Promise<void> {
  const toggle = page.getByTestId("project-advanced-guidance-toggle");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
  }
}

function makeAlnumPrefix(seed: string, prefixChar = "K"): string {
  const cleaned = seed.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  const raw = `${prefixChar}${cleaned}`.slice(0, 7);
  return raw.length >= 2 ? raw : `${raw}2`;
}

function makeV2PushEnvelope(
  clientId: string,
  clientSeq: number,
  partitionKey: string,
  op: SyncMutationOp,
  prefix = "v2e2e",
): SyncMutationEnvelope {
  return {
    mutationId: `mut_${prefix}_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
    clientId,
    clientSeq,
    partitionKey,
    createdAt: new Date().toISOString(),
    op,
  };
}

interface SseEventPayload {
  readonly event: string;
  readonly data: unknown;
}

function parseSsePayloads(rawText: string): readonly SseEventPayload[] {
  const events: SseEventPayload[] = [];
  let currentEvent = "message";
  const dataLines: string[] = [];

  const flush = () => {
    if (dataLines.length === 0) {
      currentEvent = "message";
      return;
    }
    const rawData = dataLines.join("\n");
    dataLines.length = 0;
    try {
      events.push({ event: currentEvent, data: JSON.parse(rawData) as unknown });
    } catch {
      events.push({ event: currentEvent, data: rawData });
    }
    currentEvent = "message";
  };

  for (const line of rawText.split(/\r?\n/)) {
    if (line === "") {
      flush();
      continue;
    }
    if (line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      currentEvent = line.slice("event:".length).trim();
      continue;
    }
    if (line.startsWith("data:")) {
      dataLines.push(line.slice("data:".length).trimStart());
    }
  }
  flush();
  return events;
}

test.describe("Inkade Enterprise Kernel V2 Full-Stack Closures (M8-02)", () => {
  test("A. Project + frozen keyPrefix + owner_attested guidance & GUIDANCE_UNATTESTED gate", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("v2proj");
    const projectName = `Kernel V2 Project ${suffix}`;
    const keyPrefix = makeAlnumPrefix(suffix, "K");

    const guidanceDoc = await seeder.createDocument<{
      readonly id: string;
      readonly version: number;
    }>({
      spaceId: "spc_daily",
      kind: "article",
      title: `V2 Guidance ${suffix}`,
      contentMarkdown: `# Process Guidance\n\nRule V1 ${suffix}: Always attest before injecting.`,
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/projects");
    await expect(page.getByTestId("projects-view")).toBeVisible();

    await page.getByTestId("projects-create-btn").click();
    const createDialog = page.getByTestId("create-project-dialog");
    await expect(createDialog).toBeVisible();

    await createDialog.getByTestId("create-project-name").fill(projectName);
    await createDialog.getByTestId("create-project-advanced-toggle").click();
    await createDialog.getByTestId("create-project-prefix").fill(keyPrefix);

    await createDialog.getByTestId("create-project-submit").click();
    await expect(page).toHaveURL(/\/projects\/prj_[^/?#]+/);
    const projectUrlMatch = /\/projects\/(prj_[^/?#]+)/.exec(page.url());
    expect(projectUrlMatch).not.toBeNull();
    const projectId = projectUrlMatch?.[1] ?? "";
    seeder.trackProject(projectId);
    await expect(page.getByTestId("project-detail-view")).toBeVisible();

    await expect
      .poll(async () => {
        const res = await apiJson<{ readonly project?: { readonly keyPrefix?: string } }>(
          request,
          "GET",
          `/api/v1/projects/${projectId}`,
        );
        return res.status === 200 ? res.body.project?.keyPrefix ?? null : null;
      })
      .toBe(keyPrefix);

    // Attempt to mutate frozen keyPrefix via PATCH -> immutable
    const attemptedRenamePrefix = makeAlnumPrefix(`Z${suffix}`, "Z");
    const patchPrefixRes = await apiJson<{
      readonly project?: { readonly keyPrefix?: string };
    }>(request, "PATCH", `/api/v1/projects/${projectId}`, {
      data: { keyPrefix: attemptedRenamePrefix },
    });
    if (patchPrefixRes.status === 200) {
      expect(patchPrefixRes.body.project?.keyPrefix).toBe(keyPrefix);
    } else {
      expect([400, 422]).toContain(patchPrefixRes.status);
    }

    // Attempt to bind unattested guidanceDocId -> fail-closed GUIDANCE_UNATTESTED gate
    const bindUnattestedRes = await apiJson<Record<string, unknown>>(
      request,
      "PATCH",
      `/api/v1/projects/${projectId}`,
      {
        data: { guidanceDocId: guidanceDoc.id },
      },
    );
    expect(bindUnattestedRes.status).toBe(400);
    expect(JSON.stringify(bindUnattestedRes.body)).toContain("GUIDANCE_UNATTESTED");

    // Owner attests guidanceDocId -> binding succeeds & trusted guidance injects
    const initialAttestRes = await apiJson(
      request,
      "POST",
      `/api/v1/documents/${guidanceDoc.id}/attest`,
      { data: {} },
    );
    expect(initialAttestRes.status).toBe(200);

    const bindGuidanceRes = await apiJson(request, "PATCH", `/api/v1/projects/${projectId}`, {
      data: { guidanceDocId: guidanceDoc.id },
    });
    expect(bindGuidanceRes.status).toBe(200);

    await page.reload();
    await page.getByTestId("project-settings-btn").click();
    await ensureProjectGuidanceExpanded(page);
    await expect(page.getByTestId("project-guidance-section")).toBeVisible();
    await expect(page.getByTestId("project-guidance-attested-badge")).toBeVisible();

    const attestedGuidanceRes = await apiJson<{
      readonly renderedMarkdown: string;
      readonly rejections: ReadonlyArray<{ readonly code: string }>;
    }>(request, "GET", `/api/v1/projects/${projectId}/guidance`);
    expect(attestedGuidanceRes.status).toBe(200);
    expect(attestedGuidanceRes.body.rejections).toHaveLength(0);
    expect(attestedGuidanceRes.body.renderedMarkdown).toContain(`Rule V1 ${suffix}`);

    // Modifying guidanceDoc content triggers SQLite security trigger: wipes attestation & auto-unbinds project.guidanceDocId
    const tamperRes = await apiJson(request, "PATCH", `/api/v1/documents/${guidanceDoc.id}`, {
      data: {
        contentMarkdown: `# Process Guidance\n\nRule V2 ${suffix}: Modified without re-attestation.`,
      },
    });
    expect(tamperRes.status).toBe(200);

    const projectAfterTamper = await apiJson<{
      readonly project?: { readonly guidanceDocId?: string | null };
    }>(request, "GET", `/api/v1/projects/${projectId}`);
    expect(projectAfterTamper.status).toBe(200);
    expect(projectAfterTamper.body.project?.guidanceDocId ?? null).toBeNull();

    // Unattested modified doc cannot be injected and attempting to re-bind fails closed with GUIDANCE_UNATTESTED
    const unattestedGuidanceRes = await apiJson<{
      readonly renderedMarkdown: string;
    }>(request, "GET", `/api/v1/projects/${projectId}/guidance`);
    expect(unattestedGuidanceRes.status).toBe(200);
    expect(unattestedGuidanceRes.body.renderedMarkdown).not.toContain(`Rule V2 ${suffix}`);

    const rebindUnattestedRes = await apiJson<Record<string, unknown>>(
      request,
      "PATCH",
      `/api/v1/projects/${projectId}`,
      {
        data: { guidanceDocId: guidanceDoc.id },
      },
    );
    expect(rebindUnattestedRes.status).toBe(400);
    expect(JSON.stringify(rebindUnattestedRes.body)).toContain("GUIDANCE_UNATTESTED");

    await page.reload();
    await page.getByTestId("project-settings-btn").click();
    await ensureProjectGuidanceExpanded(page);
    await expect(page.getByTestId("project-guidance-section")).toBeVisible();
    await expect(page.getByTestId("project-guidance-attested-badge")).toHaveCount(0);

    // Owner re-attests modified guidanceDoc and rebinds via UI dropdown -> trusted injection recovers cleanly
    const reattestRes = await apiJson(
      request,
      "POST",
      `/api/v1/documents/${guidanceDoc.id}/attest`,
      { data: {} },
    );
    expect(reattestRes.status).toBe(200);

    const guidancePicker = page
      .getByTestId("project-guidance-section")
      .getByRole("button", { name: /过程记忆规范/ });
    await guidancePicker.click();
    await page.getByRole("option", { name: new RegExp(`V2 Guidance ${suffix}`) }).click();
    await expect(page.getByTestId("project-guidance-attested-badge")).toBeVisible();

    await expect
      .poll(async () => {
        const res = await apiJson<{
          readonly renderedMarkdown: string;
          readonly rejections: ReadonlyArray<unknown>;
        }>(request, "GET", `/api/v1/projects/${projectId}/guidance`);
        return res.status === 200 && res.body.rejections.length === 0
          ? res.body.renderedMarkdown
          : "";
      })
      .toContain(`Rule V2 ${suffix}`);
  });

  test("B. WorkflowState two-step safe delete with mandatory fallbackStateId atomic task migration", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("v2wfs");
    const stateName = `AuditQA-${suffix}`;

    const initialStatesRes = await apiJson<{
      readonly states: ReadonlyArray<{
        readonly id: string;
        readonly name: string;
        readonly category: string;
      }>;
    }>(request, "GET", "/api/v1/workflow-states");
    expect(initialStatesRes.status).toBe(200);
    const fallbackState = initialStatesRes.body.states[0];
    if (!fallbackState) {
      throw new Error("Expected at least one fallback workflow state");
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/settings/workspace");
    const addBtn = page.getByTestId("workflow-state-add-btn");
    await expect(addBtn).toBeVisible();
    await addBtn.click();

    const formDialog = page.getByTestId("workflow-state-form-dialog");
    await expect(formDialog).toBeVisible();
    await formDialog.getByTestId("workflow-state-name-input").fill(stateName);

    const createStatePromise = page.waitForResponse(
      (res) => res.url().endsWith("/api/v1/workflow-states") && res.request().method() === "POST",
    );
    await formDialog.locator('button[type="submit"]').click();
    const createStateResp = await createStatePromise;
    expect(createStateResp.status()).toBe(201);
    const createdStateJson = (await createStateResp.json()) as {
      readonly state: { readonly id: string; readonly name: string };
    };
    const customStateId = createdStateJson.state.id;
    seeder.onCleanup(async () => {
      if (fallbackState) {
        await apiJson(request, "DELETE", `/api/v1/workflow-states/${customStateId}`, {
          data: { fallbackStateId: fallbackState.id },
        }).catch(() => undefined);
      }
    });

    await expect(page.locator(`[data-workflow-state-id="${customStateId}"]`)).toBeVisible();

    const taskRes = await apiJson<{ readonly task: { readonly id: string; readonly statusId: string } }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: "spc_research",
          title: `Workflow Migrated Task ${suffix}`,
          statusId: customStateId,
        },
      },
    );
    expect(taskRes.status).toBe(201);
    const taskId = taskRes.body.task.id;
    seeder.trackTask(taskId);
    expect(taskRes.body.task.statusId).toBe(customStateId);

    // Raw DELETE without fallbackStateId must fail closed (400 VALIDATION_ERROR)
    const missingFallbackRes = await apiJson(
      request,
      "DELETE",
      `/api/v1/workflow-states/${customStateId}`,
      { data: {} },
    );
    expect(missingFallbackRes.status).toBe(400);

    // Two-step safe delete via UI
    await page.getByTestId(`workflow-state-menu-${customStateId}`).click();
    await page.getByTestId(`workflow-state-delete-${customStateId}`).click();

    const deleteDialog = page.getByTestId("workflow-state-delete-dialog");
    await expect(deleteDialog).toBeVisible();
    const confirmDeleteBtn = deleteDialog.getByTestId("workflow-state-delete-confirm");
    await expect(confirmDeleteBtn).toBeDisabled();

    await deleteDialog.getByTestId("workflow-fallback-select").click();
    await page
      .locator('[role="option"]')
      .filter({ hasText: fallbackState.name })
      .first()
      .click();
    await expect(confirmDeleteBtn).toBeEnabled();

    const deleteStatePromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/v1/workflow-states/${customStateId}`) &&
        res.request().method() === "DELETE",
    );
    await confirmDeleteBtn.click();
    expect((await deleteStatePromise).status()).toBe(200);
    await expect(deleteDialog).toBeHidden();
    await expect(page.locator(`[data-workflow-state-id="${customStateId}"]`)).toHaveCount(0);

    const migratedTaskRes = await apiJson<{ readonly task: { readonly statusId: string } }>(
      request,
      "GET",
      `/api/v1/tasks/${taskId}`,
    );
    expect(migratedTaskRes.status).toBe(200);
    expect(migratedTaskRes.body.task.statusId).toBe(fallbackState.id);
  });

  test("C1. First-class Task + Subtask UI Drawer + Dependency + multi_select", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("v2taskc");
    const keyPrefix = makeAlnumPrefix(suffix, "P");
    const parentTitle = `Kernel Parent Task ${suffix}`;
    const blockerTitle = `Kernel Blocker Task ${suffix}`;
    const subtaskTitle = `Kernel Child Subtask ${suffix}`;

    const projectRes = await apiJson<{ readonly project: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/projects",
      {
        data: {
          spaceId: "spc_research",
          name: `Task Embed Project ${suffix}`,
          keyPrefix,
        },
      },
    );
    expect(projectRes.status).toBe(201);
    const projectId = asProjectId(projectRes.body.project.id);
    seeder.trackProject(projectId);

    seeder.onCleanup(async () => {
      await apiJson(request, "PUT", "/api/v1/property-schemas", {
        data: {
          entityType: "task",
          scopeType: "space",
          scopeId: "spc_research",
          spaceId: "spc_research",
          fields: [],
        },
      });
    });

    const schemaRes = await apiJson(request, "PUT", "/api/v1/property-schemas", {
      data: {
        entityType: "task",
        scopeType: "space",
        scopeId: "spc_research",
        spaceId: "spc_research",
        fields: [
          {
            key: "domain_labels",
            label: "Domain Labels",
            type: "multi_select",
            options: [
              { value: "kernel", label: "Kernel", color: "indigo" },
              { value: "e2e", label: "E2E", color: "emerald" },
            ],
            showInTable: true,
            showInCard: true,
            requiredByAgent: false,
          },
        ],
      },
    });
    expect(schemaRes.status).toBe(200);

    const whoamiRes = await apiJson<{ readonly user?: { readonly id: string } }>(
      request,
      "GET",
      "/api/v1/whoami",
    );
    expect(whoamiRes.status).toBe(200);
    const ownerUserId = whoamiRes.body.user?.id;

    const blockerRes = await apiJson<{ readonly task: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: "spc_research",
          projectId,
          title: blockerTitle,
        },
      },
    );
    expect(blockerRes.status).toBe(201);
    const blockerTaskId = blockerRes.body.task.id;
    seeder.trackTask(blockerTaskId);

    const parentRes = await apiJson<{
      readonly task: {
        readonly id: string;
        readonly taskKey: string | null;
        readonly properties: Record<string, unknown>;
      };
    }>(request, "POST", "/api/v1/tasks", {
      data: {
        spaceId: "spc_research",
        projectId,
        title: parentTitle,
        ...(ownerUserId ? { assigneeId: ownerUserId } : {}),
        properties: { domain_labels: ["kernel", "e2e"] },
      },
    });
    expect(parentRes.status).toBe(201);
    const parentTaskId = parentRes.body.task.id;
    const parentTaskKey = parentRes.body.task.taskKey ?? "";
    seeder.trackTask(parentTaskId);
    expect(parentTaskKey).toMatch(new RegExp(`^${keyPrefix}-\\d+$`));
    expect(parentRes.body.task.properties.domain_labels).toEqual(["kernel", "e2e"]);

    // Dependency link (`blocks`)
    const linkRes = await apiJson<{ readonly link: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/entity-links",
      {
        data: {
          srcType: "task",
          srcId: blockerTaskId,
          dstType: "task",
          dstId: parentTaskId,
          relationKind: "blocks",
        },
      },
    );
    expect(linkRes.status).toBe(201);
    const linkId = linkRes.body.link.id;
    seeder.onCleanup(async () => {
      await apiJson(request, "DELETE", `/api/v1/entity-links/${linkId}`).catch(() => undefined);
    });

    // Open TaskDetailDrawer in /tasks UI -> add Subtask & verify custom property / dependency sections
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/tasks");
    const taskCard = page.locator('[data-slot="task-item-card"]', { hasText: parentTitle }).first();
    await expect(taskCard).toBeVisible();
    await expect(taskCard).toContainText(parentTaskKey);
    await taskCard.hover();
    await taskCard.getByRole("button", { name: "查看与编辑待办详情" }).click();

    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible();
    await expect(drawer.getByTestId("task-links-section")).toContainText(/阻塞|Blocks/i);
    await expect(drawer.getByTestId("task-links-section")).not.toContainText("relates_to");
    await expect(drawer.getByTestId("task-custom-properties-section")).toContainText(
      "Domain Labels",
    );

    const pushPromise = page.waitForResponse(
      (res) => res.url().includes("/api/v1/sync/push") && res.request().method() === "POST",
    );
    const subtaskInput = drawer.getByTestId("task-subtask-add-input");
    await subtaskInput.fill(subtaskTitle);
    await drawer.getByTestId("task-subtask-add-btn").click();
    const pushResp = await pushPromise;
    expect(pushResp.status()).toBe(200);
    const serverSubtasksCheck = await expect
      .poll(async () => {
        const res = await apiJson<{ readonly subtasks: ReadonlyArray<{ readonly id: string; readonly title: string }> }>(
          request,
          "GET",
          `/api/v1/tasks/${parentTaskId}/subtasks`,
        );
        return res.status === 200
          ? res.body.subtasks.find((s) => s.title === subtaskTitle)?.id ?? null
          : null;
      })
      .toMatch(/^tsk_/);
    void serverSubtasksCheck;
    const subtaskRow = drawer
      .locator('[data-testid^="task-subtask-row-"]', { hasText: subtaskTitle })
      .first();
    await expect(subtaskRow).toBeVisible();
    const rowTestId = (await subtaskRow.getAttribute("data-testid")) ?? "";
    const subtaskId = rowTestId.replace("task-subtask-row-", "");
    expect(subtaskId).toMatch(/^tsk_/);
    seeder.trackTask(subtaskId);
    await expect
      .poll(async () => {
        const res = await apiJson<{ readonly subtasks: ReadonlyArray<{ readonly id: string }> }>(
          request,
          "GET",
          `/api/v1/tasks/${parentTaskId}/subtasks`,
        );
        return res.status === 200 && res.body.subtasks.some((s) => s.id === subtaskId);
      })
      .toBe(true);
    await page.keyboard.press("Escape");
  });

  test("C2. Article ```inkade-task``` embed bidirectional toggle & PublicShare render", async ({
    browser,
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("v2embed");
    const keyPrefix = makeAlnumPrefix(suffix, "E");
    const projectRes = await apiJson<{ readonly project: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/projects",
      {
        data: {
          spaceId: "spc_research",
          name: `Embed Project ${suffix}`,
          keyPrefix,
        },
      },
    );
    expect(projectRes.status).toBe(201);
    const projectId = projectRes.body.project.id;
    seeder.trackProject(projectId);

    const parentTitle = `Embed Target Task ${suffix}`;
    const parentRes = await apiJson<{
      readonly task: { readonly id: string; readonly taskKey: string | null };
    }>(request, "POST", "/api/v1/tasks", {
      data: {
        spaceId: "spc_research",
        projectId,
        title: parentTitle,
      },
    });
    expect(parentRes.status).toBe(201);
    const parentTaskId = parentRes.body.task.id;
    const parentTaskKey = parentRes.body.task.taskKey ?? "";
    seeder.trackTask(parentTaskId);

    // Embed ```inkade-task``` inside Article & verify bidirectional toggle + PublicShare render
    const articleTitle = `Embed Host Article ${suffix}`;
    const articleDoc = await seeder.createDocument<{ readonly id: string }>({
      spaceId: "spc_research",
      kind: "article",
      title: articleTitle,
      contentMarkdown: [
        `# ${articleTitle}`,
        "",
        "```inkade-task",
        `id: ${parentTaskId}`,
        `title: ${parentTitle}`,
        "display: card",
        "```",
        "",
        `Prose paragraph referencing ${parentTaskKey}.`,
      ].join("\n"),
    });

    await page.goto(`/docs/${articleDoc.id}`);
    const embedBlock = page.locator(`[data-testid="inkade-task-block"][data-task-id="${parentTaskId}"]`);
    await expect(embedBlock).toBeVisible();
    await expect(embedBlock).toContainText(parentTaskKey);
    await expect(embedBlock).toContainText(parentTitle);

    const embedCheckbox = page.getByTestId(`inkade-task-checkbox-${parentTaskId}`);
    await embedCheckbox.click();
    await expect
      .poll(async () => {
        const res = await apiJson<{ readonly task: { readonly completedAt: string | null } }>(
          request,
          "GET",
          `/api/v1/tasks/${parentTaskId}`,
        );
        return Boolean(res.body.task.completedAt);
      })
      .toBe(true);

    // Flip back to open from /tasks and confirm Article block updates too
    await page.goto("/tasks");
    await setTaskStatusFilter(page, "completed");
    const completedCard = page
      .locator('[data-slot="task-item-card"]', { hasText: parentTitle })
      .first();
    await expect(completedCard).toBeVisible();
    await completedCard.getByRole("checkbox").click();
    await expect
      .poll(async () => {
        const res = await apiJson<{ readonly task: { readonly completedAt: string | null } }>(
          request,
          "GET",
          `/api/v1/tasks/${parentTaskId}`,
        );
        return res.body.task.completedAt;
      })
      .toBeNull();

    await page.goto(`/docs/${articleDoc.id}`);
    await expect(page.getByTestId(`inkade-task-checkbox-${parentTaskId}`)).toHaveAttribute(
      "aria-checked",
      "false",
    );

    // PublicShare page renders cleanly in an anonymous context without broken HTML/JS errors
    const shareRes = await apiJson<{
      readonly shareLink: { readonly id: string; readonly token: string };
    }>(request, "POST", "/api/v1/share-links", {
      data: { documentId: articleDoc.id },
    });
    expect(shareRes.status).toBe(201);
    seeder.trackShare(shareRes.body.shareLink.id);

    const anonContext = await browser.newContext();
    const anonPage = await anonContext.newPage();
    const pageErrors: string[] = [];
    anonPage.on("pageerror", (err) => pageErrors.push(err.message));
    try {
      await anonPage.goto(`/share/${encodeURIComponent(shareRes.body.shareLink.token)}`);
      await expect(anonPage.getByRole("heading", { name: articleTitle })).toBeVisible();
      await expect(anonPage.getByText(`Prose paragraph referencing ${parentTaskKey}.`)).toBeVisible();
      const publicTaskNode = anonPage
        .locator(
          `[data-task-id="${parentTaskId}"][data-testid="inkade-task-block"], [data-task-id="${parentTaskId}"][data-testid="inkade-task-fallback"]`,
        )
        .first();
      await expect(publicTaskNode).toBeVisible();
      await expect(publicTaskNode).toContainText(parentTitle);
      const rawHtml = await anonPage.locator("main").innerHTML();
      expect(rawHtml).not.toContain("[object Object]");
      expect(pageErrors).toEqual([]);
    } finally {
      await anonContext.close();
    }
  });

  test("D. Dual-track delegation + @agent comment wake v2 + graceful Stop + batchId atomic rollback", async ({
    page,
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("v2wake");
    const task1Original = `Delegate Task One ${suffix}`;
    const task2Original = `Batch Sibling Two ${suffix}`;

    const [t1Res, t2Res] = await Promise.all([
      apiJson<{ readonly task: { readonly id: string; readonly priority: string } }>(
        request,
        "POST",
        "/api/v1/tasks",
        { data: { spaceId: "spc_research", title: task1Original, priority: "p3" } },
      ),
      apiJson<{ readonly task: { readonly id: string; readonly priority: string } }>(
        request,
        "POST",
        "/api/v1/tasks",
        { data: { spaceId: "spc_research", title: task2Original, priority: "p3" } },
      ),
    ]);
    expect(t1Res.status).toBe(201);
    expect(t2Res.status).toBe(201);
    const task1Id = t1Res.body.task.id;
    const task2Id = t2Res.body.task.id;
    seeder.trackTask(task1Id);
    seeder.trackTask(task2Id);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/tasks");
    const taskCard = page.locator('[data-slot="task-item-card"]', { hasText: task1Original }).first();
    await expect(taskCard).toBeVisible();
    await taskCard.hover();
    await taskCard.getByRole("button", { name: "查看与编辑待办详情" }).click();

    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible();

    // 1. Delegate Task -> AI binding created + task_delegated wake emitted
    // TaskDelegateDialog requires an online bridge session for the selected ADE host.
    const delegateHbPayload = {
      harnessName: "bb",
      adeKind: "bb",
      externalThreadId: `ext-delegate-${suffix}`,
      status: "online",
    };
    const delegateHbRes = await apiJson(request, "POST", "/api/v1/wake/sessions/heartbeat", {
      data: delegateHbPayload,
    });
    expect([200, 201]).toContain(delegateHbRes.status);
    seeder.onCleanup(async () => {
      await apiJson(request, "POST", "/api/v1/wake/sessions/heartbeat", {
        data: { ...delegateHbPayload, status: "offline" },
      });
    });

    await drawer.getByRole("button", { name: "更多待办操作" }).click();
    await page.getByTestId("task-delegate-start-btn").click();
    await page.getByTestId("task-delegate-prompt-input").fill(`Analyze wake flow ${suffix}`);
    await expect(page.getByTestId("task-delegate-confirm-btn")).toBeEnabled();
    const delegatePromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/v1/tasks/${task1Id}/delegate`) &&
        res.request().method() === "POST",
    );
    await page.getByTestId("task-delegate-confirm-btn").click();
    const delegateResp = await delegatePromise;
    expect([200, 201]).toContain(delegateResp.status());
    const delegateJson = (await delegateResp.json()) as {
      readonly binding: {
        readonly id: string;
        readonly adeKind: string;
        readonly externalThreadId: string;
      };
    };
    const binding = delegateJson.binding;
    seeder.trackBinding(binding.id);

    // Heartbeat the newly created binding's exact externalThreadId so live @agent mention is enabled.
    const bindingHbPayload = {
      harnessName: binding.adeKind,
      adeKind: binding.adeKind,
      externalThreadId: binding.externalThreadId,
      status: "online",
    };
    const bindingHbRes = await apiJson(request, "POST", "/api/v1/wake/sessions/heartbeat", {
      data: bindingHbPayload,
    });
    expect([200, 201]).toContain(bindingHbRes.status);
    seeder.onCleanup(async () => {
      await apiJson(request, "POST", "/api/v1/wake/sessions/heartbeat", {
        data: { ...bindingHbPayload, status: "offline" },
      });
    });

    await expect(drawer.getByTestId("task-delegate-stop-btn")).toBeVisible();

    const initialWakeRes = await apiJson<{
      readonly wakes: ReadonlyArray<{ readonly reason: string; readonly bindingId: string | null }>;
    }>(request, "POST", "/api/v1/wake/poll", {
      data: {
        adeKind: binding.adeKind,
        externalThreadId: binding.externalThreadId,
        markDelivered: true,
      },
    });
    expect(initialWakeRes.status).toBe(200);
    expect(
      initialWakeRes.body.wakes.some(
        (w) => w.reason === "task_delegated" && w.bindingId === binding.id,
      ),
    ).toBe(true);

    // 2. Post @agent comment in TaskDetailCommentsSection -> wakes bound agent with comment_mention
    await expect(page.getByTestId("task-delegate-confirm-btn")).toHaveCount(0);
    const commentsSection = drawer.getByTestId("task-comments-section");
    const mentionTrigger = commentsSection.getByTestId("task-comment-mention-trigger");
    await expect(mentionTrigger).toBeVisible();
    const mentionOption = commentsSection
      .getByTestId("marginalia-agent-mention-menu")
      .locator('[role="option"]')
      .filter({ hasText: task1Original })
      .first();
    await expect(async () => {
      if ((await mentionTrigger.getAttribute("aria-pressed")) !== "true") {
        await mentionTrigger.click();
      }
      await expect(mentionOption).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 10_000 });
    await mentionOption.click();

    const commentEditor = commentsSection
      .locator('[data-testid="task-comment-input"] .ProseMirror')
      .first();
    await commentEditor.click();
    await page.keyboard.insertText(`Check edge cases ${suffix}`);
    const dispatchCommentPromise = page.waitForResponse(
      (res) =>
        res.url().includes("/api/v1/comments/") &&
        res.url().endsWith("/dispatch") &&
        res.request().method() === "POST",
    );
    await commentsSection.getByTestId("task-comment-submit-btn").click();
    expect((await dispatchCommentPromise).status()).toBe(200);

    const mentionWakeRes = await apiJson<{
      readonly wakes: ReadonlyArray<{
        readonly reason: string;
        readonly commentId?: string | null;
      }>;
    }>(request, "POST", "/api/v1/wake/poll", {
      data: {
        adeKind: binding.adeKind,
        externalThreadId: binding.externalThreadId,
        markDelivered: true,
      },
    });
    expect(mentionWakeRes.status).toBe(200);
    expect(
      mentionWakeRes.body.wakes.some(
        (w) => w.reason === "comment_mention" && typeof w.commentId === "string",
      ),
    ).toBe(true);

    // 3. Graceful Stop via UI -> emits cancel_requested wake and sets cancelRequestedAt
    const morePropsToggle = drawer.getByTestId("task-more-properties-toggle");
    if ((await morePropsToggle.getAttribute("aria-expanded")) !== "true") {
      await morePropsToggle.click();
      await expect(morePropsToggle).toHaveAttribute("aria-expanded", "true");
    }
    const stopPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/v1/tasks/${task1Id}/cancel-delegate`) &&
        res.request().method() === "POST",
    );
    await drawer.getByTestId("task-delegate-stop-btn").click();
    expect((await stopPromise).status()).toBe(200);

    const cancelWakeRes = await apiJson<{
      readonly wakes: ReadonlyArray<{ readonly reason: string }>;
    }>(request, "POST", "/api/v1/wake/poll", {
      data: {
        adeKind: binding.adeKind,
        externalThreadId: binding.externalThreadId,
        markDelivered: true,
      },
    });
    expect(cancelWakeRes.status).toBe(200);
    expect(cancelWakeRes.body.wakes.some((w) => w.reason === "cancel_requested")).toBe(true);
    await page.keyboard.press("Escape");

    // 4. Cross-entity batchId atomic rollback across multiple Tasks
    const agentTokenRes = await seeder.createToken({
      name: `v2-batch-agent-${suffix}`,
      scope: {
        permission: "write",
        spaceIds: ["spc_research"],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const batchId = `bat_v2_${suffix}`;

    const [mut1, mut2] = await Promise.all([
      request.patch(`/api/v1/tasks/${task1Id}`, {
        headers: {
          authorization: `Bearer ${agentTokenRes.rawToken}`,
          "x-inkade-batch-id": batchId,
        },
        data: { title: `Mutated One ${suffix}`, priority: "p1" },
      }),
      request.patch(`/api/v1/tasks/${task2Id}`, {
        headers: {
          authorization: `Bearer ${agentTokenRes.rawToken}`,
          "x-inkade-batch-id": batchId,
        },
        data: { title: `Mutated Two ${suffix}`, priority: "p4" },
      }),
    ]);
    expect(mut1.status()).toBe(200);
    expect(mut2.status()).toBe(200);

    const rollbackRes = await apiJson<Record<string, unknown>>(
      request,
      "POST",
      `/api/v1/audit/batches/${encodeURIComponent(batchId)}/rollback`,
      { data: {} },
    );
    expect(rollbackRes.status, `rollbackRes=${JSON.stringify(rollbackRes.body)}`).toBe(200);

    const [restored1, restored2] = await Promise.all([
      apiJson<{ readonly task: { readonly title: string; readonly priority: string } }>(
        request,
        "GET",
        `/api/v1/tasks/${task1Id}`,
      ),
      apiJson<{ readonly task: { readonly title: string; readonly priority: string } }>(
        request,
        "GET",
        `/api/v1/tasks/${task2Id}`,
      ),
    ]);
    expect(restored1.body.task.title).toBe(task1Original);
    expect(restored1.body.task.priority).toBe("p3");
    expect(restored2.body.task.title).toBe(task2Original);
    expect(restored2.body.task.priority).toBe("p3");
  });

  test("E. Multi-entity Ask discriminated citations + 1-hop ContextPack trust & scope isolation", async ({
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("v2ask");
    const askTokenWord = `AskCiteSignal${suffix.replace(/[^a-zA-Z0-9]/g, "")}`;

    const seedTag = `pack-seed-${suffix}`;
    const ownerDoc = await seeder.createDocument<{ readonly id: string }>({
      spaceId: "spc_research",
      kind: "article",
      title: `Ask Owner Spec ${suffix}`,
      tags: [seedTag],
      contentMarkdown: `# Ask Spec\n\n${askTokenWord}: verified document passage for text citation.`,
    });

    const trustedHopDoc = await seeder.createDocument<{ readonly id: string }>({
      spaceId: "spc_research",
      kind: "article",
      title: `Trusted Hop Spec ${suffix}`,
      contentMarkdown: `Trusted 1-hop dependency details ${suffix}.`,
    });

    // External clip receives untrusted trustTier (`external_clip`), excluded under owner_authored filter
    const untrustedClip = await seeder.createDocument<{ readonly id: string }>({
      spaceId: "spc_research",
      kind: "clip",
      title: `Untrusted Clip ${suffix}`,
      sourceUrl: `https://untrusted.example.com/${suffix}`,
      contentMarkdown: `UNTRUSTED_HOP_SECRET_${suffix}`,
    });

    // Cross-space isolated document inside a private space
    const secretSpaceRes = await apiJson<{ readonly space: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/spaces",
      {
        data: { name: `Secret Vault ${suffix}`, icon: "lock", color: "rose" },
      },
    );
    expect(secretSpaceRes.status).toBe(201);
    const secretSpaceId = secretSpaceRes.body.space.id;
    seeder.trackSpace(secretSpaceId);

    const secretDoc = await seeder.createDocument<{ readonly id: string }>({
      spaceId: secretSpaceId,
      kind: "article",
      title: `Cross Space Secret ${suffix}`,
      contentMarkdown: `CROSS_SPACE_SECRET_${suffix}`,
    });

    const projectRes = await apiJson<{ readonly project: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/projects",
      {
        data: {
          spaceId: "spc_research",
          name: `Ask Project ${suffix}`,
          keyPrefix: makeAlnumPrefix(suffix, "A"),
        },
      },
    );
    expect(projectRes.status).toBe(201);
    const projectId = asProjectId(projectRes.body.project.id);
    seeder.trackProject(projectId);

    const taskRes = await apiJson<{ readonly task: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/tasks",
      {
        data: {
          spaceId: "spc_research",
          projectId,
          title: `Ask Task ${askTokenWord}`,
          descriptionMarkdown: `Task description for ${askTokenWord}`,
        },
      },
    );
    expect(taskRes.status).toBe(201);
    const taskId = taskRes.body.task.id;
    seeder.trackTask(taskId);

    // Link ownerDoc -> trustedHopDoc, ownerDoc -> untrustedClip, ownerDoc -> secretDoc (1-hop)
    for (const dstId of [trustedHopDoc.id, untrustedClip.id, secretDoc.id]) {
      const linkRes = await apiJson<{ readonly link: { readonly id: string } }>(
        request,
        "POST",
        "/api/v1/entity-links",
        {
          data: {
            srcType: "document",
            srcId: ownerDoc.id,
            dstType: "document",
            dstId,
            relationKind: "relates_to",
          },
        },
      );
      expect(linkRes.status).toBe(201);
      const linkId = linkRes.body.link.id;
      seeder.onCleanup(async () => {
        await apiJson(request, "DELETE", `/api/v1/entity-links/${linkId}`).catch(() => undefined);
      });
    }

    // 1. Multi-entity Ask returns both `kind: "text"` (document) and `kind: "record"` (task/project)
    const askResp = await request.post("/api/v1/ask", {
      data: {
        question: `Summarize ${askTokenWord}`,
        strictGrounded: true,
        context: {
          mode: "entities",
          entities: [
            { entityType: "document", entityId: ownerDoc.id },
            { entityType: "task", entityId: taskId },
            { entityType: "project", entityId: projectId },
          ],
        },
      },
    });
    expect(askResp.status()).toBe(200);
    const sseEvents = parseSsePayloads(await askResp.text());
    const donePayload = sseEvents.find((ev) => {
      if (!ev.data || typeof ev.data !== "object") return false;
      const obj = ev.data as { readonly type?: string; readonly citations?: unknown };
      return obj.type === "done" || Array.isArray(obj.citations);
    })?.data as
      | {
          readonly citations?: ReadonlyArray<{
            readonly kind: "text" | "record";
            readonly target: { readonly entityType: string; readonly entityId: string };
          }>;
        }
      | undefined;
    expect(donePayload?.citations).toBeDefined();
    const citations = donePayload?.citations ?? [];
    expect(
      citations.some(
        (c) =>
          c.kind === "text" &&
          c.target.entityType === "document" &&
          c.target.entityId === ownerDoc.id,
      ),
    ).toBe(true);
    expect(
      citations.some(
        (c) =>
          c.kind === "record" && c.target.entityType === "task" && c.target.entityId === taskId,
      ),
    ).toBe(true);
    expect(
      citations.some(
        (c) =>
          c.kind === "record" &&
          c.target.entityType === "project" &&
          c.target.entityId === projectId,
      ),
    ).toBe(true);

    // 2. 1-hop ContextPack rejects low-trust external_clip & blocks cross-space entities for scoped tokens
    const packRes = await apiJson<{ readonly pack: { readonly id: string; readonly slug: string } }>(
      request,
      "POST",
      "/api/v1/context-packs",
      {
        data: {
          name: `V2 Guard Pack ${suffix}`,
          rules: {
            pinnedEntities: [{ entityType: "document", entityId: ownerDoc.id }],
            tags: [seedTag],
            includeLinkHops: 1,
            allowedTrustTiers: ["owner_authored"],
          },
        },
      },
    );
    expect(packRes.status).toBe(201);
    const { id: packId, slug: packSlug } = packRes.body.pack;
    seeder.onCleanup(async () => {
      await apiJson(request, "DELETE", `/api/v1/context-packs/${packId}`).catch(() => undefined);
    });

    const ownerPackRead = await apiJson<{
      readonly items: ReadonlyArray<{
        readonly target: { readonly entityId: string };
        readonly hop: 0 | 1;
      }>;
      readonly breakdown: ReadonlyArray<{
        readonly target: { readonly entityId: string };
        readonly status: string;
      }>;
      readonly renderedMarkdown: string;
    }>(request, "GET", `/api/v1/context-packs/${packSlug}`);
    expect(ownerPackRead.status).toBe(200);
    expect(
      ownerPackRead.body.items.some((i) => i.target.entityId === trustedHopDoc.id && i.hop === 1),
    ).toBe(true);
    expect(ownerPackRead.body.renderedMarkdown).not.toContain(`UNTRUSTED_HOP_SECRET_${suffix}`);
    expect(
      ownerPackRead.body.breakdown.some(
        (b) => b.target.entityId === untrustedClip.id && b.status === "excluded_by_trust",
      ),
    ).toBe(true);

    const researchScopedToken = await seeder.createToken({
      name: `pack-scope-${suffix}`,
      scope: {
        permission: "read",
        spaceIds: ["spc_research"],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const scopedPackRead = await apiJson<{
      readonly items: ReadonlyArray<{ readonly target: { readonly entityId: string } }>;
      readonly renderedMarkdown: string;
    }>(request, "GET", `/api/v1/context-packs/${packSlug}`, {
      token: researchScopedToken.rawToken,
    });
    expect(scopedPackRead.status).toBe(200);
    expect(scopedPackRead.body.items.some((i) => i.target.entityId === secretDoc.id)).toBe(false);
    expect(scopedPackRead.body.renderedMarkdown).not.toContain(`CROSS_SPACE_SECRET_${suffix}`);
  });

  test("F. Sync V2 two-device assignedFields collision allocation & Mode C CVR revoking narrowed Tasks", async ({
    request,
    seeder,
  }) => {
    const suffix = uniqueSuffix("v2sync");
    const keyPrefix = makeAlnumPrefix(suffix, "S");

    const projectRes = await apiJson<{ readonly project: { readonly id: string } }>(
      request,
      "POST",
      "/api/v1/projects",
      {
        data: {
          spaceId: "spc_research",
          name: `Sync Collision Project ${suffix}`,
          keyPrefix,
        },
      },
    );
    expect(projectRes.status).toBe(201);
    const projectId = asProjectId(projectRes.body.project.id);
    seeder.trackProject(projectId);

    // 1. Dual offline devices push distinct task object.upsert inside same project -> distinct sequential assignedFields
    const taskDev1Id = createClientDeterministicId(ID_PREFIXES.task);
    const taskDev2Id = createClientDeterministicId(ID_PREFIXES.task);
    seeder.trackTask(taskDev1Id);
    seeder.trackTask(taskDev2Id);

    const client1 = `cli_v2_d1_${suffix}`;
    const client2 = `cli_v2_d2_${suffix}`;

    const [push1, push2] = await Promise.all([
      apiJson<SyncPushResponse>(request, "POST", "/api/v1/sync/push", {
        data: {
          clientId: client1,
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mutations: [
            makeV2PushEnvelope(client1, 1, `prj:${projectId}`, {
              op: "object.upsert",
              entityType: "task",
              entityId: taskDev1Id,
              payload: {
                spaceId: asSpaceId("spc_research"),
                projectId,
                title: `Offline Dev1 Task ${suffix}`,
              },
            }),
          ],
        },
      }),
      apiJson<SyncPushResponse>(request, "POST", "/api/v1/sync/push", {
        data: {
          clientId: client2,
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mutations: [
            makeV2PushEnvelope(client2, 1, `prj:${projectId}`, {
              op: "object.upsert",
              entityType: "task",
              entityId: taskDev2Id,
              payload: {
                spaceId: asSpaceId("spc_research"),
                projectId,
                title: `Offline Dev2 Task ${suffix}`,
              },
            }),
          ],
        },
      }),
    ]);

    expect(push1.status).toBe(200);
    expect(push2.status).toBe(200);
    expect(push1.body.results[0]?.status).toBe("applied");
    expect(push2.body.results[0]?.status).toBe("applied");

    const assigned1 = push1.body.results[0]?.assignedFields as
      | { readonly sequenceNumber?: number; readonly taskKey?: string }
      | undefined;
    const assigned2 = push2.body.results[0]?.assignedFields as
      | { readonly sequenceNumber?: number; readonly taskKey?: string }
      | undefined;
    expect(typeof assigned1?.sequenceNumber).toBe("number");
    expect(typeof assigned2?.sequenceNumber).toBe("number");
    expect(assigned1?.sequenceNumber).not.toBe(assigned2?.sequenceNumber);
    expect(assigned1?.taskKey).toBe(`${keyPrefix}-${assigned1?.sequenceNumber}`);
    expect(assigned2?.taskKey).toBe(`${keyPrefix}-${assigned2?.sequenceNumber}`);

    // 2. Token scope narrowing Mode C CVR revokes/wipes inaccessible Tasks
    const [spKeepRes, spDropRes] = await Promise.all([
      apiJson<{ readonly space: { readonly id: string } }>(request, "POST", "/api/v1/spaces", {
        data: { name: `CVR Keep ${suffix}`, icon: "folder", color: "emerald" },
      }),
      apiJson<{ readonly space: { readonly id: string } }>(request, "POST", "/api/v1/spaces", {
        data: { name: `CVR Drop ${suffix}`, icon: "folder", color: "rose" },
      }),
    ]);
    expect(spKeepRes.status).toBe(201);
    expect(spDropRes.status).toBe(201);
    const spKeepId = spKeepRes.body.space.id;
    const spDropId = spDropRes.body.space.id;
    seeder.trackSpace(spKeepId);
    seeder.trackSpace(spDropId);

    const [keepTaskRes, dropTaskRes] = await Promise.all([
      apiJson<{ readonly task: { readonly id: string } }>(request, "POST", "/api/v1/tasks", {
        data: { spaceId: spKeepId, title: `Keep Task ${suffix}` },
      }),
      apiJson<{ readonly task: { readonly id: string } }>(request, "POST", "/api/v1/tasks", {
        data: { spaceId: spDropId, title: `Drop Task ${suffix}` },
      }),
    ]);
    expect(keepTaskRes.status).toBe(201);
    expect(dropTaskRes.status).toBe(201);
    const keepTaskId = keepTaskRes.body.task.id;
    const dropTaskId = dropTaskRes.body.task.id;
    seeder.trackTask(keepTaskId);
    seeder.trackTask(dropTaskId);

    const tokenRes = await seeder.createToken({
      name: `cvr-task-narrow-${suffix}`,
      scope: {
        permission: "write",
        spaceIds: [spKeepId, spDropId],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const rawToken = tokenRes.rawToken;
    const tokenId = tokenRes.token.id;
    const syncClientId = `cli_v2_cvr_${suffix}`;

    const bootPull = await apiJson<SyncPullResponse>(request, "POST", "/api/v1/sync/pull", {
      token: rawToken,
      data: {
        clientId: syncClientId,
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "bootstrap_full",
        lastSyncSeq: 0,
      },
    });
    expect(bootPull.status).toBe(200);
    const bootEntityIds = new Set(bootPull.body.entries.map((e) => e.entityId));
    expect(bootEntityIds.has(keepTaskId)).toBe(true);
    expect(bootEntityIds.has(dropTaskId)).toBe(true);

    // Narrow scope to remove spDropId
    const narrowRes = await apiJson(request, "PATCH", `/api/v1/tokens/${tokenId}`, {
      data: {
        scope: {
          permission: "write",
          spaceIds: [spKeepId],
          includeDescendants: true,
          denyHardDelete: true,
        },
      },
    });
    expect(narrowRes.status).toBe(200);

    const deletedTaskIds = new Set<string>();
    let cvrCursor: string | null = null;
    do {
      const cvrRes: { readonly status: number; readonly body: SyncPullResponse } = await apiJson<SyncPullResponse>(
        request,
        "POST",
        "/api/v1/sync/pull",
        {
          token: rawToken,
          data: {
            clientId: syncClientId,
            minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            mode: "cvr_reconcile",
            lastSyncSeq: bootPull.body.serverCurrentSeq,
            ...(cvrCursor
              ? { cursor: cvrCursor }
              : {
                  cvrRoots: {
                    roots: [
                      { entityType: "space", entityIds: [spKeepId, spDropId] },
                      { entityType: "task", entityIds: [keepTaskId, dropTaskId] },
                    ],
                  },
                }),
          },
        },
      );
      expect(cvrRes.status).toBe(200);
      for (const entry of cvrRes.body.entries) {
        if (entry.op === "del") deletedTaskIds.add(entry.entityId);
      }
      cvrCursor = cvrRes.body.hasMore ? cvrRes.body.nextCursor : null;
    } while (cvrCursor !== null);

    expect(deletedTaskIds.has(dropTaskId)).toBe(true);
    expect(deletedTaskIds.has(spDropId)).toBe(true);
    expect(deletedTaskIds.has(keepTaskId)).toBe(false);
    expect(deletedTaskIds.has(spKeepId)).toBe(false);

    // Narrowed token can no longer read dropped Task directly (fail-closed)
    const deniedTaskRead = await apiJson(request, "GET", `/api/v1/tasks/${dropTaskId}`, {
      token: rawToken,
    });
    expect([403, 404]).toContain(deniedTaskRead.status);
  });
});
