import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { asWorkspaceId } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type React from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { TaskReminderPollerHost } from "./TaskReminderPollerHost.tsx";

function renderInRouter(element: React.ReactElement): React.ReactElement {
  const rootRoute = createRootRoute({ component: () => element });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/daily"] }),
  });
  return <RouterProvider router={router} />;
}

describe("TaskReminderPollerHost principal gating & 403 silence", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    sessionConnectivityStore.resetForTests();
    harness?.cleanup();
    harness = null;
  });

  it("does not poll /task-reminders/claim-due for token principals", async () => {
    harness = installWebDomHarness({ locale: "zh-CN" });
    let claimCalls = 0;
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/task-reminders/claim-due")) {
        claimCalls += 1;
      }
      return Promise.resolve(
        new Response(JSON.stringify({ reminders: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      workspaceId: asWorkspaceId("ws_default"),
      principalKind: "token",
      tokenId: "tok_1",
      tokenName: "Remote Access Token",
      userId: null,
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
      visibleSpaces: [],
      effectiveSummary: {
        permission: "admin",
        allowedSpaceIds: "*",
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        denyHardDelete: false,
      },
    });

    const handle = await renderWithApp(renderInRouter(<TaskReminderPollerHost />), {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(claimCalls).toBe(0);
    } finally {
      await handle.unmount();
    }
  });

  it("stops polling and suppresses error toasts if claim-due returns 403", async () => {
    harness = installWebDomHarness({ locale: "zh-CN" });
    let claimCalls = 0;
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/task-reminders/claim-due")) {
        claimCalls += 1;
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "Forbidden" } }), {
            status: 403,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      workspaceId: asWorkspaceId("ws_default"),
      principalKind: "user",
      tokenId: null,
      tokenName: "Owner Session",
      userId: "usr_1",
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
      visibleSpaces: [],
      effectiveSummary: {
        permission: "admin",
        allowedSpaceIds: "*",
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        denyHardDelete: false,
      },
    });

    const errorSpy = spyOn(inkadeNotifier, "error").mockImplementation(() => "");
    const handle = await renderWithApp(renderInRouter(<TaskReminderPollerHost />), {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(claimCalls).toBe(1);
      harness.window.dispatchEvent(new harness.window.Event("focus"));
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(claimCalls).toBe(1);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
      await handle.unmount();
    }
  });
});
