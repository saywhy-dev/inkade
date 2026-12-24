import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asUserId, asWorkspaceId, type WorkspaceMembershipSummary } from "@inkade/core";
import { SyncEngineProvider } from "@inkade/client-runtime";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  SingleTabLeaderElector,
  SyncEngine,
  type SyncTransport,
} from "@inkade/sync-engine";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import { act } from "react";
import { useWorkspaceTabsStore } from "../features/shell/workspace-tabs-store.ts";
import {
  ACTIVE_WORKSPACE_ID_KEY,
  getActiveWorkspaceId,
  getInkadeClient,
  resetInkadeClient,
  setActiveWorkspaceId,
} from "../lib/api.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../test-utils/factories.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher.tsx";

const WS_PERSONAL: WorkspaceMembershipSummary = {
  workspaceId: asWorkspaceId("ws_personal"),
  slug: "personal",
  name: "Personal Space",
  role: "owner",
  ownerUserId: asUserId("usr_alice"),
  memberCount: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
};

const WS_TEAM: WorkspaceMembershipSummary = {
  workspaceId: asWorkspaceId("ws_team_eng"),
  slug: "team-eng",
  name: "Engineering Team",
  role: "admin",
  ownerUserId: asUserId("usr_bob"),
  memberCount: 5,
  createdAt: "2026-12-02T00:00:00.000Z",
};

function makeWhoami(overrides: Partial<WhoAmIScopeResponse> = {}): WhoAmIScopeResponse {
  return {
    workspaceId: WS_PERSONAL.workspaceId,
    principalKind: "user",
    tokenId: null,
    tokenName: "Alice",
    userId: asUserId("usr_alice"),
    scope: {
      permission: "admin",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: false,
    },
    visibleSpaces: [],
    effectiveSummary: {
      permission: "admin",
      allowedSpaceIds: "*",
      includeDescendants: true,
      tagAllowlist: null,
      allowedEntityTypes: null,
      allowedTrustTiers: null,
      denyHardDelete: false,
    },
    workspaceRole: "owner",
    workspaces: [WS_PERSONAL, WS_TEAM],
    ...overrides,
  };
}

