import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { asDocumentId, asThreadBindingId } from "@inkade/core";
import React from "react";
import type { MobileSearchResultItem } from "../../src/features/search/search-helpers.ts";
import { createMobileSeedState } from "../../src/test-utils/rn-mock-fixtures.ts";
import { ensureRnModuleMocks } from "../../src/test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../src/test-utils/rn-screen-harness.tsx";

let RootLayout: React.ComponentType;
let NativeThreadsScreen: React.ComponentType;
let SearchResultRow: typeof import("../../src/features/search/SearchResultRow.tsx").SearchResultRow;

let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  RootLayout = (await import("../_layout.tsx")).default;
  NativeThreadsScreen = (await import("../threads.tsx")).default;
  SearchResultRow = (await import("../../src/features/search/SearchResultRow.tsx")).SearchResultRow;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

function makeSearchItem(overrides: Partial<MobileSearchResultItem>): MobileSearchResultItem {
  return {
    entityType: "document",
    entityId: "doc_article_1",
    id: "doc_article_1",
    documentId: asDocumentId("doc_article_1"),
    projectId: null,
    title: "Mobile Architecture Blueprint",
    kind: "article",
    excerpt: "Offline-first sync notes.",
    snippetMarkdown: "Offline-first ==sync== notes.",
    spaceId: null,
    tags: [],
    updatedAt: null,
    source: "remote",
    score: 1,
    ...overrides,
  };
}

describe("Mobile root-stack navigation back to Tabs never stacks duplicate (tabs)", () => {
  test("opening a task target from /threads dismisses to the existing Tabs instance", async () => {
    const baseSeed = createMobileSeedState();
    const taskBinding = {
      ...baseSeed.threadBindings[0]!,
      id: asThreadBindingId("thr_task_target"),
      status: "running" as const,
      target: { entityType: "task" as const, entityId: "tsk_mobile_open" },
      pendingApproval: undefined,
    };
    const screen = await renderMobileScreen(<NativeThreadsScreen />, {
      seedData: { threadBindings: [taskBinding] },
    });
    activeScreen = screen;

    const card = await screen.waitFor(() => screen.queryByTestId("thread-card-thr_task_target"));
    await screen.press(card);
    const openBtn = await screen.waitFor(() => screen.queryByTestId("thread-open-linked-doc-btn"));
    await screen.press(openBtn);

    expect(screen.routerCalls).toContainEqual({
      method: "dismissTo",
      target: "/(tabs)/tasks?taskId=tsk_mobile_open",
    });
    expect(
      screen.routerCalls.some(
        (call) =>
          call.method === "push" &&
          typeof call.target === "string" &&
          call.target.includes("/(tabs)/"),
      ),
    ).toBe(false);
  });

  test("search result rows dismiss to Tabs for task/project hits while pushing document detail", async () => {
    const taskItem = makeSearchItem({
      entityType: "task",
      entityId: "tsk_mobile_open",
      id: "tsk_mobile_open",
      documentId: null,
      title: "Ship mobile component test suite",
      kind: null,
    });
    const docItem = makeSearchItem({ id: "doc_article_1" });
    const screen = await renderMobileScreen(
      <>
        <SearchResultRow
          item={taskItem}
          space={undefined}
          kindLabel="Task"
          locale="en-US"
          hapticsEnabled={false}
        />
        <SearchResultRow
          item={docItem}
          space={undefined}
          kindLabel="Article"
          locale="en-US"
          hapticsEnabled={false}
        />
      </>,
    );
    activeScreen = screen;

    await screen.press(screen.getByTestId("search-result-tsk_mobile_open"));
    expect(screen.routerCalls).toContainEqual({
      method: "dismissTo",
      target: "/(tabs)/tasks?taskId=tsk_mobile_open",
    });

    await screen.press(screen.getByTestId("search-result-doc_article_1"));
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: "/doc/doc_article_1",
    });
    expect(
      screen.routerCalls.some(
        (call) =>
          call.method === "push" &&
          typeof call.target === "string" &&
          call.target.startsWith("/(tabs)/"),
      ),
    ).toBe(false);
  });

  test("RootLayout registers all canonical Stack routes including Space Hub, Project Detail, Threads, and Settings sub-routes", async () => {
    const screen = await renderMobileScreen(<RootLayout />);
    activeScreen = screen;

    const stack = await screen.waitFor(() => screen.queryByTestId("expo-router-stack"));
    const expectedScreens = [
      "index",
      "(tabs)",
      "doc/[docId]",
      "capture",
      "search",
      "tasks",
      "threads",
      "space/[spaceId]",
      "project/[projectId]",
      "settings",
      "settings/appearance",
      "settings/reading",
      "settings/workspace",
      "settings/create-workspace",
      "settings/sync",
      "settings/conflicts",
      "connect",
    ] as const;

    const registeredNames = Array.from(
      stack.querySelectorAll("[data-name]"),
    ).map((el) => el.getAttribute("data-name"));

    for (const screenName of expectedScreens) {
      expect(registeredNames).toContain(screenName);
    }
  });
});
