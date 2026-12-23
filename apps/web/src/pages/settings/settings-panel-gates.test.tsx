import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asApiTokenId,
  asAuditBatchId,
  asAuditLogId,
  asDocumentId,
  asProjectRuleId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  type ApiTokenRecord,
  type AuditBatchDigestSummary,
  type AuditLogRecord,
  type ProjectScopeRule,
} from "@inkade/core";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type React from "react";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestSpace, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { ConnectedAgentsAndGuardrailsSection } from "../connect-ai/ConnectedAgentsAndGuardrailsSection.tsx";
import { AuditLogsSettings } from "./AuditLogsSettings.tsx";
import { RssPanel } from "./backup/RssPanel.tsx";
import { WebhookPanel } from "./backup/WebhookPanel.tsx";
import { IntelligenceSettings } from "./IntelligenceSettings.tsx";
import { SETTINGS_SECTION_REGISTRY } from "./registry.ts";
import { MatchTester } from "./scope-rules/MatchTester.tsx";
import { ScopeRuleRowList } from "./scope-rules/ScopeRuleRowList.tsx";
import { SettingsMobileHeader } from "./SettingsMobileHeader.tsx";
import { ShareLinksSettings } from "./ShareLinksSettings.tsx";
import { PublicSitesSection } from "./share-links/PublicSitesSection.tsx";
import { SpacesSettings } from "./SpacesSettings.tsx";
import { StorageAndDataSettings } from "./StorageAndDataSettings.tsx";
import { TemplatesSettings } from "./TemplatesSettings.tsx";
import { TokensAndScopeSettings } from "./TokensAndScopeSettings.tsx";
import { WorkflowStatesPanel } from "./WorkflowStatesPanel.tsx";
import { WorkspaceInvitationsCard } from "./WorkspaceInvitationsCard.tsx";
import { WorkspaceMembersCard } from "./WorkspaceMembersCard.tsx";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function wrapInMemoryRouter(element: React.ReactElement): React.ReactElement {
  const rootRoute = createRootRoute({ component: () => element });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/settings/integrations"] }),
  });
  return <RouterProvider router={router} />;
}

const ADMIN_WHOAMI = {
  principalKind: "user",
  userId: "usr_admin",
  workspaceId: "ws_default",
  workspaceRole: "owner",
  scope: {
    permission: "admin",
    spaceIds: "*",
    includeDescendants: true,
    denyHardDelete: false,
    allowGovernanceMutation: true,
  },
};

const READONLY_TOKEN_WHOAMI = {
  principalKind: "token",
  userId: null,
  tokenId: "tok_readonly",
  workspaceId: "ws_default",
  workspaceRole: null,
  scope: {
    permission: "read",
    spaceIds: "*",
    includeDescendants: true,
    denyHardDelete: true,
    allowGovernanceMutation: false,
  },
};

const VIEWER_USER_WHOAMI = {
  principalKind: "user",
  userId: "usr_viewer",
  workspaceId: "ws_default",
  workspaceRole: "viewer",
  scope: {
    permission: "read",
    spaceIds: "*",
    includeDescendants: true,
    denyHardDelete: true,
    allowGovernanceMutation: false,
  },
};

const EMPTY_BUCKETS = {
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
  quotaLimitBytes: 1024,
  usedRatio: 0,
  remainingPercent: 100,
  buckets: [],
};

