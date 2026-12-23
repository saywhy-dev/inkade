import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { asDocumentId, type StorageBucketsResponse } from "@inkade/core";
import { enUS, getInkadeLocale, zhCN } from "@inkade/i18n";
import { SyncEngine, type DeadLetterRecord, type OutboxMutationRecord } from "@inkade/sync-engine";
import React, { act } from "react";
import { getActiveMobileSyncStores } from "../../api/mobile-sync-runtime.ts";
import { readKvString } from "../../storage/kv.ts";
import { MOBILE_KV_KEYS } from "../../storage/keys.ts";
import { useAppStore } from "../../store/app-store.ts";
import { ensureRnModuleMocks, setMockRouteParams } from "../../test-utils/rn-module-mocks.ts";
import { MockPlatform } from "../../test-utils/rn-mock-primitives.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import { READER_FONT_OPTIONS, SETTINGS_SURFACE_PRESET_OPTIONS } from "./settings-helpers.ts";

const MODAL_SELECTOR = '[data-rn-modal="true"]';

let NativeSettingsScreen: React.ComponentType;
let SettingsAppearanceRoute: React.ComponentType;
let SettingsReadingRoute: React.ComponentType;
let SettingsWorkspaceRoute: React.ComponentType;
let SettingsCreateWorkspaceRoute: React.ComponentType;
let SettingsSyncRoute: React.ComponentType;
let SettingsConflictsRoute: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  NativeSettingsScreen = (await import("../../../app/settings.tsx")).default;
  SettingsAppearanceRoute = (await import("../../../app/settings/appearance.tsx")).default;
  SettingsReadingRoute = (await import("../../../app/settings/reading.tsx")).default;
  SettingsWorkspaceRoute = (await import("../../../app/settings/workspace.tsx")).default;
  SettingsCreateWorkspaceRoute = (await import("../../../app/settings/create-workspace.tsx")).default;
  SettingsSyncRoute = (await import("../../../app/settings/sync.tsx")).default;
  SettingsConflictsRoute = (await import("../../../app/settings/conflicts.tsx")).default;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

function modalCount(screen: RenderedMobileScreen): number {
  return screen.container.querySelectorAll(MODAL_SELECTOR).length;
}

async function dispatchPressIn(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new Event("mousedown", { bubbles: true }));
    await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
  });
}

async function dispatchPressOut(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new Event("mouseup", { bubbles: true }));
    await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
  });
}

const DEAD_LETTER: DeadLetterRecord = {
  mutationId: "mut_dl_settings_1",
  clientId: "cli_mobile_test",
  clientSeq: 1,
  partitionKey: "doc:doc_conflict_1",
  dependsOn: [],
  op: {
    op: "object.patch",
    entityType: "document",
    entityId: asDocumentId("doc_conflict_1"),
    patch: { title: "Blocked Offline Draft" },
  },
  errorCode: "FORBIDDEN",
  errorMessage: "Scope denied write to archived space",
  failedAt: "2026-12-08T09:10:00.000Z",
  retryable: false,
};

const CONFLICT_RECORD: OutboxMutationRecord = {
  mutationId: "mut_conflict_settings_1",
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
    serverContentMarkdown: "Server authoritative content",
  },
  derivedFromMutationId: null,
  sentContentSnapshot: null,
  lastErrorCode: null,
  lastErrorMessage: null,
};

