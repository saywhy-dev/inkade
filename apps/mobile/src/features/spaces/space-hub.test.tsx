import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import React from "react";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import {
  buildSpaceCollaborationGroups,
  parseSpaceHubTabParam,
  partitionSpaceTasks,
} from "./space-hub-helpers.ts";

let SpaceHubRouteScreen: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  SpaceHubRouteScreen = (await import("../../../app/space/[spaceId].tsx")).default;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("Space Hub helpers", () => {
  test("parses tab param and filters collaboration groups strictly to the target space", () => {
    expect(parseSpaceHubTabParam("projects")).toBe("projects");
    expect(parseSpaceHubTabParam("COLLAB")).toBe("collab");
    expect(parseSpaceHubTabParam("unknown")).toBe("docs");

    const groups = buildSpaceCollaborationGroups({
      spaceId: asSpaceId("spc_research"),
      spaceDocs: [],
      pinnedDocuments: [],
      bindings: [
        {
          id: asThreadBindingId("thr_1"),
          workspaceId: asWorkspaceId("ws_main"),
          spaceId: asSpaceId("spc_research"),
          target: { entityType: "document", entityId: asDocumentId("doc_article_1") },
          targetTitle: "Research Spec",
          adeKind: "codex",
          externalWorkspaceId: null,
          externalThreadId: "ext_1",
          deepLink: null,
          title: "Research Thread",
          status: "waiting_input",
          lastSummary: "Needs review",
          unreadResult: true,
          lastSyncedAt: "2026-12-08T10:00:00.000Z",
          createdAt: "2026-12-08T09:00:00.000Z",
          lastAckAt: null,
          cancelRequestedAt: null,
          leaseExpiresAt: null,
          releasedAt: null,
          activities: [],
        },
        {
          id: asThreadBindingId("thr_other"),
          workspaceId: asWorkspaceId("ws_main"),
          spaceId: asSpaceId("spc_inbox"),
          target: { entityType: "document", entityId: asDocumentId("doc_clip_1") },
          targetTitle: "Other Clip",
          adeKind: "codex",
          externalWorkspaceId: null,
          externalThreadId: "ext_2",
          deepLink: null,
          title: "Inbox Thread",
          status: "running",
          lastSummary: "",
          unreadResult: false,
          lastSyncedAt: "2026-12-08T11:00:00.000Z",
          createdAt: "2026-12-08T09:00:00.000Z",
          lastAckAt: null,
          cancelRequestedAt: null,
          leaseExpiresAt: null,
          releasedAt: null,
          activities: [],
        },
      ],
      comments: [
        {
          id: asEntityCommentId("cmt_open"),
          workspaceId: asWorkspaceId("ws_main"),
          spaceId: asSpaceId("spc_research"),
          targetType: "document",
          targetId: asDocumentId("doc_article_1"),
          parentId: null,
          anchorKind: "entity",
          color: "amber",
          anchor: null,
          bodyMarkdown: "Review section 2",
          authorType: "human",
          authorId: null,
          authorName: "Alice",
          trustTier: "owner_authored",
          bindingId: null,
          wakeEventId: null,
          sentToAgentAt: null,
          status: "open",
          resolvedAt: null,
          resolvedByType: null,
          version: 1,
          createdAt: "2026-12-08T09:00:00.000Z",
          updatedAt: "2026-12-08T10:30:00.000Z",
          deletedAt: null,
          targetTitle: "Research Spec",
          targetTags: [],
        },
      ],
      untitledFallback: "Untitled",
    });

    expect(groups).toHaveLength(1);
    expect(groups[0]?.threads.map((t) => t.id as string)).toEqual(["thr_1"]);
    expect(groups[0]?.comments.map((c) => c.id as string)).toEqual(["cmt_open"]);

    expect(partitionSpaceTasks([])).toEqual({ open: [], completed: [] });
  });
});

describe("Mobile Space Hub screen", () => {
  test("aggregates space-scoped Docs, Tasks, Projects, and Collaboration and routes to /project/[projectId]", async () => {
    const screen = await renderMobileScreen(<SpaceHubRouteScreen />, {
      routeParams: { spaceId: "spc_research" },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("space-hub-doc-doc_article_1"));
    expect(screen.getByTestId("space-hub-header").textContent).toContain("Research");
    expect(screen.queryByTestId("space-hub-doc-doc_clip_1")).toBeNull();

    // Tapping a document navigates to /doc/[docId].
    await screen.press(screen.getByTestId("space-hub-doc-doc_article_1"));
    expect(
      screen.routerCalls.some((c) => c.method === "push" && c.target === "/doc/doc_article_1"),
    ).toBe(true);

    // Switch to Tasks tab: shows Research space task and toggles completion.
    await screen.press(screen.getByTestId("space-hub-tab-tasks"));
    const taskRow = await screen.waitFor(() => screen.queryByTestId("space-hub-task-tsk_mobile_done"));
    expect(taskRow.textContent).toContain("Verify zero cross-test pollution");
    expect(screen.queryByTestId("space-hub-task-tsk_mobile_open")).toBeNull();

    const toggleCheckbox = screen.getByAriaLabel(
      enUS.tasks.toggleTaskAria.replace("{{title}}", "Verify zero cross-test pollution"),
    );
    await screen.press(toggleCheckbox);
    const mutations = await screen.outboxStore.listMutations();
    expect(
      mutations.some((m) => m.op.op === "object.patch" && m.op.entityType === "task"),
    ).toBe(true);

    // Switch to Projects tab: navigates to /project/[projectId].
    await screen.press(screen.getByTestId("space-hub-tab-projects"));
    const projectCard = await screen.waitFor(() =>
      screen.queryByTestId("space-hub-project-prj_mobile"),
    );
    expect(projectCard.textContent).toContain("Enterprise Mobile Kernel");
    await screen.press(projectCard);
    expect(
      screen.routerCalls.some((c) => c.method === "push" && c.target === "/project/prj_mobile"),
    ).toBe(true);

    // Switch to Collaboration tab: shows active thread and open comment in Research space.
    await screen.press(screen.getByTestId("space-hub-tab-collab"));
    await screen.waitFor(() => screen.queryByTestId("space-hub-collab-group-doc_article_1"));
    expect(screen.getByTestId("space-hub-collab-thread-thr_approval_1")).toBeTruthy();
    expect(screen.getByTestId("space-hub-collab-comment-cmt_mobile_1")).toBeTruthy();
  });

  test("renders not-found state for missing spaceId and redirects to /connect when unconfigured", async () => {
    const missingScreen = await renderMobileScreen(<SpaceHubRouteScreen />, {
      routeParams: { spaceId: "spc_missing" },
    });
    activeScreen = missingScreen;
    await missingScreen.waitFor(() => missingScreen.queryByTestId("space-hub-not-found"));
    await missingScreen.press(missingScreen.getByText(enUS.mobile.spaceHub.backToLibrary));
    expect(
      missingScreen.routerCalls.some(
        (c) => c.method === "replace" && c.target === "/(tabs)/library",
      ),
    ).toBe(true);
    await missingScreen.unmount();
    activeScreen = null;

    const unconfiguredScreen = await renderMobileScreen(<SpaceHubRouteScreen />, {
      connected: false,
      routeParams: { spaceId: "spc_research" },
    });
    activeScreen = unconfiguredScreen;
    const redirect = unconfiguredScreen.queryByTestId("expo-router-redirect");
    expect(redirect?.getAttribute("data-href")).toBe("/connect");
  });
});
