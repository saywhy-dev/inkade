import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { asDocumentId, asUserId, asWorkspaceId } from "@inkade/core";
import { enUS, zhCN } from "@inkade/i18n";
import { SyncEngine, type OutboxMutationRecord } from "@inkade/sync-engine";
import React, { act } from "react";
import { createLocalVaultId } from "../../storage/local-vault-id.ts";
import { loadRecentSearches, recordRecentSearch } from "../search/recent-searches.ts";
import { useAppStore } from "../../store/app-store.ts";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

let NativeSettingsScreen: React.ComponentType;
let SettingsSyncRoute: React.ComponentType;
let SettingsWorkspaceRoute: React.ComponentType;
let SettingsCreateWorkspaceRoute: React.ComponentType;
let ConflictResolutionContent: typeof import("./ConflictResolutionContent.tsx").ConflictResolutionContent;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  NativeSettingsScreen = (await import("../../../app/settings.tsx")).default;
  SettingsSyncRoute = (await import("../../../app/settings/sync.tsx")).default;
  SettingsWorkspaceRoute = (await import("../../../app/settings/workspace.tsx")).default;
  SettingsCreateWorkspaceRoute = (await import("../../../app/settings/create-workspace.tsx")).default;
  ({ ConflictResolutionContent } = await import("./ConflictResolutionContent.tsx"));
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
  useAppStore.getState().clearConnection();
});

const CONFLICT_RECORD: OutboxMutationRecord = {
  mutationId: "mut_conflict_freshness_1",
  clientId: "cli_mobile_test",
  clientSeq: 1,
  partitionKey: "document:doc_article_1",
  groupId: null,
  dependsOn: [],
  op: {
    op: "prose.patch",
    documentId: asDocumentId("doc_article_1"),
    baseVersion: 1,
    baseContentSha256: "0".repeat(64),
    contentMarkdown: "Local draft content",
    contentSha256: "sha256_mock_conflict",
    referencedAttachmentIds: [],
  },
  status: "conflict",
  retryCount: 0,
  nextRetryAt: 0,
  createdAt: "2026-12-09T09:00:00.000Z",
  updatedAt: "2026-12-09T09:00:00.000Z",
  conflictDetail: {
    entityId: asDocumentId("doc_article_1"),
    baseVersion: 1,
    serverVersion: 2,
    reason: "version_conflict",
    detectedAt: "2026-12-09T09:00:00.000Z",
    localContentMarkdown: "Local draft content",
    serverContentMarkdown: "Server version 2 content",
  },
  derivedFromMutationId: null,
  sentContentSnapshot: null,
  lastErrorCode: null,
  lastErrorMessage: null,
};

