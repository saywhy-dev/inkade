import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import {
  asApiTokenId,
  asContextPackId,
  asDocumentId,
  asProjectRuleId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  asIngestWebhookId,
  asPublicSiteId,
  asRssFeedId,
  type ApiTokenRecord,
  type IngestWebhookRecord,
  type PublicSite,
  type RssFeedRecord,
} from "@inkade/core";
import { t } from "@inkade/i18n";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type React from "react";
import { act } from "react";
import { SettingsModal } from "../../components/SettingsModal.tsx";
import { resetInkadeClient } from "../../lib/api.ts";
import { InkadeApiError } from "@inkade/sdk";
import { VoiceCaptureBar } from "../../components/VoiceCaptureBar.tsx";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc, makeTestSpace, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { BridgeDiagnosticsSection } from "../connect-ai/BridgeDiagnosticsSection.tsx";
import { ContextPackPreviewPanel } from "../connect-ai/ContextPackPreviewPanel.tsx";
import { ContextPackPinnedEntitiesSelector } from "../connect-ai/ContextPackScopeFields.tsx";
import { SettingsPage } from "../SettingsPage.tsx";
import { AccountSettings } from "./AccountSettings.tsx";
import { AppearanceSettings } from "./AppearanceSettings.tsx";
import { filterSettingsItems } from "./descriptors.ts";
import { SETTINGS_SECTION_REGISTRY } from "./registry.ts";
import { SettingsMobileHeader } from "./SettingsMobileHeader.tsx";
import { MatchTester } from "./scope-rules/MatchTester.tsx";
import { PublicSitesSection } from "./share-links/PublicSitesSection.tsx";
import { RssPanel } from "./backup/RssPanel.tsx";
import { WebhookPanel } from "./backup/WebhookPanel.tsx";
import { TokenListGroup } from "./tokens/TokenListGroup.tsx";
import { TokensAndScopeSettings } from "./TokensAndScopeSettings.tsx";
import { WorkspaceInvitationsCard } from "./WorkspaceInvitationsCard.tsx";
import { WorkspaceMembersCard } from "./WorkspaceMembersCard.tsx";
import { WorkspaceSettings } from "./WorkspaceSettings.tsx";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function flushUi(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function waitForDom(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < deadline) {
    await flushUi(2);
  }
  expect(predicate()).toBe(true);
}

function wrapInMemoryRouter(element: React.ReactElement): React.ReactElement {
  const rootRoute = createRootRoute({ component: () => element });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/settings/workspace"] }),
  });
  return <RouterProvider router={router} />;
}

function makeWorkspaceEntry(id: string, name: string, role: "owner" | "admin" = "owner") {
  return {
    workspaceId: asWorkspaceId(id),
    slug: id,
    name,
    role,
    ownerUserId: "usr_1",
    memberCount: 1,
    createdAt: WEB_TEST_ISO,
  };
}

