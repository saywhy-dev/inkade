import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import { createElement } from "react";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { ACTIVE_WORKSPACE_ID_KEY } from "../../lib/api.ts";
import {
  isAuthOfflineFallbackActive,
  setAuthOfflineFallbackActive,
} from "../../lib/auth-reachability.ts";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";
import {
  clearCachedSessionSnapshot,
  readCachedSessionSnapshot,
  writeCachedSessionSnapshot,
} from "../../lib/session-snapshot.ts";
import { registerWebSyncSessionPurger } from "../../lib/sync-session-purge.ts";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import { useAuthOfflineFallback } from "./useAuthOfflineFallback.ts";
import { useEventDrivenWhoamiRevalidation } from "./useAuthWhoamiRevalidation.ts";

const WORKSPACE_SCOPE = "http://localhost:3456";
const EMERGENCY_DRAFT_KEY = `inkade:doc-emergency-draft:v1:${WORKSPACE_SCOPE}:doc_revoked`;

function revokedWhoami() {
  return {
    userId: "usr_removed",
    workspaceId: "ws_revoked",
    scope: { permission: "write", spaceIds: ["spc_research"] },
  } as never;
}

const TOKENS_QUERY_KEY = ["tokens"] as const;
const DOCUMENTS_QUERY_KEY = ["documents"] as const;