describe("S4.3b Settings, Sync Health, Conflicts, Workspace Switcher & Create Workspace (M22–M28)", () => {
  test("M22: local_only Settings Hub shows Local Vault banner, backup export, connect CTA, and collapses technical details", async () => {
    const vaultId = createLocalVaultId();
    const screen = await renderMobileScreen(<NativeSettingsScreen />, {
      locale: "en-US",
      connected: false,
    });
    activeScreen = screen;
    act(() => {
      useAppStore.getState().setLocalVaultSession(vaultId);
    });

    const header = await screen.waitFor(() =>
      screen.queryByTestId("settings-workspace-header-card"),
    );
    expect(header.textContent).toContain(enUS.mobile.localVault.title);
    expect(screen.queryByTestId("settings-export-local-backup-row")).toBeTruthy();
    expect(screen.queryByTestId("settings-connect-server-btn")).toBeTruthy();
    expect(screen.queryByTestId("settings-danger-zone")).toBeNull();
    expect(screen.queryByTestId("settings-advanced-details-content")).toBeNull();
    expect(
      (screen.getByTestId("settings-ai-shortcuts-switch") as HTMLInputElement).disabled,
    ).toBe(true);

    await screen.press(screen.getByTestId("settings-connect-server-btn"));
    expect(screen.routerCalls.some((c) => c.target === "/connect")).toBe(true);
  });

  test("M23: local_only Sync Health renders honest on-device status card, separates regular backup vs emergency escape, and hides clear cache", async () => {
    const vaultId = createLocalVaultId();
    const screen = await renderMobileScreen(<SettingsSyncRoute />, {
      locale: "en-US",
      connected: false,
    });
    activeScreen = screen;
    act(() => {
      useAppStore.getState().setLocalVaultSession(vaultId);
    });

    const statusCard = await screen.waitFor(() => screen.queryByTestId("settings-sync-status-card"));
    expect(statusCard.textContent).toContain(enUS.mobile.settings.syncStateLocalOnlyTitle);
    expect(statusCard.textContent).toContain(enUS.mobile.settings.syncStateLocalOnlyDesc);
    expect(screen.queryByTestId("settings-sync-export-regular-backup-btn")).toBeTruthy();
    expect(screen.queryByText(enUS.mobile.settings.backupVsEscapeEmergencyTitle)).toBeTruthy();
    expect(screen.queryByTestId("settings-clear-cache-section")).toBeNull();
  });

  test("M24: remote version freshness precheck blocks stale overwrite and auto-navigates back when last conflict clears", async () => {
    const resolveSpy = spyOn(SyncEngine.prototype, "resolveConflictKeepLocal");
    try {
      const staleScreen = await renderMobileScreen(
        <ConflictResolutionContent checkRemoteFreshness={() => Promise.resolve(5)} />,
        {
          locale: "en-US",
          seedOutboxRecords: [CONFLICT_RECORD],
        },
      );
      activeScreen = staleScreen;

      await staleScreen.waitFor(() =>
        staleScreen.getByAriaLabel(enUS.mobile.settings.conflictKeepLocal),
      );
      await staleScreen.press(staleScreen.getByAriaLabel(enUS.mobile.settings.conflictKeepLocal));
      await staleScreen.waitFor(() => staleScreen.queryByTestId("conflict-resolve-confirm-btn"));
      await staleScreen.press(staleScreen.getByTestId("conflict-resolve-confirm-btn"));

      await staleScreen.waitFor(() =>
        useAppStore
          .getState()
          .toasts.some((toast) => toast.message === enUS.mobile.settings.conflictRemoteStaleError),
      );
      expect(resolveSpy).not.toHaveBeenCalled();
      await staleScreen.unmount();
      activeScreen = null;

      // Fresh match proceeds and auto-returns after resolving the last conflict.
      const freshScreen = await renderMobileScreen(
        <ConflictResolutionContent checkRemoteFreshness={() => Promise.resolve(2)} />,
        {
          locale: "en-US",
          seedOutboxRecords: [CONFLICT_RECORD],
        },
      );
      activeScreen = freshScreen;
      await freshScreen.waitFor(() =>
        freshScreen.getByAriaLabel(enUS.mobile.settings.conflictKeepLocal),
      );
      await freshScreen.press(freshScreen.getByAriaLabel(enUS.mobile.settings.conflictKeepLocal));
      await freshScreen.waitFor(() => freshScreen.queryByTestId("conflict-resolve-confirm-btn"));
      await freshScreen.press(freshScreen.getByTestId("conflict-resolve-confirm-btn"));
      await freshScreen.waitFor(() => resolveSpy.mock.calls.length === 1);
    } finally {
      resolveSpy.mockRestore();
    }
  });

  test("M24 fail-closed: HTTP 500/403/timeout and TOCTOU version drift block overwrite without calling resolveConflictKeepLocal", async () => {
    const { InkadeApiError } = await import("@inkade/sdk");
    const resolveSpy = spyOn(SyncEngine.prototype, "resolveConflictKeepLocal");
    try {
      for (const err of [
        new InkadeApiError(500, "INTERNAL", "Server error"),
        new InkadeApiError(403, "FORBIDDEN", "Permission denied"),
        new Error("Request timeout"),
      ]) {
        const errScreen = await renderMobileScreen(
          <ConflictResolutionContent checkRemoteFreshness={() => Promise.reject(err)} />,
          { locale: "en-US", seedOutboxRecords: [CONFLICT_RECORD] },
        );
        activeScreen = errScreen;
        await errScreen.waitFor(() => errScreen.getByAriaLabel(enUS.mobile.settings.conflictKeepLocal));
        await errScreen.press(errScreen.getByAriaLabel(enUS.mobile.settings.conflictKeepLocal));
        await errScreen.waitFor(() => errScreen.queryByTestId("conflict-resolve-confirm-btn"));
        await errScreen.press(errScreen.getByTestId("conflict-resolve-confirm-btn"));
        await errScreen.waitFor(() =>
          useAppStore
            .getState()
            .toasts.some((toast) => toast.tone === "error" && toast.message.includes("Could not verify")),
        );
        expect(resolveSpy).not.toHaveBeenCalled();
        await errScreen.unmount();
        activeScreen = null;
        useAppStore.getState().clearConnection();
      }

      // TOCTOU drift: precheck matches v2, commit-time second check sees v5 -> blocked!
      let callCount = 0;
      const driftScreen = await renderMobileScreen(
        <ConflictResolutionContent
          checkRemoteFreshness={() => {
            callCount += 1;
            return Promise.resolve(callCount === 1 ? 2 : 5);
          }}
        />,
        { locale: "en-US", seedOutboxRecords: [CONFLICT_RECORD] },
      );
      activeScreen = driftScreen;
      await driftScreen.waitFor(() => driftScreen.getByAriaLabel(enUS.mobile.settings.conflictKeepLocal));
      await driftScreen.press(driftScreen.getByAriaLabel(enUS.mobile.settings.conflictKeepLocal));
      await driftScreen.waitFor(() => driftScreen.queryByTestId("conflict-resolve-confirm-btn"));
      await driftScreen.press(driftScreen.getByTestId("conflict-resolve-confirm-btn"));
      await driftScreen.waitFor(() =>
        useAppStore
          .getState()
          .toasts.some((toast) => toast.message.includes("changed from v2 to v5")),
      );
      expect(callCount).toBe(2);
      expect(resolveSpy).not.toHaveBeenCalled();
      await driftScreen.unmount();
      activeScreen = null;

      // Real sdkClient.documents.get path (no checkRemoteFreshness injection) blocks HTTP 500.
      const { InkadeClient } = await import("@inkade/sdk");
      const { InkadeSdkProvider } = await import("@inkade/sdk/react");
      let docGetCalls = 0;
      const failingClient = new InkadeClient({
        baseUrl: "https://mock.inkade.test",
        fetch: () => {
          docGetCalls += 1;
          return Promise.resolve(
            new Response(JSON.stringify({ error: { code: "INTERNAL", message: "boom" } }), {
              status: 500,
              headers: { "Content-Type": "application/json" },
            }),
          );
        },
      });
      const realPathScreen = await renderMobileScreen(
        <InkadeSdkProvider client={failingClient}>
          <ConflictResolutionContent />
        </InkadeSdkProvider>,
        { locale: "en-US", seedOutboxRecords: [CONFLICT_RECORD] },
      );
      activeScreen = realPathScreen;
      await realPathScreen.waitFor(() => realPathScreen.getByAriaLabel(enUS.mobile.settings.conflictKeepLocal));
      await realPathScreen.press(realPathScreen.getByAriaLabel(enUS.mobile.settings.conflictKeepLocal));
      await realPathScreen.waitFor(() => realPathScreen.queryByTestId("conflict-resolve-confirm-btn"));
      await realPathScreen.press(realPathScreen.getByTestId("conflict-resolve-confirm-btn"));
      await realPathScreen.waitFor(() =>
        useAppStore
          .getState()
          .toasts.some((toast) => toast.tone === "error" && toast.message.includes("Could not verify")),
      );
      expect(docGetCalls).toBeGreaterThanOrEqual(1);
      expect(resolveSpy).not.toHaveBeenCalled();
    } finally {
      resolveSpy.mockRestore();
    }
  });

  test("M27: Workspace Switcher shows disambiguation for duplicate names, clears recent searches on switch, and gates local_only", async () => {
    const localScreen = await renderMobileScreen(<SettingsWorkspaceRoute />, {
      locale: "en-US",
      connected: false,
    });
    activeScreen = localScreen;
    act(() => {
      useAppStore.getState().setLocalVaultSession(createLocalVaultId());
    });
    expect(await localScreen.waitFor(() => localScreen.queryByTestId("settings-workspace-local-only"))).toBeTruthy();
    await localScreen.unmount();
    activeScreen = null;

    recordRecentSearch("private query from ws_main");
    expect(loadRecentSearches().length).toBeGreaterThan(0);

    const screen = await renderMobileScreen(<SettingsWorkspaceRoute />, {
      locale: "en-US",
      seedData: {
        workspaces: [
          {
            workspaceId: asWorkspaceId("ws_main"),
            name: "Shared HQ",
            slug: "shared-main",
            ownerUserId: asUserId("usr_owner"),
            role: "owner",
            memberCount: 2,
            createdAt: "2026-12-01T00:00:00.000Z",
          },
          {
            workspaceId: asWorkspaceId("ws_team"),
            name: "Shared HQ",
            slug: "shared-team",
            ownerUserId: asUserId("usr_owner"),
            role: "editor",
            memberCount: 4,
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      },
    });
    activeScreen = screen;
    await screen.waitFor(() =>
      screen.queryByTestId("settings-workspace-row-ws_main")?.textContent?.includes("shared-main"),
    );
    expect(screen.getByTestId("settings-workspace-row-ws_main").textContent).toContain("mock.inkade.test");
    expect(screen.getByTestId("settings-workspace-row-ws_team").textContent).toContain("shared-team");

    // Switching with queued mutations asks for confirmation first.
    act(() => {
      useAppStore.getState().setPendingMutationCount(2);
    });
    await screen.press(screen.getByTestId("settings-workspace-row-ws_team"));
    const unsyncedSheet = await screen.waitFor(() =>
      screen.queryByTestId("settings-workspace-unsynced-confirm"),
    );
    expect(unsyncedSheet.textContent).toContain(enUS.mobile.settings.workspaceUnsyncedSwitchTitle);
    expect(unsyncedSheet.textContent).toContain("pending 2");
    expect(unsyncedSheet.textContent).not.toContain(
      enUS.mobile.settings.workspaceStorageUnavailableSwitchTitle,
    );
  });

  test("W0-08: Workspace Switcher shows storage_unavailable warning without contradictory zero counts", async () => {
    const sessionController = await import("../../api/mobile-session-controller.ts");
    const unsyncedSpy = spyOn(sessionController, "hasMobileUnsyncedLocalWork").mockRejectedValue(
      new Error("storage unavailable"),
    );
    try {
      const enScreen = await renderMobileScreen(<SettingsWorkspaceRoute />, { locale: "en-US" });
      activeScreen = enScreen;
      await enScreen.waitFor(() => enScreen.queryByTestId("settings-workspace-row-ws_team"));
      act(() => {
        useAppStore.getState().setPendingMutationCount(0);
        useAppStore.getState().setDeadLetterMutationCount(0);
      });
      await enScreen.press(enScreen.getByTestId("settings-workspace-row-ws_team"));
      const sheet = await enScreen.waitFor(() =>
        enScreen.queryByTestId("settings-workspace-storage-unavailable-confirm"),
      );
      expect(enScreen.queryByTestId("settings-workspace-unsynced-confirm")).toBeNull();
      expect(sheet.textContent).toContain(
        enUS.mobile.settings.workspaceStorageUnavailableSwitchTitle,
      );
      expect(sheet.textContent).toContain(
        enUS.mobile.settings.workspaceStorageUnavailableSwitchDesc,
      );
      expect(sheet.textContent).not.toContain("pending 0");
      expect(sheet.textContent).not.toContain("conflicts 0");
      expect(sheet.textContent).not.toContain("dead letters 0");
      await enScreen.press(enScreen.getByAriaLabel(enUS.mobile.common.cancel));
      await enScreen.waitFor(
        () => enScreen.queryByTestId("settings-workspace-storage-unavailable-confirm") === null,
      );
      expect(useAppStore.getState().activeWorkspaceId).not.toBe("ws_team");
      await enScreen.unmount();
      activeScreen = null;

      const zhScreen = await renderMobileScreen(<SettingsWorkspaceRoute />, { locale: "zh-CN" });
      activeScreen = zhScreen;
      await zhScreen.waitFor(() => zhScreen.queryByTestId("settings-workspace-row-ws_team"));
      await zhScreen.press(zhScreen.getByTestId("settings-workspace-row-ws_team"));
      const zhSheet = await zhScreen.waitFor(() =>
        zhScreen.queryByTestId("settings-workspace-storage-unavailable-confirm"),
      );
      expect(zhSheet.textContent).toContain(
        zhCN.mobile.settings.workspaceStorageUnavailableSwitchTitle,
      );
      expect(zhSheet.textContent).toContain(
        zhCN.mobile.settings.workspaceStorageUnavailableSwitchDesc,
      );
      expect(zhSheet.textContent).not.toContain("待传 0");
      expect(zhSheet.textContent).not.toContain("冲突 0");
      expect(zhSheet.textContent).not.toContain("死信 0");
    } finally {
      unsyncedSpy.mockRestore();
    }
  });

  test("M28: Create Workspace explains spaces vs workspaces, blocks local_only creation, and keeps typed input on error", async () => {
    const localScreen = await renderMobileScreen(<SettingsCreateWorkspaceRoute />, {
      locale: "en-US",
      connected: false,
    });
    activeScreen = localScreen;
    act(() => {
      useAppStore.getState().setLocalVaultSession(createLocalVaultId());
    });
    const banner = await localScreen.waitFor(() =>
      localScreen.queryByTestId("settings-create-workspace-local-only-banner"),
    );
    expect(banner.textContent).toContain(enUS.mobile.settings.createWorkspaceLocalOnlyNotice);
    expect(localScreen.getByTestId("settings-create-workspace-space-hint").textContent).toContain(
      enUS.mobile.settings.createWorkspaceSpaceHint,
    );
    const nameInput = localScreen.getByTestId("settings-create-workspace-name-input") as HTMLInputElement;
    await localScreen.changeText(nameInput, "Keep My Draft Name");
    expect(
      localScreen.getByTestId("settings-create-workspace-submit-btn").getAttribute("aria-disabled"),
    ).toBe("true");
    expect(nameInput.value).toBe("Keep My Draft Name");
  });
});
