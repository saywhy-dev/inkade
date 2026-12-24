import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { inkadeI18n, initInkadeI18n, setInkadeLocale, useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useNavigate,
} from "@tanstack/react-router";
import type React from "react";
import { act } from "react";
import { formatAppHotkeyChord } from "../../features/shell/app-hotkeys.ts";
import { parseSuperCommandQuery } from "../../features/shell/super-command-parser.ts";
import { WORKSPACE_NAV_ITEMS } from "../../features/shell/workspace-commands.ts";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  buildCommandNavAction,
  buildContextualCommandActions,
  buildPersonalPreferenceCommandActions,
} from "./command-action-builders.tsx";
import type { CommandPaletteAction } from "./CommandPalette.tsx";
import { buildCommandPaletteGroups } from "./command-helpers.ts";
import { useCommandPaletteActions } from "./useCommandPaletteActions.tsx";

describe("command palette settings, preferences & language actions", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    setInkadeLocale("en-US");
    useWorkspaceShellStore.setState({ settingsModalOpen: false, settingsModalSection: "general" });
    harness?.cleanup();
    harness = null;
  });

  it("maps go-settings cleanly to /settings without claiming ⌘, and builds open-preferences + switch-language", () => {
    initInkadeI18n("en-US");
    const enT = inkadeI18n.getFixedT("en-US");
    const zhT = inkadeI18n.getFixedT("zh-CN");
    const settingsSpec = WORKSPACE_NAV_ITEMS.find((item) => item.id === "settings");
    if (!settingsSpec) throw new Error("Expected settings nav spec");

    const navigatedTo: string[] = [];
    const navFn = ((opts: { readonly to: string }) => {
      navigatedTo.push(opts.to);
      return Promise.resolve();
    }) as Parameters<typeof buildCommandNavAction>[2];

    const goSettingsEn = buildCommandNavAction(settingsSpec, enT, navFn);
    expect(goSettingsEn.id).toBe("go-settings");
    expect(goSettingsEn.label).toBe("Open Settings");
    expect(goSettingsEn.description).toBe("Manage workspace, Spaces, AI access, data, and security");
    expect(goSettingsEn.shortcut).toBeUndefined();
    goSettingsEn.onSelect();
    expect(navigatedTo).toEqual(["/settings"]);

    const goSettingsZh = buildCommandNavAction(settingsSpec, zhT, navFn);
    expect(goSettingsZh.label).toBe("打开设置");
    expect(goSettingsZh.description).toBe("管理工作区、空间、AI 接入、数据与安全");

    let prefsOpened = 0;
    let languageSwitched = 0;
    const prefActionsEn = buildPersonalPreferenceCommandActions({
      t: enT,
      resolveShortcut: (id) => formatAppHotkeyChord(id, { platform: "mac" }),
      onOpenPreferences: () => {
        prefsOpened += 1;
      },
      onSwitchLanguage: () => {
        languageSwitched += 1;
      },
    });
    expect(prefActionsEn.map((a) => a.id)).toEqual(["open-preferences", "switch-language"]);
    expect(prefActionsEn[0]?.label).toBe("Open Preferences");
    expect(prefActionsEn[0]?.description).toBe("Appearance, language, and personal defaults");
    expect(prefActionsEn[0]?.shortcut).toBe("⌘,");
    expect(prefActionsEn[1]?.label).toBe("Switch Language");
    expect(prefActionsEn[1]?.description).toBe("Toggle the interface between Chinese and English");

    prefActionsEn[0]?.onSelect();
    prefActionsEn[1]?.onSelect();
    expect(prefsOpened).toBe(1);
    expect(languageSwitched).toBe(1);

    const groups = buildCommandPaletteGroups({
      isCommandMode: false,
      normalizedFilter: "preferences",
      urlClipAction: null,
      extraGroups: [],
      searchHits: [],
      recentDocuments: [],
      bypassDocumentFilter: true,
      actions: prefActionsEn,
      untitledLabel: "Untitled",
      labels: {
        groupUrlClip: "URL Clip",
        groupRecentDocs: "Recent Documents",
        groupQuickActions: "Quick Actions",
        entityGroup: (entityType: string) => (entityType === "document" ? "Notes" : entityType),
      },
    });
    expect(groups[0]?.items.map((item) => item.id)).toContain("action:open-preferences");
  });

  it("wires useCommandPaletteActions open-preferences to SettingsModal general and switch-language to live locale toggle", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let currentActions: CommandPaletteAction[] = [];
    let currentLocale = "";

    function ActionsProbe(): React.ReactElement {
      const { t } = useInkadeTranslation();
      const { locale } = useInkadeLocale();
      const navigate = useNavigate();
      currentLocale = locale;
      const { actions } = useCommandPaletteActions({
        t,
        navigate,
        pathname: "/daily",
        effectiveTheme: "light",
        onToggleTheme: () => {},
        onNewDocument: () => {},
        onQuickCapture: () => {},
        onExportContextPack: () => {},
        onRequestDailySerendipity: () => {},
        todoQuickAddText: null,
        detectedClipUrl: null,
        parsedLive: parseSuperCommandQuery("", "2026-12-06"),
        defaultArticleSpace: makeTestSpace({ id: asSpaceId("spc_default"), name: "Default" }),
        activeSpaces: [makeTestSpace({ id: asSpaceId("spc_default"), name: "Default" })],
        waitingBindings: [],
        docById: new Map(),
        searchIsFetching: false,
        filteredSearchHitsCount: 0,
        filteredRecentDocsCount: 0,
        onCreateTodo: () => {},
        onCreateArticle: () => {},
        onExportZip: async () => {},
      });
      currentActions = actions;
      return <div data-testid="locale-probe">{locale}</div>;
    }

    const rootRoute = createRootRoute({
      component: () => (
        <>
          <ActionsProbe />
          <Outlet />
        </>
      ),
    });
    const dailyRoute = createRoute({ getParentRoute: () => rootRoute, path: "/daily", component: () => null });
    const router = createRouter({
      routeTree: rootRoute.addChildren([dailyRoute]),
      history: createMemoryHistory({ initialEntries: ["/daily"] }),
    });

    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      await waitForCondition(() => (currentActions.length > 0 ? true : null), {
        label: "palette actions populated",
      });

      const openPrefs = currentActions.find((action) => action.id === "open-preferences");
      const switchLang = currentActions.find((action) => action.id === "switch-language");
      const customizeSidebar = currentActions.find((action) => action.id === "customize-sidebar");
      expect(openPrefs).toBeDefined();
      expect(switchLang).toBeDefined();
      expect(customizeSidebar).toBeDefined();
      expect(openPrefs?.shortcut).toBe("⌘,");

      act(() => {
        customizeSidebar?.onSelect();
      });
      expect(useWorkspaceShellStore.getState().settingsModalOpen).toBe(true);
      expect(useWorkspaceShellStore.getState().settingsModalSection).toBe("behavior");

      act(() => {
        openPrefs?.onSelect();
      });
      expect(useWorkspaceShellStore.getState().settingsModalOpen).toBe(true);
      expect(useWorkspaceShellStore.getState().settingsModalSection).toBe("general");

      expect(currentLocale).toBe("en-US");
      act(() => {
        switchLang?.onSelect();
      });
      await waitForCondition(() => (currentLocale === "zh-CN" ? true : null), {
        label: "locale switched to zh-CN",
      });
      expect(currentActions.find((action) => action.id === "open-preferences")?.label).toBe("打开个人偏好");
      expect(currentActions.find((action) => action.id === "switch-language")?.label).toBe("切换界面语言");
    } finally {
      await handle.unmount();
    }
  });

  it("never builds a create-article fallback action when isCommandMode is true for '/' or '/foo' (F-P2-15)", () => {
    initInkadeI18n("en-US");
    const t = inkadeI18n.getFixedT("en-US");
    const navFn = (() => Promise.resolve()) as Parameters<typeof buildContextualCommandActions>[0]["navigate"];

    for (const query of ["/", "/foo"]) {
      const cmdActions = buildContextualCommandActions({
        t,
        navigate: navFn,
        todoQuickAddText: null,
        detectedClipUrl: null,
        isCommandMode: true,
        parsedLive: parseSuperCommandQuery(query, "2026-12-06"),
        defaultArticleSpace: makeTestSpace({ id: asSpaceId("spc_default"), name: "Default" }),
        todayDate: "2026-12-06",
        searchIsFetching: false,
        filteredSearchHitsCount: 0,
        filteredRecentDocsCount: 0,
        onCreateTodo: () => {},
        onCreateArticle: () => {},
      });
      expect(cmdActions.some((a) => a.id.startsWith("create-article:"))).toBe(false);
    }

    const normalActions = buildContextualCommandActions({
      t,
      navigate: navFn,
      todoQuickAddText: null,
      detectedClipUrl: null,
      isCommandMode: false,
      parsedLive: parseSuperCommandQuery("My New Note", "2026-12-06"),
      defaultArticleSpace: makeTestSpace({ id: asSpaceId("spc_default"), name: "Default" }),
      todayDate: "2026-12-06",
      searchIsFetching: false,
      filteredSearchHitsCount: 0,
      filteredRecentDocsCount: 0,
      onCreateTodo: () => {},
      onCreateArticle: () => {},
    });
    expect(normalActions.some((a) => a.id === "create-article:My New Note")).toBe(true);
  });
});
