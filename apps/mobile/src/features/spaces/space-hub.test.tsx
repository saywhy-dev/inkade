import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { InkadeClient, type FetchLike } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import React, { act } from "react";
import { createMockInkadeFetch, createMobileSeedState } from "../../test-utils/rn-mock-client.ts";
import { ensureRnModuleMocks, setMockRouteParams } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import {
  buildSpaceCollaborationGroups,
  parseSpaceHubTabParam,
  partitionSpaceHubDocuments,
  partitionSpaceTasks,
  resolveSpaceCollaborationCount,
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
          anchor: null,
          createdByTokenId: null,
          tokenScopeSummary: null,
          runningSince: null,
          parentBindingId: null,
          progressSteps: [],
          pendingApproval: null,
          steeringQueue: [],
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
          anchor: null,
          createdByTokenId: null,
          tokenScopeSummary: null,
          runningSince: null,
          parentBindingId: null,
          progressSteps: [],
          pendingApproval: null,
          steeringQueue: [],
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

    expect(
      resolveSpaceCollaborationCount({
        activeThreadCount: 0,
        waitingThreadCount: 1,
        openCommentCount: 0,
      }),
    ).toBe(1);
    expect(resolveSpaceCollaborationCount({ activeThreadCount: 2, openCommentCount: 3 })).toBe(5);
    expect(resolveSpaceCollaborationCount(undefined, 4)).toBe(4);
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
    await screen.press(screen.getByTestId("space-hub-collab-thread-thr_approval_1"));
    expect(screen.routerCalls).toContainEqual({
      method: "dismissTo",
      target: "/(tabs)/inbox?threadId=thr_approval_1",
    });
  });

  test("deduplicates pinned docs from regular list (MA6-12) and resets active tab on space switch (MA6-13)", async () => {
    const baseSeed = createMobileSeedState();
    const pinnedDoc = {
      ...baseSeed.documents.find((d) => d.id === "doc_article_1")!,
      pinned: true,
    };
    const otherDoc = {
      ...pinnedDoc,
      id: asDocumentId("doc_research_regular"),
      title: "Regular Research Doc",
      pinned: false,
    };
    const partitioned = partitionSpaceHubDocuments([pinnedDoc, otherDoc], [pinnedDoc, pinnedDoc]);
    expect(partitioned.pinnedDocs.map((d) => d.id as string)).toEqual(["doc_article_1"]);
    expect(partitioned.regularDocs.map((d) => d.id as string)).toEqual(["doc_research_regular"]);

    const screen = await renderMobileScreen(<SpaceHubRouteScreen />, {
      routeParams: { spaceId: "spc_research" },
      seedData: {
        documents: [pinnedDoc, otherDoc, ...baseSeed.documents.filter((d) => d.spaceId !== "spc_research")],
      },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("space-hub-pinned-doc-doc_article_1"));
    expect(screen.queryByTestId("space-hub-doc-doc_article_1")).toBeNull();
    expect(screen.queryByTestId("space-hub-doc-doc_research_regular")).toBeTruthy();

    await screen.press(screen.getByTestId("space-hub-tab-tasks"));
    await screen.waitFor(() => screen.queryByTestId("space-hub-tasks-list"));

    await act(async () => {
      setMockRouteParams({ spaceId: "spc_inbox" });
      await new Promise((r) => setTimeout(r, 15));
    });
    await screen.waitFor(() => screen.queryByTestId("space-hub-doc-doc_clip_1"));
    expect(screen.queryByTestId("space-hub-tasks-list")).toBeNull();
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

  test("M4 P0-7 waiting-only regression: counts waitingThreadCount in Space collab badge and renders waiting_input thread", async () => {
    const baseSeed = createMobileSeedState();
    const waitingBinding = {
      ...baseSeed.threadBindings[0]!,
      id: asThreadBindingId("thr_wait_mobile_only"),
      spaceId: asSpaceId("spc_research"),
      target: { entityType: "document" as const, entityId: asDocumentId("doc_article_1") },
      title: "Mobile Waiting Session",
      status: "waiting_input" as const,
      lastSummary: "Needs operator input",
    };
    const customState = createMobileSeedState({
      threadBindings: [waitingBinding],
      entityComments: [],
    });
    const baseFetch = createMockInkadeFetch(customState);
    const customFetch: FetchLike = (input, init) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (new URL(rawUrl).pathname === "/api/v1/spaces/spc_research/summary") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              spaceId: "spc_research",
              documentCount: 1,
              directDocumentCount: 1,
              openTaskCount: 0,
              completedTaskCount: 0,
              activeThreadCount: 0,
              waitingThreadCount: 1,
              openCommentCount: 0,
              pinnedDocuments: [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return baseFetch(input, init);
    };
    const client = new InkadeClient({
      baseUrl: "https://mock.inkade.test",
      token: "tok_mobile_test",
      preferJsonAttachmentUpload: true,
      fetch: customFetch,
    });

    const screen = await renderMobileScreen(
      <InkadeSdkProvider client={client}>
        <SpaceHubRouteScreen />
      </InkadeSdkProvider>,
      {
        routeParams: { spaceId: "spc_research" },
        seedData: { threadBindings: [waitingBinding], entityComments: [] },
      },
    );
    activeScreen = screen;

    const collabTab = await screen.waitFor(() => {
      const el = screen.queryByTestId("space-hub-tab-collab");
      return el && el.textContent?.includes("1") ? el : null;
    });
    expect(collabTab.textContent).toContain("1");

    await screen.press(collabTab);
    const threadRow = await screen.waitFor(() =>
      screen.queryByTestId("space-hub-collab-thread-thr_wait_mobile_only"),
    );
    expect(threadRow.textContent).toContain("Mobile Waiting Session");
    expect(screen.queryByTestId("space-hub-collab-empty")).toBeNull();
    expect(screen.queryByTestId("space-hub-comments-truncated-notice")).toBeNull();
  });

  test("paginates docs beyond 50 and tasks beyond 100 and displays comments truncation notice at limit 100", async () => {
    const baseSeed = createMobileSeedState();
    const docTemplate = baseSeed.documents.find((d) => d.spaceId === "spc_research")!;
    const manyDocs = Array.from({ length: 55 }, (_, idx) => ({
      ...docTemplate,
      id: asDocumentId(`doc_page_test_${idx + 1}`),
      title: `Paged Doc ${idx + 1}`,
      pinned: false,
    }));
    const taskTemplate = baseSeed.tasks.find((t) => t.spaceId === "spc_research")!;
    const manyTasks = Array.from({ length: 105 }, (_, idx) => ({
      ...taskTemplate,
      id: `tsk_page_test_${idx + 1}` as typeof taskTemplate.id,
      title: `Paged Task ${idx + 1}`,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
    }));
    const commentTemplate = baseSeed.entityComments[0]!;
    const manyComments = Array.from({ length: 100 }, (_, idx) => ({
      ...commentTemplate,
      id: asEntityCommentId(`cmt_limit_${idx + 1}`),
      spaceId: asSpaceId("spc_research"),
      targetType: "document" as const,
      targetId: asDocumentId("doc_page_test_1"),
      bodyMarkdown: `Comment ${idx + 1}`,
      status: "open" as const,
      deletedAt: null,
    }));

    const screen = await renderMobileScreen(<SpaceHubRouteScreen />, {
      routeParams: { spaceId: "spc_research" },
      seedData: {
        documents: manyDocs,
        tasks: manyTasks,
        entityComments: manyComments,
      },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("space-hub-doc-doc_page_test_1"));
    expect(screen.queryByTestId("space-hub-doc-doc_page_test_55")).toBeNull();
    const loadMoreDocsBtn = await screen.waitFor(() =>
      screen.queryByTestId("space-hub-docs-load-more"),
    );
    await screen.press(loadMoreDocsBtn);
    await screen.waitFor(() => screen.queryByTestId("space-hub-doc-doc_page_test_55"));
    expect(screen.queryByTestId("space-hub-docs-load-more")).toBeNull();

    await screen.press(screen.getByTestId("space-hub-tab-tasks"));
    await screen.waitFor(() => screen.queryByTestId("space-hub-task-tsk_page_test_1"));
    expect(screen.queryByTestId("space-hub-task-tsk_page_test_105")).toBeNull();
    const loadMoreTasksBtn = await screen.waitFor(() =>
      screen.queryByTestId("space-hub-tasks-load-more"),
    );
    await screen.press(loadMoreTasksBtn);
    await screen.waitFor(() => screen.queryByTestId("space-hub-task-tsk_page_test_105"));
    expect(screen.queryByTestId("space-hub-tasks-load-more")).toBeNull();

    await screen.press(screen.getByTestId("space-hub-tab-collab"));
    const notice = await screen.waitFor(() =>
      screen.queryByTestId("space-hub-comments-truncated-notice"),
    );
    expect(notice.textContent).toContain("100");
  });

  test("omits fabricated total counts when paginated without summary and hides collab tab when empty (M16)", async () => {
    const baseSeed = createMobileSeedState();
    const docTemplate = baseSeed.documents.find((d) => d.spaceId === "spc_research")!;
    const manyDocs = Array.from({ length: 55 }, (_, idx) => ({
      ...docTemplate,
      id: asDocumentId(`doc_no_sum_${idx + 1}`),
      title: `No Summary Doc ${idx + 1}`,
      pinned: false,
    }));
    const customState = createMobileSeedState({
      documents: manyDocs,
      tasks: [],
      threadBindings: [],
      entityComments: [],
    });
    const baseFetch = createMockInkadeFetch(customState);
    const noSummaryFetch: FetchLike = (input, init) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (new URL(rawUrl).pathname === "/api/v1/spaces/spc_research/summary") {
        return Promise.resolve(
          new Response(JSON.stringify({ error: "Summary unavailable" }), {
            status: 500,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return baseFetch(input, init);
    };
    const client = new InkadeClient({
      baseUrl: "https://mock.inkade.test",
      token: "tok_mobile_test",
      preferJsonAttachmentUpload: true,
      fetch: noSummaryFetch,
    });

    const screen = await renderMobileScreen(
      <InkadeSdkProvider client={client}>
        <SpaceHubRouteScreen />
      </InkadeSdkProvider>,
      {
        routeParams: { spaceId: "spc_research" },
        seedData: {
          documents: manyDocs,
          tasks: [],
          threadBindings: [],
          entityComments: [],
        },
      },
    );
    activeScreen = screen;

    const loadedNotice = await screen.waitFor(() =>
      screen.queryByTestId("space-hub-docs-loaded-count"),
    );
    expect(loadedNotice.textContent).toContain("50");
    expect(screen.getByTestId("space-hub-tab-docs").textContent).not.toContain("50");
    expect(screen.queryByTestId("space-hub-tab-collab")).toBeNull();
    await screen.unmount();
    activeScreen = null;

    // Deep-link ?tab=collab remains reachable even when activity count is zero.
    const deepLinkScreen = await renderMobileScreen(<SpaceHubRouteScreen />, {
      routeParams: { spaceId: "spc_research", tab: "collab" },
      seedData: { threadBindings: [], entityComments: [] },
    });
    activeScreen = deepLinkScreen;
    await deepLinkScreen.waitFor(() => deepLinkScreen.queryByTestId("space-hub-tab-collab"));
    await deepLinkScreen.waitFor(() => deepLinkScreen.queryByTestId("space-hub-collab-empty"));
  });
});