describe("Phase 4 settings panel error shells, capability gates, and IA polish", () => {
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
    harness?.cleanup();
    harness = null;
  });

  it("renders retryable 403/500 error shells without false empty states across all managed panels", async () => {
    const space = makeTestSpace({ id: asSpaceId("spc_1"), name: "Research" });
    let recover = false;

    const cases: ReadonlyArray<{
      readonly name: string;
      readonly element: React.ReactElement;
      readonly errorTestId: string;
      readonly emptyTestId?: string;
      readonly forbiddenCopyCheck?: boolean;
      readonly failStatus: number;
    }> = [
      {
        name: "WorkspaceMembersCard",
        element: (
          <WorkspaceMembersCard
            currentRole="owner"
            currentUserId={asUserId("usr_admin")}
            workspaceId={asWorkspaceId("ws_default")}
          />
        ),
        errorTestId: "workspace-members-error",
        failStatus: 403,
      },
      {
        name: "WorkspaceInvitationsCard",
        element: (
          <WorkspaceInvitationsCard
            currentRole="owner"
            workspaceId={asWorkspaceId("ws_default")}
          />
        ),
        errorTestId: "workspace-invitations-error",
        emptyTestId: "workspace-invites-empty",
        failStatus: 500,
      },
      {
        name: "TokensAndScopeSettings (tokens)",
        element: <TokensAndScopeSettings />,
        errorTestId: "tokens-panel-error",
        emptyTestId: "tokens-panel-empty",
        forbiddenCopyCheck: true,
        failStatus: 403,
      },
      {
        name: "TokensAndScopeSettings (scope-rules)",
        element: <TokensAndScopeSettings />,
        errorTestId: "scope-rules-panel-error",
        emptyTestId: "scope-rules-panel-empty",
        failStatus: 500,
      },
      {
        name: "SpacesSettings",
        element: <SpacesSettings />,
        errorTestId: "spaces-panel-error",
        emptyTestId: "spaces-panel-empty",
        forbiddenCopyCheck: true,
        failStatus: 403,
      },
      {
        name: "ShareLinksSettings",
        element: <ShareLinksSettings />,
        errorTestId: "share-links-panel-error",
        emptyTestId: "share-links-panel-empty",
        failStatus: 500,
      },
      {
        name: "PublicSitesSection",
        element: <PublicSitesSection />,
        errorTestId: "public-sites-panel-error",
        emptyTestId: "public-sites-panel-empty",
        forbiddenCopyCheck: true,
        failStatus: 403,
      },
      {
        name: "AuditLogsSettings",
        element: <AuditLogsSettings />,
        errorTestId: "audit-logs-panel-error",
        emptyTestId: "audit-logs-panel-empty",
        forbiddenCopyCheck: true,
        failStatus: 403,
      },
      {
        name: "WorkflowStatesPanel",
        element: <WorkflowStatesPanel />,
        errorTestId: "workflow-states-panel-error",
        emptyTestId: "workflow-states-panel-empty",
        failStatus: 500,
      },
      {
        name: "TemplatesSettings",
        element: <TemplatesSettings />,
        errorTestId: "templates-panel-error",
        emptyTestId: "templates-panel-empty",
        forbiddenCopyCheck: true,
        failStatus: 403,
      },
      {
        name: "RssPanel",
        element: <RssPanel activeSpaces={[space]} />,
        errorTestId: "rss-panel-error",
        emptyTestId: "rss-panel-empty",
        failStatus: 500,
      },
      {
        name: "WebhookPanel",
        element: <WebhookPanel />,
        errorTestId: "webhook-panel-error",
        emptyTestId: "webhook-panel-empty",
        forbiddenCopyCheck: true,
        failStatus: 403,
      },
      {
        name: "StorageAndDataSettings",
        element: <StorageAndDataSettings />,
        errorTestId: "storage-panel-error",
        failStatus: 500,
      },
    ];

    for (const c of cases) {
      recover = false;
      const client = createTestInkadeClient((input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/api/v1/whoami")) return Promise.resolve(jsonResponse(ADMIN_WHOAMI));
        if (!recover) {
          const failRoutes = [
            "/members",
            "/invitations",
            "/tokens",
            "/scope-rules",
            "/spaces",
            "/share-links",
            "/public-sites",
            "/audit-logs",
            "/workflow-states",
            "/templates",
            "/rss-feeds",
            "/ingest-webhooks",
            "/attachments",
            "/workspace/storage-buckets",
          ];
          if (failRoutes.some((route) => url.includes(route))) {
            return Promise.resolve(jsonResponse({ error: { message: "boom" } }, c.failStatus));
          }
        }
        if (url.includes("/members")) return Promise.resolve(jsonResponse({ members: [] }));
        if (url.includes("/invitations")) return Promise.resolve(jsonResponse({ invitations: [] }));
        if (url.includes("/tokens")) return Promise.resolve(jsonResponse({ tokens: [] }));
        if (url.includes("/scope-rules")) return Promise.resolve(jsonResponse({ rules: [] }));
        if (url.includes("/spaces")) return Promise.resolve(jsonResponse({ spaces: [] }));
        if (url.includes("/share-links")) return Promise.resolve(jsonResponse({ shareLinks: [] }));
        if (url.includes("/public-sites")) return Promise.resolve(jsonResponse({ sites: [] }));
        if (url.includes("/audit-logs")) return Promise.resolve(jsonResponse({ auditLogs: [] }));
        if (url.includes("/audit-batches")) return Promise.resolve(jsonResponse({ batches: [] }));
        if (url.includes("/workflow-states")) return Promise.resolve(jsonResponse({ states: [] }));
        if (url.includes("/templates")) return Promise.resolve(jsonResponse({ templates: [] }));
        if (url.includes("/rss-feeds")) return Promise.resolve(jsonResponse({ feeds: [] }));
        if (url.includes("/ingest-webhooks")) return Promise.resolve(jsonResponse({ webhooks: [] }));
        if (url.includes("/attachments")) return Promise.resolve(jsonResponse({ attachments: [] }));
        if (url.includes("/entity-attachments")) return Promise.resolve(jsonResponse({ attachments: [] }));
        if (url.includes("/workspace/storage-buckets")) return Promise.resolve(jsonResponse(EMPTY_BUCKETS));
        if (url.includes("/documents")) return Promise.resolve(jsonResponse({ documents: [], total: 0 }));
        return Promise.resolve(jsonResponse({ ok: true }));
      });

      const container = harness!.document.createElement("div");
      harness!.document.body.appendChild(container);
      mounted = await renderWithApp(wrapInMemoryRouter(c.element), { container, client });

      const errEl = await waitForCondition(
        () => container.querySelector<HTMLElement>(`[data-testid="${c.errorTestId}"]`),
        { label: `${c.name} error callout` },
      );
      expect(errEl.getAttribute("role")).toBe("alert");
      if (c.emptyTestId) {
        expect(container.querySelector(`[data-testid="${c.emptyTestId}"]`)).toBeNull();
      }
      if (c.forbiddenCopyCheck) {
        expect(errEl.textContent).toContain("403");
      }

      const retryBtn = errEl.querySelector<HTMLButtonElement>("button");
      expect(retryBtn?.textContent).toContain("Retry");
      recover = true;
      act(() => {
        retryBtn?.click();
      });

      await waitForCondition(
        () => container.querySelector(`[data-testid="${c.errorTestId}"]`) === null,
        { label: `${c.name} recovers after retry` },
      );
      await mounted.unmount();
      mounted = null;
      container.remove();
    }
  });

  it("enforces fail-closed useSessionCapabilities gating on write controls across read-only sessions", async () => {
    const space = makeTestSpace({ id: asSpaceId("spc_ro"), name: "Readonly Space" });
    const batchId = asAuditBatchId("bat_ro_1");
    const batches: readonly AuditBatchDigestSummary[] = [
      {
        batchId,
        executionMode: "autonomous",
        tokenId: asApiTokenId("tok_ro_1"),
        tokenName: "Agent",
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
        targets: [{ entityType: "document", entityId: "doc_1" }],
        mutationCount: 1,
        reversible: true,
        reversed: false,
        summary: "Edit",
      },
    ];
    const logs: readonly AuditLogRecord[] = [
      {
        id: asAuditLogId("aud_ro_1"),
        workspaceId: asWorkspaceId("ws_default"),
        principalKind: "token",
        tokenId: asApiTokenId("tok_ro_1"),
        tokenName: "Agent",
        transport: "mcp",
        action: "document.update",
        resource: "document:doc_1",
        spaceId: space.id,
        documentId: asDocumentId("doc_1"),
        entityType: "document",
        entityId: "doc_1",
        batchId,
        decision: "allowed",
        reason: null,
        summary: "Edit",
        reversible: true,
        createdAt: WEB_TEST_ISO,
      },
    ];
    const token: ApiTokenRecord = {
      id: asApiTokenId("tok_ro_1"),
      workspaceId: asWorkspaceId("ws_default"),
      name: "Agent Token",
      tokenPrefix: "ink_ro",
      scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
      lastUsedAt: null,
      expiresAt: null,
      revokedAt: null,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) return Promise.resolve(jsonResponse(READONLY_TOKEN_WHOAMI));
      if (url.includes("/tokens")) return Promise.resolve(jsonResponse({ tokens: [token] }));
      if (url.includes("/scope-rules")) return Promise.resolve(jsonResponse({ rules: [] }));
      if (url.includes("/spaces")) return Promise.resolve(jsonResponse({ spaces: [space] }));
      if (url.includes("/share-links")) return Promise.resolve(jsonResponse({ shareLinks: [] }));
      if (url.includes("/public-sites")) return Promise.resolve(jsonResponse({ sites: [] }));
      if (url.includes("/audit-logs")) return Promise.resolve(jsonResponse({ auditLogs: logs }));
      if (url.includes("/audit-batches")) return Promise.resolve(jsonResponse({ batches }));
      if (url.includes("/workflow-states")) return Promise.resolve(jsonResponse({ states: [] }));
      if (url.includes("/templates")) return Promise.resolve(jsonResponse({ templates: [] }));
      if (url.includes("/rss-feeds")) return Promise.resolve(jsonResponse({ feeds: [] }));
      if (url.includes("/ingest-webhooks")) return Promise.resolve(jsonResponse({ webhooks: [] }));
      if (url.includes("/attachments")) return Promise.resolve(jsonResponse({ attachments: [] }));
      if (url.includes("/entity-attachments")) return Promise.resolve(jsonResponse({ attachments: [] }));
      if (url.includes("/workspace/storage-buckets")) return Promise.resolve(jsonResponse(EMPTY_BUCKETS));
      if (url.includes("/documents")) return Promise.resolve(jsonResponse({ documents: [], total: 0 }));
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    const container = harness!.document.createElement("div");
    harness!.document.body.appendChild(container);
    mounted = await renderWithApp(
      wrapInMemoryRouter(
        <>
          <WorkspaceMembersCard
            currentRole="viewer"
            currentUserId={asUserId("usr_viewer")}
            workspaceId={asWorkspaceId("ws_default")}
          />
          <WorkspaceInvitationsCard
            currentRole="viewer"
            workspaceId={asWorkspaceId("ws_default")}
          />
          <TokensAndScopeSettings />
          <SpacesSettings />
          <ShareLinksSettings />
          <PublicSitesSection />
          <AuditLogsSettings />
          <WorkflowStatesPanel />
          <TemplatesSettings />
          <RssPanel activeSpaces={[space]} />
          <WebhookPanel />
          <StorageAndDataSettings />
        </>,
      ),
      { container, client },
    );

    await waitForCondition(
      () =>
        Boolean(container.querySelector('[data-testid="tokens-panel-readonly-hint"]')) &&
        Boolean(container.querySelector('[data-testid="spaces-panel-readonly-hint"]')) &&
        Boolean(container.querySelector('[data-testid="audit-logs-panel-readonly-hint"]')) &&
        Boolean(container.querySelector('[data-testid="storage-import-readonly-hint"]')) &&
        Boolean(container.querySelector('[data-setting-id="cleanup-orphans"]')),
      { label: "readonly notices across panels" },
    );

    expect(container.querySelector('[data-testid="workspace-members-token-hint"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="workspace-invitations-readonly-hint"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="workflow-state-add-btn"]')).toBeNull();
    expect(container.querySelector(`[data-testid="rollback-batch-${batchId}"]`)).toBeNull();
    const text = container.textContent ?? "";
    expect(text).not.toContain("Create Token");
    expect(text).not.toContain("New Space");
    expect(text).not.toContain("New Template");
    expect(text).not.toContain("Add Feed");
    expect(text).not.toContain("New Webhook");

    const importBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("Import external data"),
    );
    expect(importBtn?.disabled).toBe(true);
    const cleanupBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.toLowerCase().includes("clean up orphan"),
    );
    expect(cleanupBtn).toBeDefined();
    expect(cleanupBtn?.disabled).toBe(true);

    // Also verify human viewer user cannot mutate members/invitations
    await mounted.unmount();
    mounted = null;

    const viewerClient = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) return Promise.resolve(jsonResponse(VIEWER_USER_WHOAMI));
      if (url.includes("/members")) {
        return Promise.resolve(
          jsonResponse({
            members: [
              {
                workspaceId: asWorkspaceId("ws_default"),
                userId: asUserId("usr_owner"),
                role: "owner",
                name: "Owner",
                email: "owner@example.test",
                createdAt: WEB_TEST_ISO,
                updatedAt: WEB_TEST_ISO,
              },
            ],
          }),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });
    mounted = await renderWithApp(
      <>
        <WorkspaceMembersCard
          currentRole="viewer"
          currentUserId={asUserId("usr_viewer")}
          workspaceId={asWorkspaceId("ws_default")}
        />
        <WorkspaceInvitationsCard
          currentRole="viewer"
          workspaceId={asWorkspaceId("ws_default")}
        />
      </>,
      { container, client: viewerClient },
    );
    await waitForCondition(
      () => Boolean(container.querySelector('[data-testid="workspace-members-readonly-hint"]')),
      { label: "viewer readonly members hint" },
    );
    expect(container.querySelector('button[aria-label="Remove member"]')).toBeNull();
    expect(container.querySelector('[data-testid="workspace-invitations-readonly-hint"]')).not.toBeNull();
  });

  it("renders matchTypeLabels, SettingsMobileHeader clear button, size='sm' selects, Built-in Intelligence badge, and Agent Kill Switch", async () => {
    const space = makeTestSpace({ id: asSpaceId("spc_1"), name: "Research" });
    const rule: ProjectScopeRule = {
      id: asProjectRuleId("rul_1"),
      workspaceId: asWorkspaceId("ws_default"),
      matchType: "git_remote",
      pattern: "github.com/acme/inkade",
      writableSpaceIds: [space.id],
      readonlySpaceIds: [],
      priority: 10,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };
    const token: ApiTokenRecord = {
      id: asApiTokenId("tok_live_1"),
      workspaceId: asWorkspaceId("ws_default"),
      name: "Cursor Agent",
      tokenPrefix: "ink_cur",
      scope: { permission: "write", spaceIds: [space.id], includeDescendants: true, denyHardDelete: true },
      lastUsedAt: null,
      expiresAt: null,
      revokedAt: null,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };

    const revokedIds: string[] = [];
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/v1/whoami")) return Promise.resolve(jsonResponse(ADMIN_WHOAMI));
      if (url.includes("/api/v1/tokens/tok_live_1/revoke") && method === "POST") {
        revokedIds.push("tok_live_1");
        return Promise.resolve(jsonResponse({ token: { ...token, revokedAt: WEB_TEST_ISO } }));
      }
      if (url.includes("/api/v1/tokens")) return Promise.resolve(jsonResponse({ tokens: [token] }));
      if (url.includes("/api/v1/ai/settings")) {
        return Promise.resolve(
          jsonResponse({
            settings: {
              workspaceId: "ws_default",
              enabled: false,
              provider: "openai",
              baseUrl: "https://api.openai.com/v1",
              model: "gpt-4o-mini",
              hasApiKey: false,
              apiKeyMasked: null,
              temperature: 0.7,
              embeddingProvider: "local",
              embeddingBaseUrl: "",
              embeddingModel: "local-128",
              hasEmbeddingApiKey: false,
              embeddingApiKeyMasked: null,
              updatedAt: WEB_TEST_ISO,
            },
          }),
        );
      }
      if (url.includes("/api/v1/search/index-status")) {
        return Promise.resolve(
          jsonResponse({
            status: { provider: "local", model: "local-128", dimensions: 128, indexedDocuments: 0, indexedChunks: 0, totalDocuments: 0, pendingJobs: 0, lastIndexedAt: null, reindexing: { active: false, processedDocs: 0, totalDocs: 0 } },
          }),
        );
      }
      if (url.includes("/api/v1/workspace/summary")) return Promise.resolve(jsonResponse({ spaces: [], tags: [], dailyActivity: [] }));
      if (url.includes("/api/v1/workspace/storage-buckets")) return Promise.resolve(jsonResponse(EMPTY_BUCKETS));
      if (url.includes("/api/v1/spaces")) return Promise.resolve(jsonResponse({ spaces: [space] }));
      if (url.includes("/api/v1/tags")) return Promise.resolve(jsonResponse({ tags: [] }));
      if (url.includes("/api/v1/members")) {
        return Promise.resolve(
          jsonResponse({
            members: [
              {
                workspaceId: asWorkspaceId("ws_default"),
                userId: asUserId("usr_other"),
                role: "editor",
                name: "Bob Editor",
                email: "bob@example.test",
                createdAt: WEB_TEST_ISO,
                updatedAt: WEB_TEST_ISO,
              },
            ],
          }),
        );
      }
      if (url.includes("/invitations")) return Promise.resolve(jsonResponse({ invitations: [] }));
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    let filterValue = "agent";
    mounted = await renderWithApp(
      wrapInMemoryRouter(
        <>
          <SettingsMobileHeader
            activeSection="integrations"
            filteredSections={SETTINGS_SECTION_REGISTRY}
            filterQuery={filterValue}
            isModal={false}
            onFilterChange={(next) => {
              filterValue = next;
            }}
          />
          <ScopeRuleRowList
            isPending={false}
            matchedRuleIds={new Set()}
            onEdit={() => undefined}
            rules={[rule]}
            spaceById={new Map([[space.id, space]])}
          />
          <MatchTester
            matchedRules={[
              {
                rule,
                writableSpaceIds: [space.id],
                readonlySpaceIds: [],
                allReadableSpaceIds: [space.id],
              },
            ]}
            onTestInputChange={() => undefined}
            spaceById={new Map([[space.id, space]])}
            testInput="inkade"
          />
          <IntelligenceSettings />
          <WorkspaceMembersCard
            currentRole="owner"
            currentUserId={asUserId("usr_admin")}
            workspaceId={asWorkspaceId("ws_default")}
          />
          <WorkspaceInvitationsCard
            currentRole="owner"
            workspaceId={asWorkspaceId("ws_default")}
          />
          <ConnectedAgentsAndGuardrailsSection
            bridgeSessions={[]}
            canAdminTokens
            onlineBridgeCount={0}
            spaces={[space]}
          />
        </>,
      ),
      { container: harness!.container, client },
    );

    const clearBtn = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>('button[aria-label="Clear filter"]'),
      { label: "mobile header clear button" },
    );
    act(() => {
      clearBtn.click();
    });
    expect(filterValue).toBe("");

    // Localized matchTypeLabels on both ScopeRuleRowList and MatchTester
    expect(harness!.container.textContent).toContain("git_remote (Remote URL)");
    expect(harness!.container.textContent).toContain("Workspace Built-in");

    // Size="sm" alignment (sm:h-7 instead of standalone h-8 override on member/invitation SelectTriggers)
    // and connected agent kill switch tucked inside row overflow menu instead of a red-shield wall.
    await waitForCondition(
      () =>
        Boolean(harness!.container.querySelector('[data-testid="agent-actions-menu-tok_live_1"]')) &&
        Boolean(harness!.container.querySelector('button[role="combobox"][aria-label="Role"]')) &&
        Boolean(
          harness!.container.querySelector('button[role="combobox"][aria-label="Expires in (days)"]'),
        ),
      { label: "connected agent overflow menu and size=sm selects" },
    );
    const roleSelect = harness!.container.querySelector<HTMLElement>(
      'button[role="combobox"][aria-label="Role"]',
    );
    const expirySelect = harness!.container.querySelector<HTMLElement>(
      'button[role="combobox"][aria-label="Expires in (days)"]',
    );
    expect(roleSelect?.className).toContain("sm:h-7");
    expect(expirySelect?.className).toContain("sm:h-7");
    expect(harness!.container.querySelector('[data-testid="agent-kill-switch-tok_live_1"]')).toBeNull();

    // Open row overflow menu -> Trigger Agent Kill Switch confirmation -> revoke
    const menuTrigger = harness!.container.querySelector<HTMLButtonElement>(
      '[data-testid="agent-actions-menu-tok_live_1"]',
    )!;
    act(() => {
      menuTrigger.click();
    });
    const killBtn = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLElement>('[data-testid="agent-kill-switch-tok_live_1"]'),
      { label: "kill switch menu item visible" },
    );
    act(() => {
      killBtn.click();
    });
    const confirmDialog = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLElement>('[data-testid="agent-kill-switch-confirm"]'),
      { label: "kill switch confirm dialog" },
    );
    const confirmBtn = Array.from(confirmDialog.querySelectorAll<HTMLButtonElement>("button")).at(-1);
    act(() => {
      confirmBtn?.click();
    });
    await waitForCondition(() => revokedIds.length === 1, { label: "kill switch revoke API called" });
    expect(revokedIds).toEqual(["tok_live_1"]);
  });
});
