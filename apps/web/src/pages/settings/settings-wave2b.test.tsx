import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asAuditLogId,
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type ApiTokenRecord,
  type AuditLogRecord,
} from "@inkade/core";
import type { DeadLetterRecord, SyncDiagnosticEntry, SyncEngineState } from "@inkade/sync-engine";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type React from "react";
import { act, useState } from "react";
import type { OfflineSyncControlProps } from "../../features/sync/index.ts";
import { disposeAppMirrorSchedulerRuntime } from "../../features/desktop/index.ts";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc, makeTestSpace, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { AuditLogsSettings, isReadOnlyAuditPollingEntry } from "./AuditLogsSettings.tsx";
import { CaptureSettings } from "./CaptureSettings.tsx";
import { IntegrationsSettings } from "./IntegrationsSettings.tsx";
import { OfflineSyncSections } from "./OfflineSyncSettings.tsx";
import { SecurityAndAuditSettings } from "./SecurityAndAuditSettings.tsx";
import { SecuritySettings } from "./SecuritySettings.tsx";
import { SettingsLayout } from "./SettingsLayout.tsx";
import { StorageAndDataSettings } from "./StorageAndDataSettings.tsx";
import { SyncAndMirrorSettings } from "./SyncAndMirrorSettings.tsx";
import { TokensAndScopeSettings } from "./TokensAndScopeSettings.tsx";

function makeAuditLog(
  id: string,
  action: string,
  resource: string,
  transport: "rest" | "mcp",
  reversible: boolean,
): AuditLogRecord {
  return {
    id: asAuditLogId(id),
    workspaceId: asWorkspaceId("ws_default"),
    principalKind: "token",
    tokenId: asApiTokenId("tok_partner_1"),
    tokenName: "Claude Code Partner",
    transport,
    action,
    resource,
    spaceId: null,
    documentId: null,
    entityType: "document",
    entityId: resource.startsWith("doc_") ? resource : null,
    decision: "allowed",
    reason: null,
    summary: null,
    reversible,
    createdAt: WEB_TEST_ISO,
  };
}

const READ_PULL_LOG = makeAuditLog("aud_read_poll", "POST /api/v1/sync/pull", "/api/v1/sync/pull", "rest", false);
const READ_SEMANTIC_LOG = makeAuditLog("aud_semantic_read", "POST /api/v1/search/semantic", "/api/v1/search/semantic", "rest", false);
const WRITE_DOC_LOG = makeAuditLog("aud_write_doc", "update_document", "doc_web_test_1", "mcp", true);

const MOCK_TOKENS: readonly ApiTokenRecord[] = [
  {
    id: asApiTokenId("tok_partner_1"),
    workspaceId: asWorkspaceId("ws_default"),
    name: "Claude Code Partner",
    tokenPrefix: "ink_live_abc",
    scope: { spaceIds: "*", includeDescendants: true, tagAllowlist: [], allowedEntityTypes: ["document", "outline_node"], permission: "write", denyHardDelete: true },
    lastUsedAt: WEB_TEST_ISO,
    expiresAt: null,
    revokedAt: null,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
  },
];

