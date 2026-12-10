import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import { enUS } from "@inkade/i18n";
import type { DeadLetterRecord } from "@inkade/sync-engine";
import React from "react";
import { useAppStore } from "../../src/store/app-store.ts";
import { ensureRnModuleMocks } from "../../src/test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../src/test-utils/rn-screen-harness.tsx";

let NativeDocumentDetailScreen: React.ComponentType;
let CaptureModalScreen: React.ComponentType;
let MobileTasksScreen: React.ComponentType;
let MobileSearchScreen: React.ComponentType;
let NativeSettingsScreen: React.ComponentType;
let NativeShellModalScreen: React.ComponentType;

let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  NativeDocumentDetailScreen = (await import("../doc/[docId].tsx")).default;
  CaptureModalScreen = (await import("../capture.tsx")).default;
  MobileTasksScreen = (await import("../tasks.tsx")).default;
  MobileSearchScreen = (await import("../search.tsx")).default;
  NativeSettingsScreen = (await import("../settings.tsx")).default;
  NativeShellModalScreen = (await import("../shell.tsx")).default;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("Mobile native screens — Detail, Modals & Diagnostics (6/11)", () => {
  test("6. NativeDocumentDetailScreen renders chrome & canvas, toggles edit mode, and opens More + Revisions sheets", async () => {
    const screen = await renderMobileScreen(<NativeDocumentDetailScreen />, {
      routeParams: { docId: "doc_article_1" },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("mobile-document-detail-screen"));
    expect(screen.getByTestId("doc-read-header")).toBeTruthy();
    expect(screen.getByText("Mobile Architecture Blueprint")).toBeTruthy();

    const webViewHost = screen.getByTestId("doc-editor-canvas-webview");
    const webViewEl = webViewHost.querySelector("[data-uri]");
    expect(webViewEl?.getAttribute("data-uri")).toContain("/mobile-editor/doc_article_1");

    // Toggle into Edit mode and back to Read mode.
    await screen.press(screen.getByTestId("doc-header-edit-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-edit-header"));
    await screen.press(screen.getByTestId("doc-edit-done-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-read-header"));

    // Open More sheet -> navigate to Revisions sheet -> verify seeded snapshots render.
    await screen.press(screen.getByTestId("doc-header-more-btn"));
    const revisionsBtn = await screen.waitFor(() =>
      screen.queryByTestId("doc-more-revisions-btn"),
    );
    expect(screen.getByTestId("doc-more-sheet")).toBeTruthy();
    await screen.press(revisionsBtn);

    await screen.waitFor(() => screen.queryByTestId("doc-revisions-sheet"));
    await screen.waitFor(() => screen.queryByTestId("doc-revision-row-v2"));
    expect(screen.getByTestId("doc-revision-row-v1")).toBeTruthy();
  });

  test("7. CaptureModalScreen switches target (Daily / Inbox / Space), fills text, and submits capture", async () => {
    const screen = await renderMobileScreen(<CaptureModalScreen />);
    activeScreen = screen;

    expect(screen.getByTestId("capture-cancel-btn")).toBeTruthy();
    expect(screen.getByTestId("capture-dual-layer-dock")).toBeTruthy();

    // Switch target to Inbox -> inline title input appears; open Space picker & select Research.
    await screen.press(screen.getByTestId("capture-dock-target-inbox"));
    const titleInput = await screen.waitFor(() =>
      screen.queryByTestId("capture-inline-title-input"),
    ) as HTMLInputElement;

    await screen.press(screen.getByTestId("capture-dock-space-pill"));
    const researchChip = await screen.waitFor(() => screen.queryByText("Research"));
    const researchBtn = researchChip.closest("button") ?? researchChip;
    await screen.press(researchBtn);

    const bodyInput = screen.getByAriaLabel(enUS.mobile.capture.contentLabel) as HTMLTextAreaElement;
    await screen.changeText(titleInput, "Mobile Field Capture");
    await screen.changeText(bodyInput, "Captured insight from native modal #mobile");

    const submitBtn = screen.getByTestId("capture-submit-btn");
    expect((submitBtn as HTMLButtonElement).disabled).toBe(false);
    await screen.press(submitBtn);

    await screen.waitFor(() => screen.routerCalls.some((c) => c.method === "back"));
    const mutations = await screen.outboxStore.listMutations();
    expect(
      mutations.some((m) => m.op.kind === "document.create") ||
        screen.requests.some((r) => r.path === "/api/v1/sync/push"),
    ).toBe(true);
  });

  test("8. MobileTasksScreen renders seeded tasks grouped by bucket and triggers completion toggle", async () => {
    const screen = await renderMobileScreen(<MobileTasksScreen />);
    activeScreen = screen;

    expect(screen.getByTestId("tasks-header")).toBeTruthy();
    await screen.waitFor(() => screen.queryByText("Ship mobile component test suite"));
    expect(screen.getByText("Verify zero cross-test pollution")).toBeTruthy();

    // Toggle completion on the open task checkbox.
    const checkBtn = screen.getByAriaLabel(
      enUS.tasks.toggleTaskAria.replace("{{title}}", "Ship mobile component test suite"),
    );
    expect(checkBtn.getAttribute("aria-checked")).toBe("false");
    await screen.press(checkBtn);

    await screen.waitFor(() => {
      const updated = screen.getByAriaLabel(
        enUS.tasks.toggleTaskAria.replace("{{title}}", "Ship mobile component test suite"),
      );
      return updated.getAttribute("aria-checked") === "true";
    });
    const mutations = await screen.outboxStore.listMutations();
    expect(
      mutations.some((m) => m.op.kind === "outline.batch") ||
        screen.requests.some((r) => r.path === "/api/v1/sync/push"),
    ).toBe(true);
  });

  test("9. MobileSearchScreen types query and renders merged remote + local SQLite FTS5 search results", async () => {
    const screen = await renderMobileScreen(<MobileSearchScreen />, {
      seedSqliteDocs: [
        {
          id: asDocumentId("doc_local_fts_1"),
          title: "Offline SQLite FTS5 Guide",
          contentMarkdown: "Fulltext index works offline on mobile devices.",
        },
      ],
    });
    activeScreen = screen;

    const searchInput = screen.getByTestId("search-text-input") as HTMLInputElement;
    await screen.changeText(searchInput, "Architecture");
    await screen.waitFor(() => screen.queryByText("Mobile Architecture Blueprint"));
    expect(screen.requests.some((r) => r.path === "/api/v1/search")).toBe(true);

    // Query local FTS5 document and verify merged search hits include it.
    await screen.changeText(searchInput, "FTS5");
    await screen.waitFor(() => screen.queryByText("Offline SQLite FTS5 Guide"));

    // Clear search resets input.
    await screen.press(screen.getByTestId("search-clear-btn"));
    expect(searchInput.value).toBe("");
  });

  test("10. NativeSettingsScreen renders Appearance skins/accents, Workspace Switcher, Sync & Connection sections", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />);
    activeScreen = screen;

    expect(screen.getByTestId("settings-font-specimen-card")).toBeTruthy();
    expect(screen.getByTestId("settings-sync-telemetry-card")).toBeTruthy();
    expect(screen.getByTestId("settings-connection-telemetry-card")).toBeTruthy();
    expect(screen.getByText(enUS.mobile.settings.switchServerBtn)).toBeTruthy();

    // Workspace Switcher renders seeded workspaces.
    await screen.waitFor(() => screen.queryByTestId("settings-workspace-card"));
    expect(screen.getByTestId("settings-workspace-row-ws_main").textContent).toContain("Personal HQ");
    expect(screen.getByTestId("settings-workspace-row-ws_team").textContent).toContain("Enterprise Ops");

    // Select Sage accent chip and open Skin Picker sheet.
    const sageChip = screen.getByTestId("settings-accent-chip-sage");
    await screen.press(sageChip);
    await screen.waitFor(() => sageChip.getAttribute("aria-selected") === "true");

    const skinRowBtn = screen.getByAriaLabel(enUS.mobile.settings.skin);
    await screen.press(skinRowBtn);
    await screen.waitFor(() => screen.queryByText(enUS.settings.uiSkinLinear));

    // Switch active workspace to Enterprise Ops (`ws_team`).
    await screen.press(screen.getByTestId("settings-workspace-row-ws_team"));
    await screen.waitFor(() => useAppStore.getState().activeWorkspaceId === "ws_team");
  });

  test("11. NativeShellModalScreen renders diagnostics, offline FTS5 search, dead-letter queue, and haptics toggle", async () => {
    const deadLetter: DeadLetterRecord = {
      mutationId: "mut_dl_shell_1",
      clientId: "cli_mobile_test",
      clientSeq: 1,
      partitionKey: "doc:doc_conflict_1",
      dependsOn: [],
      op: {
        kind: "document.patch_meta",
        entityId: asDocumentId("doc_conflict_1"),
        patch: { title: "Blocked Offline Draft" },
      },
      errorCode: "FORBIDDEN",
      errorMessage: "Scope denied write to archived space",
      failedAt: "2026-12-08T09:10:00.000Z",
      retryable: false,
    };

    const screen = await renderMobileScreen(<NativeShellModalScreen />, {
      seedSqliteDocs: [
        {
          id: asDocumentId("doc_shell_fts"),
          spaceId: asSpaceId("spc_research"),
          title: "Airgap Diagnostics Handbook",
          contentMarkdown: "Run offline FTS5 diagnostics directly inside the native shell.",
        },
      ],
      seedDeadLetters: [deadLetter],
    });
    activeScreen = screen;

    // Connection diagnostics rows.
    expect(screen.getByText("https://mock.inkade.test")).toBeTruthy();
    expect(screen.getByText("Alice Mobile")).toBeTruthy();

    // Dead-letter queue renders failed mutation details + action controls.
    await screen.waitFor(() => screen.queryByText("Scope denied write to archived space"));
    expect(screen.getByText(enUS.mobile.offline.copyMarkdownBtn)).toBeTruthy();
    expect(screen.getByText(enUS.mobile.offline.holdDiscardBtn)).toBeTruthy();

    // Offline FTS5 search inside shell modal.
    const offlineSearchInput = screen.getByPlaceholder(enUS.mobile.shell.offlineSearchPlaceholder);
    await screen.changeText(offlineSearchInput, "Airgap");
    await screen.waitFor(() => screen.queryByText("Airgap Diagnostics Handbook"));

    // Haptics Switch toggles Zustand store cleanly.
    const hapticsSwitch = screen.container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(hapticsSwitch).not.toBeNull();
    expect(useAppStore.getState().hapticsEnabled).toBe(true);
    await screen.toggleSwitch(hapticsSwitch);
    await screen.waitFor(() => useAppStore.getState().hapticsEnabled === false);
  });
});