describe("Wave 2A Settings Stack — grouped hub, Stack sub-routes & i18n wiring", () => {
  test("renders live grouped summaries, haptics switch, language persistence and Stack route pushes", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />, { locale: "en-US" });
    activeScreen = screen;

    expect(screen.getByTestId("settings-hub-screen")).toBeTruthy();
    const header = screen.getByTestId("settings-workspace-header-card");
    expect(header.textContent).toContain("Personal HQ");
    expect(header.textContent).toContain("mock.inkade.test");

    expect(screen.getByText(enUS.mobile.settings.groupAppearanceReading)).toBeTruthy();
    expect(screen.getByText(enUS.mobile.settings.groupSyncHealth)).toBeTruthy();
    expect(screen.getByText(enUS.mobile.settings.groupExperience)).toBeTruthy();
    expect(screen.getByText(enUS.mobile.settings.groupConnectionDanger)).toBeTruthy();

    expect(screen.getByTestId("settings-appearance-row").textContent).toContain(
      `${enUS.settings.themeSystem} · ${enUS.settings.accentMono}`,
    );
    expect(screen.getByTestId("settings-reading-row").textContent).toContain(
      `${enUS.mobile.settings.readerFontSans} · ${enUS.mobile.settings.readerFontSizeBase}`,
    );
    expect(screen.getByTestId("settings-sync-health-row").textContent).toContain(
      enUS.mobile.settings.syncHealth,
    );

    await screen.press(screen.getByTestId("settings-advanced-details-toggle"));
    const connectionCard = await screen.waitFor(() =>
      screen.queryByTestId("settings-connection-telemetry-card"),
    );
    expect(connectionCard.textContent).toContain("https://mock.inkade.test");
    expect(connectionCard.textContent).toContain("Alice Mobile");
    expect(connectionCard.textContent).toContain("ws_main");
    expect(screen.getByText(enUS.mobile.settings.connectionArchTitle)).toBeTruthy();
    expect(screen.getByTestId("settings-danger-zone").textContent).toContain(
      enUS.mobile.settings.switchServerBtn,
    );

    const hapticsSwitch = screen.getByTestId("settings-haptics-switch") as HTMLInputElement;
    expect(hapticsSwitch.checked).toBe(true);
    await screen.toggleSwitch(hapticsSwitch);
    await screen.waitFor(() => useAppStore.getState().hapticsEnabled === false);
    expect(readKvString(MOBILE_KV_KEYS.haptics)).toBe("false");

    const logoutButton = screen.getByAriaLabel(enUS.mobile.settings.switchServerBtn);
    await dispatchPressIn(logoutButton);
    await screen.waitFor(() => screen.queryByText(enUS.mobile.common.keepHolding), 10_000);
    await dispatchPressOut(logoutButton);
    expect(useAppStore.getState().connection.status).toBe("connected");

    await screen.press(screen.getByTestId("settings-language-zh-CN"));
    await screen.waitFor(() => getInkadeLocale() === "zh-CN");
    expect(readKvString(MOBILE_KV_KEYS.locale)).toBe("zh-CN");
    await screen.waitFor(() => screen.queryByText(zhCN.mobile.settings.groupAppearanceReading));

    await screen.press(screen.getByTestId("settings-workspace-header-card"));
    await screen.press(screen.getByTestId("settings-appearance-row"));
    await screen.press(screen.getByTestId("settings-reading-row"));
    await screen.press(screen.getByTestId("settings-sync-health-row"));
    expect(modalCount(screen)).toBe(0);
    expect(screen.routerCalls.map((call) => call.target)).toEqual([
      "/settings/workspace",
      "/settings/appearance",
      "/settings/reading",
      "/settings/sync",
    ]);
  });

  test("renders the read-only runtime topology diagnostics only when the server exposes admin topology", async () => {
    const emptyBuckets: StorageBucketsResponse = {
      articleCount: 0,
      outlineCount: 0,
      clipCount: 0,
      totalDocumentCount: 0,
      trashedDocumentCount: 0,
      indexedCount: 0,
      attachmentCount: 0,
      attachmentBytes: 0,
      contentBytes: 0,
      totalUsedBytes: 0,
      quotaLimitBytes: 1024 * 1024 * 1024,
      usedRatio: 0,
      remainingPercent: 100,
      buckets: [],
    };

    const hiddenScreen = await renderMobileScreen(<NativeSettingsScreen />, { locale: "en-US" });
    activeScreen = hiddenScreen;
    await hiddenScreen.waitFor(() =>
      hiddenScreen.requests.some((request) => request.path === "/api/v1/workspace/storage-buckets"),
    );
    expect(hiddenScreen.queryByTestId("settings-runtime-topology-card")).toBeNull();
    await hiddenScreen.unmount();
    activeScreen = null;

    const screen = await renderMobileScreen(<NativeSettingsScreen />, {
      locale: "en-US",
      seedData: {
        storageBuckets: {
          ...emptyBuckets,
          runtimeTopology: {
            blobDriver: "s3",
            blobBucket: "inkade-mobile-bucket",
            workerMode: "remote",
            pendingFtsJobs: 2,
            failedFtsJobs: 1,
            pendingWorkerJobs: 3,
            leasedWorkerJobs: 1,
            failedWorkerJobs: 2,
          },
        },
      },
    });
    activeScreen = screen;

    await screen.press(screen.getByTestId("settings-advanced-details-toggle"));
    const card = await screen.waitFor(() => screen.queryByTestId("settings-runtime-topology-card"));
    const text = card.textContent ?? "";
    expect(text).toContain(enUS.mobile.settings.runtimeTopologyTitle);
    expect(text).toContain(enUS.mobile.settings.runtimeTopologyStorageDriver);
    expect(text).toContain("S3 / R2 · inkade-mobile-bucket");
    expect(text).toContain(enUS.mobile.settings.runtimeTopologyWorkerMode);
    expect(text).toContain(enUS.mobile.settings.runtimeTopologyWorkerRemote);
    expect(text).toContain(enUS.mobile.settings.runtimeTopologyActiveQueues);
    expect(text).toContain("6 · FTS 2 · Worker 4");
    expect(text).toContain(enUS.mobile.settings.runtimeTopologyFailedJobs);
    expect(text).toContain("3 · FTS 1 · Worker 2");
  });

  test("dark mono haptics switch keeps its off knob and track distinguishable", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />, { surfacePreference: "dark" });
    activeScreen = screen;

    const hapticsSwitch = screen.getByTestId("settings-haptics-switch") as HTMLInputElement;
    expect(hapticsSwitch.checked).toBe(true);
    await screen.toggleSwitch(hapticsSwitch);
    await screen.waitFor(() => useAppStore.getState().hapticsEnabled === false);

    expect(hapticsSwitch.getAttribute("data-thumb-color")).toBe("#E4E6EC");
    expect(hapticsSwitch.getAttribute("data-track-false")).toBe("#4B5162");
    expect(hapticsSwitch.getAttribute("data-ios-background-color")).toBe("#4B5162");
  });

  test("appearance Stack route renders Follow System switch, balanced 2x2 Surface grid, selected corner badge, and 2x2 Accent grid", async () => {
    const screen = await renderMobileScreen(<SettingsAppearanceRoute />, { locale: "zh-CN" });
    activeScreen = screen;
    expect(screen.getByTestId("settings-appearance-screen")).toBeTruthy();
    expect(modalCount(screen)).toBe(0);
    expect(enUS.mobile.settings.appearanceSheetSubtitle.toLowerCase().includes("skin")).toBe(false);
    expect(screen.getByText(zhCN.mobile.settings.appearanceSheetSubtitle)).toBeTruthy();

    const followSwitch = screen.getByTestId("settings-follow-system-switch") as HTMLInputElement;
    expect(followSwitch.checked).toBe(true);
    expect(screen.queryByTestId("settings-surface-card-system")).toBeNull();

    const surfaceGrid = screen.getByTestId("settings-surface-grid");
    const surfaceGridStyle = JSON.parse(surfaceGrid.getAttribute("data-style") ?? "{}") as Record<
      string,
      unknown
    >;
    expect(surfaceGridStyle.flexDirection).toBe("row");
    expect(surfaceGridStyle.flexWrap).toBe("wrap");
    for (const surface of SETTINGS_SURFACE_PRESET_OPTIONS) {
      const card = screen.getByTestId(`settings-surface-card-${surface}`);
      expect(card.parentElement).toBe(surfaceGrid);
      expect(card.getAttribute("role")).toBe("button");
      expect(card.getAttribute("aria-label")).toBeTruthy();
      expect(screen.queryByTestId(`settings-surface-selected-badge-${surface}`)).toBeNull();
      const cardStyle = JSON.parse(card.getAttribute("data-style") ?? "{}") as Record<string, unknown>;
      expect(cardStyle.width).toBe("48.5%");
      expect(cardStyle.minHeight).toBe(118);
      expect(cardStyle.borderWidth).toBe(1.5);
    }

    await screen.press(screen.getByTestId("settings-surface-card-dark"));
    await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.surface) === "dark");
    const darkCard = screen.getByTestId("settings-surface-card-dark");
    const darkBadge = screen.getByTestId("settings-surface-selected-badge-dark");
    expect(darkCard.getAttribute("aria-selected")).toBe("true");
    expect(darkCard.getAttribute("data-style")).toContain('"position":"relative"');
    expect(darkBadge.parentElement).toBe(darkCard);
    const badgeStyle = JSON.parse(darkBadge.getAttribute("data-style") ?? "{}") as Record<
      string,
      unknown
    >;
    expect(badgeStyle.position).toBe("absolute");
    expect(badgeStyle.top).toBe(8);
    expect(badgeStyle.right).toBe(8);
    expect(screen.queryByTestId("settings-surface-selected-badge-light")).toBeNull();
    expect((screen.getByTestId("settings-follow-system-switch") as HTMLInputElement).checked).toBe(
      false,
    );

    // Toggling Follow System back ON returns preference to system without leaving preset badge active.
    await screen.toggleSwitch(
      screen.getByTestId("settings-follow-system-switch") as HTMLInputElement,
    );
    await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.surface) === "system");
    expect(screen.queryByTestId("settings-surface-selected-badge-dark")).toBeNull();

    const accents = ["mono", "indigo", "sage", "terracotta"] as const;
    const accentGrid = screen.getByTestId("settings-accent-grid");
    const gridStyle = JSON.parse(accentGrid.getAttribute("data-style") ?? "{}") as Record<
      string,
      unknown
    >;
    expect(gridStyle.flexDirection).toBe("row");
    expect(gridStyle.flexWrap).toBe("wrap");
    expect(gridStyle.gap).toBe(10);
    expect(gridStyle.backgroundColor).toBeUndefined();

    for (const accent of accents) {
      const chip = screen.getByTestId(`settings-accent-chip-${accent}`);
      expect(chip.parentElement).toBe(accentGrid);
      const chipStyle = JSON.parse(chip.getAttribute("data-style") ?? "{}") as Record<string, unknown>;
      expect(chipStyle.width).toBe("48.5%");
      expect(chipStyle.minHeight).toBe(54);
      expect(chipStyle.paddingHorizontal).toBe(12);
      expect(chipStyle.flexDirection).toBe("row");
      expect(chipStyle.alignItems).toBe("center");
      expect(chipStyle.gap).toBe(10);
      expect(chipStyle.borderWidth).toBe(1.5);
      expect(chip.getAttribute("role")).toBe("button");
      expect(chip.getAttribute("aria-label")).toBeTruthy();
    }

    expect(screen.getByTestId("settings-accent-chip-mono").textContent).toBe(zhCN.settings.accentMono);
    expect(screen.getByTestId("settings-accent-chip-terracotta").textContent).toBe(
      zhCN.settings.accentTerracotta,
    );
    const accentLabel = screen.getByTestId("settings-accent-chip-terracotta").querySelector("span");
    const accentLabelStyle = JSON.parse(accentLabel?.getAttribute("data-style") ?? "{}") as Record<
      string,
      unknown
    >;
    expect(accentLabelStyle.flex).toBe(1);

    const selectedChipStyle = JSON.parse(
      screen.getByTestId("settings-accent-chip-mono").getAttribute("data-style") ?? "{}",
    ) as Record<string, unknown>;
    const unselectedChipStyle = JSON.parse(
      screen.getByTestId("settings-accent-chip-sage").getAttribute("data-style") ?? "{}",
    ) as Record<string, unknown>;
    expect(screen.getByTestId("settings-accent-chip-mono").getAttribute("aria-selected")).toBe("true");
    expect(selectedChipStyle.backgroundColor).not.toBe(unselectedChipStyle.backgroundColor);
    expect(selectedChipStyle.borderColor).not.toBe(unselectedChipStyle.borderColor);

    const sageDot = screen.getByTestId("settings-accent-chip-sage");
    await screen.press(sageDot);
    await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.accent) === "sage");
    expect(sageDot.getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByTestId("settings-skin-entry-row")).toBeNull();
    expect(screen.queryByTestId("settings-skin-sheet")).toBeNull();
  });

  test("reading Stack route switches font, size, paper, and binds pin-reader-toolbar switch to app-store", async () => {
    useAppStore.getState().setReaderToolbarPinned(false);
    const screen = await renderMobileScreen(<SettingsReadingRoute />);
    activeScreen = screen;

    expect(screen.getByTestId("settings-reading-screen")).toBeTruthy();
    expect(modalCount(screen)).toBe(0);
    for (const font of READER_FONT_OPTIONS) {
      expect(screen.getByTestId(`settings-reader-font-${font}`)).toBeTruthy();
    }
    expect(screen.getByTestId("settings-font-specimen-card").textContent).toContain(
      enUS.mobile.settings.typographySample,
    );

    const pinSwitch = screen.getByTestId("settings-pin-reader-toolbar-switch") as HTMLInputElement;
    expect(pinSwitch.checked).toBe(false);
    await screen.toggleSwitch(pinSwitch);
    await screen.waitFor(() => useAppStore.getState().readerToolbarPinned === true);
    expect((screen.getByTestId("settings-pin-reader-toolbar-switch") as HTMLInputElement).checked).toBe(
      true,
    );
    await screen.toggleSwitch(
      screen.getByTestId("settings-pin-reader-toolbar-switch") as HTMLInputElement,
    );
    await screen.waitFor(() => useAppStore.getState().readerToolbarPinned === false);

    await screen.press(screen.getByTestId("settings-reader-font-serif"));
    await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.readerFont) === "serif");
    expect(screen.getByTestId("settings-reader-font-serif").getAttribute("aria-selected")).toBe("true");
    await screen.waitFor(() =>
      screen.getByTestId("settings-font-specimen-text").getAttribute("data-style")?.includes("Georgia")
        ? true
        : null,
    );

    await screen.press(screen.getByTestId("settings-reader-font-mono"));
    await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.readerFont) === "mono");
    expect(screen.getByTestId("settings-reader-font-mono").getAttribute("aria-selected")).toBe("true");
    await screen.waitFor(() =>
      screen.getByTestId("settings-font-specimen-text").getAttribute("data-style")?.includes("Menlo")
        ? true
        : null,
    );

    await screen.press(screen.getByTestId("settings-reader-font-sans"));
    await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.readerFont) === "sans");
    expect(screen.getByTestId("settings-reader-font-sans").getAttribute("aria-selected")).toBe("true");

    await screen.press(screen.getByTestId("settings-font-size-lg"));
    await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.readerFontSize) === "lg");
    expect(screen.getByTestId("settings-font-size-lg").getAttribute("aria-selected")).toBe("true");
    await screen.waitFor(() =>
      screen.getByTestId("settings-font-specimen-text").getAttribute("data-style")?.includes("18.5")
        ? true
        : null,
    );

    const specimenBeforePaper = screen
      .getByTestId("settings-font-specimen-card")
      .getAttribute("data-style");
    await screen.press(screen.getByTestId("settings-paper-sepia"));
    await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.paper) === "sepia");
    expect(screen.getByTestId("settings-paper-sepia").getAttribute("aria-selected")).toBe("true");
    await screen.waitFor(
      () =>
        screen.getByTestId("settings-font-specimen-card").getAttribute("data-style") !==
        specimenBeforePaper,
    );
  });

  test("android serif/mono specimen resolves platform system fonts instead of iOS families", async () => {
    const previousOs = MockPlatform.OS;
    MockPlatform.OS = "android";
    try {
      const screen = await renderMobileScreen(<SettingsReadingRoute />);
      activeScreen = screen;

      await screen.press(screen.getByTestId("settings-reader-font-serif"));
      await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.readerFont) === "serif");
      await screen.waitFor(() => {
        const style =
          screen.getByTestId("settings-font-specimen-text").getAttribute("data-style") ?? "";
        return style.includes('"serif"') && !style.includes("Georgia") ? true : null;
      });

      await screen.press(screen.getByTestId("settings-reader-font-mono"));
      await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.readerFont) === "mono");
      await screen.waitFor(() => {
        const style =
          screen.getByTestId("settings-font-specimen-text").getAttribute("data-style") ?? "";
        return style.includes("monospace") && !style.includes("Menlo") ? true : null;
      });
    } finally {
      MockPlatform.OS = previousOs;
    }
  });

  test("sync Stack route shows telemetry, dead-letter actions, pushes /settings/conflicts, and resolves conflicts", async () => {
    const emptySyncScreen = await renderMobileScreen(<SettingsSyncRoute />);
    activeScreen = emptySyncScreen;
    expect(emptySyncScreen.getByTestId("settings-deadletter-empty").textContent).toContain(
      enUS.mobile.settings.syncDeadLetterEmpty,
    );
    await emptySyncScreen.unmount();
    activeScreen = null;

    const syncScreen = await renderMobileScreen(<SettingsSyncRoute />, {
      seedDeadLetters: [DEAD_LETTER],
      seedOutboxRecords: [CONFLICT_RECORD],
    });
    activeScreen = syncScreen;

    expect(syncScreen.getByTestId("settings-sync-health-screen")).toBeTruthy();
    expect(modalCount(syncScreen)).toBe(0);

    const telemetry = syncScreen.getByTestId("settings-sync-telemetry-card");
    expect(telemetry.textContent).toContain(enUS.mobile.settings.networkStatusLabel);
    expect(telemetry.textContent).toContain(enUS.mobile.settings.networkOnline);
    expect(telemetry.textContent).toContain(enUS.mobile.offline.deadLetterSectionLabel);
    expect(syncScreen.getByTestId("settings-protocol-compatible").textContent).toContain(
      enUS.mobile.settings.protocolCompatible,
    );

    await syncScreen.waitFor(() => syncScreen.queryByText(enUS.mobile.offline.errorPermissionDenied));
    expect(syncScreen.queryByText("Scope denied write to archived space")).toBeNull();
    await syncScreen.press(syncScreen.getByTestId("mobile-dead-letter-details-toggle-mut_dl_settings_1"));
    expect(syncScreen.getByTestId("mobile-dead-letter-details-mut_dl_settings_1").textContent).toContain(
      "Scope denied write to archived space",
    );
    expect(syncScreen.getByText(enUS.mobile.offline.copyMarkdownBtn)).toBeTruthy();
    expect(syncScreen.getByText(enUS.mobile.offline.holdDiscardBtn)).toBeTruthy();

    await syncScreen.press(syncScreen.getByText(enUS.mobile.offline.copyMarkdownBtn));
    await syncScreen.waitFor(() =>
      useAppStore.getState().toasts.some((toast) => toast.message === enUS.common.copied),
    );
    await syncScreen.press(syncScreen.getByText(enUS.common.retry));
    await syncScreen.waitFor(() =>
      useAppStore.getState().toasts.some((toast) => toast.message === enUS.mobile.offline.retriedToast),
    );

    await syncScreen.press(syncScreen.getByTestId("settings-conflicts-row"));
    expect(syncScreen.routerCalls.some((c) => c.target === "/settings/conflicts")).toBe(true);
    await syncScreen.unmount();
    activeScreen = null;

    const conflictsScreen = await renderMobileScreen(<SettingsConflictsRoute />, {
      seedOutboxRecords: [CONFLICT_RECORD],
    });
    activeScreen = conflictsScreen;
    expect(conflictsScreen.getByTestId("settings-conflicts-screen")).toBeTruthy();
    expect(modalCount(conflictsScreen)).toBe(0);
    await conflictsScreen.waitFor(() =>
      conflictsScreen.getByAriaLabel(enUS.mobile.settings.conflictKeepLocal),
    );
    await conflictsScreen.press(conflictsScreen.getByAriaLabel(enUS.mobile.settings.conflictKeepLocal));
    const confirmSheet = await conflictsScreen.waitFor(() =>
      conflictsScreen.queryByTestId("conflict-resolve-confirm-sheet"),
    );
    expect(confirmSheet.textContent).toContain(enUS.mobile.settings.conflictKeepLocalDesc);
    await conflictsScreen.press(conflictsScreen.getByTestId("conflict-resolve-cancel-btn"));
    await conflictsScreen.waitFor(
      () => conflictsScreen.queryByTestId("conflict-resolve-confirm-sheet") === null,
    );
  });

  test("long-press clear cache resets local replica and search index inside sync Stack route", async () => {
    const screen = await renderMobileScreen(<SettingsSyncRoute />, {
      seedSqliteDocs: [
        {
          id: asDocumentId("doc_settings_cache_1"),
          title: "Cached Settings Doc",
          contentMarkdown: "Cache me until the long-press clears local replicas.",
        },
      ],
    });
    activeScreen = screen;

    const stores = await getActiveMobileSyncStores();
    expect(await stores.replicaStore.getEntity("document", "doc_settings_cache_1")).not.toBeNull();
    const refreshBefore = useAppStore.getState().webRefreshNonce;

    const clearButton = screen.getByAriaLabel(enUS.mobile.settings.holdClearCacheBtn);
    await dispatchPressIn(clearButton);
    await screen.waitFor(
      () =>
        useAppStore
          .getState()
          .toasts.some((toast) => toast.message === enUS.mobile.settings.cacheClearedToast) &&
        screen.queryByText(enUS.mobile.settings.cacheClearedToast) !== null,
      15_000,
    );
    expect(screen.queryByText(enUS.mobile.settings.cacheClearedToast)).toBeTruthy();
    await dispatchPressOut(clearButton);

    await screen.waitFor(async () => {
      const entity = await stores.replicaStore.getEntity("document", "doc_settings_cache_1");
      return entity === null ? true : null;
    }, 10_000);
    expect(useAppStore.getState().webRefreshNonce).toBeGreaterThan(refreshBefore);
  }, 20_000);

  test("workspace Stack route lists workspaces, pushes create-workspace route, and switches active workspace", async () => {
    const wsScreen = await renderMobileScreen(<SettingsWorkspaceRoute />);
    activeScreen = wsScreen;

    await wsScreen.waitFor(() => wsScreen.queryByTestId("settings-workspace-row-ws_team"));
    expect(wsScreen.getByTestId("settings-workspace-row-ws_main").textContent).toContain("Personal HQ");
    expect(wsScreen.getByTestId("settings-workspace-row-ws_main").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(wsScreen.getByTestId("settings-workspace-row-ws_team").textContent).toContain(
      "Enterprise Ops",
    );

    await wsScreen.press(wsScreen.getByTestId("settings-workspace-create-btn"));
    expect(wsScreen.routerCalls.some((c) => c.target === "/settings/create-workspace")).toBe(true);

    await wsScreen.press(wsScreen.getByTestId("settings-workspace-row-ws_team"));
    await wsScreen.waitFor(() => useAppStore.getState().activeWorkspaceId === "ws_team");
    expect(wsScreen.getByTestId("settings-workspace-row-ws_team").getAttribute("aria-selected")).toBe(
      "true",
    );
    await wsScreen.unmount();
    activeScreen = null;

    const createScreen = await renderMobileScreen(<SettingsCreateWorkspaceRoute />);
    activeScreen = createScreen;
    expect(createScreen.getByTestId("settings-create-workspace-screen")).toBeTruthy();
    expect(createScreen.getByTestId("settings-create-workspace-name-input")).toBeTruthy();
    expect(createScreen.getByTestId("settings-create-workspace-slug-input")).toBeTruthy();
    const submitBtn = createScreen.getByTestId("settings-create-workspace-submit-btn");
    expect(submitBtn.getAttribute("aria-disabled")).toBe("true");
    await createScreen.changeText(
      createScreen.getByTestId("settings-create-workspace-name-input") as HTMLInputElement,
      "Product Design",
    );
    expect(
      createScreen.getByTestId("settings-create-workspace-submit-btn").getAttribute("aria-disabled"),
    ).toBe("false");
    expect(modalCount(createScreen)).toBe(0);
  });

  test("section/page deep links forward to canonical Stack sub-routes without mounting Modal sheets", async () => {
    const cases: readonly {
      readonly params: Readonly<Record<string, string>>;
      readonly targetPath: string;
    }[] = [
      { params: { section: "appearance" }, targetPath: "/settings/appearance" },
      { params: { section: "reading" }, targetPath: "/settings/reading" },
      { params: { section: "workspace" }, targetPath: "/settings/workspace" },
      { params: { section: "sync" }, targetPath: "/settings/sync" },
      { params: { section: "deadletter" }, targetPath: "/settings/sync" },
      { params: { section: "conflicts" }, targetPath: "/settings/conflicts" },
      { params: { page: "reading" }, targetPath: "/settings/reading" },
    ];

    for (const entry of cases) {
      const screen = await renderMobileScreen(<NativeSettingsScreen />, {
        routeParams: entry.params,
      });
      activeScreen = screen;
      await screen.waitFor(() =>
        screen.routerCalls.some((call) => call.target === entry.targetPath) ? true : null,
      );
      expect(modalCount(screen)).toBe(0);
      await screen.unmount();
      activeScreen = null;
    }

    const fallbackScreen = await renderMobileScreen(<NativeSettingsScreen />, {
      routeParams: { section: "unknown-section" },
    });
    activeScreen = fallbackScreen;
    expect(fallbackScreen.getByTestId("settings-hub-screen")).toBeTruthy();
    expect(modalCount(fallbackScreen)).toBe(0);
    expect(fallbackScreen.routerCalls).toHaveLength(0);
    await fallbackScreen.unmount();
    activeScreen = null;

    const mounted = await renderMobileScreen(<NativeSettingsScreen />, { routeParams: {} });
    activeScreen = mounted;
    await act(async () => {
      setMockRouteParams({ section: "conflicts" });
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    });
    await mounted.waitFor(() =>
      mounted.routerCalls.some((call) => call.target === "/settings/conflicts") ? true : null,
    );
    expect(modalCount(mounted)).toBe(0);

    await act(async () => {
      setMockRouteParams({ page: "reading" });
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    });
    await mounted.waitFor(() =>
      mounted.routerCalls.some((call) => call.target === "/settings/reading") ? true : null,
    );
    expect(modalCount(mounted)).toBe(0);
  });

  test("hub renders groupedCanvas/elevatedSurface/surfaceRim, retires primitives/sheets/shell, and keeps all Stack route shells present", () => {
    const mobileRoot = resolve(import.meta.dir, "../../..");
    const retiredFiles = [
      "app/shell.tsx",
      "src/features/shell-modal/ShellInfoCard.tsx",
      "src/features/shell-modal/ShellOfflineSearchCard.tsx",
      "src/features/shell-modal/ShellSyncAndHapticsCards.tsx",
      "src/components/MobileShellPrimitives.tsx",
      "src/features/settings/SettingsHubPrimitives.tsx",
      "src/features/settings/AppearanceSettingsSheet.tsx",
      "src/features/settings/ReadingTypographySettingsSheet.tsx",
      "src/features/settings/WorkspaceSwitcherSheet.tsx",
      "src/features/settings/CreateWorkspaceSheet.tsx",
      "src/features/settings/SyncHealthSheet.tsx",
      "src/features/settings/ConflictResolutionSheet.tsx",
    ];
    for (const relativePath of retiredFiles) {
      expect(existsSync(join(mobileRoot, relativePath))).toBe(false);
    }

    const routeShells = [
      "app/settings.tsx",
      "app/settings/appearance.tsx",
      "app/settings/reading.tsx",
      "app/settings/workspace.tsx",
      "app/settings/create-workspace.tsx",
      "app/settings/sync.tsx",
      "app/settings/conflicts.tsx",
    ];
    for (const routeFile of routeShells) {
      const fullPath = join(mobileRoot, routeFile);
      expect(existsSync(fullPath)).toBe(true);
    }
  });

  test("hub renders groupedCanvas and elevated tokens cleanly without /shell navigation", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />);
    activeScreen = screen;

    const rootStyle = screen.getByTestId("settings-hub-screen").getAttribute("data-style") ?? "";
    expect(rootStyle).toContain("#F4F5F7");
    const rowGroupStyle =
      screen.getByTestId("settings-appearance-row").parentElement?.parentElement?.getAttribute("data-style") ?? "";
    expect(rowGroupStyle).toContain("#FFFFFF");
    expect(rowGroupStyle).toContain("rgba(15, 23, 42, 0.08)");
    expect(
      screen.routerCalls.some(
        (call) => typeof call.target === "string" && call.target.includes("/shell"),
      ),
    ).toBe(false);

    // MA7-09: telemetry card is not nested inside another bordered MobileCard.
    await screen.press(screen.getByTestId("settings-advanced-details-toggle"));
    const telemetryCard = await screen.waitFor(() =>
      screen.queryByTestId("settings-connection-telemetry-card"),
    );
    const advancedContent = screen.getByTestId("settings-advanced-details-content");
    expect(telemetryCard.parentElement).toBe(advancedContent);
  });

  test("clear cache routes via SyncEngine.rebuildReplicaOnly, surfaces protocol recheck errors, and handles failed workspace switch (MA2-10/12, MA6-18/23)", async () => {
    const rebuildSpy = spyOn(SyncEngine.prototype, "rebuildReplicaOnly");
    try {
      const syncScreen = await renderMobileScreen(<SettingsSyncRoute />);
      activeScreen = syncScreen;

      const clearButton = syncScreen.getByAriaLabel(enUS.mobile.settings.holdClearCacheBtn);
      await dispatchPressIn(clearButton);
      await syncScreen.waitFor(
        () =>
          useAppStore
            .getState()
            .toasts.some((toast) => toast.message === enUS.mobile.settings.cacheClearedToast),
        15_000,
      );
      await dispatchPressOut(clearButton);
      expect(rebuildSpy).toHaveBeenCalledTimes(1);
      await syncScreen.unmount();
      activeScreen = null;
    } finally {
      rebuildSpy.mockRestore();
    }

    // MA6-18: failed workspace switch surfaces error toast instead of silent no-op.
    const wsScreen = await renderMobileScreen(<SettingsWorkspaceRoute />);
    activeScreen = wsScreen;
    await wsScreen.waitFor(() => wsScreen.queryByTestId("settings-workspace-row-ws_team"), 10_000);
    const realFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (urlStr.includes("/api/v1/whoami")) {
          return new Response(
            JSON.stringify({ error: { code: "FORBIDDEN", message: "Workspace access denied" } }),
            { status: 403, headers: { "content-type": "application/json" } },
          );
        }
        return realFetch(input, init);
      }) as typeof globalThis.fetch;

      await wsScreen.press(wsScreen.getByTestId("settings-workspace-row-ws_team"));
      await wsScreen.waitFor(
        () => useAppStore.getState().toasts.some((toast) => toast.tone === "error"),
        10_000,
      );
      expect(useAppStore.getState().activeWorkspaceId).not.toBe("ws_team");
    } finally {
      globalThis.fetch = realFetch;
    }
    await wsScreen.unmount();
    activeScreen = null;

    // MA7-10: SettingsSubScreenShell renders groupedCanvas surface and bottom ScrollEdgeMask.
    const appearanceScreen = await renderMobileScreen(<SettingsAppearanceRoute />);
    activeScreen = appearanceScreen;
    expect(appearanceScreen.queryByTestId("scroll-edge-mask")).toBeTruthy();
    expect(appearanceScreen.getByTestId("settings-appearance-screen").getAttribute("data-style")).toContain(
      "#F4F5F7",
    );
  }, 20_000);

  test("SyncHealthContent handles protocol recheck errors and refuses clear cache while protocol-blocked (MA2-10/12)", async () => {
    const { SyncHealthContent } = await import("./SyncHealthContent.tsx");
    const { SyncEngineProvider } = await import("@inkade/sdk/react");
    const { MemoryOutboxStore, MemoryReplicaStore, SingleTabLeaderElector, createSdkSyncTransport } =
      await import("@inkade/sync-engine");
    const { InkadeClient } = await import("@inkade/sdk");

    const blockedReplica = new MemoryReplicaStore("ns_blocked_test");
    const blockedOutbox = new MemoryOutboxStore("ns_blocked_test");
    const blockedEngine = new SyncEngine({
      namespace: "ns_blocked_test",
      replicaStore: blockedReplica,
      outboxStore: blockedOutbox,
      transport: createSdkSyncTransport(
        new InkadeClient({
          baseUrl: "https://mock.inkade.test",
          token: "tok_mobile_test",
          fetch: globalThis.fetch,
        }),
      ),
      leaderElector: new SingleTabLeaderElector(),
      initialOnline: true,
      fallbackPullIntervalMs: 0,
      namespaceProtocolVersion: 2,
      uncommittedDrafts: [
        {
          documentId: asDocumentId("doc_d5_guard_mobile"),
          baseVersion: 1,
          protocolVersion: 2,
          incompatibleReason: "legacy_draft",
        },
      ],
    });
    await blockedEngine.start();
    const recheckSpy = spyOn(blockedEngine, "recheckProtocolCompatibility").mockRejectedValueOnce(
      new Error("Network request failed"),
    );
    const rebuildSpy = spyOn(blockedEngine, "rebuildReplicaOnly");

    try {
      const screen = await renderMobileScreen(
        <SyncEngineProvider
          engine={blockedEngine}
          outboxStore={blockedOutbox}
          replicaStore={blockedReplica}
        >
          <SyncHealthContent />
        </SyncEngineProvider>,
      );
      activeScreen = screen;

      // Pressing recheck when it throws surfaces localized networkUnreachableHint error toast.
      await screen.waitFor(() => screen.queryByTestId("mobile-protocol-recheck-btn"), 10_000);
      await screen.press(screen.getByTestId("mobile-protocol-recheck-btn"));
      await screen.waitFor(
        () =>
          useAppStore
            .getState()
            .toasts.some((toast) => toast.message === enUS.mobile.connect.networkUnreachableHint),
        10_000,
      );
      expect(recheckSpy).toHaveBeenCalledTimes(1);

      // Holding Clear Cache while protocolMismatchBlocked refuses to fake cacheClearedToast.
      const clearButton = screen.getByAriaLabel(enUS.mobile.settings.holdClearCacheBtn);
      await dispatchPressIn(clearButton);
      await screen.waitFor(
        () =>
          useAppStore
            .getState()
            .toasts.some((toast) => toast.message === enUS.mobile.offline.protocolBlockedNotice),
        15_000,
      );
      await dispatchPressOut(clearButton);
      expect(rebuildSpy).not.toHaveBeenCalled();
      expect(
        useAppStore
          .getState()
          .toasts.some((toast) => toast.message === enUS.mobile.settings.cacheClearedToast),
      ).toBe(false);
    } finally {
      recheckSpy.mockRestore();
      rebuildSpy.mockRestore();
      await blockedEngine.stop().catch(() => undefined);
    }
  }, 20_000);

  test("F4: SyncHealthContent distinguishes workspace_schema_regression from protocol_version_mismatch", async () => {
    const { SyncHealthContent } = await import("./SyncHealthContent.tsx");
    const { SyncEngineProvider } = await import("@inkade/sdk/react");
    const { MemoryOutboxStore, MemoryReplicaStore, SingleTabLeaderElector, createSdkSyncTransport } =
      await import("@inkade/sync-engine");
    const { InkadeClient } = await import("@inkade/sdk");

    const replica = new MemoryReplicaStore("ns_schema_reg_mobile");
    const outbox = new MemoryOutboxStore("ns_schema_reg_mobile");
    const engine = new SyncEngine({
      namespace: "ns_schema_reg_mobile",
      replicaStore: replica,
      outboxStore: outbox,
      transport: createSdkSyncTransport(
        new InkadeClient({
          baseUrl: "https://mock.inkade.test",
          token: "tok_mobile_test",
          fetch: globalThis.fetch,
        }),
      ),
      leaderElector: new SingleTabLeaderElector(),
      initialOnline: false,
      fallbackPullIntervalMs: 0,
    });
    const baseState = engine.getState();
    const stateSpy = spyOn(engine, "getState").mockReturnValue({
      ...baseState,
      protocolMismatchBlocked: true,
      blockedReason: "workspace_schema_regression",
      protocolMismatch: {
        blocked: true,
        expectedProtocolVersion: null,
        expectedWorkspaceSchemaVersion: 2,
        actualWorkspaceSchemaVersion: 1,
        primaryReason: "workspace_schema_regression",
        totalIncompatibleMutations: 0,
        totalIncompatibleConflicts: 0,
        totalUncommittedDrafts: 0,
        totalPendingBlobs: 0,
        namespaces: [],
        recoveryActions: [],
        needsDisposableReplicaReset: false,
      },
    });
    try {
      const screen = await renderMobileScreen(
        <SyncEngineProvider engine={engine} outboxStore={outbox} replicaStore={replica}>
          <SyncHealthContent />
        </SyncEngineProvider>,
      );
      activeScreen = screen;
      await screen.waitFor(() => screen.queryByTestId("mobile-protocol-mismatch-row"), 10_000);
      const schemaText = screen.getByTestId("mobile-protocol-mismatch-row").textContent ?? "";
      expect(schemaText).toContain(enUS.sync.protocolMismatchWorkspaceSchemaDesc);
      expect(schemaText).not.toContain(enUS.mobile.settings.protocolBlockedUnknownReason);
      expect(schemaText).not.toContain(enUS.sync.protocolReasonVersionMismatch);
    } finally {
      stateSpy.mockRestore();
      await engine.stop().catch(() => undefined);
    }
  }, 20_000);

  test("SyncHealthContent enforces mutual exclusion across protocol actions and retains discard error until closed", async () => {
    const { SyncHealthContent } = await import("./SyncHealthContent.tsx");
    const { SyncEngineProvider } = await import("@inkade/sdk/react");
    const { MemoryOutboxStore, MemoryReplicaStore, SingleTabLeaderElector, createSdkSyncTransport } =
      await import("@inkade/sync-engine");
    const { InkadeClient } = await import("@inkade/sdk");

    const replica = new MemoryReplicaStore("ns_mutex_mobile");
    const outbox = new MemoryOutboxStore("ns_mutex_mobile");
    const engine = new SyncEngine({
      namespace: "ns_mutex_mobile",
      replicaStore: replica,
      outboxStore: outbox,
      transport: createSdkSyncTransport(
        new InkadeClient({
          baseUrl: "https://mock.inkade.test",
          token: "tok_mobile_test",
          fetch: globalThis.fetch,
        }),
      ),
      leaderElector: new SingleTabLeaderElector(),
      initialOnline: true,
      fallbackPullIntervalMs: 0,
      namespaceProtocolVersion: 2,
      uncommittedDrafts: [
        {
          documentId: asDocumentId("doc_mutex_mobile"),
          baseVersion: 1,
          protocolVersion: 2,
          incompatibleReason: "legacy_draft",
        },
      ],
    });
    await engine.start();

    let resolveRecheck!: () => void;
    const recheckGate = new Promise<void>((resolve) => {
      resolveRecheck = resolve;
    });
    const recheckSpy = spyOn(engine, "recheckProtocolCompatibility").mockImplementation(async () => {
      await recheckGate;
      return engine.getState().protocolMismatch!;
    });
    const exportSpy = spyOn(engine, "exportAllNamespaceEscapeBundles");
    const discardSpy = spyOn(engine, "confirmDiscardProtocolMismatchAndResetReplica").mockRejectedValueOnce(
      new Error("quota exceeded"),
    );

    try {
      const screen = await renderMobileScreen(
        <SyncEngineProvider engine={engine} outboxStore={outbox} replicaStore={replica}>
          <SyncHealthContent />
        </SyncEngineProvider>,
      );
      activeScreen = screen;

      await screen.waitFor(() => screen.queryByTestId("mobile-protocol-recheck-btn"), 10_000);
      await screen.press(screen.getByTestId("mobile-protocol-recheck-btn"));

      // While rechecking, export and discard buttons are mutually disabled
      expect(screen.getByTestId("mobile-protocol-export-btn").getAttribute("aria-disabled")).toBe("true");
      expect(screen.getByTestId("mobile-protocol-discard-btn").getAttribute("aria-disabled")).toBe("true");
      await screen.press(screen.getByTestId("mobile-protocol-export-btn"));
      expect(exportSpy).not.toHaveBeenCalled();

      resolveRecheck();
      await screen.waitFor(
        () => screen.getByTestId("mobile-protocol-discard-btn").getAttribute("aria-disabled") !== "true",
        10_000,
      );

      // Open discard confirm, assert destructive copy, fail once -> confirm sheet stays open with error message
      await screen.press(screen.getByTestId("mobile-protocol-discard-btn"));
      await screen.waitFor(() => screen.queryByTestId("settings-protocol-discard-confirm"), 10_000);
      const confirmSheet = screen.getByTestId("settings-protocol-discard-confirm");
      expect(confirmSheet.textContent).toContain(enUS.settings.syncProtocolDiscardConfirmTitle);
      expect(confirmSheet.textContent).toContain(enUS.settings.syncProtocolDiscardConfirmDesc);
      expect(confirmSheet.textContent).not.toContain(enUS.sync.quotaOutboxProtectedHint);
      const confirmBtn = Array.from(confirmSheet.querySelectorAll<HTMLElement>("button")).find(
        (btn) => btn.textContent?.includes(enUS.settings.syncProtocolDiscardConfirmAction),
      );
      expect(confirmBtn).toBeTruthy();
      await screen.press(confirmBtn!);
      await screen.waitFor(() => discardSpy.mock.calls.length === 1, 10_000);
      await screen.waitFor(() => screen.queryByTestId("confirm-action-error"), 10_000);
      expect(screen.getByTestId("confirm-action-error").textContent).toContain(
        enUS.mobile.offline.errorStorageFull,
      );
      await screen.unmount();
      activeScreen = null;

      // Verify zh-CN destructive copy matches protocol discard semantics (never quotaOutboxProtectedHint).
      const zhScreen = await renderMobileScreen(
        <SyncEngineProvider engine={engine} outboxStore={outbox} replicaStore={replica}>
          <SyncHealthContent />
        </SyncEngineProvider>,
        { locale: "zh-CN" },
      );
      activeScreen = zhScreen;
      await zhScreen.waitFor(() => zhScreen.queryByTestId("mobile-protocol-discard-btn"), 10_000);
      expect(zhScreen.getByTestId("mobile-protocol-discard-btn").textContent).toContain(
        zhCN.settings.syncProtocolDiscardConfirmAction,
      );
      await zhScreen.press(zhScreen.getByTestId("mobile-protocol-discard-btn"));
      await zhScreen.waitFor(() => zhScreen.queryByTestId("settings-protocol-discard-confirm"), 10_000);
      const zhConfirmSheet = zhScreen.getByTestId("settings-protocol-discard-confirm");
      expect(zhConfirmSheet.textContent).toContain(zhCN.settings.syncProtocolDiscardConfirmTitle);
      expect(zhConfirmSheet.textContent).toContain(zhCN.settings.syncProtocolDiscardConfirmDesc);
      expect(zhConfirmSheet.textContent).not.toContain(zhCN.sync.quotaOutboxProtectedHint);
    } finally {
      recheckSpy.mockRestore();
      exportSpy.mockRestore();
      discardSpy.mockRestore();
      await engine.stop().catch(() => undefined);
    }
  }, 20_000);
});
