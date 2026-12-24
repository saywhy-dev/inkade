import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { asSpaceId, DEFAULT_USER_PREFERENCES } from "@inkade/core";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import { usePreferencesStore } from "../../features/shell/preferences-store.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestSpace, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { AppearanceSettings } from "./AppearanceSettings.tsx";
import { PersonalBehaviorSettings } from "./PersonalBehaviorSettings.tsx";
import { PersonalGeneralSettings } from "./PersonalGeneralSettings.tsx";
import { SETTINGS_SECTION_REGISTRY } from "./registry.ts";
import { SettingsLayout } from "./SettingsLayout.tsx";
import { SpacesSettings } from "./SpacesSettings.tsx";
import { TagsTemplatesSettings } from "./TagsTemplatesSettings.tsx";
import { TemplatesSettings } from "./TemplatesSettings.tsx";
import { isValidOrAliasedSettingsSection } from "./types.ts";

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Stage 5 Wave 5B settings contracts (S00-S03, S06, S07)", () => {
  let harness: WebDomHarness | null = null;
  let mounted: RenderedAppHandle | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
  });

  afterEach(async () => {
    if (mounted) {
      await mounted.unmount();
      mounted = null;
    }
    usePreferencesStore.getState().updatePreferences({
      layout: { showAiShortcuts: DEFAULT_USER_PREFERENCES.layout.showAiShortcuts },
      sidebar: {
        hiddenPrimaryNav: [...DEFAULT_USER_PREFERENCES.sidebar.hiddenPrimaryNav],
        badgeStyle: DEFAULT_USER_PREFERENCES.sidebar.badgeStyle,
      },
    });
    harness?.cleanup();
    harness = null;
  });

  it("assigns explicit device/personal/workspace scope badges to all 15 sections and distinguishes unknown slugs", () => {
    expect(SETTINGS_SECTION_REGISTRY).toHaveLength(15);
    for (const entry of SETTINGS_SECTION_REGISTRY) {
      expect(["device", "personal", "workspace"]).toContain(entry.scope);
    }
    expect(isValidOrAliasedSettingsSection("ai")).toBe(true);
    expect(isValidOrAliasedSettingsSection("intelligence")).toBe(true);
    expect(isValidOrAliasedSettingsSection("backup")).toBe(true);
    expect(isValidOrAliasedSettingsSection("does-not-exist")).toBe(false);
  });

  it("renders live previews in PersonalGeneralSettings, reading sample & reset in AppearanceSettings, and restore-hidden in PersonalBehaviorSettings", async () => {
    const client = createTestInkadeClient();

    mounted = await renderWithApp(<PersonalGeneralSettings />, { container: harness!.container, client });
    expect(harness!.container.querySelector('[data-testid="general-home-preview"]')).not.toBeNull();
    expect(harness!.container.querySelector('[data-testid="general-week-preview"]')).not.toBeNull();
    expect(harness!.container.querySelector('[data-testid="general-send-key-preview"]')).not.toBeNull();
    await mounted.unmount();
    mounted = null;

    mounted = await renderWithApp(<AppearanceSettings />, { container: harness!.container, client });
    const sample = harness!.container.querySelector('[data-testid="appearance-reading-sample"]');
    expect(sample).not.toBeNull();
    expect(sample?.querySelector("h3")).toBeNull();
    expect(harness!.container.querySelector("h3")).toBeNull();
    expect(harness!.container.querySelector('[data-testid="appearance-reset-defaults-btn"]')).not.toBeNull();
    const customize = harness!.container.querySelector('[data-setting-id="appearance-customize"]');
    expect(customize?.getAttribute("data-open")).toBe("false");
    await mounted.unmount();
    mounted = null;

    usePreferencesStore.getState().updatePreferences({
      layout: { showAiShortcuts: false },
      sidebar: { hiddenPrimaryNav: ["inbox"] },
    });
    mounted = await renderWithApp(<PersonalBehaviorSettings />, { container: harness!.container, client });
    expect(harness!.container.querySelector('[data-testid="behavior-ai-shortcuts-personal-note"]')).not.toBeNull();
    const restoreBtn = harness!.container.querySelector<HTMLButtonElement>('[data-testid="behavior-restore-hidden-btn"]');
    expect(restoreBtn).not.toBeNull();
    act(() => {
      restoreBtn!.click();
    });
    await waitForCondition(
      () => usePreferencesStore.getState().preferences.layout.showAiShortcuts === true,
      { label: "hidden items restored" },
    );
    expect(usePreferencesStore.getState().preferences.sidebar.hiddenPrimaryNav).toEqual([]);
  });

  it("shows duplicate-name disambiguation, parent path, and one-click restore in SpacesSettings", async () => {
    const parent = makeTestSpace({ id: asSpaceId("spc_parent"), name: "Work", slug: "work" });
    const dupA = makeTestSpace({ id: asSpaceId("spc_dup_a"), name: "Notes", slug: "notes-work", parentId: parent.id });
    const dupB = makeTestSpace({ id: asSpaceId("spc_dup_b"), name: "Notes", slug: "notes-personal" });
    const archived = makeTestSpace({ id: asSpaceId("spc_old"), name: "Legacy", slug: "legacy", archivedAt: WEB_TEST_ISO });

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonRes({
            principalKind: "user",
            userId: "usr_owner",
            workspaceId: "ws_default",
            workspaceRole: "owner",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
          }),
        );
      }
      if (url.includes("/api/v1/spaces")) return Promise.resolve(jsonRes({ spaces: [parent, dupA, dupB, archived] }));
      if (url.includes("/api/v1/workspace/summary")) return Promise.resolve(jsonRes({ spaces: [], tags: [], dailyActivity: [] }));
      return Promise.resolve(jsonRes({ ok: true }));
    });

    mounted = await renderWithApp(<SpacesSettings />, { container: harness!.container, client });
    await waitForCondition(
      () => Boolean(harness!.container.querySelector('[data-testid="space-duplicate-badge-spc_dup_a"]')),
      { label: "duplicate space badge rendered" },
    );
    expect(harness!.container.querySelector('[data-testid="space-duplicate-badge-spc_dup_b"]')).not.toBeNull();
    expect(harness!.container.querySelector('[data-testid="spaces-archive-vs-delete-note"]')).not.toBeNull();
    expect(harness!.container.querySelector('[data-testid="space-restore-spc_old"]')).not.toBeNull();
  });

  it("splits TagsTemplatesSettings cleanly into tags and templates sub-views", async () => {
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/tags")) return Promise.resolve(jsonRes({ tags: [] }));
      if (url.includes("/api/v1/templates")) return Promise.resolve(jsonRes({ templates: [] }));
      if (url.includes("/api/v1/spaces")) return Promise.resolve(jsonRes({ spaces: [] }));
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonRes({
            principalKind: "user",
            userId: "usr_owner",
            workspaceId: "ws_default",
            workspaceRole: "owner",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
          }),
        );
      }
      return Promise.resolve(jsonRes({ ok: true }));
    });

    mounted = await renderWithApp(<TagsTemplatesSettings />, { container: harness!.container, client });
    expect(harness!.container.querySelector('[data-testid="tags-templates-subview-tabs"]')).not.toBeNull();
    expect(harness!.container.querySelector('[data-setting-id="tags-management"]')).not.toBeNull();
    expect(harness!.container.querySelector('[data-setting-id="delete-template"]')).toBeNull();

    const templatesTab = harness!.container.querySelector<HTMLButtonElement>('[data-testid="tags-templates-tab-templates"]');
    act(() => {
      templatesTab!.click();
    });
    await waitForCondition(
      () => Boolean(harness!.container.querySelector('[data-testid="templates-kind-distinction-note"]')),
      { label: "templates sub-view rendered" },
    );
    expect(harness!.container.querySelector('[data-setting-id="tags-management"]')).toBeNull();
  });

  it("renders a >=44px exit back button in 390px full-page SettingsLayout and exits back to /daily", async () => {
    const client = createTestInkadeClient();
    const origWidth = harness!.window.innerWidth;
    Object.defineProperty(harness!.window, "innerWidth", { configurable: true, value: 390 });
    const rootRoute = createRootRoute();
    const dailyRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/daily",
      component: () => <div data-testid="daily-route">Daily</div>,
    });
    const settingsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/$section",
      component: () => (
        <SettingsLayout activeSection="general" mode="page">
          <div>Content</div>
        </SettingsLayout>
      ),
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([dailyRoute, settingsRoute]),
      history: createMemoryHistory({ initialEntries: ["/settings/general"] }),
    });
    try {
      await router.load();
      mounted = await renderWithApp(<RouterProvider router={router} />, {
        container: harness!.container,
        client,
      });
      const backBtn = await waitForCondition(
        () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="settings-mobile-exit-back"]'),
        { label: "mobile exit back button" },
      );
      expect(backBtn.className).toContain("size-11");
      expect(backBtn.getAttribute("aria-label")).toBe("Back to Workspace");
      act(() => {
        backBtn.click();
      });
      await waitForCondition(
        () => Boolean(harness!.container.querySelector('[data-testid="daily-route"]')),
        { label: "navigated back to /daily fallback" },
      );
    } finally {
      Object.defineProperty(harness!.window, "innerWidth", { configurable: true, value: origWidth });
    }
  });

  it("resets surfaceTheme, preferred dark surface, and accentPreset on AppearanceSettings reset", async () => {
    const client = createTestInkadeClient();
    usePreferencesStore.getState().setSurfaceTheme("dark-dimmed");
    usePreferencesStore.getState().setAccentPreset("indigo");
    mounted = await renderWithApp(<AppearanceSettings />, { container: harness!.container, client });
    const resetBtn = harness!.container.querySelector<HTMLButtonElement>('[data-testid="appearance-reset-defaults-btn"]');
    expect(resetBtn).not.toBeNull();
    act(() => {
      resetBtn?.click();
    });
    expect(usePreferencesStore.getState().surfaceTheme).toBe("light");
    expect(usePreferencesStore.getState().themePreference).toBe("system");
    expect(usePreferencesStore.getState().preferredLightSurface).toBe("light");
    expect(usePreferencesStore.getState().preferredDarkSurface).toBe("dark");
    expect(usePreferencesStore.getState().accentPreset).toBe("mono");
  });

  it("keeps data-setting-id='delete-template' anchor mounted in TemplatesSettings even while pending", async () => {
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/templates")) {
        return new Promise<Response>(() => undefined);
      }
      if (url.includes("/api/v1/spaces")) return Promise.resolve(jsonRes({ spaces: [] }));
      return Promise.resolve(jsonRes({ ok: true }));
    });
    mounted = await renderWithApp(<TemplatesSettings />, { container: harness!.container, client });
    expect(harness!.container.querySelector('[data-setting-id="delete-template"]')).not.toBeNull();
  });
});
