import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { asDocumentId } from "@inkade/core";
import { enUS, getInkadeLocale, zhCN } from "@inkade/i18n";
import type { DeadLetterRecord, OutboxMutationRecord } from "@inkade/sync-engine";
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
import { READER_FONT_OPTIONS, SURFACE_OPTIONS } from "./settings-helpers.ts";

const MODAL_SELECTOR = '[data-rn-modal="true"]';
const SHEET_TEST_IDS = [
  "settings-appearance-sheet",
  "settings-reading-sheet",
  "settings-workspace-sheet",
  "settings-create-workspace-sheet",
  "settings-sync-health-sheet",
  "settings-conflicts-sheet",
  "settings-skin-sheet",
] as const;

let NativeSettingsScreen: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  NativeSettingsScreen = (await import("../../../app/settings.tsx")).default;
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

function visibleSheetIds(screen: RenderedMobileScreen): readonly string[] {
  return SHEET_TEST_IDS.filter((id) => screen.queryByTestId(id) !== null);
}

async function openSheet(screen: RenderedMobileScreen, triggerTestId: string, sheetTestId: string): Promise<void> {
  await screen.press(screen.getByTestId(triggerTestId));
  await screen.waitFor(() => screen.queryByTestId(sheetTestId));
}

async function closeTopSheet(screen: RenderedMobileScreen): Promise<void> {
  const closeButtons = Array.from(
    screen.container.querySelectorAll(`[aria-label="${enUS.mobile.common.close}"]`),
  );
  await screen.press(closeButtons[closeButtons.length - 1]!);
  await screen.waitFor(() => modalCount(screen) === 0);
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
};

