import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId, asWorkspaceId, type WorkspaceSummary } from "@inkade/core";
import { inkadeQueryKeys, type SessionBootResponse } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import {
  useInkadeBootstrap,
  useInkadeSpaces,
  useInkadeWhoami,
  useInkadeWorkspaceSummary,
} from "@inkade/client-runtime";
import { QueryClient } from "@tanstack/react-query";
import { resetInkadeClient } from "../../lib/api.ts";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";
import {
  clearCachedSessionSnapshot,
  clearSessionHintCookie,
  computeSessionPrincipalHint,
  SESSION_HINT_COOKIE_NAME,
} from "../../lib/session-snapshot.ts";
import { resetWebSessionLifecycleForTests } from "../../lib/sync-runtime/web-session-lifecycle.ts";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { AuthGate } from "../AuthGate.tsx";

function makeWorkspaceSummary(): WorkspaceSummary {
  return {
    spaces: [],
    pinnedDocuments: [],
    inboxCount: 0,
    openTaskCount: 0,
    attentionThreadsCount: 0,
    runningThreadsCount: 0,
    failedThreadsCount: 0,
    waitingThreadsCount: 0,
    unreadDigestDocsCount: 0,
    failedBriefingsCount: 0,
    tags: [],
    dailyActivity: [],
  };
}

function makeAuthenticatedBootPayload(): SessionBootResponse {
  const spaceId = asSpaceId("spc_boot_budget_1");
  const workspaceId = asWorkspaceId("ws_default");
  const visibleSpaces = [
    {
      id: spaceId,
      workspaceId,
      parentId: null,
      name: "Boot Budget Space",
      slug: "boot-budget-space",
      icon: "book",
      color: "indigo",
      defaultKind: "article",
      sortOrder: 0,
      archivedAt: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
  ];
  const whoami = {
    workspaceId: "ws_default",
    principalKind: "user",
    tokenId: null,
    tokenName: "",
    userId: "usr_boot_budget",
    scope: {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: false,
    },
    visibleSpaces,
    effectiveSummary: {
      permission: "write",
      allowedSpaceIds: "*",
      includeDescendants: true,
      tagAllowlist: null,
      allowedEntityTypes: null,
      denyHardDelete: false,
    },
  };
  return {
    bootstrap: {
      initialized: true,
      hasUsers: true,
      authMode: "better-auth",
      allowSignup: true,
      workspace: null,
      serverInstanceId: "srv_boot_budget_1",
    },
    authenticated: true,
    authStatus: "authenticated",
    whoami: whoami as never,
    spaces: visibleSpaces as never,
    workspaceSummary: makeWorkspaceSummary(),
  };
}

describe("Task 5.3 Budget 5: Cold-start authenticated single-RTT /api/v1/session/boot", () => {
  let harness: WebDomHarness | null = null;
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    clearCachedSessionSnapshot();
    clearSessionHintCookie();
    resetInkadeClient();
    resetWebSessionLifecycleForTests();
    sessionConnectivityStore.resetForTests();
    harness?.cleanup();
    harness = null;
  });

  it("cold-start authenticated boot issues <= 1 HTTP request (1 /api/v1/session/boot, 0 follow-up /whoami /spaces /bootstrap /workspace/summary)", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const bootPayload = makeAuthenticatedBootPayload();
    if (!bootPayload.authenticated) {
      throw new Error("Expected authenticated boot payload");
    }
    const hint = computeSessionPrincipalHint(bootPayload.whoami);
    document.cookie = `${SESSION_HINT_COOKIE_NAME}=${hint}; Path=/; SameSite=Lax`;

    const requestedPaths: string[] = [];
    const mockFetch: typeof fetch = ((input: RequestInfo | URL) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      const pathname = new URL(rawUrl).pathname;
      requestedPaths.push(pathname);
      if (pathname === "/api/v1/session/boot") {
        return Promise.resolve(
          new Response(JSON.stringify(bootPayload), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ error: { code: "UNEXPECTED", message: pathname } }), {
          status: 500,
          headers: { "content-type": "application/json" },
        }),
      );
    }) as typeof fetch;

    const client = createTestInkadeClient(mockFetch);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: 15_000, retry: false } },
    });

    function BootConsumersProbe() {
      const bootstrap = useInkadeBootstrap();
      const whoami = useInkadeWhoami();
      const spaces = useInkadeSpaces();
      const summary = useInkadeWorkspaceSummary();
      return (
        <div data-testid="boot-budget-probe">
          {`${bootstrap.data?.serverInstanceId ?? "none"}|${whoami.data?.serverInstanceId ?? "none"}|${spaces.data?.length ?? -1}|${summary.data?.inboxCount ?? -1}`}
        </div>
      );
    }

    const t0 = performance.now();
    const handle = await renderWithApp(
      <InkadeSdkProvider client={client} queryClient={queryClient}>
        <AuthGate>
          <BootConsumersProbe />
        </AuthGate>
      </InkadeSdkProvider>,
      { container: harness.container, client, queryClient },
    );

    try {
      await waitForCondition(
        () =>
          harness?.container.querySelector('[data-testid="boot-budget-probe"]')?.textContent ===
          "srv_boot_budget_1|srv_boot_budget_1|1|0",
        { label: "all 4 boot caches hydrated from single sessionBoot RTT" },
      );
      await new Promise((r) => setTimeout(r, 25));
      const bootMs = performance.now() - t0;

      const sessionBootCount = requestedPaths.filter((p) => p === "/api/v1/session/boot").length;
      const whoamiCount = requestedPaths.filter((p) => p === "/api/v1/whoami").length;
      const bootstrapCount = requestedPaths.filter((p) => p === "/api/v1/bootstrap").length;
      const spacesCount = requestedPaths.filter((p) => p === "/api/v1/spaces").length;
      const summaryCount = requestedPaths.filter((p) => p === "/api/v1/workspace/summary").length;

      expect(requestedPaths.length).toBeLessThanOrEqual(1);
      expect(sessionBootCount).toBe(1);
      expect(whoamiCount).toBe(0);
      expect(bootstrapCount).toBe(0);
      expect(spacesCount).toBe(0);
      expect(summaryCount).toBe(0);

      expect(queryClient.getQueryData(inkadeQueryKeys.bootstrap())).toEqual(bootPayload.bootstrap);
      expect(queryClient.getQueryData(inkadeQueryKeys.whoami())).toBeDefined();
      expect(queryClient.getQueryData(inkadeQueryKeys.spaces(false))).toEqual(bootPayload.spaces);
      expect(queryClient.getQueryData(inkadeQueryKeys.workspaceSummary())).toEqual(
        makeWorkspaceSummary(),
      );

      console.info(
        `[PERF-BUDGET-5] cold_start_boot totalHttp=${requestedPaths.length} sessionBoot=${sessionBootCount} followUpWhoami=${whoamiCount} followUpBootstrap=${bootstrapCount} followUpSpaces=${spacesCount} followUpSummary=${summaryCount} elapsedMs=${bootMs.toFixed(2)}`,
      );
    } finally {
      await handle.unmount();
    }
  });
});
