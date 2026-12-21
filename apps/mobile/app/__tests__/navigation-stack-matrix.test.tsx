import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import React from "react";
import {
  ensureRnModuleMocks,
  resetRnMocks,
  setMockCanGoBack,
  setMockPlatformOs,
  triggerMockHardwareBackPress,
} from "../../src/test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../src/test-utils/rn-screen-harness.tsx";
import { mapDeepLinkToShellAction } from "../../src/shell/deep-link-mapper.ts";

let SettingsScreen: React.ComponentType;
let CaptureScreen: React.ComponentType;
let LibraryDocumentRow: typeof import("../../src/features/library/LibraryDocumentRow.tsx").LibraryDocumentRow;
let InboxTriageRow: typeof import("../../src/features/inbox/InboxTriageRow.tsx").InboxTriageRow;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  SettingsScreen = (await import("../settings.tsx")).default;
  CaptureScreen = (await import("../capture.tsx")).default;
  ({ LibraryDocumentRow } = await import("../../src/features/library/LibraryDocumentRow.tsx"));
  ({ InboxTriageRow } = await import("../../src/features/inbox/InboxTriageRow.tsx"));
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
  resetRnMocks();
  setMockPlatformOs("ios");
  setMockCanGoBack(true);
});

describe("Mobile navigation stack & cold deep-link matrix (#14)", () => {
  test("settings?section=sync replaces the forwarding hub instead of pushing a duplicate settings screen", async () => {
    const screen = await renderMobileScreen(<SettingsScreen />, {
      routeParams: { section: "sync" },
      routeLocation: { pathname: "/settings", segmentList: ["settings"] },
    });
    activeScreen = screen;

    await screen.waitFor(() =>
      screen.routerCalls.some((c) => c.target === "/settings/sync"),
    );
    expect(screen.routerCalls).toContainEqual({
      method: "replace",
      target: "/settings/sync",
    });
    expect(screen.routerCalls).not.toContainEqual({
      method: "push",
      target: "/settings/sync",
    });
  });

  test("cold-launched /capture?target=inbox returns to Inbox when there is no back stack", async () => {
    setMockPlatformOs("android");
    const screen = await renderMobileScreen(<CaptureScreen />, {
      routeParams: { target: "inbox" },
      routeLocation: { pathname: "/capture", segmentList: ["capture"] },
      canGoBack: false,
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("capture-cancel-btn"));
    await screen.press(screen.getByTestId("capture-cancel-btn"));
    expect(screen.routerCalls.at(-1)).toEqual({
      method: "replace",
      target: "/(tabs)/inbox",
    });
  });

  test("cold-launched /capture?target=inbox handles Android hardware BackHandler without exiting app", async () => {
    setMockPlatformOs("android");
    const screen = await renderMobileScreen(<CaptureScreen />, {
      routeParams: { target: "inbox", title: "DLTitle", text: "DLBody" },
      routeLocation: { pathname: "/capture", segmentList: ["capture"] },
      canGoBack: false,
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("capture-content-input"));
    const handled = triggerMockHardwareBackPress();
    expect(handled).toBe(true);
    expect(screen.routerCalls.at(-1)).toEqual({
      method: "replace",
      target: "/(tabs)/inbox",
    });
  });

  test("encoded document IDs stay intact in Library and Inbox row navigation", async () => {
    const specialDocId = asDocumentId("doc/space 1");
    const spaceId = asSpaceId("spc_1");
    const doc = {
      id: specialDocId,
      workspaceId: "ws_1" as never,
      spaceId,
      kind: "article" as const,
      visibility: "user" as const,
      title: "Special Doc",
      slug: "special",
      dailyDate: null,
      excerpt: "body",
      tags: [],
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human" as const,
      trashedAt: null,
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
      trustTier: "owner_authored" as const,
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      trashGeneration: null,
    };

    const screen = await renderMobileScreen(
      <>
        <LibraryDocumentRow
          doc={doc}
          spaceById={new Map()}
          kindLabels={{ article: "Article", outline: "Outline", clip: "Clip" }}
          locale="en-US"
          hapticsEnabled={false}
        />
        <InboxTriageRow
          entry={{
            id: `clip:${specialDocId}`,
            kind: "clip",
            bucket: "clips",
            priority: 1,
            sortAt: doc.updatedAt,
            unread: false,
            doc,
            snoozedUntil: null,
            item: {
              doc,
              isUnread: false,
              isClip: false,
              sourceHost: null,
            },
          }}
          space={undefined}
          kindLabel="Article"
          locale="en-US"
          hapticsEnabled={false}
          onOpenClip={() => {}}
          onArchive={() => {}}
          onMove={() => {}}
          onTrash={() => {}}
        />
      </>,
    );
    activeScreen = screen;

    await screen.press(screen.getByTestId(`library-doc-row-${specialDocId}`));
    await screen.press(screen.getByTestId(`inbox-row-${specialDocId}`));

    expect(screen.routerCalls).toEqual([
      { method: "push", target: "/doc/doc%2Fspace%201" },
      { method: "push", target: "/doc/doc%2Fspace%201" },
    ]);
  });

  test("nested inkade://web?path=... deep link stops safely without recursive loop", () => {
    const action = mapDeepLinkToShellAction(
      "inkade://web?path=%2F%77eb%3Fpath%3D%2F%77eb%3Fpath%3D%2Fdoc%2Fdoc_1",
    );
    expect(action).toEqual({ kind: "native_route", path: "/(tabs)/daily" });
  });
});
