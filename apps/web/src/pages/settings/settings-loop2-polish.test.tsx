import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { asSpaceId, asTemplateId, asWorkspaceId, type DocumentTemplate } from "@inkade/core";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type React from "react";
import { SettingsDisclosure } from "@inkade/ui";
import { act, useEffect, useState } from "react";
import { resetInkadeClient } from "../../lib/api.ts";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { SettingsModal } from "../../components/SettingsModal.tsx";
import { SettingsPage } from "../SettingsPage.tsx";
import { AccountSettings } from "./AccountSettings.tsx";
import { AppearanceSettings } from "./AppearanceSettings.tsx";
import { SETTINGS_SECTION_REGISTRY } from "./registry.ts";
import { SecuritySettings } from "./SecuritySettings.tsx";
import { SettingsLayout } from "./SettingsLayout.tsx";
import { SettingsMobileHeader } from "./SettingsMobileHeader.tsx";
import { SettingsRailFooter } from "./SettingsRailFooter.tsx";
import {
  useSettingsDisclosureAutoExpand,
  useSettingsSearchRegistry,
} from "./settings-search-context.tsx";
import { TemplatesSettings } from "./TemplatesSettings.tsx";
import type { SettingsSectionId } from "./types.ts";
import { WorkspaceInvitationsCard } from "./WorkspaceInvitationsCard.tsx";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function flushUi(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function wrapInMemoryRouter(element: React.ReactElement): React.ReactElement {
  const rootRoute = createRootRoute({ component: () => element });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/settings/spaces"] }),
  });
  return <RouterProvider router={router} />;
}