const MOCK_ROUTE_PAYLOADS: ReadonlyArray<readonly [string, unknown]> = [
  ["/whoami", { principalKind: "user", userId: "usr_owner", tokenId: null, name: "owner", workspaceId: "ws_default", workspaceRole: "owner", scope: { spaceIds: "*", includeDescendants: true, tagAllowlist: null, allowedEntityTypes: null, allowedTrustTiers: null, permission: "admin", denyHardDelete: false, allowGovernanceMutation: true } }],
  ["/spaces", { spaces: [makeTestSpace({ id: asSpaceId("spc_research"), name: "Research", slug: "research" })] }],
  ["/documents", { documents: [makeTestDoc()], total: 1, hasMore: false }],
  ["/connect/status", { ok: true, mcpEndpoint: "http://127.0.0.1:3456/mcp", totalTools: 28, activeTokensCount: 1, contextPacksCount: 0, recentMcpCalls: [] }],
  [
    "/wake/sessions",
    {
      sessions: [
        { id: "br_1", workspaceId: "ws_default", harnessName: "claude_code", status: "online", pid: 1001, workspacePath: "/repo/inkade", capabilities: { wakesIdle: true, hookDialect: "claude", watch: true }, lastSeenAt: WEB_TEST_ISO, registeredAt: WEB_TEST_ISO },
        { id: "br_2", workspaceId: "ws_default", harnessName: "cursor", status: "offline", pid: 1002, workspacePath: "/repo/other", capabilities: {}, lastSeenAt: WEB_TEST_ISO, registeredAt: WEB_TEST_ISO },
      ],
    },
  ],
  ["/tokens", { tokens: MOCK_TOKENS }],
  ["/scope-rules", { rules: [{ id: "scp_1", matchType: "glob", pattern: "/notes/**", readonlySpaceIds: [], writableSpaceIds: ["spc_research"], priority: 10, enabled: true, createdAt: WEB_TEST_ISO }] }],
  ["/audit-logs", { auditLogs: [READ_PULL_LOG, READ_SEMANTIC_LOG, WRITE_DOC_LOG] }],
  ["/audit-batches", { batches: [] }],
  ["/artifacts/runtime-config", { mode: "isolated_origin", sameSite: false, appOrigin: "http://localhost:3456", sandboxOriginPattern: "http://{id}.sandbox.localhost:3456", hostCookiePrefixEnabled: true, allowedNetworkOrigins: [] }],
  ["/workspace/storage-buckets", { articleCount: 1, outlineCount: 0, clipCount: 0, totalDocumentCount: 1, trashedDocumentCount: 0, indexedCount: 1, attachmentCount: 0, attachmentBytes: 0, contentBytes: 2048, totalUsedBytes: 2048, quotaLimitBytes: 1048576, usedRatio: 0.002, remainingPercent: 99.8, buckets: [] }],
  ["/attachments", { attachments: [] }],
  ["/context-packs", { packs: [] }],
  ["/rss-feeds", { feeds: [] }],
  ["/ingest-webhooks", { webhooks: [] }],
  ["/tags", { tags: [] }],
];

function createWave2bMockClient() {
  return createTestInkadeClient((input) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const match = MOCK_ROUTE_PAYLOADS.find(([prefix]) => rawUrl.includes(prefix));
    return Promise.resolve(
      new Response(JSON.stringify(match ? match[1] : { ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  });
}

async function waitForDom(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start >= timeoutMs) throw new Error("Timed out waiting for DOM condition");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
}

async function clickEl(el: Element): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
}

async function setInputValue(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
}

async function renderWithRouter(ui: React.ReactElement, dom: WebDomHarness) {
  dom.window.scrollTo = () => {};
  globalThis.scrollTo = () => {};
  dom.window.Element.prototype.scrollIntoView = () => {};
  const rootRoute = createRootRoute({ component: () => ui });
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ["/settings"] }) });
  await router.load();
  return renderWithApp(<RouterProvider router={router} />, { client: createWave2bMockClient(), container: dom.container });
}

function makeSyncControlProps(
  stateOverrides: Partial<SyncEngineState> = {},
  deadLetters: readonly DeadLetterRecord[] = [],
  diagnostics: readonly SyncDiagnosticEntry[] = [],
): OfflineSyncControlProps {
  return {
    state: {
      phase: "idle", online: true, isLeader: true, namespace: "ws_default:usr_owner",
      clientId: "cli_test_abc", serverInstanceId: "srv_1", syncEpoch: "ep_3", lastSeq: 42,
      bootstrapComplete: true, pendingCount: 0, inFlightCount: 0, conflictCount: 0,
      deadLetterCount: deadLetters.length, pendingBlobCount: 0, mergeReviewCount: 0,
      droppedLegacyMutationsCount: 0,
      protocolMismatchBlocked: false, blockedReason: null, protocolMismatch: null,
      lastSyncAt: WEB_TEST_ISO, lastError: null, quotaDegradedLevel: 0, ...stateOverrides,
    },
    syncing: false, verifying: false, exportingEscape: false, rebuildingReplica: false,
    busyDeadLetterId: null, deadLetters, diagnostics,
    onSyncNow: async () => {}, onVerifyAndRepair: async () => {}, onExportEscapeZip: async () => {},
    onRebuildReplicaOnly: async () => {}, onRetryDeadLetter: async () => {}, onDiscardDeadLetter: async () => {},
  };
}

let harness: WebDomHarness | null = null;
function setupDom(locale: "zh-CN" | "en-US" = "zh-CN"): WebDomHarness {
  harness = installWebDomHarness({ locale });
  return harness;
}

afterEach(() => {
  disposeAppMirrorSchedulerRuntime();
  harness?.cleanup();
  harness = null;
});