describe("useAuthOfflineFallback workspace revocation", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    registerWebSyncSessionPurger(() => Promise.resolve());
    sessionConnectivityStore.resetForTests();
    harness?.cleanup();
    harness = null;
  });

  it("purges the revoked workspace synchronously before clearing active workspace state", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_revoked", locale: "en-US" });
    const workspaceId = "ws_revoked";
    window.localStorage.setItem(ACTIVE_WORKSPACE_ID_KEY, workspaceId);
    window.localStorage.setItem(EMERGENCY_DRAFT_KEY, "revoked workspace secret draft");
    clearCachedSessionSnapshot();
    writeCachedSessionSnapshot(
      { initialized: true, authMode: "better-auth", allowSignup: true } as never,
      revokedWhoami(),
    );

    let purged = false;
    let activeWorkspaceAtPurge: string | null = "unset";
    registerWebSyncSessionPurger(() => {
      activeWorkspaceAtPurge = window.localStorage.getItem(ACTIVE_WORKSPACE_ID_KEY);
      purged = true;
      return Promise.resolve();
    });

    const client = createTestInkadeClient();
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), revokedWhoami());

    function Probe() {
      useAuthOfflineFallback({
        activeWorkspaceId: workspaceId,
        bootstrapData: undefined,
        bootstrapError: undefined,
        bootstrapIsError: false,
        client,
        embed: false,
        onRefetchQueries: () => undefined,
        queryClient,
        snapshotOrigin: undefined,
        whoamiData: undefined,
        whoamiError: new InkadeApiError(403, "FORBIDDEN", "Access to requested workspace is forbidden"),
        whoamiIsError: true,
      });
      return createElement("div", { "data-testid": "auth-probe" });
    }

    const handle = await renderWithApp(createElement(Probe), {
      client,
      container: harness.container,
      queryClient,
    });

    try {
      await waitForCondition(
        () =>
          purged &&
          window.localStorage.getItem(ACTIVE_WORKSPACE_ID_KEY) === null &&
          readCachedSessionSnapshot() === null &&
          queryClient.getQueryData(inkadeQueryKeys.whoami()) === undefined &&
          window.localStorage.getItem(EMERGENCY_DRAFT_KEY) === null,
        { label: "403 workspace revocation purges replica, snapshot, cache, and drafts" },
      );
      expect(purged).toBe(true);
      expect(activeWorkspaceAtPurge).toBe(workspaceId);
      expect(window.localStorage.getItem(EMERGENCY_DRAFT_KEY)).toBeNull();
      expect(queryClient.getQueryData(inkadeQueryKeys.whoami())).toBeUndefined();
    } finally {
      await handle.unmount();
    }
  });

  it("still purges emergency drafts and snapshots when no active workspace id is cached", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_revoked", locale: "en-US" });
    window.localStorage.setItem(EMERGENCY_DRAFT_KEY, "orphaned revoked workspace draft");
    clearCachedSessionSnapshot();
    writeCachedSessionSnapshot(
      { initialized: true, authMode: "better-auth", allowSignup: true } as never,
      revokedWhoami(),
    );
    let purged = false;
    registerWebSyncSessionPurger(() => {
      purged = true;
      return Promise.resolve();
    });

    const client = createTestInkadeClient();
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), revokedWhoami());

    function Probe() {
      useAuthOfflineFallback({
        activeWorkspaceId: null,
        bootstrapData: undefined,
        bootstrapError: undefined,
        bootstrapIsError: false,
        client,
        embed: false,
        onRefetchQueries: () => undefined,
        queryClient,
        snapshotOrigin: undefined,
        whoamiData: undefined,
        whoamiError: new InkadeApiError(403, "FORBIDDEN", "Access to requested workspace is forbidden"),
        whoamiIsError: true,
      });
      return createElement("div", { "data-testid": "auth-probe" });
    }

    const handle = await renderWithApp(createElement(Probe), {
      client,
      container: harness.container,
      queryClient,
    });
    try {
      await waitForCondition(
        () =>
          purged &&
          window.localStorage.getItem(EMERGENCY_DRAFT_KEY) === null &&
          readCachedSessionSnapshot() === null &&
          queryClient.getQueryData(inkadeQueryKeys.whoami()) === undefined,
        { label: "403 revocation with no active workspace still purges local state" },
      );
    } finally {
      await handle.unmount();
    }
  });

  it("syncs auth-reachability <-> sessionConnectivityStore and preserves outbox on in-session 401 SESSION_EXPIRED", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_live", locale: "en-US" });
    setAuthOfflineFallbackActive(true);
    expect(sessionConnectivityStore.getState().authOfflineFallback).toBe(true);
    expect(sessionConnectivityStore.getState().phase).toBe("offline_local");

    sessionConnectivityStore.resetAfterRelogin();
    expect(isAuthOfflineFallbackActive()).toBe(false);

    let purged = false;
    registerWebSyncSessionPurger(() => {
      purged = true;
      return Promise.resolve();
    });

    const client = createTestInkadeClient();
    const queryClient = createTestQueryClient();
    function Probe() {
      useAuthOfflineFallback({
        activeWorkspaceId: "ws_active",
        bootstrapData: { initialized: true, authMode: "better-auth", allowSignup: true } as never,
        bootstrapError: undefined,
        bootstrapIsError: false,
        client,
        embed: false,
        onRefetchQueries: () => undefined,
        queryClient,
        snapshotOrigin: undefined,
        whoamiData: { userId: "usr_active", workspaceId: "ws_active" } as never,
        whoamiError: new InkadeApiError(401, "SESSION_EXPIRED", "Session expired"),
        whoamiIsError: true,
      });
      return createElement("div", { "data-testid": "expired-probe" });
    }

    const handle = await renderWithApp(createElement(Probe), {
      client,
      container: harness.container,
      queryClient,
    });
    try {
      await waitForCondition(
        () => sessionConnectivityStore.getState().syncAuthAction?.kind === "session_expired",
        { label: "in-session 401 propagates session_expired without purging outbox" },
      );
      expect(purged).toBe(false);
      expect(sessionConnectivityStore.getState().phase).toBe("auth_expired");
    } finally {
      await handle.unmount();
    }
  });
});

