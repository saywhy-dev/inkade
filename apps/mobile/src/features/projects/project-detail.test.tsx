import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asLinkId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  asWorkspaceId,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import React from "react";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import { deriveProjectKeyPrefix } from "./project-helpers.ts";

let NativeProjectsList: React.ComponentType;
let ProjectDetailRouteScreen: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  NativeProjectsList = (await import("./NativeProjectsList.tsx")).NativeProjectsList;
  ProjectDetailRouteScreen = (await import("../../../app/project/[projectId].tsx")).default;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("Project Detail & CRUD", () => {
  test("derives deterministic project key prefixes", () => {
    expect(deriveProjectKeyPrefix("Mobile Kernel")).toBe("MOBI");
    expect(deriveProjectKeyPrefix("99")).toBe("PRJ");
  });

  test("NativeProjectsList navigates to /project/[projectId] and creates a new project via useLocalFirstProjectMutations", async () => {
    const screen = await renderMobileScreen(<NativeProjectsList />);
    activeScreen = screen;

    const projectRow = await screen.waitFor(() => screen.queryByTestId("project-row-prj_mobile"));
    await screen.press(projectRow);
    expect(
      screen.routerCalls.some((c) => c.method === "push" && c.target === "/project/prj_mobile"),
    ).toBe(true);

    // Open create project sheet, validate empty name and invalid targetDate, then create a project.
    await screen.press(screen.getByTestId("projects-create-btn"));
    await screen.waitFor(() => screen.queryByTestId("project-form-sheet"));
    await screen.press(screen.getByTestId("project-form-submit-btn"));
    await screen.waitFor(() => screen.queryByText(enUS.mobile.projects.nameRequired));

    await screen.changeText(
      screen.getByTestId("project-form-name-input") as HTMLInputElement,
      "Q1 Launchpad",
    );
    await screen.changeText(
      screen.getByTestId("project-form-target-date-input") as HTMLInputElement,
      "2026/13/99",
    );
    await screen.press(screen.getByTestId("project-form-submit-btn"));
    await screen.waitFor(() =>
      screen.queryByText(enUS.daily.invalidDateTitle.replace("{{date}}", "2026/13/99")),
    );
    expect(screen.seedState.projects.some((p) => p.name === "Q1 Launchpad")).toBe(false);

    await screen.changeText(
      screen.getByTestId("project-form-target-date-input") as HTMLInputElement,
      "2026-12-31",
    );
    await screen.press(screen.getByTestId("project-form-submit-btn"));

    await screen.waitFor(() => screen.queryByText("Q1 Launchpad"));
    const mutations = await screen.outboxStore.listMutations();
    expect(
      mutations.some((m) => m.op.op === "object.upsert" && m.op.entityType === "project") ||
        screen.requests.some(
          (r) => r.path === "/api/v1/sync/push" && JSON.stringify(r.body).includes("Q1 Launchpad"),
        ),
    ).toBe(true);
    expect(screen.seedState.projects.some((p) => p.name === "Q1 Launchpad")).toBe(true);
  });

  test("ProjectDetailRouteScreen shows campaign hero, Space breadcrumb, 任务/概览 tabs, milestones, and Edit/Delete CRUD", async () => {
    const screen = await renderMobileScreen(<ProjectDetailRouteScreen />, {
      routeParams: { projectId: "prj_mobile" },
      seedData: {
        projectMilestones: [
          {
            id: asProjectMilestoneId("mls_alpha"),
            workspaceId: asWorkspaceId("ws_main"),
            projectId: asProjectId("prj_mobile"),
            name: "Alpha Release",
            description: "",
            targetDate: "2026-12-20",
            sortOrder: 0,
            completedAt: null,
            version: 1,
            createdAt: "2026-12-08T09:00:00.000Z",
            updatedAt: "2026-12-08T09:00:00.000Z",
          },
        ],
        entityLinks: [
          {
            id: asLinkId("lnk_prj_doc"),
            workspaceId: asWorkspaceId("ws_main"),
            srcType: "project",
            srcId: "prj_mobile",
            srcSpaceId: asSpaceId("spc_research"),
            dstType: "document",
            dstId: asDocumentId("doc_article_1"),
            dstSpaceId: asSpaceId("spc_research"),
            dstUnresolvedKey: null,
            relationKind: "relates_to",
            anchor: null,
            reanchorStatus: "anchored",
            version: 1,
            createdAt: "2026-12-08T09:00:00.000Z",
            updatedAt: "2026-12-08T09:00:00.000Z",
          },
        ],
      },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("project-hero-card"));
    expect(screen.getByTestId("project-detail-header").textContent).toContain(
      "Enterprise Mobile Kernel",
    );
    expect(screen.getByTestId("project-hero-progress-label").textContent).toContain("1");

    // Space breadcrumb navigates to /space/[spaceId].
    await screen.press(screen.getByTestId("project-space-breadcrumb"));
    expect(
      screen.routerCalls.some((c) => c.method === "push" && c.target === "/space/spc_research"),
    ).toBe(true);

    // Tasks tab shows project tasks.
    await screen.waitFor(() => screen.queryByTestId("project-task-row-tsk_mobile_open"));

    // Switch to Overview tab: Main Spec doc, Milestones, and Related Docs.
    await screen.press(screen.getByTestId("project-tab-overview"));
    await screen.waitFor(() => screen.queryByTestId("project-main-spec-doc-doc_article_1"));
    expect(screen.getByTestId("project-milestone-row-mls_alpha")).toBeTruthy();
    expect(screen.getByTestId("project-related-doc-doc_article_1")).toBeTruthy();

    // Add a new milestone.
    await screen.changeText(
      screen.getByTestId("project-milestone-input") as HTMLInputElement,
      "GA Readiness",
    );
    await screen.press(screen.getByTestId("project-milestone-add-btn"));
    await screen.waitFor(() => screen.queryByText("GA Readiness"));

    // Edit project name and save.
    await screen.press(screen.getByTestId("project-edit-btn"));
    await screen.waitFor(() => screen.queryByTestId("project-form-sheet"));
    await screen.changeText(
      screen.getByTestId("project-form-name-input") as HTMLInputElement,
      "Enterprise Mobile V2.3",
    );
    await screen.press(screen.getByTestId("project-form-submit-btn"));
    await screen.waitFor(() =>
      screen.getByTestId("project-detail-header").textContent?.includes("Enterprise Mobile V2.3"),
    );

    const mutations = await screen.outboxStore.listMutations();
    expect(
      mutations.some((m) => m.op.op === "object.patch" && m.op.entityType === "project"),
    ).toBe(true);
    expect(
      mutations.some(
        (m) => m.op.op === "object.upsert" && m.op.entityType === "project_milestone",
      ),
    ).toBe(true);

    // Delete project via ConfirmActionSheet and verify lifecycle mutation + back navigation.
    await screen.press(screen.getByTestId("project-edit-btn"));
    await screen.waitFor(() => screen.queryByTestId("project-form-delete-btn"));
    await screen.press(screen.getByTestId("project-form-delete-btn"));
    await screen.waitFor(() => screen.queryByTestId("project-delete-confirm-sheet"));
    await screen.press(screen.getByTestId("project-delete-confirm-btn"));
    await screen.waitFor(() =>
      screen.routerCalls.some((c) => c.method === "back" || c.target === "/(tabs)/library?view=projects"),
    );
    const updatedMutations = await screen.outboxStore.listMutations();
    expect(
      updatedMutations.some(
        (m) => m.op.op === "object.lifecycle" && m.op.entityType === "project",
      ),
    ).toBe(true);
  });

  test("renders not-found state for missing project and redirects when unconfigured", async () => {
    const missingScreen = await renderMobileScreen(<ProjectDetailRouteScreen />, {
      routeParams: { projectId: "prj_missing" },
    });
    activeScreen = missingScreen;
    await missingScreen.waitFor(() => missingScreen.queryByTestId("project-not-found"));
    await missingScreen.unmount();
    activeScreen = null;

    const unconfiguredScreen = await renderMobileScreen(<ProjectDetailRouteScreen />, {
      connected: false,
      routeParams: { projectId: "prj_mobile" },
    });
    activeScreen = unconfiguredScreen;
    expect(unconfiguredScreen.queryByTestId("expo-router-redirect")?.getAttribute("data-href")).toBe(
      "/connect",
    );
  });
});
