import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import { createElement } from "react";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { ACTIVE_WORKSPACE_ID_KEY } from "../../lib/api.ts";
import {
  clearCachedSessionSnapshot,
  readCachedSessionSnapshot,
  writeCachedSessionSnapshot,
} from "../../lib/session-snapshot.ts";
import { registerWebSyncSessionPurger } from "../../lib/sync-session-purge.ts";
import { useAuthOfflineFallback } from "./useAuthOfflineFallback.ts";

const WORKSPACE_SCOPE = "http://localhost:3456";
const EMERGENCY_DRAFT_KEY = `inkade:doc-emergency-draft:v1:${WORKSPACE_SCOPE}:doc_revoked`;

function revokedWhoami() {
  return {
    userId: "usr_removed",
    workspaceId: "ws_revoked",
    scope: { permission: "write", spaceIds: ["spc_research"] },
  } as never;
}

describe("useAuthOfflineFallback workspace revocation", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    registerWebSyncSessionPurger(() => Promise.resolve());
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
});
