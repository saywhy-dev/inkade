import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useNavigate,
} from "@tanstack/react-router";
import type React from "react";
import { act, useState } from "react";
import type { SettingsSectionId } from "../../pages/settings/types.ts";
import { parseSuperCommandQuery } from "../../features/shell/super-command-parser.ts";
import {
  WORKSPACE_NAV_ITEMS,
  WORKSPACE_SHORTCUT_SPECS,
} from "../../features/shell/workspace-commands.ts";
import { SETTINGS_SECTION_REGISTRY } from "../../pages/settings/registry.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { useCommandPaletteActions } from "../command-palette/useCommandPaletteActions.tsx";
import { GlobalShortcutsDialog } from "../GlobalShortcutsDialog.tsx";
import { SettingsModal } from "../SettingsModal.tsx";
import { ShellShortcutsBridge } from "./ShellShortcutsBridge.tsx";

describe("workspace navigation & command registry integration", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("projects WORKSPACE_SHORTCUT_SPECS chords into GlobalShortcutsDialog and filters cleanly", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(<GlobalShortcutsDialog onOpenChange={() => {}} open />, {
      container: harness.container,
    });

    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector('[role="dialog"]'),
        { label: "shortcuts dialog" },
      );

      for (const spec of WORKSPACE_SHORTCUT_SPECS) {
        if (spec.surfaceGroup === "global" && spec.id !== "esc-settings") {
          for (const keyPart of spec.keys) {
            expect(dialog.textContent).toContain(keyPart);
          }
        }
      }

      const input = dialog.querySelector("input");
      expect(input).not.toBeNull();
      act(() => {
        if (!input) return;
        const descriptor = Object.getOwnPropertyDescriptor(
          harness!.window.HTMLInputElement.prototype,
          "value",
        );
        descriptor?.set?.call(input, "⌘⇧J");
        input.dispatchEvent(new harness!.window.Event("input", { bubbles: true }));
      });
      await waitForCondition(() => dialog.textContent?.includes("⌘") && !dialog.textContent?.includes("Spaces") ? dialog : null, {
        label: "filtered shortcuts",
      });
    } finally {
      await handle.unmount();
    }
  });

  it("dispatches WORKSPACE_NAV_ITEMS chords and ? shortcuts through a single tinykeys bridge", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const navigated: string[] = [];
    const triggered: string[] = [];

    const handle = await renderWithApp(
      <ShellShortcutsBridge
        enableWorkspaceTabs={false}
        hideQuickCapture={false}
        isDesktop
        isSettingsRoute={false}
        onNavigate={(to) => navigated.push(to)}
        onNavigateRawPath={(raw) => navigated.push(raw)}
        onOpenQuickCapture={() => triggered.push("quick-capture")}
        onOpenShortcuts={() => triggered.push("shortcuts")}
        onSetSidebarCollapsed={() => triggered.push("sidebar")}
        onToggleCommandPalette={() => triggered.push("palette")}
        onToggleRightRail={(kind) => triggered.push(`rail:${kind}`)}
        onToggleSettingsModal={() => triggered.push("settings")}
        pathname="/inbox"
        searchStr=""
        sidebarCollapsed={false}
      />,
      { container: harness.container },
    );

    try {
      act(() => {
        harness!.window.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "g", bubbles: true }),
        );
        harness!.window.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "t", bubbles: true }),
        );
        harness!.window.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "?", bubbles: true }),
        );
        harness!.window.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "c", bubbles: true }),
        );
      });

      expect(navigated).toContain("/threads");
      expect(triggered).toEqual(["shortcuts", "quick-capture"]);

      // Editable targets ignore non-modifier global chords.
      const input = harness.document.createElement("input");
      harness.document.body.appendChild(input);
      input.focus();
      act(() => {
        input.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "c", bubbles: true }),
        );
      });
      expect(triggered).toEqual(["shortcuts", "quick-capture"]);
    } finally {
      await handle.unmount();
    }
  });

  it("subscribes useCommandPaletteActions to all WORKSPACE_NAV_ITEMS and all 15 SETTINGS_SECTION_REGISTRY entries", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let capturedActionIds: string[] = [];
    let navigateCalls = 0;

    function ActionsHarness(): React.ReactElement {
      const { t } = useInkadeTranslation();
      const navigate = useNavigate();
      const wrappedNavigate = ((...args: Parameters<typeof navigate>) => {
        navigateCalls += 1;
        return navigate(...args);
      }) as typeof navigate;

      const { actions } = useCommandPaletteActions({
        t,
        navigate: wrappedNavigate,
        pathname: "/daily",
        effectiveTheme: "light",
        onToggleTheme: () => {},
        onNewDocument: () => {},
        onQuickCapture: () => {},
        onOpenAskDrawer: () => {},
        onRequestDailySerendipity: () => {},
        todoQuickAddText: null,
        detectedClipUrl: null,
        parsedLive: parseSuperCommandQuery("", "2026-12-06"),
        defaultArticleSpace: makeTestSpace({ id: "spc_default" as never, name: "Default" }),
        activeSpaces: [makeTestSpace({ id: "spc_default" as never, name: "Default" })],
        waitingBindings: [],
        docById: new Map(),
        searchIsFetching: false,
        filteredSearchHitsCount: 0,
        filteredRecentDocsCount: 0,
        onCreateTodo: () => {},
        onCreateArticle: () => {},
        onExportZip: async () => {},
      });

      capturedActionIds = actions.map((a) => a.id);
      return <div data-count={String(actions.length)} />;
    }

    const rootRoute = createRootRoute({
      component: () => (
        <>
          <ActionsHarness />
          <Outlet />
        </>
      ),
    });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/daily"] }),
    });

    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });

    try {
      await waitForCondition(
        () => (capturedActionIds.length > 0 ? true : null),
        { label: "command actions populated" },
      );

      for (const navItem of WORKSPACE_NAV_ITEMS) {
        if (navItem.inCommandPalette) {
          expect(capturedActionIds).toContain(`go-${navItem.id}`);
        }
      }

      for (const section of SETTINGS_SECTION_REGISTRY) {
        expect(capturedActionIds).toContain(`go-settings-${section.id}`);
      }
      expect(SETTINGS_SECTION_REGISTRY.length).toBe(15);
      expect(capturedActionIds).toContain("go-settings-workspace");
      expect(capturedActionIds).toContain("go-settings-rag");
      expect(capturedActionIds).toContain("go-settings-sync");
      expect(capturedActionIds).toContain("go-settings-backup");
      expect(capturedActionIds).toContain("go-settings-account");
      expect(navigateCalls).toBe(0);
    } finally {
      await handle.unmount();
    }
  });

  it("resets SettingsModal active section on close without a redundant open useEffect", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let closedByOnChange = false;
    let triggerReopen: ((section: SettingsSectionId) => void) | null = null;

    function ModalTestHost(): React.ReactElement {
      const [modalState, setModalState] = useState<{
        readonly open: boolean;
        readonly section: SettingsSectionId;
      }>({ open: true, section: "appearance" });

      triggerReopen = (section) => setModalState({ open: true, section });

      return (
        <SettingsModal
          initialSection={modalState.section}
          onOpenChange={(next) => {
            if (!next) closedByOnChange = true;
            setModalState((prev) => ({ ...prev, open: next }));
          }}
          open={modalState.open}
        />
      );
    }

    const rootRoute = createRootRoute({
      component: ModalTestHost,
    });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/daily"] }),
    });
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });

    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector('[role="dialog"]'),
        { label: "SettingsModal initial appearance section" },
      );

      // Select another section while open (`shortcuts`: "Interaction & Motion"), verify selection switches inside modal.
      const shortcutsBtn = await waitForCondition(
        () =>
          Array.from(dialog.querySelectorAll("button")).find((btn) =>
            btn.textContent?.includes("Interaction & Motion"),
          ) ?? null,
        { label: "Interaction & Motion section nav button" },
      );
      act(() => {
        shortcutsBtn.click();
      });
      await waitForCondition(
        () => (dialog.textContent?.includes("Sidebar Edge Hover-Peek") ? true : null),
        { label: "Interaction & Motion section rendered inside modal" },
      );

      // Close via modal close button (triggers handleOpenChange(false) -> resets selectedSection).
      const closeBtn = dialog.querySelector<HTMLButtonElement>('[aria-label="Close settings"]');
      expect(closeBtn).not.toBeNull();
      act(() => {
        closeBtn?.click();
      });
      expect(closedByOnChange).toBe(true);

      // Reopen with `initialSection="appearance"` and verify it opens cleanly on Appearance & Theme.
      act(() => {
        triggerReopen?.("appearance");
      });
      await waitForCondition(
        () =>
          harness!.document.body
            .querySelector('[role="dialog"]')
            ?.textContent?.includes("Surface Theme") ||
          harness!.document.body
            .querySelector('[role="dialog"]')
            ?.textContent?.includes("Appearance & Theme")
            ? true
            : null,
        { label: "SettingsModal reset cleanly to appearance section after reopen" },
      );
    } finally {
      await handle.unmount();
    }
  });
});