describe("Wave 2B settings pages grammar convergence", () => {
  test("IntegrationsSettings focuses on External Agents and delegates Clipper/RSS/Webhook/Audio/Briefings to CaptureSettings", async () => {
    const dom = setupDom("zh-CN");
    const app = await renderWithRouter(<IntegrationsSettings />, dom);
    await waitForDom(() => Boolean(dom.container.querySelector('[data-testid="connect-preset-grid"]')));
    await waitForDom(() => dom.container.textContent?.includes("Claude Code Partner") ?? false);
    expect(dom.container.querySelectorAll('[role="tablist"]').length).toBe(0);
    const grid = dom.container.querySelector('[data-testid="connect-preset-grid"]');
    expect(grid?.className).toContain("sm:grid-cols-2");
    expect(grid?.className).not.toContain("sm:grid-cols-4");
    for (const id of ["integrations-mcp", "integrations-connected-agents", "integrations-bridge-diagnostics"]) {
      expect(dom.container.querySelector(`[data-setting-id="${id}"]`)).not.toBeNull();
    }
    const connectedEl = dom.container.querySelector('[data-setting-id="integrations-connected-agents"]')!;
    const presetEl = dom.container.querySelector('[data-setting-id="integrations-mcp"]')!;
    expect(connectedEl.parentElement?.className ?? "").not.toContain("order-");
    expect(presetEl.className).not.toContain("order-");
    expect(
      Boolean(connectedEl.compareDocumentPosition(presetEl) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    for (const id of ["integrations-clipper", "integrations-rss", "integrations-webhook", "integrations-audio"]) {
      expect(dom.container.querySelector(`[data-setting-id="${id}"]`)).toBeNull();
    }
    const diagTrigger = dom.container.querySelector('[data-setting-id="integrations-bridge-diagnostics"] button[aria-expanded]');
    expect(diagTrigger?.getAttribute("aria-expanded")).toBe("false");
    if (diagTrigger) await clickEl(diagTrigger);
    await waitForDom(() => diagTrigger?.getAttribute("aria-expanded") === "true");
    await waitForDom(() => dom.container.textContent?.includes("MCP 端点") ?? false);
    await app.unmount();
    dom.reset();

    const captureApp = await renderWithRouter(<CaptureSettings />, dom);
    await waitForDom(() => Boolean(dom.container.querySelector('[data-setting-id="integrations-clipper"]')));
    for (const id of ["integrations-clipper", "integrations-briefings", "integrations-rss", "integrations-webhook", "integrations-audio"]) {
      expect(dom.container.querySelector(`[data-setting-id="${id}"]`)).not.toBeNull();
    }
    await captureApp.unmount();
  });

  test("TokensAndScopeSettings renders uniform SettingsGroup headers, single autonomy link summary, and collapsed MatchTester disclosure", async () => {
    const dom = setupDom("zh-CN");
    const app = await renderWithRouter(<TokensAndScopeSettings />, dom);
    await waitForDom(() => Boolean(dom.container.querySelector('[data-setting-id="scope-autonomy"]')));
    const headings = Array.from(dom.container.querySelectorAll("h2")).map((el) => el.textContent?.trim());
    expect(headings).toEqual(["受控 API 令牌与 MCP 接入", "快捷自主权治理档位", "目录作用域规则"]);
    expect(dom.container.querySelector('[data-autonomy-stop="read_only"]')).toBeNull();
    expect(dom.container.querySelector('[data-testid="tokens-scope-open-autonomy"]')).not.toBeNull();
    expect(dom.container.querySelector('[class*="border-dashed"]')).toBeNull();
    expect(dom.container.querySelector('[data-setting-id="scope-matcher"] input')).toBeNull();
    const matcherBtn = dom.container.querySelector('[data-setting-id="scope-matcher"] button[aria-expanded]');
    expect(matcherBtn?.getAttribute("aria-expanded")).toBe("false");
    if (matcherBtn) await clickEl(matcherBtn);
    await waitForDom(() => Boolean(dom.container.querySelector('[data-setting-id="scope-matcher"] input')));
    await app.unmount();
  });

  test("OfflineSyncSettings and SyncAndMirrorSettings eliminate double headers and fold tech diagnostics", async () => {
    const dom = setupDom("zh-CN");
    const app = await renderWithRouter(<SyncAndMirrorSettings />, dom);
    await waitForDom(() => Boolean(dom.container.querySelector('[data-setting-id="sync-markdown-mirror"]')));
    expect((dom.container.textContent ?? "").match(/SyncEngine\s*运行状态/giu)?.length ?? 0).toBeLessThanOrEqual(1);
    const mirrorAnchor = dom.container.querySelector('[data-setting-id="sync-markdown-mirror"]');
    expect(mirrorAnchor?.className).not.toContain("ring-2");
    await app.unmount();
    dom.reset();

    const healthyApp = await renderWithApp(
      <OfflineSyncSections
        syncProps={makeSyncControlProps({}, [], [
          { id: "diag_1", timestamp: WEB_TEST_ISO, level: "info", phase: "pull", message: "sync-ok-probe" },
        ])}
      />,
      { client: createWave2bMockClient(), container: dom.container },
    );
    await waitForDom(() => dom.container.textContent?.includes("离线同步状态") ?? false);
    expect(dom.container.textContent).toContain("已同步 ·");
    const advancedSection = dom.container.querySelector('[data-testid="sync-advanced-maintenance"]');
    expect(advancedSection).not.toBeNull();
    expect(advancedSection?.querySelector("details")).toBeNull();
    expect(advancedSection?.querySelector('[data-slot="settings-disclosure"]')).not.toBeNull();
    const techToggles = dom.container.querySelectorAll('[data-setting-id="sync-diagnostics"] button[aria-expanded]');
    expect(techToggles).toHaveLength(1);
    const techToggle = techToggles[0] as HTMLElement | undefined;
    expect(techToggle?.getAttribute("aria-expanded")).toBe("false");
    if (techToggle) await clickEl(techToggle);
    await waitForDom(() => techToggle?.getAttribute("aria-expanded") === "true");
    expect(dom.container.textContent).toContain("ws_default:usr_owner");
    expect(dom.container.textContent).toContain("sync-ok-probe");
    expect(dom.container.textContent).toContain("复制诊断信息");
    await healthyApp.unmount();
    dom.reset();

    const pendingApp = await renderWithApp(
      <OfflineSyncSections
        syncProps={makeSyncControlProps({ pendingCount: 4, conflictCount: 1 }, [
          {
            mutationId: "dl_1", clientId: "cli_test_abc", clientSeq: 1, partitionKey: "doc:doc_web_test_1",
            dependsOn: [], errorCode: "CONFLICT", errorMessage: "Version mismatch", failedAt: WEB_TEST_ISO,
            retryable: false, op: { op: "prose.patch", documentId: asDocumentId("doc_web_test_1"), baseVersion: 1, baseContentSha256: "b".repeat(64), contentMarkdown: "# Body", contentSha256: "a".repeat(64), referencedAttachmentIds: [] },
          },
        ])}
      />,
      { client: createWave2bMockClient(), container: dom.container },
    );
    await waitForDom(() => dom.container.textContent?.includes("待推送 4 项") ?? false);
    expect(dom.container.textContent).toContain("Version mismatch");
    await pendingApp.unmount();
    dom.reset();

    // F-P2-17: in-flight mutations count as pending_upload in status card
    const inFlightApp = await renderWithApp(
      <OfflineSyncSections syncProps={makeSyncControlProps({ pendingCount: 0, inFlightCount: 2 })} />,
      { client: createWave2bMockClient(), container: dom.container },
    );
    await waitForDom(() => dom.container.textContent?.includes("待推送 2 项") ?? false);
    expect(
      dom.container.querySelector("[data-sync-five-state]")?.getAttribute("data-sync-five-state"),
    ).toBe("pending_upload");
    await inFlightApp.unmount();
  });

  test("StorageAndDataSettings folds attachments & migration and opens import inside Dialog", async () => {
    const dom = setupDom("zh-CN");
    const app = await renderWithRouter(<StorageAndDataSettings />, dom);
    await waitForDom(() =>
      Boolean(dom.container.querySelector('[data-setting-id="export-zip"]')) &&
      Boolean(dom.container.querySelector('[data-setting-id="cleanup-orphans"]')),
    );
    expect(dom.container.querySelector('[data-setting-id="storage-attachments"] button[aria-expanded]')?.getAttribute("aria-expanded")).toBe("false");
    expect(dom.container.querySelector('[data-setting-id="storage-migration"] button[aria-expanded]')?.getAttribute("aria-expanded")).toBe("false");
    const openImportBtn = Array.from(dom.container.querySelectorAll("button")).find((btn) => btn.textContent?.includes("导入外部数据"));
    expect(openImportBtn).toBeDefined();
    expect(dom.document.querySelector('[role="dialog"]')).toBeNull();
    if (openImportBtn) await clickEl(openImportBtn);
    await waitForDom(() => Boolean(dom.document.querySelector('[role="dialog"]')));
    await app.unmount();
  });

  test("SecurityAndAuditSettings unifies actions, folds sandbox details, and filters read-only polling", async () => {
    expect(isReadOnlyAuditPollingEntry(READ_PULL_LOG)).toBe(true);
    expect(isReadOnlyAuditPollingEntry(READ_SEMANTIC_LOG)).toBe(true);
    expect(isReadOnlyAuditPollingEntry(WRITE_DOC_LOG)).toBe(false);
    const dom = setupDom("zh-CN");
    const app = await renderWithRouter(<SecurityAndAuditSettings />, dom);
    await waitForDom(() => Boolean(dom.container.querySelector('[data-setting-id="security-sandbox"]')));
    expect(dom.container.querySelector('[data-setting-id="security-sandbox"] button[aria-expanded]')?.getAttribute("aria-expanded")).toBe("false");
    expect(dom.container.textContent).toContain("双源强隔离");
    await waitForDom(() => dom.container.textContent?.includes("update_document") ?? false);
    expect(dom.container.textContent).not.toContain("POST /api/v1/sync/pull");
    expect(dom.container.textContent).not.toContain("POST /api/v1/search/semantic");
    const readOnlySwitch = dom.container.querySelector<HTMLButtonElement>('[data-setting-id="security-audit-logs"] [role="switch"]');
    expect(readOnlySwitch?.getAttribute("aria-checked")).toBe("false");
    if (readOnlySwitch) await clickEl(readOnlySwitch);
    await waitForDom(() => dom.container.textContent?.includes("POST /api/v1/sync/pull") ?? false);
    expect(dom.container.textContent).toContain("POST /api/v1/search/semantic");
    await app.unmount();
    dom.reset();

    const standaloneSec = await renderWithRouter(<SecuritySettings />, dom);
    await waitForDom(() => Boolean(dom.container.querySelector('[data-setting-id="security-sandbox"]')));
    await standaloneSec.unmount();
    dom.reset();

    const standaloneAudit = await renderWithRouter(<AuditLogsSettings />, dom);
    await waitForDom(() => Boolean(dom.container.querySelector('[data-setting-id="security-audit-logs"]')));
    expect(
      dom.container.querySelector('[data-setting-id="security-audit-logs"]')?.className,
    ).not.toContain("ring-2");
    await standaloneAudit.unmount();
  });

  test("SettingsLayout search auto-expands matching SettingsDisclosure across Wave 2B sections", async () => {
    const dom = setupDom("zh-CN");
    function StatefulSettingsHarness(): React.ReactElement {
      const [section, setSection] = useState<Parameters<typeof SettingsLayout>[0]["activeSection"]>("integrations");
      return (
        <SettingsLayout activeSection={section} mode="modal" onSelectSection={setSection} track="workspace">
          {section === "integrations" ? <IntegrationsSettings /> : <SecurityAndAuditSettings />}
        </SettingsLayout>
      );
    }
    const app = await renderWithRouter(<StatefulSettingsHarness />, dom);
    try {
      await waitForDom(() => Boolean(dom.container.querySelector('[data-testid="connect-preset-grid"]')));
    await waitForDom(() => dom.container.textContent?.includes("Claude Code Partner") ?? false);
      const searchInput = dom.container.querySelector<HTMLInputElement>("input");
      expect(searchInput).not.toBeNull();
      if (searchInput) await setInputValue(searchInput, "沙箱");
      await waitForDom(() => Array.from(dom.document.querySelectorAll("button")).some((btn) => btn.textContent?.includes("默认启用的纵深防护机制")));
      const hitBtn = Array.from(dom.document.querySelectorAll("button")).find((btn) => btn.textContent?.includes("默认启用的纵深防护机制"));
      expect(hitBtn).toBeDefined();
      if (hitBtn) await clickEl(hitBtn);
      await waitForDom(() => Boolean(dom.container.querySelector('[data-setting-id="security-sandbox"]')));
      expect(dom.container.querySelector('[data-setting-id="security-sandbox"] button[aria-expanded]')?.getAttribute("aria-expanded")).toBe("true");
    } finally {
      await app.unmount();
    }
  });
});