describe("WorkspaceSwitcher multi-workspace selection", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    setActiveWorkspaceId(null);
    resetInkadeClient();
    harness?.cleanup();
    harness = null;
  });

  it("hides switcher for single-workspace API token principals", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const tokenWhoami = makeWhoami({
      principalKind: "token",
      userId: null,
      workspaces: [WS_PERSONAL],
    });
    const handle = await renderWithApp(
      <WorkspaceSwitcher whoami={tokenWhoami} workspaces={[WS_PERSONAL]} />,
      { container: harness.container, client: createTestInkadeClient() },
    );
    try {
      expect(harness.container.querySelector('[data-testid="workspace-switcher-trigger"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("switches active workspace, writes localStorage + cookie, resets InkadeClient, and notifies callback", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const switched: WorkspaceMembershipSummary[] = [];
    const handle = await renderWithApp(
      <WorkspaceSwitcher
        onSwitchWorkspace={(ws) => switched.push(ws)}
        whoami={makeWhoami()}
        workspaces={[WS_PERSONAL, WS_TEAM]}
      />,
      { container: harness.container, client: createTestInkadeClient() },
    );

    try {
      useWorkspaceTabsStore.getState().openTab({
        routeKind: "doc",
        path: "/docs/doc_ws_alpha",
        title: "Alpha Doc",
        docId: asDocumentId("doc_ws_alpha"),
        kind: "article",
      });
      useWorkspaceTabsStore.getState().openSplitDoc(asDocumentId("doc_ws_alpha_split"));
      expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(1);
      expect(useWorkspaceTabsStore.getState().splitOpen).toBe(true);

      const trigger = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="workspace-switcher-trigger"]',
      );
      expect(trigger).not.toBeNull();
      expect(trigger?.textContent).toContain("Personal Space");

      act(() => {
        trigger?.click();
      });

      const teamItem = await waitForCondition(
        () =>
          harness!.document.body.querySelector<HTMLElement>(
            `[data-testid="workspace-switcher-item-${WS_TEAM.workspaceId}"]`,
          ),
        { label: "Engineering Team workspace menu item" },
      );

      act(() => {
        teamItem.click();
      });

      expect(switched).toHaveLength(1);
      expect(switched[0]?.workspaceId).toBe(WS_TEAM.workspaceId);
      expect(getActiveWorkspaceId()).toBe(WS_TEAM.workspaceId);
      expect(harness.window.localStorage.getItem(ACTIVE_WORKSPACE_ID_KEY)).toBe(
        WS_TEAM.workspaceId,
      );
      expect(harness.document.cookie).toContain(`inkade_workspace_id=${WS_TEAM.workspaceId}`);
      expect(getInkadeClient().getConnectionConfig().workspaceId).toBe(WS_TEAM.workspaceId);
      expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(0);
      expect(useWorkspaceTabsStore.getState().splitOpen).toBe(false);
      expect(useWorkspaceTabsStore.getState().splitDocId).toBeNull();
      expect(harness.window.localStorage.getItem("inkade:workspace-tabs")).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("insets plain create/manage menu items to align with padded workspace radio rows", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <WorkspaceSwitcher
        onOpenWorkspaceSettings={() => undefined}
        whoami={makeWhoami()}
        workspaces={[WS_PERSONAL, WS_TEAM]}
      />,
      { container: harness.container, client: createTestInkadeClient() },
    );
    try {
      act(() => {
        harness!.container
          .querySelector<HTMLButtonElement>('[data-testid="workspace-switcher-trigger"]')
          ?.click();
      });
      const createItem = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="workspace-switcher-create"]'),
        { label: "workspace create item" },
      );
      const manageItem = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="workspace-switcher-manage"]'),
        { label: "workspace manage item" },
      );
      expect(createItem.getAttribute("data-inset")).toBe("true");
      expect(manageItem.getAttribute("data-inset")).toBe("true");
    } finally {
      await handle.unmount();
    }
  });

  it("clears workspace tabs and split pane even if localStorage activeWorkspaceId already drifted to target", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.localStorage.setItem(ACTIVE_WORKSPACE_ID_KEY, WS_TEAM.workspaceId);
    useWorkspaceTabsStore.getState().openTab({
      routeKind: "doc",
      path: "/docs/doc_drifted",
      title: "Drifted Doc",
      docId: asDocumentId("doc_drifted"),
      kind: "article",
    });
    useWorkspaceTabsStore.getState().openSplitDoc(asDocumentId("doc_drifted_split"));

    const handle = await renderWithApp(
      <WorkspaceSwitcher whoami={makeWhoami()} workspaces={[WS_PERSONAL, WS_TEAM]} />,
      { container: harness.container, client: createTestInkadeClient() },
    );
    try {
      act(() => {
        harness!.container
          .querySelector<HTMLButtonElement>('[data-testid="workspace-switcher-trigger"]')
          ?.click();
      });
      const teamItem = await waitForCondition(
        () =>
          harness!.document.body.querySelector<HTMLElement>(
            `[data-testid="workspace-switcher-item-${WS_TEAM.workspaceId}"]`,
          ),
        { label: "drifted team item" },
      );
      act(() => {
        teamItem.click();
      });
      expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(0);
      expect(useWorkspaceTabsStore.getState().splitOpen).toBe(false);
    } finally {
      await handle.unmount();
    }
  });

  it("shows actionable sync diagnostics CTA when switching is blocked by pending or conflicting mutations", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let openedDiagnosticsCount = 0;
    const mockEngineState = {
      phase: "idle" as const,
      online: true,
      isLeader: true,
      namespace: "ws_personal:usr_alice",
      clientId: "cli_1",
      serverInstanceId: "srv_1",
      syncEpoch: "ep_1",
      lastSeq: 1,
      bootstrapComplete: true,
      pendingCount: 2,
      inFlightCount: 0,
      conflictCount: 0,
      deadLetterCount: 0,
      pendingBlobCount: 0,
      mergeReviewCount: 0,
      droppedLegacyMutationsCount: 0,
      protocolMismatchBlocked: false,
      blockedReason: null,
      protocolMismatch: null,
      lastSyncAt: null,
      lastError: null,
      quotaDegradedLevel: 0 as const,
    };

    const buildEngine = (conflictCount: number): SyncEngine => {
      const transport: SyncTransport = {
        whoami: () => Promise.reject(new TypeError("offline")),
        pull: () => Promise.reject(new TypeError("offline")),
        push: () => Promise.reject(new TypeError("offline")),
        checksums: () => Promise.reject(new TypeError("offline")),
        uploadBlobChunk: () => Promise.reject(new TypeError("offline")),
        getOversizeEntity: () => Promise.reject(new TypeError("offline")),
        uploadAttachment: () => Promise.reject(new TypeError("offline")),
      };
      const engine = new SyncEngine({
        namespace: "ws_switcher_test",
        clientId: "cli_switcher_test",
        replicaStore: new MemoryReplicaStore("ws_switcher_test"),
        outboxStore: new MemoryOutboxStore("ws_switcher_test"),
        leaderElector: new SingleTabLeaderElector(),
        transport,
      });
      engine.getState = () => ({ ...mockEngineState, conflictCount });
      return engine;
    };

    const handle = await renderWithApp(
      <SyncEngineProvider engine={buildEngine(1)}>
        <WorkspaceSwitcher
          onOpenSyncDiagnostics={() => {
            openedDiagnosticsCount += 1;
          }}
          whoami={makeWhoami()}
          workspaces={[WS_PERSONAL, WS_TEAM]}
        />
      </SyncEngineProvider>,
      { container: harness.container, client: createTestInkadeClient() },
    );

    try {
      act(() => {
        harness!.container
          .querySelector<HTMLButtonElement>('[data-testid="workspace-switcher-trigger"]')
          ?.click();
      });
      const teamItem = await waitForCondition(
        () =>
          harness!.document.body.querySelector<HTMLElement>(
            `[data-testid="workspace-switcher-item-${WS_TEAM.workspaceId}"]`,
          ),
        { label: "blocked team item" },
      );
      act(() => {
        teamItem.click();
      });

      const actionBtn = await waitForCondition(
        () =>
          Array.from(harness!.document.body.querySelectorAll<HTMLButtonElement>("button")).find(
            (btn) => btn.textContent?.includes("Review sync conflicts"),
          ) ?? null,
        { label: "sync conflicts toast action button" },
      );
      expect(getActiveWorkspaceId()).toBeNull();
      act(() => {
        actionBtn.click();
      });
      expect(openedDiagnosticsCount).toBe(1);
    } finally {
      await handle.unmount();
    }
  });

  it("F-P2-17: blocks workspace switching when only inFlightCount > 0", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let openedDiagnosticsCount = 0;
    const transport: SyncTransport = {
      whoami: () => Promise.reject(new TypeError("offline")),
      pull: () => Promise.reject(new TypeError("offline")),
      push: () => Promise.reject(new TypeError("offline")),
      checksums: () => Promise.reject(new TypeError("offline")),
      uploadBlobChunk: () => Promise.reject(new TypeError("offline")),
      getOversizeEntity: () => Promise.reject(new TypeError("offline")),
      uploadAttachment: () => Promise.reject(new TypeError("offline")),
    };
    const engine = new SyncEngine({
      namespace: "ws_switcher_inflight",
      clientId: "cli_switcher_inflight",
      replicaStore: new MemoryReplicaStore("ws_switcher_inflight"),
      outboxStore: new MemoryOutboxStore("ws_switcher_inflight"),
      leaderElector: new SingleTabLeaderElector(),
      transport,
    });
    engine.getState = () => ({
      phase: "idle" as const,
      online: true,
      isLeader: true,
      namespace: "ws_personal:usr_alice",
      clientId: "cli_1",
      serverInstanceId: "srv_1",
      syncEpoch: "ep_1",
      lastSeq: 1,
      bootstrapComplete: true,
      pendingCount: 0,
      inFlightCount: 1,
      conflictCount: 0,
      deadLetterCount: 0,
      pendingBlobCount: 0,
      mergeReviewCount: 0,
      droppedLegacyMutationsCount: 0,
      protocolMismatchBlocked: false,
      blockedReason: null,
      protocolMismatch: null,
      lastSyncAt: null,
      lastError: null,
      quotaDegradedLevel: 0 as const,
    });

    const handle = await renderWithApp(
      <SyncEngineProvider engine={engine}>
        <WorkspaceSwitcher
          onOpenSyncDiagnostics={() => {
            openedDiagnosticsCount += 1;
          }}
          whoami={makeWhoami()}
          workspaces={[WS_PERSONAL, WS_TEAM]}
        />
      </SyncEngineProvider>,
      { container: harness.container, client: createTestInkadeClient() },
    );

    try {
      act(() => {
        harness!.container
          .querySelector<HTMLButtonElement>('[data-testid="workspace-switcher-trigger"]')
          ?.click();
      });
      const teamItem = await waitForCondition(
        () =>
          harness!.document.body.querySelector<HTMLElement>(
            `[data-testid="workspace-switcher-item-${WS_TEAM.workspaceId}"]`,
          ),
        { label: "inflight-blocked team item" },
      );
      act(() => {
        teamItem.click();
      });
      const actionBtn = await waitForCondition(
        () =>
          Array.from(harness!.document.body.querySelectorAll<HTMLButtonElement>("button")).find(
            (btn) => btn.textContent?.includes("Open sync diagnostics"),
          ) ?? null,
        { label: "inflight sync diagnostics toast action button" },
      );
      expect(getActiveWorkspaceId()).toBeNull();
      act(() => {
        actionBtn.click();
      });
      expect(openedDiagnosticsCount).toBe(1);
    } finally {
      await handle.unmount();
    }
  });
});