describe("Wave 3 Settings Hub — grouped hub, sheet drills & i18n wiring", () => {
  test("renders live grouped summaries, haptics switch, language persistence and sign-out danger zone", async () => {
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
      `${enUS.settings.themeSystem} · ${enUS.settings.uiSkinInkade}`,
    );
    expect(screen.getByTestId("settings-reading-row").textContent).toContain(
      `${enUS.mobile.settings.readerFontSans} · ${enUS.mobile.settings.readerFontSizeBase}`,
    );
    expect(screen.getByTestId("settings-sync-health-row").textContent).toContain(
      enUS.mobile.settings.syncHealth,
    );

    const connectionCard = screen.getByTestId("settings-connection-telemetry-card");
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
    await screen.waitFor(() => screen.queryByText(enUS.mobile.common.keepHolding));
    await dispatchPressOut(logoutButton);
    expect(useAppStore.getState().connection.status).toBe("connected");

    await screen.press(screen.getByTestId("settings-language-zh-CN"));
    await screen.waitFor(() => getInkadeLocale() === "zh-CN");
    expect(readKvString(MOBILE_KV_KEYS.locale)).toBe("zh-CN");
    await screen.waitFor(() => screen.queryByText(zhCN.mobile.settings.groupAppearanceReading));
  });

  test("dark mono haptics switch keeps its off knob and track distinguishable", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />, { surfacePreference: "dark" });
    activeScreen = screen;

    const hapticsSwitch = screen.getByTestId("settings-haptics-switch") as HTMLInputElement;
    expect(hapticsSwitch.checked).toBe(true);
    await screen.toggleSwitch(hapticsSwitch);
    await screen.waitFor(() => useAppStore.getState().hapticsEnabled === false);

    expect(hapticsSwitch.getAttribute("data-thumb-color")).toBe("#A1A1AA");
    expect(hapticsSwitch.getAttribute("data-track-false")).toBe("#333742");
    expect(hapticsSwitch.getAttribute("data-ios-background-color")).toBe("#333742");
  });

  test("appearance sheet shows five surface previews, accent dots and chains to skin picker serially", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />);
    activeScreen = screen;

    await openSheet(screen, "settings-appearance-row", "settings-appearance-sheet");
    expect(modalCount(screen)).toBe(1);
    expect(visibleSheetIds(screen)).toEqual(["settings-appearance-sheet"]);

    for (const surface of SURFACE_OPTIONS) {
      expect(screen.getByTestId(`settings-surface-card-${surface}`)).toBeTruthy();
    }

    // The system preview must actually split into light/dark halves instead of painting one card.
    const systemLightHalf = screen.getByTestId("settings-surface-preview-system-light");
    const systemDarkHalf = screen.getByTestId("settings-surface-preview-system-dark");
    expect(systemLightHalf.getAttribute("data-style")).toContain("#faf9f6");
    expect(systemDarkHalf.getAttribute("data-style")).toContain("#18191c");
    expect(systemLightHalf.getAttribute("data-style")).not.toBe(
      systemDarkHalf.getAttribute("data-style"),
    );
    expect(screen.queryByTestId("settings-surface-preview-light-light")).toBeNull();

    await screen.press(screen.getByTestId("settings-surface-card-dark"));
    await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.surface) === "dark");
    expect(screen.getByTestId("settings-surface-card-dark").getAttribute("aria-selected")).toBe(
      "true",
    );

    const sageDot = screen.getByTestId("settings-accent-chip-sage");
    await screen.press(sageDot);
    await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.accent) === "sage");
    expect(sageDot.getAttribute("aria-selected")).toBe("true");

    await screen.press(screen.getByTestId("settings-skin-entry-row"));
    await screen.waitFor(() => screen.queryByTestId("settings-skin-sheet"));
    expect(screen.queryByTestId("settings-appearance-sheet")).toBeNull();
    expect(modalCount(screen)).toBe(1);
    expect(visibleSheetIds(screen)).toEqual(["settings-skin-sheet"]);
    await screen.waitFor(() => screen.queryByText(enUS.settings.uiSkinLinear));

    await screen.press(screen.getByAriaLabel(enUS.settings.uiSkinLinear));
    await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.uiSkin) === "linear");
    await screen.waitFor(() => modalCount(screen) === 0);
  });

  test("selected surface badge renders on the card corner outside the clipped device preview", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />);
    activeScreen = screen;

    await openSheet(screen, "settings-appearance-row", "settings-appearance-sheet");

    const systemCard = screen.getByTestId("settings-surface-card-system");
    const systemBadge = screen.getByTestId("settings-surface-selected-badge-system");
    expect(systemCard.getAttribute("data-style")).toContain('"position":"relative"');
    expect(systemBadge.parentElement).toBe(systemCard);
    const badgeStyle = JSON.parse(systemBadge.getAttribute("data-style") ?? "{}") as Record<
      string,
      unknown
    >;
    expect(badgeStyle.position).toBe("absolute");
    expect(badgeStyle.top).toBe(6);
    expect(badgeStyle.right).toBe(6);
    expect(screen.queryByTestId("settings-surface-selected-badge-dark")).toBeNull();
    expect(screen.getByTestId("settings-surface-preview-system-light")).toBeTruthy();
    expect(screen.getByTestId("settings-surface-preview-system-dark")).toBeTruthy();

    await screen.press(screen.getByTestId("settings-surface-card-dark"));
    await screen.waitFor(() => screen.queryByTestId("settings-surface-selected-badge-dark"));
    expect(screen.queryByTestId("settings-surface-selected-badge-system")).toBeNull();
    expect(screen.getByTestId("settings-surface-selected-badge-dark").parentElement).toBe(
      screen.getByTestId("settings-surface-card-dark"),
    );
  });

  test("accent options render as a 2x2 grid of horizontal capsules with complete labels", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />, { locale: "zh-CN" });
    activeScreen = screen;

    await openSheet(screen, "settings-appearance-row", "settings-appearance-sheet");

    const accents = ["mono", "indigo", "sage", "terracotta"] as const;
    const chips = accents.map((accent) => screen.getByTestId(`settings-accent-chip-${accent}`));
    const firstChip = chips[0];
    if (!firstChip) throw new Error("Expected accent chips to render");
    const grid = firstChip.parentElement;
    expect(grid).toBeTruthy();
    for (const chip of chips) {
      expect(chip.parentElement).toBe(grid);
    }
    const gridStyle = JSON.parse(grid?.getAttribute("data-style") ?? "{}") as Record<
      string,
      unknown
    >;
    expect(gridStyle.flexDirection).toBe("row");
    expect(gridStyle.flexWrap).toBe("wrap");
    expect(gridStyle.gap).toBe(8);
    expect(gridStyle.backgroundColor).toBeUndefined();

    for (const chip of chips) {
      const chipStyle = JSON.parse(chip.getAttribute("data-style") ?? "{}") as Record<
        string,
        unknown
      >;
      expect(chipStyle.width).toBe("48.5%");
      expect(chipStyle.minHeight).toBe(52);
      expect(chipStyle.paddingHorizontal).toBe(12);
      expect(chipStyle.flexDirection).toBe("row");
      expect(chipStyle.alignItems).toBe("center");
      expect(chipStyle.gap).toBe(10);
      expect(chipStyle.borderWidth).toBe(1.5);
      expect(chip.getAttribute("role")).toBe("button");
      expect(chip.getAttribute("aria-label")).toBeTruthy();
    }

    expect(screen.getByTestId("settings-accent-chip-mono").textContent).toBe(
      zhCN.settings.accentMono,
    );
    expect(screen.getByTestId("settings-accent-chip-terracotta").textContent).toBe(
      zhCN.settings.accentTerracotta,
    );
    const accentLabel = screen.getByTestId("settings-accent-chip-terracotta").querySelector("span");
    const accentLabelStyle = JSON.parse(accentLabel?.getAttribute("data-style") ?? "{}") as Record<
      string,
      unknown
    >;
    expect(accentLabelStyle.flex).toBe(1);

    const selectedSurfaceStyle = JSON.parse(
      screen.getByTestId("settings-surface-card-system").getAttribute("data-style") ?? "{}",
    ) as Record<string, unknown>;
    const selectedChipStyle = JSON.parse(
      screen.getByTestId("settings-accent-chip-mono").getAttribute("data-style") ?? "{}",
    ) as Record<string, unknown>;
    const unselectedChipStyle = JSON.parse(
      screen.getByTestId("settings-accent-chip-sage").getAttribute("data-style") ?? "{}",
    ) as Record<string, unknown>;
    expect(screen.getByTestId("settings-accent-chip-mono").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(selectedChipStyle.backgroundColor).toBe(selectedSurfaceStyle.backgroundColor);
    expect(selectedChipStyle.borderColor).toBe(selectedSurfaceStyle.borderColor);
    expect(unselectedChipStyle.backgroundColor).not.toBe(selectedSurfaceStyle.backgroundColor);
    expect(unselectedChipStyle.borderColor).not.toBe(selectedSurfaceStyle.borderColor);
  });

  test("reading typography sheet switches sans/serif/mono, font size and paper with live specimen", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />);
    activeScreen = screen;

    await openSheet(screen, "settings-reading-row", "settings-reading-sheet");
    expect(modalCount(screen)).toBe(1);
    for (const font of READER_FONT_OPTIONS) {
      expect(screen.getByTestId(`settings-reader-font-${font}`)).toBeTruthy();
    }
    expect(screen.getByTestId("settings-font-specimen-card").textContent).toContain(
      enUS.mobile.settings.typographySample,
    );

    await screen.press(screen.getByTestId("settings-reader-font-serif"));
    await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.readerFont) === "serif");
    expect(screen.getByTestId("settings-reader-font-serif").getAttribute("aria-selected")).toBe(
      "true",
    );
    await screen.waitFor(() =>
      screen.getByTestId("settings-font-specimen-text").getAttribute("data-style")?.includes("Georgia")
        ? true
        : null,
    );

    await screen.press(screen.getByTestId("settings-reader-font-mono"));
    await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.readerFont) === "mono");
    await screen.waitFor(() =>
      screen.getByTestId("settings-font-specimen-text").getAttribute("data-style")?.includes("Menlo")
        ? true
        : null,
    );

    await screen.press(screen.getByTestId("settings-reader-font-sans"));
    await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.readerFont) === "sans");

    await screen.press(screen.getByTestId("settings-font-size-lg"));
    await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.readerFontSize) === "lg");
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
      const screen = await renderMobileScreen(<NativeSettingsScreen />);
      activeScreen = screen;

      await openSheet(screen, "settings-reading-row", "settings-reading-sheet");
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

  test("sync health shows telemetry, wires dead-letter actions and drills into conflicts serially", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />, {
      seedDeadLetters: [DEAD_LETTER],
      seedOutboxRecords: [CONFLICT_RECORD],
    });
    activeScreen = screen;

    await openSheet(screen, "settings-sync-health-row", "settings-sync-health-sheet");
    expect(modalCount(screen)).toBe(1);

    const telemetry = screen.getByTestId("settings-sync-telemetry-card");
    expect(telemetry.textContent).toContain(enUS.mobile.settings.networkStatusLabel);
    expect(telemetry.textContent).toContain(enUS.mobile.settings.networkOnline);
    expect(telemetry.textContent).toContain(enUS.mobile.offline.deadLetterSectionLabel);
    expect(screen.getByTestId("settings-protocol-compatible").textContent).toContain(
      enUS.mobile.settings.protocolCompatible,
    );

    await screen.waitFor(() =>
      screen.queryByText("Scope denied write to archived space"),
    );
    expect(screen.getByText(enUS.mobile.offline.copyMarkdownBtn)).toBeTruthy();
    expect(screen.getByText(enUS.mobile.offline.holdDiscardBtn)).toBeTruthy();

    await screen.press(screen.getByText(enUS.mobile.offline.copyMarkdownBtn));
    await screen.waitFor(() =>
      useAppStore.getState().toasts.some((toast) => toast.message === enUS.common.copied),
    );

    await screen.press(screen.getByText(enUS.common.retry));
    await screen.waitFor(() =>
      useAppStore
        .getState()
        .toasts.some((toast) => toast.message === enUS.mobile.offline.retriedToast),
    );

    await screen.press(screen.getByTestId("settings-conflicts-row"));
    await screen.waitFor(() => screen.queryByTestId("settings-conflicts-sheet"));
    expect(screen.queryByTestId("settings-sync-health-sheet")).toBeNull();
    expect(modalCount(screen)).toBe(1);
    expect(visibleSheetIds(screen)).toEqual(["settings-conflicts-sheet"]);
    await screen.waitFor(() => screen.getByAriaLabel(enUS.mobile.settings.conflictKeepLocal));
  });

  test("long-press clear cache resets local replica and search index inside sync health", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />, {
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

    await openSheet(screen, "settings-sync-health-row", "settings-sync-health-sheet");
    const clearButton = screen.getByAriaLabel(enUS.mobile.settings.holdClearCacheBtn);
    await dispatchPressIn(clearButton);
    await screen.waitFor(
      () =>
        useAppStore
          .getState()
          .toasts.some((toast) => toast.message === enUS.mobile.settings.cacheClearedToast),
      5_000,
    );
    await dispatchPressOut(clearButton);

    await screen.waitFor(async () => {
      const entity = await stores.replicaStore.getEntity("document", "doc_settings_cache_1");
      return entity === null ? true : null;
    });
    expect(useAppStore.getState().webRefreshNonce).toBeGreaterThan(refreshBefore);
    expect(screen.queryByText(enUS.mobile.settings.cacheClearedToast)).toBeTruthy();
  });

  test("workspace switcher lists workspaces, chains to create sheet serially and switches active workspace", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />);
    activeScreen = screen;

    await openSheet(screen, "settings-workspace-header-card", "settings-workspace-sheet");
    await screen.waitFor(() => screen.queryByTestId("settings-workspace-row-ws_team"));
    expect(screen.getByTestId("settings-workspace-row-ws_main").textContent).toContain("Personal HQ");
    expect(screen.getByTestId("settings-workspace-row-ws_team").textContent).toContain(
      "Enterprise Ops",
    );

    await screen.press(screen.getByTestId("settings-workspace-create-btn"));
    await screen.waitFor(() => screen.queryByTestId("settings-create-workspace-sheet"));
    expect(screen.queryByTestId("settings-workspace-sheet")).toBeNull();
    expect(modalCount(screen)).toBe(1);
    expect(visibleSheetIds(screen)).toEqual(["settings-create-workspace-sheet"]);
    await closeTopSheet(screen);

    await openSheet(screen, "settings-workspace-header-card", "settings-workspace-sheet");
    await screen.waitFor(() => screen.queryByTestId("settings-workspace-row-ws_team"));
    await screen.press(screen.getByTestId("settings-workspace-row-ws_team"));
    await screen.waitFor(() => useAppStore.getState().activeWorkspaceId === "ws_team");
  });

  test("section/page deep links mount exactly one serial sheet at a time", async () => {
    const cases: readonly {
      readonly params: Readonly<Record<string, string>>;
      readonly sheetId: (typeof SHEET_TEST_IDS)[number];
    }[] = [
      { params: { section: "appearance" }, sheetId: "settings-appearance-sheet" },
      { params: { section: "reading" }, sheetId: "settings-reading-sheet" },
      { params: { section: "workspace" }, sheetId: "settings-workspace-sheet" },
      { params: { section: "sync" }, sheetId: "settings-sync-health-sheet" },
      { params: { section: "deadletter" }, sheetId: "settings-sync-health-sheet" },
      { params: { section: "conflicts" }, sheetId: "settings-conflicts-sheet" },
      { params: { page: "reading" }, sheetId: "settings-reading-sheet" },
    ];

    for (const entry of cases) {
      const screen = await renderMobileScreen(<NativeSettingsScreen />, {
        routeParams: entry.params,
      });
      activeScreen = screen;
      await screen.waitFor(() => screen.queryByTestId(entry.sheetId));
      expect(modalCount(screen)).toBe(1);
      expect(visibleSheetIds(screen)).toEqual([entry.sheetId]);
      await screen.unmount();
      activeScreen = null;
    }

    const fallbackScreen = await renderMobileScreen(<NativeSettingsScreen />, {
      routeParams: { section: "unknown-section" },
    });
    activeScreen = fallbackScreen;
    expect(fallbackScreen.getByTestId("settings-hub-screen")).toBeTruthy();
    expect(modalCount(fallbackScreen)).toBe(0);
    expect(visibleSheetIds(fallbackScreen)).toEqual([]);
  });

  test("already-mounted settings route opens a newly deep-linked section exactly once", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />, { routeParams: {} });
    activeScreen = screen;
    expect(modalCount(screen)).toBe(0);

    await act(async () => {
      setMockRouteParams({ section: "conflicts" });
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    });
    await screen.waitFor(() => screen.queryByTestId("settings-conflicts-sheet"));
    expect(visibleSheetIds(screen)).toEqual(["settings-conflicts-sheet"]);

    await closeTopSheet(screen);
    expect(modalCount(screen)).toBe(0);
    expect(screen.queryByTestId("settings-conflicts-sheet")).toBeNull();

    await act(async () => {
      setMockRouteParams({ page: "reading" });
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    });
    await screen.waitFor(() => screen.queryByTestId("settings-reading-sheet"));
    expect(visibleSheetIds(screen)).toEqual(["settings-reading-sheet"]);
  });

  test("hub renders groupedCanvas/elevatedSurface/surfaceRim and retires all legacy /shell files and routes", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />);
    activeScreen = screen;

    const rootStyle = screen.getByTestId("settings-hub-screen").getAttribute("data-style") ?? "";
    expect(rootStyle).toContain("#F4F5F7");
    const cardStyle =
      screen.getByTestId("settings-appearance-row").parentElement?.getAttribute("data-style") ?? "";
    expect(cardStyle).toContain("#FFFFFF");
    expect(cardStyle).toContain("rgba(15, 23, 42, 0.08)");
    expect(
      screen.routerCalls.some(
        (call) => typeof call.target === "string" && call.target.includes("/shell"),
      ),
    ).toBe(false);

    const mobileRoot = resolve(import.meta.dir, "../../..");
    const retiredShellFiles = [
      "app/shell.tsx",
      "src/features/shell-modal/ShellInfoCard.tsx",
      "src/features/shell-modal/ShellOfflineSearchCard.tsx",
      "src/features/shell-modal/ShellSyncAndHapticsCards.tsx",
      "src/components/MobileShellPrimitives.tsx",
    ];
    for (const relativePath of retiredShellFiles) {
      expect(existsSync(join(mobileRoot, relativePath))).toBe(false);
    }
  });
});