function createWorkspaceClient(workspaces: readonly ReturnType<typeof makeWorkspaceEntry>[]) {
  return createTestInkadeClient((input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/api/v1/whoami")) {
      return Promise.resolve(
        jsonResponse({
          principalKind: "user",
          userId: "usr_1",
          tokenId: null,
          tokenName: "Owner",
          workspaceId: workspaces[0]?.workspaceId ?? asWorkspaceId("ws_default"),
          workspaceRole: workspaces[0]?.role ?? "owner",
          workspaces,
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
    if (url.includes("/api/v1/workspaces")) return Promise.resolve(jsonResponse({ workspaces }));
    if (url.includes("/api/v1/bootstrap")) {
      return Promise.resolve(jsonResponse({ authMode: "local-auto", setupCompleted: true }));
    }
    if (url.includes("/api/v1/tokens")) {
      const tok: ApiTokenRecord = {
        id: asApiTokenId("tok_nightly"),
        workspaceId: asWorkspaceId("ws_default"),
        name: "Codex · Nightly Digest",
        tokenPrefix: "ink_codex",
        scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
        lastUsedAt: null,
        expiresAt: null,
        revokedAt: null,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      };
      return Promise.resolve(jsonResponse({ tokens: [tok] }));
    }
    if (url.includes("/api/v1/spaces")) {
      return Promise.resolve(jsonResponse({ spaces: [makeTestSpace({ id: asSpaceId("spc_1"), name: "Research" })] }));
    }
    if (url.includes("/api/v1/projects")) return Promise.resolve(jsonResponse({ projects: [] }));
    if (url.includes("/api/v1/workflow-states")) return Promise.resolve(jsonResponse({ states: [] }));
    if (url.includes("/api/v1/scope-rules")) return Promise.resolve(jsonResponse({ rules: [] }));
    if (url.includes("/api/v1/members")) return Promise.resolve(jsonResponse({ members: [] }));
    if (url.includes("/api/v1/invitations")) return Promise.resolve(jsonResponse({ invitations: [] }));
    if (url.includes("/api/v1/tags")) return Promise.resolve(jsonResponse({ tags: [] }));
    if (url.includes("/api/v1/documents")) return Promise.resolve(jsonResponse({ documents: [], total: 0 }));
    return Promise.resolve(jsonResponse({ ok: true }));
  });
}

describe("Wave 4.1 settings dual-track, danger guard, adaptive selects, mobile fade & badge contrast", () => {
  const prevScrollToDescriptor = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");
  let harness: WebDomHarness | null = null;
  let mounted: RenderedAppHandle | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US", url: "https://inkade.example.test/settings/workspace" });
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    Object.defineProperty(window, "scrollTo", { configurable: true, writable: true, value: () => {} });
    resetInkadeClient();
  });

  afterEach(async () => {
    if (mounted) {
      await mounted.unmount();
      mounted = null;
    }
    if (prevScrollToDescriptor) Object.defineProperty(globalThis, "scrollTo", prevScrollToDescriptor);
    else delete (globalThis as Record<string, unknown>).scrollTo;
    resetInkadeClient();
    harness?.cleanup();
    harness = null;
  });

  it("shows Personal group at top of /settings/workspace rail, softens rail footer, and widens SettingsModal rail", async () => {
    const client = createWorkspaceClient([makeWorkspaceEntry("ws_default", "Personal Studio")]);
    const pageContainer = document.createElement("div");
    document.body.appendChild(pageContainer);
    mounted = await renderWithApp(wrapInMemoryRouter(<SettingsPage section="workspace" />), {
      container: pageContainer,
      client,
    });
    await flushUi();

    const nav = pageContainer.querySelector<HTMLElement>('aside[aria-label="Settings navigation"]');
    expect(nav).not.toBeNull();
    const text = nav!.textContent ?? "";
    expect(text).toContain("Personal");
    expect(text).toContain("General");
    expect(text).toContain("Appearance & Theme");
    expect(text).toContain("Behavior & Sidebar");
    expect(text).toContain("Account & Session");
    const railNavText = nav!.querySelector("nav")?.textContent ?? "";
    expect(railNavText.indexOf("Personal")).toBeLessThan(railNavText.indexOf("Workspace"));

    const appearanceLink = Array.from(nav!.querySelectorAll<HTMLAnchorElement>("a")).find((a) =>
      a.textContent?.includes("Appearance & Theme"),
    );
    expect(appearanceLink?.getAttribute("href")).toBe("/settings/appearance");

    const railFooter = nav!.querySelector<HTMLElement>('[data-slot="settings-workspace-status"]');
    expect(railFooter).not.toBeNull();
    expect(railFooter!.className).toContain("text-[11px]");
    expect(railFooter!.className).toContain("select-none");
    expect(railFooter!.querySelector(".font-semibold")).toBeNull();
    await mounted.unmount();

    const modalContainer = document.createElement("div");
    document.body.appendChild(modalContainer);
    mounted = await renderWithApp(
      wrapInMemoryRouter(<SettingsModal initialSection="appearance" onOpenChange={() => undefined} open />),
      { container: modalContainer, client },
    );
    await flushUi();

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const modalRail = dialog!.querySelector<HTMLElement>('aside[aria-label="Settings navigation"]');
    expect(modalRail?.className).toContain("w-52");
    expect(modalRail?.className).toContain("sm:w-56");
    expect(modalRail?.className).not.toContain("w-[184px]");

    const goWorkspaceBtn = dialog!.querySelector<HTMLButtonElement>('[data-testid="preferences-go-workspace-settings"]');
    expect(goWorkspaceBtn).not.toBeNull();
    expect(goWorkspaceBtn!.querySelectorAll("svg").length).toBeGreaterThanOrEqual(2);
  });

  it("keeps the desktop-only shell-style row searchable on mobile instead of vanishing after 2s (A1)", async () => {
    const client = createWorkspaceClient([makeWorkspaceEntry("ws_default", "Studio")]);
    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(<AppearanceSettings />, { container, client });
    await flushUi();

    // matchMedia never matches lg in the harness, so this is the mobile/web viewport.
    const shellRow = container.querySelector<HTMLElement>('[data-setting-id="shell-style"]');
    expect(shellRow).not.toBeNull();
    expect(container.querySelector('[data-testid="shell-style-desktop-only"]')).not.toBeNull();
    // No fake control: the row explains itself instead of rendering a dead combobox.
    expect(container.querySelector('button[role="combobox"][aria-label="Workspace Shell"]')).toBeNull();

    const shellHit = filterSettingsItems("shell");
    expect(shellHit.some((item) => item.id === "shell-style")).toBe(true);
    await mounted.unmount();
  });

  it("renders a retryable error card when whoami fails instead of only a sign-out button (A2)", async () => {
    let whoamiCalls = 0;
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/whoami")) {
        whoamiCalls += 1;
        return Promise.resolve(jsonResponse({ error: { message: "session expired" } }, 401));
      }
      return Promise.resolve(jsonResponse({}));
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(wrapInMemoryRouter(<AccountSettings />), { container, client });
    await flushUi(12);

    const errorCard = container.querySelector('[data-testid="account-settings-error"]');
    expect(errorCard).not.toBeNull();
    expect(errorCard?.textContent).toContain("Could not load account details");
    expect(whoamiCalls).toBeGreaterThan(0);

    const callsBeforeRetry = whoamiCalls;
    const retryButton = Array.from(errorCard?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
      (btn) => btn.textContent?.includes("Retry"),
    );
    expect(retryButton?.textContent).toContain("Retry");
    act(() => {
      retryButton?.click();
    });
    await flushUi(12);
    expect(whoamiCalls).toBeGreaterThan(callsBeforeRetry);
    await mounted.unmount();
  });

  it("disables Delete workspace cleanly for single-workspace owner and enables it when multiple workspaces exist", async () => {
    const singleClient = createWorkspaceClient([makeWorkspaceEntry("ws_only", "Solo Studio")]);
    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(wrapInMemoryRouter(<WorkspaceSettings />), {
      container,
      client: singleClient,
    });
    await flushUi();

    const deleteBtn = container.querySelector<HTMLButtonElement>('[data-testid="workspace-delete-btn"]');
    expect(deleteBtn).not.toBeNull();
    expect(deleteBtn!.disabled).toBe(true);
    expect(deleteBtn!.getAttribute("data-tone")).not.toBe("danger");
    expect(deleteBtn!.className).toContain("cursor-not-allowed");
    expect(container.textContent).toContain("Cannot delete your only remaining workspace.");

    await act(async () => {
      deleteBtn!.click();
      await Promise.resolve();
    });
    await flushUi(4);
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
    await mounted.unmount();

    const multiClient = createWorkspaceClient([
      makeWorkspaceEntry("ws_first", "Studio A"),
      makeWorkspaceEntry("ws_second", "Studio B"),
    ]);
    const multiContainer = document.createElement("div");
    document.body.appendChild(multiContainer);
    mounted = await renderWithApp(wrapInMemoryRouter(<WorkspaceSettings />), {
      container: multiContainer,
      client: multiClient,
    });
    await flushUi();

    const multiDeleteBtn = multiContainer.querySelector<HTMLButtonElement>('[data-testid="workspace-delete-btn"]');
    expect(multiDeleteBtn).not.toBeNull();
    expect(multiDeleteBtn!.disabled).toBe(false);
    expect(multiDeleteBtn!.getAttribute("data-tone")).toBe("danger");
    await act(async () => {
      multiDeleteBtn!.click();
      await Promise.resolve();
    });
    await flushUi(4);
    expect(document.body.querySelector('[role="alertdialog"]')).not.toBeNull();
  });

  it("applies .inkade-scroll-fade-x on mobile sub-nav, widens settings selects, and avoids Badge variant='default'", async () => {
    const client = createWorkspaceClient([makeWorkspaceEntry("ws_default", "Studio")]);
    const headerContainer = document.createElement("div");
    document.body.appendChild(headerContainer);
    mounted = await renderWithApp(
      wrapInMemoryRouter(
        <SettingsMobileHeader
          activeSection="workspace"
          filterQuery=""
          filteredSections={SETTINGS_SECTION_REGISTRY}
          isModal={false}
          onFilterChange={() => undefined}
        />,
      ),
      { container: headerContainer, client },
    );
    await flushUi();

    const mobileNav = headerContainer.querySelector('nav[aria-label="Settings navigation"]');
    expect(mobileNav?.className).toContain("inkade-scroll-fade-x");
    await mounted.unmount();

    const tokenContainer = document.createElement("div");
    document.body.appendChild(tokenContainer);
    mounted = await renderWithApp(wrapInMemoryRouter(<TokensAndScopeSettings />), {
      container: tokenContainer,
      client,
    });
    await flushUi();

    await waitForDom(() =>
      Boolean(tokenContainer.querySelector('button[role="combobox"][aria-label="Target Token:"]')),
    );

    const autonomyTrigger = tokenContainer.querySelector<HTMLElement>(
      'button[role="combobox"][aria-label="Target Token:"]',
    );
    expect(autonomyTrigger).not.toBeNull();
    expect(autonomyTrigger!.className).toContain("w-full");
    expect(autonomyTrigger!.className).toContain("sm:w-56");
    expect(autonomyTrigger!.className).toContain("sm:min-w-48");
    expect(autonomyTrigger!.className.split(/\s+/)).not.toContain("w-48");

    const appearanceContainer = document.createElement("div");
    document.body.appendChild(appearanceContainer);
    await mounted.unmount();
    mounted = await renderWithApp(<AppearanceSettings />, { container: appearanceContainer, client });
    await flushUi();

    const themeTrigger = appearanceContainer.querySelector<HTMLElement>(
      'button[role="combobox"][aria-label="Surface Theme"]',
    );
    expect(themeTrigger?.className).toContain("sm:min-w-60");
    expect(themeTrigger?.className).not.toContain("max-w-56");
    const deviceGroupGrid = appearanceContainer.querySelector<HTMLElement>(
      '[data-testid="icon-pack-select-trigger"]',
    )?.closest(".divide-y");
    expect(deviceGroupGrid?.className).toContain("sm:[&_[data-testid=icon-pack-select-trigger]]:min-w-60");
    await mounted.unmount();

    const badgeContainer = document.createElement("div");
    document.body.appendChild(badgeContainer);
    const space = makeTestSpace({ id: asSpaceId("spc_1"), name: "Research" });
    const token: ApiTokenRecord = {
      id: asApiTokenId("tok_1"),
      workspaceId: asWorkspaceId("ws_default"),
      name: "Agent Token",
      tokenPrefix: "ink_1",
      scope: { permission: "write", spaceIds: [space.id], includeDescendants: true, denyHardDelete: true },
      lastUsedAt: null,
      expiresAt: null,
      revokedAt: null,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };
    mounted = await renderWithApp(
      <>
        <TokenListGroup isPending={false} onEditScope={() => undefined} spaces={[space]} tokens={[token]} />
        <MatchTester
          matchedRules={[
            {
              rule: {
                id: asProjectRuleId("rul_1"),
                workspaceId: asWorkspaceId("ws_default"),
                matchType: "repo_name",
                pattern: "inkade",
                writableSpaceIds: [space.id],
                readonlySpaceIds: [],
                priority: 10,
                createdAt: WEB_TEST_ISO,
                updatedAt: WEB_TEST_ISO,
              },
              writableSpaceIds: [space.id],
              readonlySpaceIds: [],
              allReadableSpaceIds: [space.id],
            },
          ]}
          onTestInputChange={() => undefined}
          spaceById={new Map([[space.id, space]])}
          testInput="inkade"
        />
        <ContextPackPreviewPanel
          data={{
            pack: {
              id: asContextPackId("pack_1"),
              workspaceId: asWorkspaceId("ws_default"),
              slug: "core",
              name: "Core",
              description: "",
              maxTokens: 4000,
              rules: {
                excludeSystem: true,
                includeLinkHops: 0,
                allowedTrustTiers: ["owner_authored", "agent_authored"],
                includeOpenTasks: false,
                includeRecentComments: false,
                summaryOnlyEntities: [],
                excludedEntities: [],
                pinnedEntities: [{ entityType: "document", entityId: asDocumentId("doc_1") }],
              },
              createdAt: WEB_TEST_ISO,
              updatedAt: WEB_TEST_ISO,
            },
            uri: "inkade://pack/core",
            renderedMarkdown: "# Core",
            totalTokens: 120,
            budgetTokens: 4000,
            truncated: false,
            omittedCount: 0,
            truncatedCount: 0,
            items: [],
            breakdown: [
              {
                target: { entityType: "document", entityId: asDocumentId("doc_1") },
                title: "Note",
                kind: "article",
                spaceId: space.id,
                tokens: 120,
                trustTier: "owner_authored",
                hop: 0,
                inclusionReason: "pinned",
                status: "included",
              },
            ],
          }}
          isAdmin
          isFetching={false}
          onToggleEntityMode={() => undefined}
        />
      </>,
      { container: badgeContainer, client },
    );
    await flushUi();

    expect(badgeContainer.querySelectorAll('[data-control-family="badge"][data-color="primary"]')).toHaveLength(0);
    expect(badgeContainer.textContent).toContain("Pinned");
    expect(badgeContainer.textContent).toContain("Write");
    expect(badgeContainer.textContent).toContain("repo_name (Repository)");
  });

  it("keeps delete confirmation dialogs open while pending and on rejection in PublicSitesSection, RssPanel, and WebhookPanel", async () => {
    const space = makeTestSpace({ id: asSpaceId("spc_ingest_1"), name: "Ingest Space" });
    const site: PublicSite = {
      id: asPublicSiteId("pub_site_1"),
      workspaceId: space.workspaceId,
      slug: "research-garden",
      title: "Research Garden",
      subtitle: "",
      sourceType: "space",
      sourceId: space.id,
      exposedFields: [],
      enableRss: true,
      enabled: true,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };
    const feed: RssFeedRecord = {
      id: asRssFeedId("rss_feed_1"),
      workspaceId: space.workspaceId,
      url: "https://example.com/feed.xml",
      title: "Example Feed",
      targetSpaceId: space.id,
      enabled: true,
      etag: null,
      lastModified: null,
      lastFetchedAt: null,
      lastError: null,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };
    const webhook: IngestWebhookRecord = {
      id: asIngestWebhookId("iwh_hook_1"),
      workspaceId: space.workspaceId,
      name: "Clipper Webhook",
      tokenPrefix: "ik_wh_1234",
      targetSpaceId: space.id,
      defaultKind: "clip",
      tags: [],
      enabled: true,
      lastUsedAt: null,
      createdAt: WEB_TEST_ISO,
    };

    const makeDeferred = () => {
      let resolve!: () => void;
      let reject!: (err: Error) => void;
      const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };

    let siteReject!: ReturnType<typeof makeDeferred>;
    let siteResolve!: ReturnType<typeof makeDeferred>;
    let siteCalls = 0;
    let feedResolve!: ReturnType<typeof makeDeferred>;
    let feedCalls = 0;
    let webhookResolve!: ReturnType<typeof makeDeferred>;
    let webhookCalls = 0;

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "user",
            userId: "usr_owner",
            workspaceId: "ws_default",
            workspaceRole: "owner",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
          }),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });
    client.publicSites.list = () => Promise.resolve([site]);
    client.publicSites.delete = () => {
      siteCalls += 1;
      if (siteCalls === 1) {
        siteReject = makeDeferred();
        return siteReject.promise;
      }
      siteResolve = makeDeferred();
      return siteResolve.promise;
    };
    client.rssFeeds.list = () => Promise.resolve([feed]);
    client.rssFeeds.delete = () => {
      feedCalls += 1;
      feedResolve = makeDeferred();
      return feedResolve.promise;
    };
    client.webhooks.list = () => Promise.resolve([webhook]);
    client.webhooks.delete = () => {
      webhookCalls += 1;
      webhookResolve = makeDeferred();
      return webhookResolve.promise;
    };

    const runDeleteCycle = async (params: {
      readonly dialogTestId: string;
      readonly triggerOpen: () => Promise<void>;
      readonly settleReject?: () => Promise<void>;
      readonly settleResolve: () => Promise<void>;
    }) => {
      await params.triggerOpen();
      await waitForDom(() => Boolean(harness?.document.querySelector(`[data-testid="${params.dialogTestId}"]`)));

      const clickConfirm = async () => {
        const dialog = harness!.document.querySelector(`[data-testid="${params.dialogTestId}"]`)!;
        const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button"));
        const confirmBtn = buttons[buttons.length - 1]!;
        await act(async () => {
          confirmBtn.click();
          await Promise.resolve();
        });
        return confirmBtn;
      };

      if (params.settleReject) {
        const firstBtn = await clickConfirm();
        expect(firstBtn.disabled).toBe(true);
        expect(harness?.document.querySelector(`[data-testid="${params.dialogTestId}"]`)).not.toBeNull();
        await params.settleReject();
        await flushUi();
        expect(harness?.document.querySelector(`[data-testid="${params.dialogTestId}"]`)).not.toBeNull();
      }

      const confirmBtn = await clickConfirm();
      expect(confirmBtn.disabled).toBe(true);
      expect(harness?.document.querySelector(`[data-testid="${params.dialogTestId}"]`)).not.toBeNull();
      await params.settleResolve();
      await waitForDom(() => !harness?.document.querySelector(`[data-testid="${params.dialogTestId}"]`));
    };

    // 1. PublicSitesSection
    mounted = await renderWithApp(wrapInMemoryRouter(<PublicSitesSection />), {
      container: harness!.container,
      client,
    });
    await waitForDom(() => (harness?.container.textContent ?? "").includes("Research Garden"));
    await runDeleteCycle({
      dialogTestId: "public-site-delete-confirm",
      triggerOpen: async () => {
        const moreBtn = harness!.container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]');
        await act(async () => {
          moreBtn?.click();
          await Promise.resolve();
        });
        await waitForDom(() =>
          Array.from(harness!.document.querySelectorAll('[role="menuitem"]')).some((el) =>
            (el.textContent ?? "").includes("Delete Site"),
          ),
        );
        const delItem = Array.from(harness!.document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) =>
          (el.textContent ?? "").includes("Delete Site"),
        );
        await act(async () => {
          delItem?.click();
          await Promise.resolve();
        });
      },
      settleReject: async () => {
        await act(async () => {
          siteReject.reject(new Error("site delete failed"));
          await Promise.resolve();
        });
      },
      settleResolve: async () => {
        await act(async () => {
          siteResolve.resolve();
          await Promise.resolve();
        });
      },
    });
    expect(siteCalls).toBe(2);
    await mounted.unmount();
    mounted = null;

    // 2. RssPanel
    mounted = await renderWithApp(wrapInMemoryRouter(<RssPanel activeSpaces={[space]} />), {
      container: harness!.container,
      client,
    });
    await waitForDom(() => (harness?.container.textContent ?? "").includes("Example Feed"));
    await runDeleteCycle({
      dialogTestId: "rss-feed-delete-confirm",
      triggerOpen: async () => {
        const delBtn = harness!.container.querySelector<HTMLButtonElement>('button[aria-label="Delete"]');
        await act(async () => {
          delBtn?.click();
          await Promise.resolve();
        });
      },
      settleResolve: async () => {
        await act(async () => {
          feedResolve.resolve();
          await Promise.resolve();
        });
      },
    });
    expect(feedCalls).toBe(1);
    await mounted.unmount();
    mounted = null;

    // 3. WebhookPanel
    mounted = await renderWithApp(wrapInMemoryRouter(<WebhookPanel />), {
      container: harness!.container,
      client,
    });
    await waitForDom(() => (harness?.container.textContent ?? "").includes("Clipper Webhook"));
    await runDeleteCycle({
      dialogTestId: "webhook-delete-confirm",
      triggerOpen: async () => {
        const delBtn = harness!.container.querySelector<HTMLButtonElement>('button[aria-label="Delete"]');
        await act(async () => {
          delBtn?.click();
          await Promise.resolve();
        });
      },
      settleResolve: async () => {
        await act(async () => {
          webhookResolve.resolve();
          await Promise.resolve();
        });
      },
    });
    expect(webhookCalls).toBe(1);
  });

  it("WorkspaceSettings renders retryable error card on whoami failure and switches activeWorkspaceId BEFORE invalidating whoami on delete", async () => {
    let failWhoami = true;
    let deleted = false;
    const whoamiWorkspaceHeaders: Array<string | null> = [];
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (url.includes("/api/v1/whoami")) {
        const wsHeader = headers.get("x-inkade-workspace-id");
        whoamiWorkspaceHeaders.push(wsHeader);
        if (failWhoami) {
          return Promise.resolve(jsonResponse({ error: { message: "whoami failed" } }, 500));
        }
        const activeWs = deleted ? "ws_fallback" : (wsHeader ?? "ws_primary");
        return Promise.resolve(
          jsonResponse({
            workspaceId: activeWs,
            principalKind: "user",
            tokenId: null,
            tokenName: "Owner",
            userId: "usr_owner",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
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
            workspaces: deleted
              ? [makeWorkspaceEntry("ws_fallback", "Fallback Studio")]
              : [
                  makeWorkspaceEntry("ws_primary", "Primary Studio"),
                  makeWorkspaceEntry("ws_fallback", "Fallback Studio"),
                ],
          }),
        );
      }
      if (url.includes("/api/v1/workspaces/ws_primary") && method === "DELETE") {
        deleted = true;
        return Promise.resolve(jsonResponse({ deleted: true, workspaceId: "ws_primary" }));
      }
      if (url.includes("/api/v1/workspaces")) {
        return Promise.resolve(
          jsonResponse({
            workspaces: deleted
              ? [makeWorkspaceEntry("ws_fallback", "Fallback Studio")]
              : [
                  makeWorkspaceEntry("ws_primary", "Primary Studio"),
                  makeWorkspaceEntry("ws_fallback", "Fallback Studio"),
                ],
          }),
        );
      }
      return Promise.resolve(jsonResponse({ spaces: [], projects: [], workflowStates: [], members: [], invitations: [] }));
    });

    mounted = await renderWithApp(wrapInMemoryRouter(<WorkspaceSettings />), {
      container: harness!.container,
      client,
    });
    await waitForDom(() => Boolean(harness?.container.querySelector('[data-testid="workspace-settings-error"]')));
    const errorCard = harness!.container.querySelector('[data-testid="workspace-settings-error"]');
    expect(errorCard).not.toBeNull();
    const retryBtn = errorCard?.querySelector<HTMLButtonElement>("button");
    expect(retryBtn?.textContent).toContain("Retry");

    failWhoami = false;
    act(() => {
      retryBtn?.click();
    });
    await waitForDom(() => Boolean(harness?.container.querySelector('[data-testid="workspace-delete-btn"]')));

    whoamiWorkspaceHeaders.length = 0;
    act(() => {
      harness!.container.querySelector<HTMLButtonElement>('[data-testid="workspace-delete-btn"]')?.click();
    });
    await waitForDom(() => Boolean(document.body.querySelector<HTMLElement>('[role="alertdialog"]')));
    const dialog = document.body.querySelector<HTMLElement>('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    const input = dialog!.querySelector<HTMLInputElement>("input");
    expect(input).not.toBeNull();
    const proto = Object.getPrototypeOf(input!) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, "Primary Studio");
    input!.dispatchEvent(new Event("input", { bubbles: true }));
    input!.dispatchEvent(new Event("change", { bubbles: true }));
    await flushUi(3);

    const confirmBtn = Array.from(dialog!.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => !b.disabled && b.textContent?.includes("Delete"),
    );
    expect(confirmBtn).toBeDefined();
    act(() => {
      confirmBtn!.click();
    });
    await waitForDom(() => whoamiWorkspaceHeaders.length > 0 && deleted);
    // The invalidated whoami refetch MUST already carry the fallback workspace or updated activeWorkspaceId, NEVER ws_primary!
    const { getActiveWorkspaceId } = await import("../../lib/api.ts");
    expect(getActiveWorkspaceId()).toBe(asWorkspaceId("ws_fallback"));
    expect(whoamiWorkspaceHeaders).not.toContain("ws_primary");
  });

  it("wires M7 error retries, un-truncated domain pickers, bundle HTTP 404 vs network toast, and VoiceCaptureBar mergeWithNotes toggle", async () => {
    const client = createTestInkadeClient();
    type TranscribeFn = typeof client.ingestAudio.transcribe;
    type TranscribeInput = Parameters<TranscribeFn>[0];
    type TranscribeResult = Awaited<ReturnType<TranscribeFn>>;
    const calls: TranscribeInput[] = [];
    Object.defineProperty(client.ingestAudio, "transcribe", {
      configurable: true,
      value: (input: TranscribeInput) => {
        calls.push(input);
        return Promise.resolve({} as TranscribeResult);
      },
    });
    let failNotBuilt = true;
    Object.defineProperty(client.connect, "downloadPluginsArchive", {
      configurable: true,
      value: () =>
        Promise.reject(
          failNotBuilt
            ? new InkadeApiError(404, "NOT_FOUND", "not built")
            : new InkadeApiError(500, "INTERNAL_ERROR", "server error"),
        ),
    });

    const errors: string[] = [];
    const errorSpy = spyOn(inkadeNotifier, "error").mockImplementation((title: string) => {
      errors.push(title);
    });

    try {
      let retried = 0;
      const docs = Array.from({ length: 26 }, (_, i) =>
        makeTestDoc({ id: asDocumentId(`doc_p_${i + 1}`), title: `Doc ${i + 1}` }),
      );
      mounted = await renderWithApp(
        <>
          <ContextPackPreviewPanel
            data={null}
            isAdmin
            isError
            isFetching={false}
            onRetry={() => {
              retried += 1;
            }}
            onToggleEntityMode={() => undefined}
          />
          <ContextPackPinnedEntitiesSelector
            docs={docs}
            onTogglePinnedEntity={() => undefined}
            packPinnedEntities={[{ entityType: "document", entityId: docs[25]!.id }]}
            projects={[]}
            tasks={[]}
          />
          <BridgeDiagnosticsSection
            baseUrl="http://127.0.0.1:4500"
            hostLabelMap={{
              claude_code: "Claude Code",
              cursor: "Cursor",
              codex: "Codex",
              antigravity: "Antigravity",
              copilot: "GitHub Copilot",
              opencode: "OpenCode",
              pi: "Pi",
              bb_paseo: "BB / Paseo",
              http_url: "HTTP / MCP URL",
            }}
            selectedHost="codex"
          />
          <VoiceCaptureBar
            target="daily"
            userNotesMarkdown="Existing draft notes"
          />
        </>,
        { container: harness!.container, client },
      );
      await flushUi();

      const retryBtn = harness!.container.querySelector<HTMLButtonElement>(
        '[data-testid="context-pack-preview-retry-btn"]',
      );
      expect(retryBtn).not.toBeNull();
      act(() => {
        retryBtn!.click();
      });
      expect(retried).toBe(1);

      expect(harness!.container.textContent).toContain("Doc 26");
      expect(harness!.container.querySelector('[data-testid="pack-pin-doc-picker"]')).not.toBeNull();

      const dlBtn = Array.from(harness!.container.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent?.includes("Download Plugins"),
      );
      expect(dlBtn).toBeDefined();
      await act(async () => {
        dlBtn!.click();
        await Promise.resolve();
      });
      failNotBuilt = false;
      await act(async () => {
        dlBtn!.click();
        await Promise.resolve();
      });
      expect(errors).toHaveLength(2);
      expect(errors[0]).toContain("not built");
      expect(errors[1]).not.toContain("not built");

      const mergeBtn = harness!.container.querySelector<HTMLButtonElement>(
        '[data-testid="voice-merge-mode-toggle"]',
      );
      expect(mergeBtn?.getAttribute("aria-pressed")).toBe("true");
      act(() => {
        mergeBtn!.click();
      });
      expect(mergeBtn?.getAttribute("aria-pressed")).toBe("false");

      const fileInput = harness!.container.querySelector<HTMLInputElement>('input[type="file"]');
      expect(fileInput).not.toBeNull();
      Object.defineProperty(fileInput!, "files", {
        configurable: true,
        value: [new File(["data"], "clip.webm", { type: "audio/webm" })],
      });
      await act(async () => {
        fileInput!.dispatchEvent(new Event("change", { bubbles: true }));
        await Promise.resolve();
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]?.mode).toBe("raw_only");
      expect(calls[0]?.userNotesMarkdown).toBeUndefined();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("never elevates an admin API token to owner or exposes workspace/member mutations in WorkspaceSettings", async () => {
    const requests: Array<{ readonly method: string; readonly path: string }> = [];
    const workspaces = [
      makeWorkspaceEntry("ws_default", "Personal Studio", "owner"),
      makeWorkspaceEntry("ws_team", "Team Studio", "owner"),
    ];
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const path = new URL(url).pathname;
      const method = (init?.method ?? "GET").toUpperCase();
      requests.push({ method, path });
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "token",
            userId: null,
            tokenId: asApiTokenId("tok_admin_session"),
            tokenName: "Admin Automation Token",
            workspaceId: asWorkspaceId("ws_default"),
            workspaceRole: null,
            workspaces,
            scope: {
              permission: "admin",
              spaceIds: "*",
              includeDescendants: true,
              denyHardDelete: false,
              allowGovernanceMutation: true,
            },
            effectiveSummary: {
              permission: "admin",
              allowedSpaceIds: "*",
              includeDescendants: true,
              tagAllowlist: null,
              allowedEntityTypes: null,
              allowedTrustTiers: null,
              denyHardDelete: false,
              allowGovernanceMutation: true,
            },
            visibleSpaces: [],
          }),
        );
      }
      if (url.includes("/api/v1/workflow-states")) return Promise.resolve(jsonResponse({ states: [] }));
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(wrapInMemoryRouter(<WorkspaceSettings />), { container, client });
    await waitForDom(() => Boolean(container.querySelector('[data-testid="workspace-token-principal-badge"]')));

    const renameRow = container.querySelector('[data-setting-id="workspace-rename"]');
    expect(renameRow).not.toBeNull();
    expect(renameRow!.textContent).toContain(t("common.roleViewer"));
    expect(renameRow!.textContent).not.toContain(t("common.roleOwner"));
    expect(container.querySelector('[data-testid="workspace-token-principal-badge"]')?.textContent).toContain(
      t("settings.principalToken"),
    );

    const nameInput = container.querySelector<HTMLInputElement>(
      `input[aria-label="${t("settings.workspaceNameTitle")}"]`,
    );
    expect(nameInput?.disabled).toBe(true);
    expect(renameRow?.querySelector('button[type="submit"]')).toBeNull();

    const createBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
      btn.textContent?.includes(t("settings.workspaceCreateNewAction")),
    );
    expect(createBtn).toBeUndefined();
    expect(container.querySelector('[data-testid="workspace-delete-btn"]')).toBeNull();

    expect(container.querySelector('[data-testid="workspace-members-token-hint"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="workspace-invitations-readonly-hint"]')).not.toBeNull();
    expect(requests.some((r) => r.path.includes("/members"))).toBe(false);
    expect(requests.some((r) => r.path.includes("/invitations"))).toBe(false);
    expect(requests.some((r) => r.method !== "GET")).toBe(false);
  });

  it("renders alert error and retry action on WorkspaceMembersCard and WorkspaceInvitationsCard query failure", async () => {
    let failMembers = true;
    let failInvitations = true;
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "user",
            userId: asUserId("usr_1"),
            workspaceId: asWorkspaceId("ws_default"),
            workspaceRole: "owner",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
          }),
        );
      }
      if (url.includes("/members")) {
        if (failMembers) return Promise.resolve(jsonResponse({ error: "members boom" }, 500));
        return Promise.resolve(
          jsonResponse({
            members: [
              {
                workspaceId: asWorkspaceId("ws_default"),
                userId: asUserId("usr_1"),
                role: "owner",
                name: "Alice Owner",
                email: "alice@example.test",
                createdAt: WEB_TEST_ISO,
                updatedAt: WEB_TEST_ISO,
              },
            ],
          }),
        );
      }
      if (url.includes("/invitations")) {
        if (failInvitations) return Promise.resolve(jsonResponse({ error: "invites boom" }, 500));
        return Promise.resolve(jsonResponse({ invitations: [] }));
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(
      <>
        <WorkspaceMembersCard
          canManageMembers
          currentRole="owner"
          currentUserId={asUserId("usr_1")}
          workspaceId={asWorkspaceId("ws_default")}
        />
        <WorkspaceInvitationsCard
          canManageInvitations
          currentRole="owner"
          workspaceId={asWorkspaceId("ws_default")}
        />
      </>,
      { container, client },
    );

    await waitForDom(
      () =>
        Boolean(container.querySelector('[data-testid="workspace-members-error"]')) &&
        Boolean(container.querySelector('[data-testid="workspace-invitations-error"]')),
    );
    expect(container.querySelector('[data-testid="workspace-invites-empty"]')).toBeNull();
    expect(container.textContent).not.toContain(t("settings.workspaceMembersEmpty"));

    failMembers = false;
    failInvitations = false;
    const membersRetry = container.querySelector<HTMLButtonElement>('[data-testid="workspace-members-error"] button');
    const invitesRetry = container.querySelector<HTMLButtonElement>('[data-testid="workspace-invitations-error"] button');
    act(() => {
      membersRetry?.click();
      invitesRetry?.click();
    });

    await waitForDom(
      () =>
        Boolean(container.querySelector('[data-testid="workspace-invites-empty"]')) &&
        Boolean(container.textContent?.includes("Alice Owner")),
    );
    expect(container.querySelector('[data-testid="workspace-members-error"]')).toBeNull();
    expect(container.querySelector('[data-testid="workspace-invitations-error"]')).toBeNull();
  });
});
