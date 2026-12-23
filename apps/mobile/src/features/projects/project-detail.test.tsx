import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  asDocumentId,
  asLinkId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  asWorkspaceId,
  type ProjectRecord,
  type ProjectWithTaskStats,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { InkadeApiError } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import React, { act } from "react";
import { createMobileSeedState } from "../../test-utils/rn-mock-client.ts";
import { ensureRnModuleMocks, setMockRouteParams } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import { buildProjectSummaryModels, deriveProjectKeyPrefix } from "./project-helpers.ts";

let NativeProjectsList: React.ComponentType;
let ProjectDetailRouteScreen: React.ComponentType;
let ProjectFormSheet: typeof import("./ProjectFormSheet.tsx").ProjectFormSheet;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  NativeProjectsList = (await import("./NativeProjectsList.tsx")).NativeProjectsList;
  ProjectDetailRouteScreen = (await import("../../../app/project/[projectId].tsx")).default;
  ({ ProjectFormSheet } = await import("./ProjectFormSheet.tsx"));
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
    const baseSeed = createMobileSeedState();
    const screen = await renderMobileScreen(<ProjectDetailRouteScreen />, {
      routeParams: { projectId: "prj_mobile" },
      seedData: {
        whoami: {
          ...baseSeed.whoami,
          scope: { ...baseSeed.whoami.scope, permission: "admin", denyHardDelete: false },
          effectiveSummary: {
            ...baseSeed.whoami.effectiveSummary,
            permission: "admin",
            denyHardDelete: false,
          },
        },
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

    // Space breadcrumb navigates to /space/[spaceId] and enforces >= 44pt hitSlop (MA7-18).
    const breadcrumb = screen.getByTestId("project-space-breadcrumb");
    await screen.press(breadcrumb);
    expect(
      screen.routerCalls.some((c) => c.method === "push" && c.target === "/space/spc_research"),
    ).toBe(true);

    // Tasks tab shows project tasks.
    await screen.waitFor(() => screen.queryByTestId("project-task-row-tsk_mobile_open"));

    // Switch to Overview tab: Main Spec doc, Milestones, and Related Docs.
    await screen.press(screen.getByTestId("project-tab-overview"));
    await screen.waitFor(() => screen.queryByTestId("project-main-spec-doc-doc_article_1"));
    expect(screen.getByTestId("project-milestone-row-mls_alpha")).toBeTruthy();
    await screen.waitFor(() => screen.queryByTestId("project-related-doc-doc_article_1"));

    // Add a new milestone.
    await screen.changeText(
      screen.getByTestId("project-milestone-input") as HTMLInputElement,
      "GA Readiness",
    );
    await screen.press(screen.getByTestId("project-milestone-add-btn"));
    await screen.waitFor(() => screen.queryByText("GA Readiness"));

    // Milestone delete requires destructive ConfirmActionSheet (M-P1-23); cancel keeps milestone, confirm deletes it.
    await screen.press(screen.getByTestId("project-milestone-delete-mls_alpha"));
    const milestoneConfirmSheet = await screen.waitFor(() =>
      screen.queryByTestId("project-milestone-delete-confirm-sheet"),
    );
    expect(milestoneConfirmSheet.textContent).toContain(enUS.mobile.projects.milestoneDeleteTitle);
    await screen.press(screen.getByTestId("project-milestone-delete-cancel-btn"));
    await screen.waitFor(() => screen.queryByTestId("project-milestone-delete-confirm-sheet") === null);
    expect(screen.queryByTestId("project-milestone-row-mls_alpha")).toBeTruthy();

    await screen.press(screen.getByTestId("project-milestone-delete-mls_alpha"));
    await screen.waitFor(() => screen.queryByTestId("project-milestone-delete-confirm-sheet"));
    await screen.press(screen.getByTestId("project-milestone-delete-confirm-btn"));
    await screen.waitFor(() => screen.queryByTestId("project-milestone-row-mls_alpha") === null);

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

    // Delete project serializes ProjectFormSheet -> ConfirmActionSheet (single Modal) and waits for server DELETE confirmation.
    await screen.press(screen.getByTestId("project-edit-btn"));
    await screen.waitFor(() => screen.queryByTestId("project-form-delete-btn"));
    expect(screen.container.querySelectorAll('[data-rn-modal="true"]').length).toBe(1);

    await screen.press(screen.getByTestId("project-form-delete-btn"));
    await screen.waitFor(() => screen.queryByTestId("project-delete-confirm-sheet"));
    expect(screen.container.querySelectorAll('[data-rn-modal="true"]').length).toBe(1);

    await screen.press(screen.getByTestId("project-delete-confirm-btn"));
    await screen.waitFor(() =>
      screen.routerCalls.some((c) => c.method === "back" || c.target === "/(tabs)/library?view=projects"),
    );
    expect(
      screen.requests.some((r) => r.method === "DELETE" && r.path === "/api/v1/projects/prj_mobile"),
    ).toBe(true);
    expect(screen.seedState.projects.some((p) => p.id === "prj_mobile")).toBe(false);
  });

  test("gates Project delete with canPerformHardDelete and keeps sheet open on server rejection (M-P1-22)", async () => {
    const baseSeed = createMobileSeedState();

    // Case 1: write permission -> project-form-delete-btn is hidden.
    const writeScreen = await renderMobileScreen(<ProjectDetailRouteScreen />, {
      routeParams: { projectId: "prj_mobile" },
    });
    activeScreen = writeScreen;
    await writeScreen.waitFor(() => writeScreen.queryByTestId("project-edit-btn"));
    await writeScreen.press(writeScreen.getByTestId("project-edit-btn"));
    await writeScreen.waitFor(() => writeScreen.queryByTestId("project-form-sheet"));
    expect(writeScreen.queryByTestId("project-form-delete-btn")).toBeNull();
    await writeScreen.unmount();
    activeScreen = null;

    // Case 2: admin + denyHardDelete=false, but server returns 403 -> project is NOT deleted.
    let rejectNextDelete = false;
    const ClientDeleteSpyHost = () => {
      const client = useInkadeClient();
      React.useEffect(() => {
        const spy = spyOn(client.projects, "delete").mockImplementation(() => {
          if (rejectNextDelete) {
            return Promise.reject(new InkadeApiError(403, "FORBIDDEN", "Hard delete forbidden"));
          }
          return Promise.resolve({ deleted: true, id: asProjectId("prj_mobile") });
        });
        return () => spy.mockRestore();
      }, [client]);
      return <ProjectDetailRouteScreen />;
    };

    const adminScreen = await renderMobileScreen(<ClientDeleteSpyHost />, {
      routeParams: { projectId: "prj_mobile" },
      seedData: {
        whoami: {
          ...baseSeed.whoami,
          scope: { ...baseSeed.whoami.scope, permission: "admin", denyHardDelete: false },
          effectiveSummary: {
            ...baseSeed.whoami.effectiveSummary,
            permission: "admin",
            denyHardDelete: false,
          },
        },
      },
    });
    activeScreen = adminScreen;
    rejectNextDelete = true;

    await adminScreen.waitFor(() => adminScreen.queryByTestId("project-edit-btn"));
    await adminScreen.press(adminScreen.getByTestId("project-edit-btn"));
    await adminScreen.waitFor(() => adminScreen.queryByTestId("project-form-delete-btn"));
    await adminScreen.press(adminScreen.getByTestId("project-form-delete-btn"));
    await adminScreen.waitFor(() => adminScreen.queryByTestId("project-delete-confirm-sheet"));
    await adminScreen.press(adminScreen.getByTestId("project-delete-confirm-btn"));

    const errBox = await adminScreen.waitFor(() => adminScreen.queryByTestId("confirm-action-error"));
    expect(errBox.textContent).toContain(enUS.mobile.offline.errorPermissionDenied);
    expect(adminScreen.seedState.projects.some((p) => p.id === "prj_mobile")).toBe(true);
    expect(adminScreen.routerCalls.some((c) => c.method === "back")).toBe(false);
  });

  test("preserves ProjectFormSheet draft across spaces/project background refetch and resets state on projectId change (M-P1-25, MA6-13, MA6-16)", async () => {
    const baseSeed = createMobileSeedState();
    const projectA: ProjectRecord = {
      ...baseSeed.projects[0]!,
      id: asProjectId("prj_mobile"),
      name: "Original Alpha",
    };
    const projectB: ProjectRecord = {
      ...baseSeed.projects[0]!,
      id: asProjectId("prj_beta"),
      name: "Second Beta",
      keyPrefix: "BETA",
    };

    const Host = () => {
      const [project, setProject] = React.useState(projectA);
      const [spaces, setSpaces] = React.useState(baseSeed.spaces);
      return (
        <>
          <button
            data-testid="trigger-bg-refetch"
            type="button"
            onClick={() => {
              setProject({ ...project, updatedAt: "2026-12-09T12:00:00.000Z" });
              setSpaces([...baseSeed.spaces]);
            }}
          />
          <button
            data-testid="switch-project-b"
            type="button"
            onClick={() => setProject(projectB)}
          />
          <ProjectFormSheet
            visible
            mode="edit"
            project={project}
            spaces={spaces}
            onClose={() => undefined}
          />
        </>
      );
    };

    const screen = await renderMobileScreen(<Host />);
    activeScreen = screen;

    const nameInput = (await screen.waitFor(() =>
      screen.queryByTestId("project-form-name-input"),
    )) as HTMLInputElement;
    expect(nameInput.value).toBe("Original Alpha");
    await screen.changeText(nameInput, "Unsaved User Draft");

    await act(async () => {
      screen.getByTestId("trigger-bg-refetch").click();
      await new Promise((r) => setTimeout(r, 10));
    });
    expect((screen.getByTestId("project-form-name-input") as HTMLInputElement).value).toBe(
      "Unsaved User Draft",
    );

    await act(async () => {
      screen.getByTestId("switch-project-b").click();
      await new Promise((r) => setTimeout(r, 10));
    });
    expect((screen.getByTestId("project-form-name-input") as HTMLInputElement).value).toBe(
      "Second Beta",
    );
    await screen.unmount();
    activeScreen = null;

    // MA6-16: buildProjectSummaryModels prefers authoritative server taskStats over partial tasks list.
    const withStats: ProjectWithTaskStats = {
      ...projectA,
      taskStats: { totalTaskCount: 250, completedTaskCount: 125 },
    };
    const models = buildProjectSummaryModels([withStats], []);
    expect(models[0]?.totalTasks).toBe(250);
    expect(models[0]?.completedTasks).toBe(125);
    expect(models[0]?.completionPercent).toBe(50);

    // MA6-13: MobileProjectDetailScreen resets activeTab back to tasks when projectId param changes.
    const routeScreen = await renderMobileScreen(<ProjectDetailRouteScreen />, {
      routeParams: { projectId: "prj_mobile" },
      seedData: { projects: [projectA, projectB] },
    });
    activeScreen = routeScreen;
    await routeScreen.waitFor(() => routeScreen.queryByTestId("project-tab-overview"));
    await routeScreen.press(routeScreen.getByTestId("project-tab-overview"));
    await routeScreen.waitFor(() => routeScreen.queryByTestId("project-overview-scroll"));

    await act(async () => {
      setMockRouteParams({ projectId: "prj_beta" });
      await new Promise((r) => setTimeout(r, 15));
    });
    await routeScreen.waitFor(() =>
      routeScreen.getByTestId("project-detail-header").textContent?.includes("Second Beta"),
    );
    expect(routeScreen.queryByTestId("project-overview-scroll")).toBeNull();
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

  test("records warning diagnostic and invalidates queries when replica deleteByRoot fails after project delete", async () => {
    const baseSeed = createMobileSeedState();
    const screen = await renderMobileScreen(<ProjectDetailRouteScreen />, {
      routeParams: { projectId: "prj_mobile" },
      seedData: {
        whoami: {
          ...baseSeed.whoami,
          scope: { ...baseSeed.whoami.scope, permission: "admin", denyHardDelete: false },
          effectiveSummary: {
            ...baseSeed.whoami.effectiveSummary,
            permission: "admin",
            denyHardDelete: false,
          },
        },
      },
    });
    activeScreen = screen;
    await screen.waitFor(() => screen.queryByTestId("project-hero-card"));

    const deleteSpy = spyOn(screen.replicaStore, "deleteByRoot").mockRejectedValue(
      new Error("replica sqlite locked"),
    );
    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    const invalidateSpy = spyOn(screen.queryClient, "invalidateQueries");
    try {
      await screen.press(screen.getByTestId("project-edit-btn"));
      await screen.waitFor(() => screen.queryByTestId("project-form-delete-btn"));
      await screen.press(screen.getByTestId("project-form-delete-btn"));
      await screen.waitFor(() => screen.queryByTestId("project-delete-confirm-sheet"));
      await screen.press(screen.getByTestId("project-delete-confirm-btn"));
      await screen.waitFor(() =>
        screen.routerCalls.some(
          (c) => c.method === "back" || c.target === "/(tabs)/library?view=projects",
        ),
      );
      const diagnostics = await screen.outboxStore.listDiagnostics();
      expect(
        diagnostics.some(
          (d) =>
            d.level === "warn" &&
            d.phase === "storage" &&
            d.message.includes("local replica cleanup failed"),
        ),
      ).toBe(true);
      expect(
        warnings.some((entry) =>
          String(entry[0]).includes("syncCtx.replicaStore.deleteByRoot failed"),
        ),
      ).toBe(true);
      expect(invalidateSpy).toHaveBeenCalled();
    } finally {
      console.warn = origWarn;
      deleteSpy.mockRestore();
      invalidateSpy.mockRestore();
    }
  });

  test("shows single empty-project create task CTA and separates archive from destructive delete (M15)", async () => {
    const baseSeed = createMobileSeedState();
    const screen = await renderMobileScreen(<ProjectDetailRouteScreen />, {
      routeParams: { projectId: "prj_mobile" },
      seedData: {
        tasks: [],
        whoami: {
          ...baseSeed.whoami,
          scope: { ...baseSeed.whoami.scope, permission: "admin", denyHardDelete: false },
          effectiveSummary: {
            ...baseSeed.whoami.effectiveSummary,
            permission: "admin",
            denyHardDelete: false,
          },
        },
      },
    });
    activeScreen = screen;

    const emptyCreateBtn = await screen.waitFor(() =>
      screen.queryByTestId("project-tasks-empty-create-btn"),
    );
    await screen.press(emptyCreateBtn);
    await screen.waitFor(() => screen.queryByTestId("task-create-sheet"));
    await screen.press(screen.getByTestId("task-create-sheet").querySelector('[aria-label="Close"]') ?? emptyCreateBtn);

    await screen.press(screen.getByTestId("project-edit-btn"));
    await screen.waitFor(() => screen.queryByTestId("project-form-archive-btn"));
    expect(screen.getByTestId("project-form-delete-btn")).toBeTruthy();
    await screen.press(screen.getByTestId("project-form-archive-btn"));
    await screen.waitFor(() => screen.queryByTestId("project-archive-confirm-sheet"));
    await screen.press(screen.getByTestId("project-archive-confirm-btn"));
    await screen.waitFor(() =>
      screen.seedState.projects.some((p) => p.id === "prj_mobile" && p.archivedAt !== null),
    );
  });

  test("hides project edit button for read-only scope", async () => {
    const baseSeed = createMobileSeedState();
    const screen = await renderMobileScreen(<ProjectDetailRouteScreen />, {
      routeParams: { projectId: "prj_mobile" },
      seedData: {
        whoami: {
          ...baseSeed.whoami,
          scope: { ...baseSeed.whoami.scope, permission: "read" },
          effectiveSummary: { ...baseSeed.whoami.effectiveSummary, permission: "read" },
        },
      },
    });
    activeScreen = screen;
    await screen.waitFor(() => screen.queryByTestId("project-hero-card"));
    expect(screen.queryByTestId("project-edit-btn")).toBeNull();
  });
});