describe("useEventDrivenWhoamiRevalidation", () => {
  let harness: WebDomHarness | null = null;
  const initialRealtimeState = useWorkspaceShellStore.getState().realtimeState;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
    useWorkspaceShellStore.setState({ realtimeState: initialRealtimeState });
  });

  function seedWhoami(queryClient: ReturnType<typeof createTestQueryClient>) {
    queryClient.setQueryData(inkadeQueryKeys.whoami(), { userId: "usr_active" });
    const query = queryClient.getQueryCache().find({ queryKey: inkadeQueryKeys.whoami() });
    if (!query) throw new Error("whoami query was not seeded");
    return query;
  }

  async function mountRevalidationProbe(
    queryClient: ReturnType<typeof createTestQueryClient>,
    activeWorkspaceId: string | null = null,
    embed = false,
  ) {
    function Probe() {
      useEventDrivenWhoamiRevalidation(queryClient, activeWorkspaceId, embed);
      return createElement("div", { "data-testid": "revalidation-probe" });
    }
    return renderWithApp(createElement(Probe), {
      client: createTestInkadeClient(),
      container: harness?.container,
      queryClient,
    });
  }

  async function failQuery(
    queryClient: ReturnType<typeof createTestQueryClient>,
    queryKey: readonly unknown[],
    error: InkadeApiError,
  ): Promise<void> {
    await queryClient
      .fetchQuery({ queryKey, queryFn: () => Promise.reject(error) })
      .catch(() => undefined);
  }

  it("does not invalidate whoami for an admin-only tokens query 403", async () => {
    harness = installWebDomHarness({ url: "http://localhost/settings/account", locale: "en-US" });
    const queryClient = createTestQueryClient();
    const whoamiQuery = seedWhoami(queryClient);
    const handle = await mountRevalidationProbe(queryClient);

    try {
      await failQuery(
        queryClient,
        TOKENS_QUERY_KEY,
        new InkadeApiError(403, "FORBIDDEN", "Scoped token cannot access tokens"),
      );
      expect(whoamiQuery.state.isInvalidated).toBe(false);
    } finally {
      await handle.unmount();
    }
  });

  it("invalidates whoami for a workspace membership revocation 403", async () => {
    harness = installWebDomHarness({ url: "http://localhost/settings/account", locale: "en-US" });
    const queryClient = createTestQueryClient();
    const whoamiQuery = seedWhoami(queryClient);
    const handle = await mountRevalidationProbe(queryClient);

    try {
      await failQuery(
        queryClient,
        DOCUMENTS_QUERY_KEY,
        new InkadeApiError(403, "FORBIDDEN", "Access to requested workspace is forbidden"),
      );
      await waitForCondition(() => whoamiQuery.state.isInvalidated, {
        label: "workspace revocation invalidates whoami",
      });
    } finally {
      await handle.unmount();
    }
  });

  it("invalidates whoami for fatal realtime state with an active workspace", async () => {
    harness = installWebDomHarness({ url: "http://localhost/settings/account", locale: "en-US" });
    useWorkspaceShellStore.setState({ realtimeState: "fatal" });
    const queryClient = createTestQueryClient();
    const whoamiQuery = seedWhoami(queryClient);
    const handle = await mountRevalidationProbe(queryClient, "ws_active", false);

    try {
      await waitForCondition(() => whoamiQuery.state.isInvalidated, {
        label: "fatal realtime state invalidates whoami",
      });
    } finally {
      await handle.unmount();
    }
  });

  it("invalidates whoami for a mutation write-permission 403", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_active", locale: "en-US" });
    const queryClient = createTestQueryClient();
    const whoamiQuery = seedWhoami(queryClient);
    const handle = await mountRevalidationProbe(queryClient);
    const mutation = queryClient.getMutationCache().build(queryClient, {
      mutationKey: ["documents", "write"],
      mutationFn: () =>
        Promise.reject(
          new InkadeApiError(
            403,
            "FORBIDDEN",
            'Workspace role "viewer" cannot perform "write" (requires "editor" or higher)',
          ),
        ),
    });

    try {
      await mutation.execute(undefined).catch(() => undefined);
      await waitForCondition(() => whoamiQuery.state.isInvalidated, {
        label: "write-permission denial invalidates whoami",
      });
    } finally {
      await handle.unmount();
    }
  });
});