describe("Loop 2A D4 settings polish regressions", () => {
  const prevScrollToDescriptor = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");
  let harness: WebDomHarness | null = null;
  let mounted: RenderedAppHandle | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US", url: "https://inkade.example.test/settings/security-audit" });
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    Object.defineProperty(window, "scrollTo", { configurable: true, writable: true, value: () => {} });
    resetInkadeClient();
  });

  afterEach(async () => {
    if (mounted) {
      await mounted.unmount();
      mounted = null;
    }
    if (prevScrollToDescriptor) {
      Object.defineProperty(globalThis, "scrollTo", prevScrollToDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>).scrollTo;
    }
    sessionConnectivityStore.resetForTests();
    resetInkadeClient();
    harness?.cleanup();
    harness = null;
  });

  it("scrolls and highlights asynchronously mounted setting anchors via declarative anchor registry and deduplicates search hits", async () => {
    const client = createTestInkadeClient(() => Promise.resolve(jsonResponse({})));
    const scrolledTargets: string[] = [];

    function AsyncWebhookAnchor(): React.ReactElement {
      const registry = useSettingsSearchRegistry();
      return (
        <div
          data-setting-id="integrations-webhook"
          ref={(el) => {
            if (el) {
              el.scrollIntoView = () => {
                scrolledTargets.push("integrations-webhook");
              };
            }
            registry?.registerSettingAnchor("integrations-webhook", el);
          }}
        >
          Async webhook panel
        </div>
      );
    }

    function CollapsedDisclosureSection(): React.ReactElement {
      const [open, setOpen] = useState(false);
      const registry = useSettingsSearchRegistry();
      useSettingsDisclosureAutoExpand(["integrations-rss"], () => setOpen(true));
      return (
        <SettingsDisclosure onOpenChange={setOpen} open={open} title="External Ingest">
          <div
            data-setting-id="integrations-rss"
            ref={(el) => {
              if (el) {
                el.scrollIntoView = () => {
                  scrolledTargets.push("integrations-rss");
                };
              }
              registry?.registerSettingAnchor("integrations-rss", el);
            }}
          >
            RSS Feed Settings
          </div>
        </SettingsDisclosure>
      );
    }

    function WorkspaceSearchHost(): React.ReactElement {
      const [section, setSection] = useState<SettingsSectionId>("spaces");
      const [lazyReady, setLazyReady] = useState(false);

      useEffect(() => {
        if (section !== "capture") return;
        const id = window.setTimeout(() => setLazyReady(true), 25);
        return () => window.clearTimeout(id);
      }, [section]);

      return (
        <SettingsLayout activeSection={section} mode="modal" onSelectSection={setSection} track="workspace">
          <CollapsedDisclosureSection />
          {section === "capture" && lazyReady ? (
            <AsyncWebhookAnchor />
          ) : (
            <div data-testid="async-skeleton">Loading</div>
          )}
        </SettingsLayout>
      );
    }

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(wrapInMemoryRouter(<WorkspaceSearchHost />), { container, client });
    await flushUi(4);

    const searchInput = container.querySelector<HTMLInputElement>('input[placeholder*="Filter"]');
    expect(searchInput).not.toBeNull();
    const valueDescriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    await act(async () => {
      valueDescriptor?.set?.call(searchInput, "webhook");
      searchInput!.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await flushUi(4);

    const hits = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-testid^="settings-search-hit-"]'));
    expect(hits.length).toBe(1);
    expect(hits[0]?.dataset.testid).toBe("settings-search-hit-integrations-webhook");

    await act(async () => {
      hits[0]!.click();
      await new Promise((resolve) => setTimeout(resolve, 65));
    });
    await flushUi(6);

    const target = container.querySelector<HTMLElement>('[data-setting-id="integrations-webhook"]');
    expect(target).not.toBeNull();
    expect(target?.getAttribute("data-highlighted")).toBe("true");
    expect(scrolledTargets).toContain("integrations-webhook");

    // Verify collapsed SettingsDisclosure auto-expands when search selects an inner settingId
    const disclosureBefore = container.querySelector<HTMLElement>('[data-slot="settings-disclosure"]');
    expect(disclosureBefore?.getAttribute("data-open")).toBe("false");

    await act(async () => {
      valueDescriptor?.set?.call(searchInput, "RSS");
      searchInput!.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await flushUi(4);

    const rssHit = container.querySelector<HTMLButtonElement>('[data-testid="settings-search-hit-integrations-rss"]');
    expect(rssHit).not.toBeNull();
    await act(async () => {
      rssHit!.click();
      await Promise.resolve();
    });
    await flushUi(6);

    expect(disclosureBefore?.getAttribute("data-open")).toBe("true");
    const rssTarget = container.querySelector<HTMLElement>('[data-setting-id="integrations-rss"]');
    expect(rssTarget?.getAttribute("data-highlighted")).toBe("true");
    expect(scrolledTargets).toContain("integrations-rss");
  });

  it("SecuritySettings displays runtime window.location.origin instead of stale server localhost fallback", async () => {
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/artifacts/runtime-config")) {
        return Promise.resolve(
          jsonResponse({
            mode: "isolated",
            appOrigin: "http://localhost:3456",
            sandboxOriginPattern: "https://sbx.example.test",
            sameSite: false,
            allowedNetworkOrigins: [],
            hostCookiePrefixEnabled: true,
          }),
        );
      }
      return Promise.resolve(jsonResponse({}));
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(<SecuritySettings embedded />, { container, client });
    await flushUi(8);

    expect(container.textContent).toContain("https://inkade.example.test");
    expect(container.textContent).not.toContain("http://localhost:3456");
  });

  it("TemplatesSettings uses SettingsGroup header action, compact 2-line rows without inline <pre>, and row menu Set Default Daily + Delete", async () => {
    const templates: DocumentTemplate[] = [
      {
        id: asTemplateId("tpl_outline_1"),
        workspaceId: asWorkspaceId("ws_default"),
        name: "Daily Focus",
        description: "Daily outline",
        kind: "outline",
        contentMarkdown: "Line 1\nLine 2\nLine 3\nLine 4\nLine 5",
        isDefaultDaily: false,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      },
      {
        id: asTemplateId("tpl_article_1"),
        workspaceId: asWorkspaceId("ws_default"),
        name: "Research Brief",
        description: "Long-form article",
        kind: "article",
        contentMarkdown: "# {{title}}\n\nSection A\n\nSection B\n\nSection C",
        isDefaultDaily: false,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      },
    ];
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "user",
            userId: "usr_1",
            workspaceId: asWorkspaceId("ws_default"),
            workspaceRole: "owner",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
          }),
        );
      }
      if (url.includes("/api/v1/templates")) return Promise.resolve(jsonResponse({ templates }));
      if (url.includes("/api/v1/spaces")) return Promise.resolve(jsonResponse({ spaces: [] }));
      return Promise.resolve(jsonResponse({}));
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(<TemplatesSettings embedded />, { container, client });
    await flushUi(8);

    // Header uses SettingsGroup title + inline New Template action, and no resting <pre> preview boxes.
    expect(container.textContent).toContain("Document templates");
    expect(container.textContent).toContain("New Template");
    expect(container.querySelectorAll("pre")).toHaveLength(0);
    expect(container.textContent).not.toContain("Danger Zone");

    const rowMenus = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="More actions"], button[aria-label="更多操作"]',
    );
    expect(rowMenus).toHaveLength(2);

    // Outline template exposes single inline Set default action and omits duplicate item in ⋯ menu
    expect(container.textContent).toContain("Set default");
    await act(async () => {
      rowMenus[0]!.click();
      await Promise.resolve();
    });
    await flushUi(4);
    const firstMenus = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menu"]'));
    const firstMenuItems = Array.from((firstMenus.at(-1))!.querySelectorAll<HTMLElement>('[role="menuitem"]')).map(
      (node) => node.textContent ?? "",
    );
    expect(firstMenuItems.some((txt) => txt.includes("Set Default Daily"))).toBe(false);
    expect(firstMenuItems.some((txt) => txt.includes("Delete"))).toBe(true);

    // Close first menu before opening second menu
    await act(async () => {
      rowMenus[0]!.click();
      await Promise.resolve();
    });
    await flushUi(4);

    // Article template menu omits Set Default Daily
    await act(async () => {
      rowMenus[1]!.click();
      await Promise.resolve();
    });
    await flushUi(4);
    const activeMenus = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menu"]'));
    const secondMenu = activeMenus.at(-1);
    expect(secondMenu).toBeDefined();
    const secondMenuItems = Array.from(secondMenu!.querySelectorAll<HTMLElement>('[role="menuitem"]')).map(
      (node) => node.textContent ?? "",
    );
    expect(secondMenuItems.some((txt) => txt.includes("Set Default Daily"))).toBe(false);
    expect(secondMenuItems.some((txt) => txt.includes("Delete"))).toBe(true);
  });

  it("AccountSettings keeps a single DangerZone sign-out button and SettingsRailFooter avoids bright green dot", async () => {
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "user",
            userId: "usr_1",
            tokenId: null,
            tokenName: "Owner Session",
            workspaceId: asWorkspaceId("ws_default"),
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
            effectiveSummary: {
              permission: "admin",
              allowedSpaceIds: "*",
              includeDescendants: true,
              allowedEntityTypes: null,
              tagAllowlist: null,
              denyHardDelete: true,
            },
            visibleSpaces: [{ id: asSpaceId("spc_1"), name: "Research", icon: "atom", color: "#6366f1" }],
          }),
        );
      }
      if (url.includes("/api/v1/bootstrap")) {
        return Promise.resolve(jsonResponse({ authMode: "local-auto", setupCompleted: true }));
      }
      if (url.includes("/api/v1/account/sessions")) return Promise.resolve(jsonResponse({ sessions: [] }));
      return Promise.resolve(jsonResponse({ spaces: [], tokens: [] }));
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(
      <>
        <AccountSettings />
        <SettingsRailFooter />
      </>,
      { container, client },
    );
    await flushUi(8);

    const signOutButtons = Array.from(container.querySelectorAll("button")).filter(
      (btn) => btn.textContent?.trim() === "Sign out",
    );
    expect(signOutButtons).toHaveLength(1);

    const railStatus = container.querySelector('[data-slot="settings-workspace-status"]');
    expect(railStatus).not.toBeNull();
    expect(railStatus?.querySelector(".bg-success")).toBeNull();
  });

  it("renders untruncated 4-tab mobile preferences header and full-width workspace invitation email row", async () => {
    const personalSections = SETTINGS_SECTION_REGISTRY.filter((entry) => entry.track === "personal");
    const mobileHeaderContainer = document.createElement("div");
    document.body.appendChild(mobileHeaderContainer);
    mounted = await renderWithApp(
      <SettingsMobileHeader
        activeSection="account"
        filterQuery=""
        filteredSections={personalSections}
        isModal
        onClose={() => undefined}
        onFilterChange={() => undefined}
        onOpenFullPage={() => undefined}
        onSelectSection={() => undefined}
      />,
      { container: mobileHeaderContainer },
    );
    await flushUi(4);

    const mobileNav = mobileHeaderContainer.querySelector('nav[aria-label="Settings navigation"]');
    expect(mobileNav).not.toBeNull();
    expect(mobileNav?.className).not.toContain("mask-image");
    const tabButtons = Array.from(mobileNav!.querySelectorAll("button"));
    expect(tabButtons.map((btn) => btn.textContent?.trim())).toEqual([
      "General",
      "Appearance",
      "Behavior",
      "Account",
    ]);
    expect(tabButtons[3]?.getAttribute("aria-label")).toBe("Account & Session");
    await mounted.unmount();

    const wsClient = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "user",
            userId: "usr_1",
            workspaceId: asWorkspaceId("ws_inv_1"),
            workspaceRole: "admin",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
          }),
        );
      }
      if (url.includes("/invitations")) return Promise.resolve(jsonResponse({ invitations: [] }));
      return Promise.resolve(jsonResponse({}));
    });
    const inviteContainer = document.createElement("div");
    document.body.appendChild(inviteContainer);
    mounted = await renderWithApp(
      <WorkspaceInvitationsCard currentRole="admin" workspaceId={asWorkspaceId("ws_inv_1")} />,
      { container: inviteContainer, client: wsClient },
    );
    await flushUi(6);

    const emailInput = inviteContainer.querySelector<HTMLInputElement>('input[type="email"]');
    expect(emailInput).not.toBeNull();
    expect(emailInput?.placeholder).toBe("Optional: alice@example.com");
    expect(emailInput?.closest(".sm\\:col-span-12")).not.toBeNull();
  });

  it("AccountSettings hides raw ws_default behind tooltip/copy, uses initials avatar fallback, and shows relogin hint when auth_expired", async () => {
    sessionConnectivityStore.setSyncAuthAction({ kind: "session_expired" });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "user",
            userId: "usr_1",
            tokenId: null,
            tokenName: "",
            workspaceId: asWorkspaceId("ws_default"),
            workspaces: [
              {
                workspaceId: asWorkspaceId("ws_default"),
                slug: "default",
                name: "Personal Studio",
                role: "owner",
                ownerUserId: "usr_1",
                memberCount: 1,
                createdAt: WEB_TEST_ISO,
              },
            ],
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
            effectiveSummary: {
              permission: "admin",
              allowedSpaceIds: "*",
              includeDescendants: true,
              allowedEntityTypes: null,
              tagAllowlist: null,
              denyHardDelete: true,
            },
            visibleSpaces: [],
          }),
        );
      }
      if (url.includes("/api/v1/workspaces")) {
        return Promise.resolve(
          jsonResponse({
            workspaces: [
              {
                workspaceId: asWorkspaceId("ws_default"),
                slug: "default",
                name: "Personal Studio",
                role: "owner",
                ownerUserId: "usr_1",
                memberCount: 1,
                createdAt: WEB_TEST_ISO,
              },
            ],
          }),
        );
      }
      if (url.includes("/api/v1/bootstrap")) {
        return Promise.resolve(jsonResponse({ authMode: "better-auth", setupCompleted: true }));
      }
      if (url.includes("/api/v1/account/sessions")) {
        return Promise.resolve(jsonResponse({ error: { message: "expired" } }, 401));
      }
      return Promise.resolve(jsonResponse({}));
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(<AccountSettings />, { container, client });
    await flushUi(8);

    // Primary badge shows human-readable workspace name, not raw ws_default
    const wsBadge = container.querySelector('[data-testid="account-workspace-badge"]');
    expect(wsBadge?.textContent).toBe("Personal Studio");
    expect(container.querySelector('[data-slot="identity-avatar"]')).not.toBeNull();
    expect(container.textContent).toContain("Workspace owner");

    // auth_expired shows calm relogin hint instead of empty sessions message while preserving search anchor
    const reloginHint = container.querySelector('[data-testid="account-sessions-relogin-hint"]');
    expect(reloginHint).not.toBeNull();
    expect(reloginHint!.textContent).toContain("Sign in again to view active sessions");
    expect(container.textContent).not.toContain("No active sessions found.");
    expect(container.querySelector('[data-setting-id="account-sessions"]')).not.toBeNull();
  });

  it("SettingsModal widens to 780px without duplicate top-bar label, and /settings/account full-page exposes all Workspace groups", async () => {
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "user",
            userId: "usr_1",
            tokenId: null,
            tokenName: "Owner",
            workspaceId: asWorkspaceId("ws_default"),
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
            effectiveSummary: {
              permission: "admin",
              allowedSpaceIds: "*",
              includeDescendants: true,
              allowedEntityTypes: null,
              tagAllowlist: null,
              denyHardDelete: true,
            },
            visibleSpaces: [],
          }),
        );
      }
      if (url.includes("/api/v1/bootstrap")) {
        return Promise.resolve(jsonResponse({ authMode: "local-auto", setupCompleted: true }));
      }
      if (url.includes("/api/v1/account/sessions")) return Promise.resolve(jsonResponse({ sessions: [] }));
      return Promise.resolve(jsonResponse({ spaces: [], tokens: [], workspaces: [] }));
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(
      wrapInMemoryRouter(
        <SettingsModal initialSection="appearance" onOpenChange={() => undefined} open />,
      ),
      { container, client },
    );
    await flushUi(8);

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.className).toContain("max-w-[min(780px,calc(100vw-24px))]");
    // Single H1 owns "Appearance & Theme" in content pane (no duplicate span in top header bar)
    const contentPane = dialog!.querySelector('[data-slot="settings-content-pane"]');
    expect(contentPane).not.toBeNull();
    const contentHeaderHits = Array.from(contentPane!.querySelectorAll("span, h1")).filter(
      (node) => node.textContent?.trim() === "Appearance & Theme",
    );
    expect(contentHeaderHits).toHaveLength(1);
    expect(contentHeaderHits[0]?.tagName).toBe("H1");

    // Appearance selects widened to min-w-52 max-w-56
    const themeSelect = dialog!.querySelector<HTMLElement>('button[role="combobox"][aria-label="Surface Theme"]');
    expect(themeSelect?.className).toContain("min-w-52");
    await mounted.unmount();

    const pageContainer = document.createElement("div");
    document.body.appendChild(pageContainer);
    mounted = await renderWithApp(wrapInMemoryRouter(<SettingsPage section="account" />), {
      container: pageContainer,
      client,
    });
    await flushUi(8);

    const nav = pageContainer.querySelector('aside[aria-label="Settings navigation"]');
    expect(nav).not.toBeNull();
    expect(nav!.querySelector('[data-testid="settings-quick-access"]')).not.toBeNull();
    expect(nav!.querySelector('[data-testid="settings-quick-access-appearance"]')).not.toBeNull();
    expect(nav!.querySelector('[data-testid="settings-quick-access-sync"]')).not.toBeNull();
    expect(nav!.querySelector('[data-testid="settings-quick-access-integrations"]')).not.toBeNull();
    expect(nav!.querySelector('[data-testid="settings-quick-access-account"]')).not.toBeNull();
    expect(nav!.textContent).toContain("Personal");
    expect(nav!.textContent).toContain("Workspace");
    expect(nav!.textContent).toContain("Content");
    expect(nav!.textContent).toContain("AI & Integrations");
    expect(nav!.textContent).toContain("Data & Security");
    expect(pageContainer.querySelector(".max-w-\\[700px\\]")).not.toBeNull();

    // Search results > 8 expose an explicit expand toggle instead of silently truncating matches
    const filterInput = pageContainer.querySelector<HTMLInputElement>('input[name="settings-filter"]');
    expect(filterInput).not.toBeNull();
    const valDesc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    await act(async () => {
      valDesc?.set?.call(filterInput, "a");
      filterInput!.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await flushUi(4);
    const collapsedHits = pageContainer.querySelectorAll('[data-testid^="settings-search-hit-"]');
    expect(collapsedHits.length).toBe(8);
    const expandToggle = pageContainer.querySelector<HTMLButtonElement>(
      '[data-testid="settings-matched-items-toggle"]',
    );
    expect(expandToggle).not.toBeNull();
    await act(async () => {
      expandToggle!.click();
      await Promise.resolve();
    });
    await flushUi(2);
    expect(pageContainer.querySelectorAll('[data-testid^="settings-search-hit-"]').length).toBeGreaterThan(8);

    // AppearanceSettings SelectTrigger widths also use min-w-52 max-w-56
    await mounted.unmount();
    const appContainer = document.createElement("div");
    document.body.appendChild(appContainer);
    mounted = await renderWithApp(<AppearanceSettings />, { container: appContainer, client });
    await flushUi(4);
    expect(
      appContainer.querySelector<HTMLElement>('button[role="combobox"][aria-label="Surface Theme"]')?.className,
    ).toContain("min-w-52");
  });
});
