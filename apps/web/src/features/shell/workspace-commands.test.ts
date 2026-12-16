import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { initInkadeI18n, t } from "@inkade/i18n";
import {
  PANE_WIDTH_BOUNDS,
  WORKSPACE_BREADCRUMB_RULES,
  WORKSPACE_NAV_ITEMS,
  WORKSPACE_SHORTCUT_SPECS,
  resolveWorkspaceBreadcrumbRule,
} from "./workspace-commands.ts";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("workspace-commands registry", () => {
  test("defines unique workspace nav items with valid routes and translated labels", () => {
    const ids = WORKSPACE_NAV_ITEMS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);

    const routes = new Set(WORKSPACE_NAV_ITEMS.map((item) => item.routePath));
    for (const required of ["/daily", "/tasks", "/inbox", "/library", "/threads", "/graph", "/connect", "/trash", "/settings"]) {
      expect(routes.has(required)).toBe(true);
    }
    // The built-in Ask shell is retired: no nav entry may point at `/ask` again.
    expect(routes.has("/ask")).toBe(false);

    for (const item of WORKSPACE_NAV_ITEMS) {
      expect(item.routePath.startsWith("/")).toBe(true);
      expect(t(item.labelKey).length).toBeGreaterThan(0);
    }
  });

  test("defines unique shortcut specs covering all settings categories and surface groups", () => {
    const ids = WORKSPACE_SHORTCUT_SPECS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);

    const settingsCats = new Set(
      WORKSPACE_SHORTCUT_SPECS.map((item) => item.settingsCategory).filter(Boolean),
    );
    expect(settingsCats).toEqual(new Set(["navigation", "outliner", "editor", "review"]));

    const groups = new Set(WORKSPACE_SHORTCUT_SPECS.map((item) => item.surfaceGroup));
    expect(groups).toEqual(new Set(["global", "tabs-split", "daily", "inbox", "tasks", "library"]));

    for (const spec of WORKSPACE_SHORTCUT_SPECS) {
      expect(spec.keys.length).toBeGreaterThan(0);
      expect(spec.chord.length).toBeGreaterThan(0);
      expect(t(spec.labelKey).length).toBeGreaterThan(0);
      if (spec.settingsLabelKey) {
        expect(t(spec.settingsLabelKey).length).toBeGreaterThan(0);
      }
    }
  });

  test("exports coherent pane width bounds shared across AuthGate, AppShell, and WorkspaceLayout", () => {
    for (const [, bounds] of Object.entries(PANE_WIDTH_BOUNDS)) {
      expect(bounds.minWidth).toBeLessThanOrEqual(bounds.defaultWidth);
      expect(bounds.defaultWidth).toBeLessThanOrEqual(bounds.maxWidth);
    }
    expect(PANE_WIDTH_BOUNDS.sidebar).toEqual({
      defaultWidth: 244,
      minWidth: 224,
      maxWidth: 320,
    });
  });

  test("resolves breadcrumb rules deterministically by pathname", () => {
    expect(WORKSPACE_BREADCRUMB_RULES.length).toBeGreaterThanOrEqual(8);
    expect(resolveWorkspaceBreadcrumbRule("/daily/2026-12-06")?.id).toBe("daily");
    expect(resolveWorkspaceBreadcrumbRule("/settings/appearance")?.id).toBe("settings");
    expect(resolveWorkspaceBreadcrumbRule("/spaces/spc_123")?.id).toBe("space");
    expect(resolveWorkspaceBreadcrumbRule("/unknown-route")).toBeNull();
  });
});
