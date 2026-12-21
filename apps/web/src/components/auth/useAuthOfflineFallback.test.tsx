import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asApiTokenId, asUserId, asWorkspaceId } from "@inkade/core";
import { InkadeApiError, inkadeQueryKeys, type WhoAmIScopeResponse } from "@inkade/sdk";
import { createElement } from "react";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { ACTIVE_WORKSPACE_ID_KEY, setStoredBearerToken, TOKEN_STORAGE_KEY } from "../../lib/api.ts";
import {
  resetWebSessionLifecycleForTests,
  syncWebSessionIdentity,
} from "../../lib/sync-runtime/web-session-lifecycle.ts";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";
import {
  clearCachedSessionSnapshot,
  clearSessionHintCookie,
  computeSessionPrincipalHint,
  readCachedSessionSnapshot,
  SESSION_HINT_COOKIE_NAME,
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
    registerWebSyncSessionPurger(null);
    sessionConnectivityStore.resetForTests();
    harness?.cleanup();
    harness = null;
  });

  it("reconciles scope on 403 FORBIDDEN without physically purging emergency drafts or local sync stores", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_revoked", locale: "en-US" });
    const workspaceId = "ws_revoked";
    window.localStorage.setItem(ACTIVE_WORKSPACE_ID_KEY, workspaceId);
    window.localStorage.setItem(EMERGENCY_DRAFT_KEY, "revoked workspace secret draft");
    clearCachedSessionSnapshot();
    writeCachedSessionSnapshot(
      { initialized: true, hasUsers: true, authMode: "better-auth", allowSignup: true, workspace: null },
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
          window.localStorage.getItem(ACTIVE_WORKSPACE_ID_KEY) === null &&
          readCachedSessionSnapshot() === null &&
          queryClient.getQueryData(inkadeQueryKeys.whoami()) === undefined,
        { label: "403 reconciles workspace cache without physical purge" },
      );
      expect(purged).toBe(false);
      expect(window.localStorage.getItem(EMERGENCY_DRAFT_KEY)).toBe("revoked workspace secret draft");
      expect(sessionConnectivityStore.getState().syncAuthAction).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("physically purges session stores and drafts only on explicit bound TOKEN_REVOKED", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_revoked", locale: "en-US" });
    const workspaceId = "ws_revoked";
    window.localStorage.setItem(ACTIVE_WORKSPACE_ID_KEY, workspaceId);
    window.localStorage.setItem(EMERGENCY_DRAFT_KEY, "revoked token secret draft");
    clearCachedSessionSnapshot();
    writeCachedSessionSnapshot(
      { initialized: true, hasUsers: true, authMode: "better-auth", allowSignup: true, workspace: null },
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
        whoamiError: new InkadeApiError(401, "TOKEN_REVOKED", "Access token was explicitly revoked"),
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
          sessionConnectivityStore.getState().syncAuthAction?.kind === "token_revoked",
        { label: "explicit TOKEN_REVOKED physically purges local state" },
      );
      expect(purged).toBe(true);
      expect(window.localStorage.getItem(EMERGENCY_DRAFT_KEY)).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("updates sessionConnectivityStore offline fallback and preserves outbox on in-session 401 SESSION_EXPIRED", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_live", locale: "en-US" });
    sessionConnectivityStore.setAuthOfflineFallback(true);
    expect(sessionConnectivityStore.getState().authOfflineFallback).toBe(true);
    expect(sessionConnectivityStore.getState().phase).toBe("offline_local");

    sessionConnectivityStore.resetAfterRelogin();
    expect(sessionConnectivityStore.getState().authOfflineFallback).toBe(false);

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
        bootstrapData: { initialized: true, hasUsers: true, authMode: "better-auth", allowSignup: true, workspace: null },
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

  it("[P1-1] ignores delayed Account A whoamiError TOKEN_REVOKED after switching active session to Account B", async () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/docs/doc_live", locale: "en-US" });
    resetWebSessionLifecycleForTests();
    let purged = false;
    registerWebSyncSessionPurger(() => {
      purged = true;
      return Promise.resolve();
    });

    const scope = "http://localhost:3456";
    const makeFullWhoami = (userId: string, tokenId: string, workspaceId: string): WhoAmIScopeResponse => ({
      workspaceId: asWorkspaceId(workspaceId),
      principalKind: "token",
      tokenId: asApiTokenId(tokenId),
      tokenName: tokenId,
      userId: asUserId(userId),
      scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
      visibleSpaces: [],
      effectiveSummary: {
        permission: "write",
        allowedSpaceIds: "*",
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        allowedTrustTiers: null,
        denyHardDelete: false,
      },
    });
    const aliceWhoami = makeFullWhoami("usr_alice_switch", "tok_alice_switch", "ws_alpha");
    const bobWhoami = makeFullWhoami("usr_bob_switch", "tok_bob_switch", "ws_beta");
    const bobDraftKey = `inkade:doc-emergency-draft:v1:${scope}:doc_bob_safe`;
    setStoredBearerToken("ink_alice_token_switch");

    const client = createTestInkadeClient();
    const queryClient = createTestQueryClient();
    let propsState: {
      readonly activeWorkspaceId: string | null;
      readonly whoamiData: WhoAmIScopeResponse | undefined;
      readonly whoamiError: unknown;
      readonly whoamiIsError: boolean;
    } = {
      activeWorkspaceId: "ws_alpha",
      whoamiData: aliceWhoami,
      whoamiError: undefined,
      whoamiIsError: false,
    };

    function SwitchProbe({
      state,
    }: {
      readonly state: typeof propsState;
    }) {
      useAuthOfflineFallback({
        activeWorkspaceId: state.activeWorkspaceId,
        bootstrapData: { initialized: true, hasUsers: true, authMode: "better-auth", allowSignup: true, workspace: null },
        bootstrapError: undefined,
        bootstrapIsError: false,
        client,
        embed: false,
        onRefetchQueries: () => undefined,
        queryClient,
        snapshotOrigin: scope,
        whoamiData: state.whoamiData,
        whoamiError: state.whoamiError,
        whoamiIsError: state.whoamiIsError,
      });
      return createElement("div", { "data-testid": "switch-probe" });
    }

    const handle = await renderWithApp(createElement(SwitchProbe, { state: propsState }), {
      client,
      container: harness.container,
      queryClient,
    });

    try {
      await waitForCondition(() => readCachedSessionSnapshot(scope)?.whoami.userId === asUserId("usr_alice_switch"), {
        label: "Account A bound",
      });

      // Switch to Account B while A's background refetch fails late
      setStoredBearerToken("ink_bob_token_switch");
      window.localStorage.setItem(ACTIVE_WORKSPACE_ID_KEY, "ws_beta");
      window.localStorage.setItem(bobDraftKey, "Bob private unsaved note");
      writeCachedSessionSnapshot(
        { initialized: true, hasUsers: true, authMode: "better-auth", allowSignup: true, workspace: null },
        bobWhoami,
        scope,
      );
      syncWebSessionIdentity({
        endpoint: scope,
        accountId: "usr_bob_switch",
        sessionId: "user:usr_bob_switch",
        workspaceId: "ws_beta",
        ownerKey: "user:usr_bob_switch",
      });

      // Delayed TOKEN_REVOKED arrives on the previously bound A hook state
      propsState = {
        activeWorkspaceId: "ws_beta",
        whoamiData: undefined,
        whoamiError: new InkadeApiError(401, "TOKEN_REVOKED", "Alice token revoked"),
        whoamiIsError: true,
      };
      await handle.rerender(createElement(SwitchProbe, { state: propsState }));
      await new Promise((r) => setTimeout(r, 30));

      expect(purged).toBe(false);
      expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBe("ink_bob_token_switch");
      expect(window.localStorage.getItem(bobDraftKey)).toBe("Bob private unsaved note");
      expect(readCachedSessionSnapshot(scope)?.whoami.userId).toBe(asUserId("usr_bob_switch"));
      expect(sessionConnectivityStore.getState().syncAuthAction).toBeNull();
    } finally {
      await handle.unmount();
      clearSessionHintCookie();
      resetWebSessionLifecycleForTests();
    }
  });

  it("runOnlineSessionReverify executes physical purge and clears workspace when /session/boot returns token_revoked", async () => {
    harness = installWebDomHarness({ url: `${WORKSPACE_SCOPE}/docs/doc_live`, locale: "en-US" });
    resetWebSessionLifecycleForTests();
    window.localStorage.setItem(ACTIVE_WORKSPACE_ID_KEY, "ws_revoked");
    window.localStorage.setItem(EMERGENCY_DRAFT_KEY, "draft before online reverify revoke");
    clearCachedSessionSnapshot();
    const whoamiSnapshot: WhoAmIScopeResponse = {
      workspaceId: asWorkspaceId("ws_revoked"),
      principalKind: "token",
      tokenId: asApiTokenId("tok_offline_revoked"),
      tokenName: "Offline Token",
      userId: null,
      scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
      visibleSpaces: [],
      effectiveSummary: {
        permission: "write",
        allowedSpaceIds: "*",
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        allowedTrustTiers: null,
        denyHardDelete: false,
      },
    };
    setStoredBearerToken("tok_offline_revoked_raw");
    document.cookie = `${SESSION_HINT_COOKIE_NAME}=${computeSessionPrincipalHint(whoamiSnapshot)}; Path=/; SameSite=Lax`;
    writeCachedSessionSnapshot(
      { initialized: true, hasUsers: true, authMode: "better-auth", allowSignup: false, workspace: null },
      whoamiSnapshot,
    );

    let purged = false;
    registerWebSyncSessionPurger(() => {
      purged = true;
      return Promise.resolve();
    });

    const client = createTestInkadeClient();
    client.bootstrap.sessionBoot = () =>
      Promise.resolve({
        bootstrap: {
          initialized: true,
          hasUsers: true,
          authMode: "better-auth",
          allowSignup: false,
          workspace: null,
        },
        authenticated: false,
        authStatus: "token_revoked",
      });

    const queryClient = createTestQueryClient();
    let triggerReverify!: () => Promise<void>;
    let snapshotIsNull = false;

    function ReverifyProbe() {
      const { effectiveOfflineSnapshot, reverifyOnlineSession } = useAuthOfflineFallback({
        activeWorkspaceId: "ws_revoked",
        bootstrapData: undefined,
        bootstrapError: new TypeError("Failed to fetch"),
        bootstrapIsError: true,
        client,
        embed: false,
        onRefetchQueries: () => undefined,
        queryClient,
        snapshotOrigin: undefined,
        whoamiData: undefined,
        whoamiError: undefined,
        whoamiIsError: false,
      });
      triggerReverify = reverifyOnlineSession;
      snapshotIsNull = effectiveOfflineSnapshot === null;
      return createElement("div", { "data-testid": "reverify-probe" });
    }

    const handle = await renderWithApp(createElement(ReverifyProbe), {
      client,
      container: harness.container,
      queryClient,
    });

    try {
      await waitForCondition(() => !snapshotIsNull, { label: "entered offline fallback" });
      await triggerReverify();
      await waitForCondition(
        () =>
          purged &&
          snapshotIsNull &&
          readCachedSessionSnapshot() === null &&
          window.localStorage.getItem(EMERGENCY_DRAFT_KEY) === null &&
          window.localStorage.getItem(ACTIVE_WORKSPACE_ID_KEY) === null &&
          sessionConnectivityStore.getState().syncAuthAction?.kind === "token_revoked",
        { label: "online sessionBoot token_revoked purges local state without offline fallback" },
      );
    } finally {
      await handle.unmount();
      clearSessionHintCookie();
      resetWebSessionLifecycleForTests();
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