describe("Mobile standalone screens — connection guard & Android bottom safe-area shield", () => {
  afterEach(async () => {
    if (activeScreen) {
      await activeScreen.unmount();
      activeScreen = null;
    }
  });

  test("12. tasks, doc detail, search and settings redirect to /connect when unconfigured", async () => {
    const screens: ReadonlyArray<{ readonly name: string; readonly element: React.ReactElement }> = [
      { name: "tasks", element: <MobileTasksScreen /> },
      { name: "doc", element: <NativeDocumentDetailScreen /> },
      { name: "search", element: <MobileSearchScreen /> },
      { name: "settings", element: <NativeSettingsScreen /> },
    ];

    for (const entry of screens) {
      const screen = await renderMobileScreen(entry.element, { connected: false });
      activeScreen = screen;

      const redirect = screen.queryByTestId("expo-router-redirect");
      expect(redirect).not.toBeNull();
      expect(redirect!.getAttribute("data-href")).toBe("/connect");
      // The screen body must never be rendered while unconfigured.
      expect(screen.queryByTestId("tasks-header")).toBeNull();
      expect(screen.queryByTestId("settings-font-specimen-card")).toBeNull();
      expect(screen.queryByTestId("search-text-input")).toBeNull();

      await screen.unmount();
      activeScreen = null;
    }
  });

  test("13. settings keeps a connected screen and renders a smooth-dissolve bottom safe-area shield", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />);
    activeScreen = screen;

    expect(screen.queryByTestId("expo-router-redirect")).toBeNull();
    expect(screen.getByTestId("settings-font-specimen-card")).toBeTruthy();
    // react-native-safe-area-context mock reports bottom inset 34 (Android gesture nav pill).
    const shield = screen.getByTestId("settings-bottom-safe-shield");
    expect(shield).toBeTruthy();
    expect(shield.querySelector("linearGradient")).not.toBeNull();
    expect(shield.querySelectorAll("stop").length).toBeGreaterThanOrEqual(4);
  });
});
