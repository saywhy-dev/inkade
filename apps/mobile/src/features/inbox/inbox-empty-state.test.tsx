import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { enUS } from "@inkade/i18n";
import React from "react";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
let InboxTabScreen: React.ComponentType;
let InboxTriageList: typeof import("./InboxTriageList.tsx").InboxTriageList;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  InboxTabScreen = (await import("../../../app/(tabs)/inbox.tsx")).default;
  ({ InboxTriageList } = await import("./InboxTriageList.tsx"));
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("Inbox empty state polish", () => {
  test("zero-item inbox shows descriptive subtitle and one Quick Capture CTA to inbox capture", async () => {
    const screen = await renderMobileScreen(<InboxTabScreen />, {
      seedData: { documents: [], threadBindings: [] },
    });
    activeScreen = screen;

    expect(screen.getByTestId("inbox-header")).toBeTruthy();
    const empty = await screen.waitFor(() => screen.queryByTestId("inbox-empty-state"));
    expect(empty.textContent).toContain(enUS.mobile.inbox.emptyInbox);
    expect(empty.textContent).toContain(enUS.mobile.inbox.emptyInboxDescription);
    expect(empty.querySelectorAll("button")).toHaveLength(1);
    expect(screen.getAllByTestId("inbox-empty-capture-btn")).toHaveLength(1);
    expect(screen.queryByTestId("inbox-filtered-empty")).toBeNull();

    const cta = screen.getByTestId("inbox-empty-capture-btn");
    expect(cta.textContent).toContain(enUS.mobile.inbox.emptyInboxCta);
    await screen.press(cta);
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: "/capture?target=inbox",
    });
  });

  test("standalone InboxTriageList zero-item CTA still navigates to inbox capture", async () => {
    const screen = await renderMobileScreen(
      <InboxTriageList
        isPending={false}
        isError={false}
        totalItemsCount={0}
        visibleItems={[]}
        spaceById={new Map()}
        readingProgressMap={{}}
        hapticsEnabled={false}
        refreshing={false}
        hasNextPage={false}
        isFetchingNextPage={false}
        onRefresh={() => undefined}
        onRetry={() => undefined}
        onLoadMore={() => undefined}
        onOpenClip={() => undefined}
        onArchive={() => undefined}
        onMove={() => undefined}
        onTrash={() => undefined}
      />,
    );
    activeScreen = screen;

    const cta = await screen.waitFor(() => screen.queryByTestId("inbox-empty-capture-btn"));
    await screen.press(cta);
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: "/capture?target=inbox",
    });
  });
});
