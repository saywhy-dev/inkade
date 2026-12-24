import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { asUserId, asWorkspaceId } from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { getActiveWorkspaceId, resetInkadeClient, setActiveWorkspaceId } from "../lib/api.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../test-utils/render-with-app.tsx";
import { formatTimestamp } from "../features/shell/dates.ts";
import { InviteAcceptPage } from "./InviteAcceptPage.tsx";

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeInviteRouter(token: string) {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const inviteRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/invite/$token",
    component: () => <InviteAcceptPage token={token} />,
  });
  const dailyRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/daily",
    component: () => <div data-testid="daily-landed">Daily Workspace</div>,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([inviteRoute, dailyRoute]),
    history: createMemoryHistory({ initialEntries: [`/invite/${token}`] }),
  });
}

describe("InviteAcceptPage public invitation flow", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    setActiveWorkspaceId(null);
    resetInkadeClient();
    harness?.cleanup();
    harness = null;
  });

  it("previews pending invitation and accepts directly when signed in, switching active workspace", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const joinedWsId = asWorkspaceId("ws_invited_1");
    let acceptedCalls = 0;

    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/v1/invitations/tok_invite_ok") && (!init?.method || init.method === "GET")) {
        return Promise.resolve(
          jsonRes({
            invitation: {
              workspaceId: joinedWsId,
              workspaceName: "Acme Research",
              workspaceSlug: "acme-research",
              role: "editor",
              email: "alice@acme.test",
              expiresAt: "2026-12-30T00:00:00.000Z",
              status: "pending",
            },
          }),
        );
      }
      if (url.endsWith("/api/v1/bootstrap")) {
        return Promise.resolve(
          jsonRes({
            initialized: true,
            hasUsers: true,
            allowSignup: true,
            authMode: "better-auth",
            workspace: null,
          }),
        );
      }
      if (url.endsWith("/api/v1/whoami")) {
        return Promise.resolve(
          jsonRes({
            workspaceId: asWorkspaceId("ws_default"),
            principalKind: "user",
            tokenId: null,
            tokenName: "Alice",
            userId: asUserId("usr_alice"),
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
          }),
        );
      }
      if (url.endsWith("/api/v1/invitations/tok_invite_ok/accept") && init?.method === "POST") {
        acceptedCalls += 1;
        return Promise.resolve(
          jsonRes({
            workspace: {
              workspaceId: joinedWsId,
              slug: "acme-research",
              name: "Acme Research",
              role: "editor",
              ownerUserId: asUserId("usr_owner"),
              memberCount: 2,
              createdAt: "2026-12-01T00:00:00.000Z",
            },
          }),
        );
      }
      return Promise.resolve(jsonRes({ error: { code: "NOT_FOUND", message: "Not found" } }, 404));
    });

    const queryClient = createTestQueryClient();
    const staleKey = ["documents", "ws_old_workspace"] as const;
    queryClient.setQueryData(staleKey, [{ id: "doc_stale_from_prev_ws" }]);
    const workspaceIdsWhenCleared: Array<string | null> = [];
    const originalClear = queryClient.clear.bind(queryClient);
    const clearSpy = spyOn(queryClient, "clear").mockImplementation(() => {
      workspaceIdsWhenCleared.push(getActiveWorkspaceId());
      originalClear();
    });

    const router = makeInviteRouter("tok_invite_ok");
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const acceptBtn = await waitForCondition(
        () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="invite-accept-submit"]'),
        { label: "Join workspace button" },
      );
      expect(harness.container.textContent).toContain("Acme Research");
      expect(harness.container.textContent).toContain("Editor");

      act(() => {
        acceptBtn.click();
      });

      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="daily-landed"]'),
        { label: "Navigated to /daily after accepting invite" },
      );
      expect(acceptedCalls).toBe(1);
      expect(getActiveWorkspaceId()).toBe(joinedWsId);
      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(workspaceIdsWhenCleared).toEqual([joinedWsId]);
      expect(queryClient.getQueryData(staleKey)).toBeUndefined();
    } finally {
      clearSpy.mockRestore();
      await handle.unmount();
    }
  });

  it("shows embedded SignInView when visitor is unauthenticated", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/v1/invitations/tok_invite_anon")) {
        return Promise.resolve(
          jsonRes({
            invitation: {
              workspaceId: asWorkspaceId("ws_invited_2"),
              workspaceName: "Open Lab",
              workspaceSlug: "open-lab",
              role: "viewer",
              email: "",
              expiresAt: "2026-12-30T00:00:00.000Z",
              status: "pending",
            },
          }),
        );
      }
      if (url.endsWith("/api/v1/bootstrap")) {
        return Promise.resolve(
          jsonRes({
            initialized: true,
            hasUsers: true,
            allowSignup: true,
            authMode: "better-auth",
            workspace: null,
          }),
        );
      }
      if (url.endsWith("/api/v1/whoami")) {
        return Promise.resolve(
          jsonRes({ error: { code: "UNAUTHORIZED", message: "Sign in required" } }, 401),
        );
      }
      return Promise.resolve(jsonRes({}, 404));
    });

    const router = makeInviteRouter("tok_invite_anon");
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    try {
      const prompt = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="invite-signin-prompt"]'),
        { label: "Sign in prompt on unauthenticated invite page" },
      );
      expect(prompt.textContent).toContain("Sign in or create an account");
      expect(harness.container.textContent).toContain("Open Lab");
      expect(harness.container.textContent).toContain("Sign in to Inkade");
    } finally {
      await handle.unmount();
    }
  });

  it("hides raw userId UUID when tokenName is empty and offers Retry on transient 5xx preview errors", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let failCount = 0;
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/v1/invitations/tok_invite_uuid")) {
        failCount += 1;
        if (failCount === 1) {
          return Promise.resolve(
            jsonRes({ error: { code: "INTERNAL_ERROR", message: "Temporary outage" } }, 500),
          );
        }
        return Promise.resolve(
          jsonRes({
            invitation: {
              workspaceId: asWorkspaceId("ws_invited_uuid"),
              workspaceName: "Safe Lab",
              workspaceSlug: "safe-lab",
              role: "viewer",
              email: "",
              expiresAt: "2026-12-30T00:00:00.000Z",
              status: "pending",
            },
          }),
        );
      }
      if (url.endsWith("/api/v1/bootstrap")) {
        return Promise.resolve(
          jsonRes({ initialized: true, hasUsers: true, allowSignup: true, authMode: "better-auth", workspace: null }),
        );
      }
      if (url.endsWith("/api/v1/whoami")) {
        return Promise.resolve(
          jsonRes({
            workspaceId: asWorkspaceId("ws_default"),
            principalKind: "user",
            tokenId: null,
            tokenName: "",
            userId: asUserId("usr_secret_uuid_12345"),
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
          }),
        );
      }
      return Promise.resolve(jsonRes({}, 404));
    });
    const router = makeInviteRouter("tok_invite_uuid");
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const retryBtn = await waitForCondition(
        () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="invite-retry-btn"]'),
        { label: "retry button rendered for transient 500" },
      );
      act(() => {
        retryBtn.click();
      });
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="invite-accept-submit"]'),
        { label: "invite recovered after retry" },
      );
      expect(harness.container.querySelector('[data-testid="invite-current-account"]')).toBeNull();
      expect(harness.container.textContent).not.toContain("usr_secret_uuid_12345");
    } finally {
      await handle.unmount();
    }
  });

  it("includes the year in the invitation expiration timestamp (F-P3-09)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const expiredIso = "2020-06-15T12:00:00.000Z";
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/v1/invitations/tok_invite_old")) {
        return Promise.resolve(
          jsonRes({
            invitation: {
              workspaceId: asWorkspaceId("ws_invited_old"),
              workspaceName: "Archive Lab",
              workspaceSlug: "archive-lab",
              role: "viewer",
              email: "",
              expiresAt: expiredIso,
              status: "expired",
            },
          }),
        );
      }
      if (url.endsWith("/api/v1/bootstrap")) {
        return Promise.resolve(
          jsonRes({ initialized: true, hasUsers: true, allowSignup: false, authMode: "better-auth", workspace: null }),
        );
      }
      if (url.endsWith("/api/v1/whoami")) {
        return Promise.resolve(jsonRes({ error: { code: "UNAUTHORIZED", message: "No session" } }, 401));
      }
      return Promise.resolve(jsonRes({}, 404));
    });
    const router = makeInviteRouter("tok_invite_old");
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      await waitForCondition(
        () => harness!.container.textContent?.includes("Archive Lab") ?? false,
        { label: "expired invite preview loaded" },
      );
      const expected = formatTimestamp(expiredIso, { variant: "local-full" });
      expect(expected).toContain("2020");
      expect(harness.container.textContent).toContain(expected);
    } finally {
      await handle.unmount();
    }
  });
});
