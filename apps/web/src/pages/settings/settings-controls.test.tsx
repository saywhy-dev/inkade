import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asApiTokenId,
  asAuditBatchId,
  asDocumentId,
  asProjectRuleId,
  asShareLinkId,
  asSpaceId,
  asWorkspaceId,
  type ApiTokenRecord,
  type BatchRollbackResult,
  type ImportCommitResult,
  type ImportPreviewResult,
  type ProjectScopeRule,
  type ShareLink,
  type StorageBucketsResponse,
  type WorkspaceMember,
  type WorkspaceTagEntry,
} from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type React from "react";
import { act } from "react";
import { SyncNamespaceRegistry } from "@inkade/sync-engine/browser";
import { SqliteFtsSearchIndex, SqliteOutboxStore, SqliteReplicaStore } from "@inkade/sync-engine/sqlite-adapter";
import { registerStorageHealthWorkerPortFactoryForTests } from "../../features/sync/index.ts";
import { createWebSyncRuntime } from "../../lib/sync-runtime.ts";
import { resetWebSessionLifecycleForTests } from "../../lib/sync-runtime/web-session-lifecycle.ts";
import { createInMemorySqliteWorkerPortFactory } from "../../test-utils/sqlite-test-harness.ts";
import { disposeAppMirrorSchedulerRuntime } from "../../features/desktop/index.ts";
import { resetInkadeClient } from "../../lib/api.ts";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestSpace, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { BackupImportTab } from "./BackupImportTab.tsx";
import { OfflineSyncSections, OfflineSyncSettings } from "./OfflineSyncSettings.tsx";
import { IntegrationsSettings } from "./IntegrationsSettings.tsx";
import { resolveLegacyMirrorRedirect } from "../SettingsPage.tsx";
import {
  isValidOrAliasedSettingsSection,
  resolveLegacySettingsSectionTarget,
  resolveSettingsSection,
} from "./types.ts";
import { SecurityAndAuditSettings } from "./SecurityAndAuditSettings.tsx";
import { ShareLinksSettings } from "./ShareLinksSettings.tsx";
import { StorageAndDataSettings } from "./StorageAndDataSettings.tsx";
import { StorageSettings } from "./StorageSettings.tsx";
import { SyncAndMirrorSettings } from "./SyncAndMirrorSettings.tsx";
import { SpacesSettings } from "./SpacesSettings.tsx";
import { TagsTemplatesSettings } from "./TagsTemplatesSettings.tsx";
import { TokensAndScopeSettings } from "./TokensAndScopeSettings.tsx";
import { WorkspaceInvitationsCard } from "./WorkspaceInvitationsCard.tsx";
import { WorkspaceMembersCard } from "./WorkspaceMembersCard.tsx";

interface RecordedFetch {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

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

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  const proto = Object.getPrototypeOf(input) as HTMLInputElement;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function findButton(root: ParentNode, matcher: (label: string) => boolean): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
    matcher((btn.textContent ?? "").trim()),
  );
}

async function clickMenuItem(label: string): Promise<void> {
  const item = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
    (node) => node.textContent?.includes(label),
  );
  expect(item).toBeDefined();
  await act(async () => {
    item!.click();
    await Promise.resolve();
  });
  await flushUi(4);
}

async function confirmDialogAction(
  root: ParentNode,
  label: string,
  testId?: string,
): Promise<void> {
  const scoped = testId ? root.querySelector<HTMLElement>(`[data-testid="${testId}"]`) : null;
  const dialogs = Array.from(
    root.querySelectorAll<HTMLElement>('[role="alertdialog"], [role="dialog"]'),
  );
  const dialog = scoped ?? dialogs.at(-1) ?? null;
  expect(dialog).not.toBeNull();
  const confirm = findButton(dialog!, (text) => text.includes(label));
  expect(confirm).toBeDefined();
  await act(async () => {
    confirm!.click();
    await Promise.resolve();
  });
  await flushUi(8);
}

function makeTestToken(overrides: Partial<ApiTokenRecord> = {}): ApiTokenRecord {
  return {
    id: asApiTokenId("tok_existing_1"),
    workspaceId: asWorkspaceId("ws_default"),
    name: "Primary Agent",
    tokenPrefix: "ink_prim",
    scope: {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    },
    expiresAt: null,
    lastUsedAt: null,
    revokedAt: null,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    ...overrides,
  };
}

function makeTestRule(overrides: Partial<ProjectScopeRule> = {}): ProjectScopeRule {
  return {
    id: asProjectRuleId("rule_eng_1"),
    workspaceId: asWorkspaceId("ws_default"),
    matchType: "repo_name",
    pattern: "inkade*",
    writableSpaceIds: [asSpaceId("spc_eng")],
    readonlySpaceIds: [],
    extraInstructions: "Keep edits scoped to docs",
    priority: 20,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    ...overrides,
  };
}

function wrapInMemoryRouter(element: React.ReactElement): React.ReactElement {
  const rootRoute = createRootRoute({
    component: () => element,
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/settings"] }),
  });
  return <RouterProvider router={router} />;
}

describe("Settings consoles (Tokens & Scope, OfflineSync, BackupImport, merged page headers)", () => {
  const originalFetch = globalThis.fetch;
  const originalIndexedDb = globalThis.indexedDB;
  const prevScrollToDescriptor = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");
  let harness: WebDomHarness | null = null;
  let mounted: RenderedAppHandle | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
    Object.defineProperty(globalThis, "scrollTo", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    Object.defineProperty(window, "scrollTo", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    resetInkadeClient();
    disposeAppMirrorSchedulerRuntime();
  });

  afterEach(async () => {
    if (mounted) {
      await mounted.unmount();
      mounted = null;
    }
    globalThis.fetch = originalFetch;
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      value: originalIndexedDb,
    });
    if (prevScrollToDescriptor) {
      Object.defineProperty(globalThis, "scrollTo", prevScrollToDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>).scrollTo;
    }
    resetInkadeClient();
    harness?.cleanup();
    harness = null;
  });

  it("TokensAndScopeSettings reveals one-time plaintext rawToken + MCP config and revokes through ConfirmActionDialog", async () => {
    const requests: RecordedFetch[] = [];
    const existingToken = makeTestToken();
    const space = makeTestSpace({ id: asSpaceId("spc_eng"), name: "Engineering", slug: "eng" });

    const fetchImpl = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      let parsedBody: unknown = undefined;
      if (typeof init?.body === "string") {
        try {
          parsedBody = JSON.parse(init.body);
        } catch {
          parsedBody = init.body;
        }
      }
      requests.push({ method, url, body: parsedBody });

      if (url.includes("/api/v1/spaces")) return Promise.resolve(jsonResponse({ spaces: [space] }));
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "user",
            userId: "usr_owner",
            tokenId: null,
            workspaceId: "ws_default",
            workspaceRole: "owner",
            scope: { ...existingToken.scope, permission: "admin", allowGovernanceMutation: true },
            visibleSpaces: [space],
          }),
        );
      }
      if (url.includes("/api/v1/documents")) {
        return Promise.resolve(jsonResponse({ documents: [], total: 0, hasMore: false }));
      }
      if (url.endsWith("/api/v1/scope-rules") && method === "GET") {
        return Promise.resolve(jsonResponse({ rules: [] }));
      }
      if (url.endsWith("/api/v1/tokens") && method === "GET") {
        return Promise.resolve(jsonResponse({ tokens: [existingToken] }));
      }
      if (url.endsWith("/api/v1/tokens") && method === "POST") {
        const body = parsedBody as { name: string; scope: ApiTokenRecord["scope"] };
        return Promise.resolve(
          jsonResponse({
            rawToken: "ink_live_plaintext_once_999",
            token: makeTestToken({
              id: asApiTokenId("tok_created_2"),
              name: body.name,
              tokenPrefix: "ink_live",
              scope: body.scope,
            }),
          }),
        );
      }
      if (url.includes("/api/v1/tokens/tok_existing_1/revoke") && method === "POST") {
        return Promise.resolve(jsonResponse({ token: { ...existingToken, revokedAt: WEB_TEST_ISO } }));
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    };

    globalThis.fetch = fetchImpl as unknown as typeof fetch;
    resetInkadeClient();
    const client = createTestInkadeClient(fetchImpl);

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(wrapInMemoryRouter(<TokensAndScopeSettings />), { container, client });
    await flushUi(8);

    // 1. Open Create Token dialog
    const createBtn = findButton(container, (text) => text.includes("Create Token"));
    expect(createBtn).toBeDefined();
    await act(async () => {
      createBtn!.click();
      await Promise.resolve();
    });
    await flushUi(6);

    // 2. Fill token name inside portaled dialog and submit
    const tokenNameInput = document.body.querySelector<HTMLInputElement>('form input[name="tokenName"]');
    expect(tokenNameInput).not.toBeNull();
    await act(async () => {
      setNativeInputValue(tokenNameInput!, "CI Pipeline Bot");
      await Promise.resolve();
    });

    // Empty space selection must block submit until a space is explicitly selected.
    const submitBtn = document.body.querySelector<HTMLButtonElement>('form button[type="submit"]');
    expect(submitBtn).not.toBeNull();
    expect(submitBtn!.disabled).toBe(true);

    const engCheckbox = Array.from(document.body.querySelectorAll("label")).find((lbl) =>
      lbl.textContent?.includes("Engineering"),
    )?.querySelector<HTMLButtonElement>('[role="checkbox"]');
    expect(engCheckbox).not.toBeNull();
    await act(async () => {
      engCheckbox!.click();
      await Promise.resolve();
    });
    expect(submitBtn!.disabled).toBe(false);

    await act(async () => {
      submitBtn!.click();
      await Promise.resolve();
    });
    await flushUi(10);

    const createCall = requests.find((r) => r.method === "POST" && r.url.endsWith("/api/v1/tokens"));
    expect(createCall).toBeDefined();
    expect((createCall!.body as { name: string }).name).toBe("CI Pipeline Bot");

    // 3. Plaintext rawToken appears once in the reveal dialog (CopyableField + MCP snippet)
    const bodyTextWithReveal = document.body.textContent ?? "";
    const plaintextField = Array.from(document.body.querySelectorAll<HTMLInputElement>("input")).find(
      (el) => el.value === "ink_live_plaintext_once_999",
    );
    expect(plaintextField !== undefined || bodyTextWithReveal.includes("ink_live_plaintext_once_999")).toBe(true);
    expect(bodyTextWithReveal).toContain("/mcp");

    const savedConfirmCheckbox = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="token-reveal-saved-confirm"]',
    );
    expect(savedConfirmCheckbox).not.toBeNull();
    await act(async () => {
      savedConfirmCheckbox!.click();
      await Promise.resolve();
    });

    const dismissRevealBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ).at(-1);
    expect(dismissRevealBtn).toBeDefined();
    expect(dismissRevealBtn!.disabled).toBe(false);
    await act(async () => {
      dismissRevealBtn!.click();
      await Promise.resolve();
    });
    await flushUi(6);
    expect(document.body.textContent ?? "").not.toContain("ink_live_plaintext_once_999");

    // 4. Revoke existing token: row ⋯ menu -> Revoke -> ConfirmActionDialog (no hold-confirm anywhere)
    expect(container.querySelector('button[data-slot="hold-confirm-button"]')).toBeNull();
    const rowMenuTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="More actions"], button[aria-label="更多操作"]',
    );
    expect(rowMenuTrigger).not.toBeNull();
    await act(async () => {
      rowMenuTrigger!.click();
      await Promise.resolve();
    });
    await flushUi(6);
    await clickMenuItem("Revoke");
    await confirmDialogAction(document.body, "Revoke");

    const revokeCall = requests.find(
      (r) => r.method === "POST" && r.url.includes("/api/v1/tokens/tok_existing_1/revoke"),
    );
    expect(revokeCall).toBeDefined();
  });

  it("TokensAndScopeSettings links to single authoritative AutonomyDial in IntegrationsSettings, and drives collapsed rule matcher + CRUD", async () => {
    const requests: RecordedFetch[] = [];
    const space = makeTestSpace({ id: asSpaceId("spc_eng"), name: "Engineering", slug: "eng" });
    const existingToken = makeTestToken({ id: asApiTokenId("tok_auto_1") });
    let rulesStore: ProjectScopeRule[] = [makeTestRule()];

    const fetchImpl = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      let parsedBody: unknown = undefined;
      if (typeof init?.body === "string") {
        try {
          parsedBody = JSON.parse(init.body);
        } catch {
          parsedBody = init.body;
        }
      }
      requests.push({ method, url, body: parsedBody });

      if (url.includes("/api/v1/spaces")) return Promise.resolve(jsonResponse({ spaces: [space] }));
      if (url.includes("/api/v1/documents")) {
        return Promise.resolve(jsonResponse({ documents: [], total: 0, hasMore: false }));
      }
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "user",
            userId: "usr_owner",
            tokenId: null,
            workspaceId: "ws_default",
            workspaceRole: "owner",
            scope: { ...existingToken.scope, permission: "admin", allowGovernanceMutation: true },
            visibleSpaces: [space],
          }),
        );
      }
      if (url.endsWith("/api/v1/tokens") && method === "GET") {
        return Promise.resolve(jsonResponse({ tokens: [existingToken] }));
      }
      if (url.includes("/api/v1/tokens/tok_auto_1") && method === "PATCH") {
        const body = parsedBody as { scope: ApiTokenRecord["scope"] };
        return Promise.resolve(jsonResponse({ token: { ...existingToken, scope: body.scope } }));
      }
      if (url.endsWith("/api/v1/scope-rules") && method === "GET") {
        return Promise.resolve(jsonResponse({ rules: rulesStore }));
      }
      if (url.endsWith("/api/v1/scope-rules") && method === "POST") {
        const body = parsedBody as Partial<ProjectScopeRule>;
        const created = makeTestRule({
          id: asProjectRuleId("rule_created_2"),
          pattern: body.pattern ?? "new*",
          priority: body.priority ?? 10,
        });
        rulesStore = [...rulesStore, created];
        return Promise.resolve(jsonResponse({ rule: created }));
      }
      if (url.includes("/api/v1/scope-rules/rule_eng_1") && method === "DELETE") {
        rulesStore = rulesStore.filter((r) => r.id !== "rule_eng_1");
        return Promise.resolve(jsonResponse({ deleted: true }));
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    };

    globalThis.fetch = fetchImpl as unknown as typeof fetch;
    resetInkadeClient();
    const client = createTestInkadeClient(fetchImpl);

    const navigatedSections: string[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(
      wrapInMemoryRouter(
        <TokensAndScopeSettings
          onNavigateSection={(section) => navigatedSections.push(section)}
        />,
      ),
      { container, client },
    );
    await flushUi(8);

    // 1. TokensAndScopeSettings no longer duplicates AutonomyDial; instead it links cleanly to Integrations
    expect(container.querySelector('[data-autonomy-stop="read_only"]')).toBeNull();
    const autonomyLinkBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="tokens-scope-open-autonomy"]',
    );
    expect(autonomyLinkBtn).not.toBeNull();
    await act(async () => {
      autonomyLinkBtn!.click();
      await Promise.resolve();
    });
    expect(navigatedSections).toEqual(["integrations"]);

    // 2. Match tester is collapsed by default; opening it reveals the live matcher input
    expect(container.querySelector('input[aria-label="Live Match Tester"]')).toBeNull();
    const matcherToggle = findButton(container, (text) => text.includes("Path match tester"));
    expect(matcherToggle).toBeDefined();
    await act(async () => {
      matcherToggle!.click();
      await Promise.resolve();
    });
    await flushUi(6);

    const matcherInput = container.querySelector<HTMLInputElement>('input[aria-label="Live Match Tester"]');
    expect(matcherInput).not.toBeNull();
    await act(async () => {
      setNativeInputValue(matcherInput!, "inkade-monorepo");
      await Promise.resolve();
    });
    await flushUi(4);
    expect(container.textContent).toContain("Keep edits scoped to docs");

    // 3. Create Rule via dialog
    const createRuleBtn = findButton(container, (text) => text.includes("New Rule"));
    expect(createRuleBtn).toBeDefined();
    await act(async () => {
      createRuleBtn!.click();
      await Promise.resolve();
    });
    await flushUi(6);

    const patternInput = document.body.querySelector<HTMLInputElement>('form input[name="pattern"]');
    expect(patternInput).not.toBeNull();
    await act(async () => {
      setNativeInputValue(patternInput!, "docs-site*");
      await Promise.resolve();
    });
    const saveBtn = document.body.querySelector<HTMLButtonElement>('form button[type="submit"]');
    expect(saveBtn).not.toBeNull();
    await act(async () => {
      saveBtn!.click();
      await Promise.resolve();
    });
    await flushUi(10);

    const createRuleCall = requests.find(
      (r) => r.method === "POST" && r.url.endsWith("/api/v1/scope-rules"),
    );
    expect(createRuleCall).toBeDefined();
    expect((createRuleCall!.body as { pattern: string }).pattern).toBe("docs-site*");

    // 4. Delete rule through the row ⋯ menu + ConfirmActionDialog
    // Rule rows render after token rows, so the last row menu belongs to the rule being deleted.
    const rowMenus = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="More actions"], button[aria-label="更多操作"]',
    );
    expect(rowMenus.length).toBeGreaterThan(1);
    const ruleMenuTrigger = rowMenus[rowMenus.length - 1];
    expect(ruleMenuTrigger).not.toBeUndefined();
    await act(async () => {
      ruleMenuTrigger!.click();
      await Promise.resolve();
    });
    await flushUi(6);
    await clickMenuItem("Delete");
    // The rule ConfirmActionDialog is the only destructive alert dialog open right now.
    await confirmDialogAction(document.body, "Delete");

    const deleteRuleCall = requests.find(
      (r) => r.method === "DELETE" && r.url.includes("/api/v1/scope-rules/"),
    );
    expect(deleteRuleCall).toBeDefined();
    // The delete-confirm dialog interpolates the matched rule pattern.
    expect(document.body.textContent ?? "").not.toContain("{{pattern}}");

    // 5. Single authoritative AutonomyDial lives in IntegrationsSettings and patches token scope
    await mounted.unmount();
    mounted = null;
    const integrationsContainer = document.createElement("div");
    document.body.appendChild(integrationsContainer);
    mounted = await renderWithApp(wrapInMemoryRouter(<IntegrationsSettings />), {
      container: integrationsContainer,
      client,
    });
    await flushUi(8);
    const readOnlyStop = integrationsContainer.querySelector<HTMLButtonElement>(
      '[data-autonomy-stop="read_only"]',
    );
    expect(readOnlyStop).not.toBeNull();
    await act(async () => {
      readOnlyStop!.click();
      await Promise.resolve();
    });
    await flushUi(8);
    const autonomyPatch = requests.find(
      (r) => r.method === "PATCH" && r.url.includes("/api/v1/tokens/tok_auto_1"),
    );
    expect(autonomyPatch).toBeDefined();
    expect((autonomyPatch!.body as { scope: ApiTokenRecord["scope"] }).scope.permission).toBe("read");
    expect((autonomyPatch!.body as { scope: ApiTokenRecord["scope"] }).scope.denyHardDelete).toBe(true);
  });

  it("OfflineSyncSettings resets ONLY local SQLite replica tables after an explicit confirm dialog while keeping outbox", async () => {
    const workerFactory = createInMemorySqliteWorkerPortFactory();
    registerStorageHealthWorkerPortFactoryForTests(workerFactory.createPort);
    const ns = "ns_settings_sqlite_1";
    const registry = new SyncNamespaceRegistry({ storage: window.localStorage });
    registry.setActiveNamespace({
      namespace: ns,
      serverInstanceId: "srv_settings",
      serverOrigin: "http://localhost",
      workspaceId: asWorkspaceId("ws_settings"),
      principalId: "usr_settings",
      updatedAt: WEB_TEST_ISO,
    });
    const replica = new SqliteReplicaStore(workerFactory.harness.executor, ns);
    const outbox = new SqliteOutboxStore(workerFactory.harness.executor, ns);
    await replica.applyEntriesMonotonic([
      {
        key: "document:doc_set_1",
        entityType: "document",
        entityId: asDocumentId("doc_set_1"),
        spaceId: asSpaceId("spc_set"),
        scopeRootType: "document",
        scopeRootId: asDocumentId("doc_set_1"),
        syncSeq: 1,
        version: 1,
        updatedAt: WEB_TEST_ISO,
        data: { id: "doc_set_1", title: "Cached doc", spaceId: "spc_set", kind: "article" },
      },
    ]);
    await outbox.enqueue({
      mutationId: "mut_settings_keep",
      clientId: "cli_settings",
      clientSeq: await outbox.nextClientSeq(),
      partitionKey: "document:doc_set_1",
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_set_1"),
        expectedVersion: 1,
        patch: { title: "Unsynced edit" },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    const buckets: StorageBucketsResponse = {
      articleCount: 2,
      outlineCount: 1,
      clipCount: 0,
      totalDocumentCount: 3,
      trashedDocumentCount: 0,
      indexedCount: 3,
      attachmentCount: 1,
      attachmentBytes: 1024,
      contentBytes: 1024,
      totalUsedBytes: 2048,
      quotaLimitBytes: 1024 * 1024,
      usedRatio: 2048 / (1024 * 1024),
      remainingPercent: 99.8,
      buckets: [
        { key: "articles", count: 2, bytes: 768 },
        { key: "outlines", count: 1, bytes: 256 },
        { key: "clips", count: 0, bytes: 0 },
        { key: "attachments", count: 1, bytes: 1024 },
      ],
    };

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/workspace/storage-buckets")) return Promise.resolve(jsonResponse(buckets));
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    try {
      mounted = await renderWithApp(<OfflineSyncSections />, { container, client });
      await flushUi(8);

      expect(container.textContent).not.toContain("inkade-yjs:");
      expect(container.querySelectorAll("h1").length).toBe(0);
      expect(container.querySelector('button[data-slot="hold-confirm-button"]')).toBeNull();

      const clearBtn = findButton(container, (text) => text.includes("Rebuild replica now"));
      expect(clearBtn).toBeDefined();
      await act(async () => {
        clearBtn!.click();
        await Promise.resolve();
      });
      await flushUi(6);

      const confirm = document.body.querySelector<HTMLElement>('[data-testid="sync-rebuild-confirm"]');
      expect(confirm).not.toBeNull();
      await confirmDialogAction(document.body, "Rebuild replica");

      expect(await replica.getEntity("document", asDocumentId("doc_set_1"))).toBeNull();
      expect((await outbox.listMutations()).map((m) => m.mutationId)).toEqual(["mut_settings_keep"]);
    } finally {
      registerStorageHealthWorkerPortFactoryForTests(null);
      workerFactory.disposeAll();
    }
  });

  it("[P2-2] OfflineSyncSections delegates rebuildReplicaOnly through active WebSyncRuntime without spawning a competing worker", async () => {
    window.localStorage.clear();
    resetWebSessionLifecycleForTests();
    const workerFactory = createInMemorySqliteWorkerPortFactory();
    let totalWorkerSpawns = 0;
    const countedCreatePort = () => {
      totalWorkerSpawns += 1;
      return workerFactory.createPort();
    };
    registerStorageHealthWorkerPortFactoryForTests(countedCreatePort);

    const wsId = asWorkspaceId("ws_p22_active");
    const activeRuntime = createWebSyncRuntime({
      client: createTestInkadeClient(),
      embed: false,
      workspaceId: wsId,
      principalId: "usr_p22_active",
      serverInstanceId: "srv_p22_active",
      serverOrigin: "http://localhost",
      initialOnline: false,
      webLocks: null,
      workerPortFactory: countedCreatePort,
    });

    const buckets: StorageBucketsResponse = {
      articleCount: 1,
      outlineCount: 0,
      clipCount: 0,
      totalDocumentCount: 1,
      trashedDocumentCount: 0,
      indexedCount: 1,
      attachmentCount: 0,
      attachmentBytes: 0,
      contentBytes: 512,
      totalUsedBytes: 512,
      quotaLimitBytes: 1024 * 1024,
      usedRatio: 512 / (1024 * 1024),
      remainingPercent: 99.9,
      buckets: [
        { key: "articles", count: 1, bytes: 512 },
        { key: "outlines", count: 0, bytes: 0 },
        { key: "clips", count: 0, bytes: 0 },
        { key: "attachments", count: 0, bytes: 0 },
      ],
    };
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/workspace/storage-buckets")) return Promise.resolve(jsonResponse(buckets));
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    try {
      await activeRuntime.start();
      const spawnsAfterRuntimeStart = totalWorkerSpawns;

      const replica = new SqliteReplicaStore(workerFactory.harness.executor, activeRuntime.namespace);
      const outbox = new SqliteOutboxStore(workerFactory.harness.executor, activeRuntime.namespace);
      const fts = new SqliteFtsSearchIndex(workerFactory.harness.executor);
      await replica.applyEntriesMonotonic([
        {
          key: "document:doc_p22_active",
          entityType: "document",
          entityId: "doc_p22_active",
          spaceId: asSpaceId("spc_p22"),
          scopeRootType: "document",
          scopeRootId: "doc_p22_active",
          updatedAt: WEB_TEST_ISO,
          version: 1,
          syncSeq: 1,
          data: {
            id: asDocumentId("doc_p22_active"),
            workspaceId: wsId,
            spaceId: asSpaceId("spc_p22"),
            kind: "article",
            title: "Active Rebuild Doc",
            slug: "active-rebuild-doc",
            dailyDate: null,
            contentMarkdown: "Searchable active rebuild body",
            contentText: "Searchable active rebuild body",
            excerpt: "Searchable",
            version: 1,
            pinned: false,
            archivedAt: null,
            trashedAt: null,
            properties: null,
            tags: [],
            unreadAgentUpdate: false,
            lastEditedByType: "human",
            contentUpdatedAt: WEB_TEST_ISO,
            createdAt: WEB_TEST_ISO,
            updatedAt: WEB_TEST_ISO,
            deletedAt: null,
            syncVersion: 1,
          },
        },
      ]);
      await fts.upsertDocuments([
        {
          id: asDocumentId("doc_p22_active"),
          spaceId: asSpaceId("spc_p22"),
          title: "Active Rebuild Doc",
          tags: [],
          contentText: "Searchable active rebuild body",
          updatedAt: WEB_TEST_ISO,
        },
      ]);
      await outbox.enqueue({
        mutationId: "mut_p22_keep",
        clientId: "cli_p22",
        clientSeq: await outbox.nextClientSeq(),
        partitionKey: "document:doc_p22_active",
        dependsOn: [],
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: asDocumentId("doc_p22_active"),
          expectedVersion: 1,
          patch: { title: "Keep Outbox" },
        },
        status: "pending",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });

      mounted = await renderWithApp(<OfflineSyncSections />, { container, client });
      await flushUi(8);

      const clearBtn = findButton(container, (text) => text.includes("Rebuild replica now"));
      expect(clearBtn).toBeDefined();
      await act(async () => {
        clearBtn!.click();
        await Promise.resolve();
      });
      await flushUi(6);

      await confirmDialogAction(document.body, "Rebuild replica");

      // Active runtime coordinated rebuild internally: ZERO extra Worker spawned!
      expect(totalWorkerSpawns).toBe(spawnsAfterRuntimeStart);
      expect(await replica.getEntity("document", asDocumentId("doc_p22_active"))).toBeNull();
      expect(await fts.searchEnriched("Rebuild")).toEqual([]);
      expect((await outbox.listMutations()).map((m) => m.mutationId)).toEqual(["mut_p22_keep"]);
    } finally {
      await activeRuntime.dispose();
      resetWebSessionLifecycleForTests();
      registerStorageHealthWorkerPortFactoryForTests(null);
      workerFactory.disposeAll();
    }
  });

  it("BackupImportTab auto-detects .docx uploads, commits import, and triggers forced batch rollback", async () => {
    const requests: Array<{
      readonly method: string;
      readonly url: string;
      readonly formFormat?: string | null;
      readonly formFilename?: string | null;
      readonly jsonBody?: unknown;
    }> = [];

    const batchId = asAuditBatchId("batch_docx_42");
    const previewRes: ImportPreviewResult = {
      format: "docx",
      targetSpaceId: asSpaceId("spc_eng"),
      conflictPolicy: "rename",
      totalFiles: 1,
      spacesToCreate: 0,
      documentsToCreate: 1,
      documentsToUpdate: 0,
      documentsSkipped: 0,
      attachmentsToImport: 0,
      wikilinksToRebind: 0,
      schemaFieldsToAdd: 0,
      warnings: [],
      items: [
        {
          sourcePath: "Quarterly-Report.DOCX",
          title: "Quarterly Report",
          kind: "article",
          targetSpaceName: "Engineering",
          action: "create",
          tags: [],
          wikilinksCount: 0,
          attachmentCount: 0,
          schemaFieldsCount: 0,
        },
      ],
    };
    const commitRes: ImportCommitResult = {
      format: "docx",
      batchId,
      createdSpaceIds: [],
      createdDocumentIds: [asDocumentId("doc_imported_1")],
      updatedDocumentIds: [],
      skippedCount: 0,
      attachmentIds: [],
      wikilinksReboundCount: 0,
      schemaUpdatedSpaceIds: [],
      warnings: [],
    };
    const rollbackRes: BatchRollbackResult = {
      batchId,
      rolledBackCount: 1,
      skippedAlreadyReversedCount: 0,
      conflicts: [],
      items: [],
    };

    let rollbackAttempts = 0;
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (init?.body instanceof FormData) {
        requests.push({
          method,
          url,
          formFormat: init.body.get("format") as string | null,
          formFilename: init.body.get("filename") as string | null,
        });
      } else if (typeof init?.body === "string") {
        requests.push({ method, url, jsonBody: JSON.parse(init.body) });
      } else {
        requests.push({ method, url });
      }

      if (url.includes("/api/v1/import/preview")) return Promise.resolve(jsonResponse(previewRes));
      if (url.includes("/api/v1/import/commit")) return Promise.resolve(jsonResponse(commitRes));
      if (url.includes("/api/v1/audit/batches/batch_docx_42/rollback")) {
        rollbackAttempts += 1;
        if (rollbackAttempts === 1) {
          return Promise.resolve(
            jsonResponse({
              ...rollbackRes,
              rolledBackCount: 0,
              conflicts: [{ auditId: "aud_1", entityType: "document", entityId: "doc_1", reason: "modified" }],
            }),
          );
        }
        return Promise.resolve(jsonResponse(rollbackRes));
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    const space = makeTestSpace({ id: asSpaceId("spc_eng"), name: "Engineering", slug: "eng" });
    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(<BackupImportTab activeSpaces={[space]} />, { container, client });
    await flushUi(4);

    expect(container.querySelector("textarea")).not.toBeNull();

    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(fileInput).not.toBeNull();
    const docxFile = new File(["PK\x03\x04fake-docx"], "Quarterly-Report.DOCX", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    Object.defineProperty(fileInput!, "files", { configurable: true, value: [docxFile] });
    await act(async () => {
      fileInput!.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    await flushUi(4);

    expect(container.querySelector("textarea")).toBeNull();

    const previewBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).at(-1);
    expect(previewBtn).toBeDefined();
    expect(previewBtn!.disabled).toBe(false);
    await act(async () => {
      previewBtn!.click();
      await Promise.resolve();
    });
    await flushUi(8);

    const previewReq = requests.find((r) => r.url.includes("/api/v1/import/preview"));
    expect(previewReq).toMatchObject({
      method: "POST",
      formFormat: "docx",
      formFilename: "Quarterly-Report.DOCX",
    });
    expect(container.textContent).toContain("Quarterly Report");

    const commitBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).at(-1);
    expect(commitBtn).toBeDefined();
    await act(async () => {
      commitBtn!.click();
      await Promise.resolve();
    });
    await flushUi(8);

    const commitReq = requests.find((r) => r.url.includes("/api/v1/import/commit"));
    expect(commitReq).toMatchObject({
      method: "POST",
      formFormat: "docx",
      formFilename: "Quarterly-Report.DOCX",
    });
    expect(container.textContent).toContain("batch_docx_42");

    const rollbackBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))[0];
    expect(rollbackBtn).toBeDefined();
    await act(async () => {
      rollbackBtn!.click();
      await Promise.resolve();
    });
    await flushUi(8);

    // Wave 1 A4: rollback requires explicit confirmation in ConfirmActionDialog before firing POST.
    expect(requests.find((r) => r.url.includes("/api/v1/audit/batches/batch_docx_42/rollback"))).toBeUndefined();
    const confirmRollbackBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
      btn.textContent?.includes("回滚") || btn.textContent?.includes("Roll back batch"),
    );
    expect(confirmRollbackBtn).toBeDefined();
    await act(async () => {
      confirmRollbackBtn!.click();
      await Promise.resolve();
    });
    await flushUi(8);

    const rollbackReqs = requests.filter((r) => r.url.includes("/api/v1/audit/batches/batch_docx_42/rollback"));
    expect(rollbackReqs).toHaveLength(1);
    expect(rollbackReqs[0]!.method).toBe("POST");
    expect(rollbackReqs[0]!.jsonBody).toEqual({ force: false });
    expect(rollbackBtn!.disabled).toBe(false);

    // Conflict response opens explicit force-rollback confirmation before sending force: true.
    const forceDialog = document.body.querySelector('[data-testid="import-force-rollback-confirm-dialog"]');
    expect(forceDialog).not.toBeNull();
    const forceConfirmBtn = Array.from(forceDialog!.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("Force roll back") || btn.textContent?.includes("仍要强制回滚"),
    );
    expect(forceConfirmBtn).toBeDefined();
    await act(async () => {
      forceConfirmBtn!.click();
      await Promise.resolve();
    });
    await flushUi(8);

    const updatedRollbackReqs = requests.filter((r) => r.url.includes("/api/v1/audit/batches/batch_docx_42/rollback"));
    expect(updatedRollbackReqs).toHaveLength(2);
    expect(updatedRollbackReqs[1]!.jsonBody).toEqual({ force: true });
    expect(rollbackBtn!.disabled).toBe(true);
  });

  it("F-P2-43 #20 BackupImportTab passes purgeCreated:true only when commit created spaces", async () => {
    const batchId = "batch_space_import_1";
    const rollbackBodies: unknown[] = [];
    let attempt = 0;
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/import/preview")) {
        return Promise.resolve(
          jsonResponse({
            format: "docx",
            conflictPolicy: "rename",
            totalFiles: 1,
            spacesToCreate: 1,
            documentsToCreate: 1,
            documentsToUpdate: 0,
            documentsSkipped: 0,
            attachmentsToImport: 0,
            wikilinksToRebind: 0,
            schemaFieldsToAdd: 0,
            warnings: [],
            items: [{ sourcePath: "New.docx", title: "New", kind: "article", targetSpaceName: "Imported Space", action: "create", tags: [], wikilinksCount: 0, attachmentCount: 0, schemaFieldsCount: 0 }],
          }),
        );
      }
      if (url.includes("/api/v1/import/commit")) {
        return Promise.resolve(
          jsonResponse({
            format: "docx",
            batchId,
            createdSpaceIds: [asSpaceId("spc_created_99")],
            createdDocumentIds: [asDocumentId("doc_created_99")],
            updatedDocumentIds: [],
            skippedCount: 0,
            attachmentIds: [],
            wikilinksReboundCount: 0,
            schemaUpdatedSpaceIds: [],
            warnings: [],
          }),
        );
      }
      if (url.includes(`/api/v1/audit/batches/${batchId}/rollback`)) {
        attempt += 1;
        rollbackBodies.push(typeof init?.body === "string" ? JSON.parse(init.body) : null);
        if (attempt === 1) {
          return Promise.resolve(
            jsonResponse({
              batchId,
              rolledBackCount: 0,
              skippedAlreadyReversedCount: 0,
              conflicts: [{ auditId: "aud_s1", entityType: "document", entityId: "doc_created_99", reason: "modified" }],
              items: [],
            }),
          );
        }
        return Promise.resolve(jsonResponse({ batchId, rolledBackCount: 2, skippedAlreadyReversedCount: 0, conflicts: [], items: [] }));
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });
    const space = makeTestSpace({ id: asSpaceId("spc_base"), name: "Base", slug: "base" });
    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(<BackupImportTab activeSpaces={[space]} />, { container, client });
    await flushUi(4);
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(fileInput, "files", {
      configurable: true,
      value: [new File(["PK\x03\x04fake"], "New.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" })],
    });
    await act(async () => {
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    await flushUi(4);
    await act(async () => {
      Array.from(container.querySelectorAll<HTMLButtonElement>("button")).at(-1)!.click();
      await Promise.resolve();
    });
    await flushUi(8);
    await act(async () => {
      Array.from(container.querySelectorAll<HTMLButtonElement>("button")).at(-1)!.click();
      await Promise.resolve();
    });
    await flushUi(8);
    await act(async () => {
      Array.from(container.querySelectorAll<HTMLButtonElement>("button"))[0]!.click();
      await Promise.resolve();
    });
    await flushUi(8);
    await act(async () => {
      Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"))
        .find((b) => b.textContent?.includes("回滚") || b.textContent?.includes("Roll back batch"))!
        .click();
      await Promise.resolve();
    });
    await flushUi(8);
    const forceDialog = document.body.querySelector('[data-testid="import-force-rollback-confirm-dialog"]')!;
    await act(async () => {
      Array.from(forceDialog.querySelectorAll<HTMLButtonElement>("button"))
        .find((b) => b.textContent?.includes("Force roll back") || b.textContent?.includes("仍要强制回滚"))!
        .click();
      await Promise.resolve();
    });
    await flushUi(8);
    expect(rollbackBodies).toEqual([
      { force: false, purgeCreated: true },
      { force: true, purgeCreated: true },
    ]);
  });

  it("SyncAndMirrorSettings shows the honest Web export surface instead of a fake directory mirror", async () => {
    const testSpace = makeTestSpace({ id: asSpaceId("spc_backup_1"), name: "Notes" });
    const testDoc = {
      id: asDocumentId("doc_backup_1"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: testSpace.id,
      kind: "article" as const,
      visibility: "user" as const,
      title: "Escaped Note",
      slug: "escaped-note",
      dailyDate: null,
      contentMarkdown: "# Escaped Note\n\nBody text\n",
      contentJson: null,
      contentText: "Escaped Note Body text",
      excerpt: "Body text",
      tags: ["archive"],
      properties: null,
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      trashedAt: null,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/spaces")) return Promise.resolve(jsonResponse({ spaces: [testSpace] }));
      if (url.includes(`/api/v1/documents/${testDoc.id}`)) {
        return Promise.resolve(jsonResponse({ document: testDoc }));
      }
      if (url.includes("/api/v1/documents")) return Promise.resolve(jsonResponse({ documents: [testDoc] }));
      if (url.includes("/api/v1/workspace/storage-buckets")) {
        return Promise.resolve(
          jsonResponse({
            articleCount: 1,
            outlineCount: 0,
            clipCount: 0,
            totalDocumentCount: 1,
            trashedDocumentCount: 0,
            indexedCount: 0,
            attachmentCount: 0,
            attachmentBytes: 0,
            contentBytes: 16,
            totalUsedBytes: 16,
            quotaLimitBytes: 1024 * 1024,
            usedRatio: 16 / (1024 * 1024),
            remainingPercent: 100,
            buckets: [],
          }),
        );
      }
      return Promise.resolve(jsonResponse({}));
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(wrapInMemoryRouter(<SyncAndMirrorSettings />), { container, client });
    await flushUi(8);

    const mirrorPanel = container.querySelector('[data-testid="desktop-markdown-mirror-panel"]');
    const exportFullBtn = container.querySelector<HTMLButtonElement>('[data-testid="mirror-export-full-btn"]');
    expect(mirrorPanel).not.toBeNull();
    expect(mirrorPanel?.getAttribute("data-control-ui")).toBeNull();
    expect(exportFullBtn).not.toBeNull();
    // Web has no real directory or background scheduler: neither control may be exposed.
    expect(container.querySelector('[data-testid="mirror-web-notice"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="mirror-enable-switch"]')).toBeNull();
    expect(container.querySelector('[data-testid="mirror-run-now-btn"]')).toBeNull();
    // Embedded offline-sync block owns no page-level <h1> of its own.
    expect(container.querySelector('[data-setting-id="sync-clear-cache"]')).not.toBeNull();
    // The Markdown mirror card carries its own search anchor.
    expect(container.querySelector('[data-setting-id="sync-markdown-mirror"]')).not.toBeNull();

    await act(async () => {
      exportFullBtn!.click();
      await Promise.resolve();
    });
    await flushUi(8);

    const stats = container.querySelector('[data-testid="mirror-stats-summary"]');
    expect(stats).not.toBeNull();
    expect(stats!.textContent).toContain("1");
  });

  it("merged workspace pages render exactly one <h1> page header each", async () => {
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/workspace/summary")) {
        return Promise.resolve(jsonResponse({ spaces: [], tags: [{ tag: "research", count: 2 }], dailyActivity: [] }));
      }
      if (url.includes("/api/v1/tags")) {
        return Promise.resolve(
          jsonResponse({
            tags: [
              {
                workspaceId: "ws_default",
                tagKey: "research",
                displayName: "research",
                color: "emerald",
                icon: null,
                description: "",
                createdAt: WEB_TEST_ISO,
                updatedAt: WEB_TEST_ISO,
                count: 2,
              },
            ],
          }),
        );
      }
      if (url.includes("/api/v1/templates")) return Promise.resolve(jsonResponse({ templates: [] }));
      if (url.includes("/api/v1/spaces")) return Promise.resolve(jsonResponse({ spaces: [] }));
      if (url.includes("/api/v1/audit-logs")) return Promise.resolve(jsonResponse({ auditLogs: [] }));
      if (url.includes("/api/v1/audit")) return Promise.resolve(jsonResponse({ logs: [], entries: [], total: 0 }));
      if (url.includes("/api/v1/connect/status")) {
        return Promise.resolve(
          jsonResponse({
            ok: true,
            serverVersion: "0.0.0",
            mcpEndpoint: "/mcp",
            totalTools: 0,
            principalKind: "user",
            activeTokensCount: 0,
            contextPacksCount: 0,
            recentMcpCalls: [],
          }),
        );
      }
      if (url.includes("/api/v1/ingest-webhooks")) return Promise.resolve(jsonResponse({ webhooks: [] }));
      if (url.includes("/api/v1/artifacts/runtime-config")) {
        return Promise.resolve(
          jsonResponse({
            mode: "isolated",
            appOrigin: "http://localhost:5173",
            sandboxOriginPattern: "http://sandbox.localhost:5173",
            sameSite: false,
            allowedNetworkOrigins: [],
            hostCookiePrefixEnabled: true,
          }),
        );
      }
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "user",
            userId: "usr_owner",
            tokenId: null,
            workspaceId: "ws_default",
            workspaceRole: "owner",
            scope: {
              permission: "admin",
              spaceIds: "*",
              includeDescendants: true,
              denyHardDelete: true,
              allowGovernanceMutation: true,
            },
            visibleSpaces: [],
          }),
        );
      }
      if (url.includes("/api/v1/context-packs")) return Promise.resolve(jsonResponse({ packs: [] }));
      if (url.includes("/api/v1/bridge-sessions") || url.includes("/api/v1/wake/sessions")) {
        return Promise.resolve(jsonResponse({ sessions: [] }));
      }
      if (url.includes("/api/v1/rss")) return Promise.resolve(jsonResponse({ feeds: [], items: [] }));
      if (url.includes("/api/v1/tokens")) return Promise.resolve(jsonResponse({ tokens: [] }));
      if (url.includes("/api/v1/attachments")) return Promise.resolve(jsonResponse({ attachments: [] }));
      if (url.includes("/api/v1/share-links")) return Promise.resolve(jsonResponse({ shareLinks: [] }));
      if (url.includes("/api/v1/public-sites")) return Promise.resolve(jsonResponse({ sites: [] }));
      if (url.includes("/api/v1/workspace/storage-buckets")) {
        return Promise.resolve(
          jsonResponse({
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
          }),
        );
      }
      if (url.includes("/api/v1/search/index-status")) {
        return Promise.resolve(
          jsonResponse({
            status: {
              provider: "local",
              model: "local-128",
              dimensions: 128,
              indexedDocuments: 0,
              indexedChunks: 0,
              totalDocuments: 0,
              pendingJobs: 0,
              lastIndexedAt: null,
              reindexing: { active: false, processedDocs: 0, totalDocs: 0 },
            },
          }),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    const pages: ReadonlyArray<readonly [string, React.ReactElement]> = [
      ["security-audit", <SecurityAndAuditSettings />],
      ["tags-templates", <TagsTemplatesSettings />],
      ["sync", <SyncAndMirrorSettings />],
      ["storage-data", <StorageAndDataSettings />],
      ["storage-standalone", <StorageSettings />],
      ["integrations", <IntegrationsSettings />],
    ];

    const rootRoute = createRootRoute({
      component: () => (
        <div>
          {pages.map(([label, element]) => (
            <div data-merged-page={label} key={label}>
              {element}
            </div>
          ))}
        </div>
      ),
    });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/settings"] }),
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(<RouterProvider router={router} />, { container, client });
    await flushUi(10);

    for (const [label] of pages) {
      const page = container.querySelector(`[data-merged-page="${label}"]`);
      expect(page).not.toBeNull();
      expect({ page: label, h1: page!.querySelectorAll("h1").length }).toEqual({ page: label, h1: 1 });
    }

    // Storage & Data keeps the bare migration wizard while owning a single page header.
    const bareMigrationWizard = container.querySelector('[data-testid="desktop-migration-wizard"]');
    expect(bareMigrationWizard).not.toBeNull();
    expect(bareMigrationWizard?.getAttribute("data-control-ui")).toBeNull();
    expect(container.querySelector('[data-setting-id="security-audit-logs"]')).not.toBeNull();
    expect(container.querySelector('[data-setting-id="tags-management"]')).not.toBeNull();
    expect(container.querySelector('[data-setting-id="sync-markdown-mirror"]')).not.toBeNull();
  });

  it("resolves the legacy /settings/backup#mirror deep link onto the Sync page", async () => {
    const originalUrl = window.location.href;
    try {
      window.history.replaceState(null, "", "/settings/backup#mirror");
      expect(resolveLegacyMirrorRedirect("backup")).toBe("sync");
      expect(resolveLegacySettingsSectionTarget("backup", "#mirror")).toBe("sync");
      expect(resolveLegacySettingsSectionTarget("BACKUP", " #MIRROR ")).toBe("sync");
      window.history.replaceState(null, "", "/settings/backup");
      expect(resolveLegacyMirrorRedirect("backup")).toBeNull();
      expect(resolveLegacySettingsSectionTarget("backup", "")).toBeNull();
      window.history.replaceState(null, "", "/settings/storage-data#mirror");
      expect(resolveLegacyMirrorRedirect("storage-data")).toBeNull();
      expect(resolveLegacySettingsSectionTarget("storage-data", "#mirror")).toBeNull();
      window.history.replaceState(null, "", "/settings/backup#other");
      expect(resolveLegacyMirrorRedirect("backup")).toBeNull();
      expect(resolveLegacyMirrorRedirect(undefined)).toBeNull();

      // Verify route-level redirect order matches settings-and-mobile-routes.tsx
      const testCases: ReadonlyArray<{
        readonly entry: string;
        readonly expectedPath: string;
        readonly expectedSearch?: string;
      }> = [
        { entry: "/settings/backup?q=mirror#mirror", expectedPath: "/settings/sync", expectedSearch: "?q=mirror" },
        { entry: "/settings/backup", expectedPath: "/settings/storage-data" },
        { entry: "/settings/storage-data#mirror", expectedPath: "/settings/storage-data" },
      ];
      for (const tc of testCases) {
        window.history.replaceState(null, "", tc.entry);
        const testRoot = createRootRoute({ component: () => <Outlet /> });
        const testSectionRoute = createRoute({
          getParentRoute: () => testRoot,
          path: "/settings/$section",
          component: () => {
            const { section } = testSectionRoute.useParams();
            const hash = typeof window !== "undefined" ? window.location.hash : "";
            const legacyTarget = resolveLegacySettingsSectionTarget(section, hash);
            if (legacyTarget) {
              return <Navigate params={{ section: legacyTarget }} replace search={(prev) => prev} to="/settings/$section" />;
            }
            if (!isValidOrAliasedSettingsSection(section)) {
              return <div data-testid="landed-section">{section}</div>;
            }
            const resolved = resolveSettingsSection(section);
            if (section !== resolved) {
              return <Navigate params={{ section: resolved }} replace search={(prev) => prev} to="/settings/$section" />;
            }
            return <div data-testid="landed-section">{resolved}</div>;
          },
        });
        const router = createRouter({
          routeTree: testRoot.addChildren([testSectionRoute]),
          history: createMemoryHistory({ initialEntries: [tc.entry] }),
        });
        const mounted = await renderWithApp(<RouterProvider router={router} />, {
          container: harness!.container,
        });
        try {
          await act(async () => {
            await router.load();
            await Promise.resolve();
          });
          expect(router.state.location.pathname).toBe(tc.expectedPath);
          if (tc.expectedSearch) {
            expect(router.state.location.searchStr).toBe(tc.expectedSearch);
          }
        } finally {
          await mounted.unmount();
        }
      }
    } finally {
      window.history.replaceState(null, "", originalUrl);
    }
  });

  it("SpacesSettings collapses archived Spaces and exposes schema + unarchive row actions", async () => {
    const activeSpace = makeTestSpace({ id: asSpaceId("spc_active"), name: "Engineering", slug: "eng" });
    const archivedSpace = makeTestSpace({
      id: asSpaceId("spc_archived"),
      name: "Old Projects",
      slug: "old",
      archivedAt: WEB_TEST_ISO,
    });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "user",
            userId: "usr_owner",
            workspaceId: asWorkspaceId("ws_default"),
            workspaceRole: "owner",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
          }),
        );
      }
      if (url.includes("/api/v1/spaces")) {
        return Promise.resolve(jsonResponse({ spaces: [activeSpace, archivedSpace] }));
      }
      if (url.includes("/api/v1/workspace/summary")) {
        return Promise.resolve(
          jsonResponse({
            spaces: [{ spaceId: activeSpace.id, activeCount: 3 }],
            tags: [],
            dailyActivity: [],
          }),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(wrapInMemoryRouter(<SpacesSettings />), { container, client });
    await flushUi(8);

    // Archived Spaces use SettingsDisclosure, start collapsed, and reveal inert content when clicked.
    const disclosure = container.querySelector<HTMLElement>(
      '[data-setting-id="archive-space"][data-slot="settings-disclosure"]',
    );
    expect(disclosure).not.toBeNull();
    expect(disclosure!.getAttribute("data-open")).toBe("false");
    const toggle = disclosure!.querySelector<HTMLButtonElement>("button");
    expect(toggle).not.toBeNull();
    expect(toggle!.textContent ?? "").toContain("1");
    expect(toggle!.getAttribute("aria-expanded")).toBe("false");

    await act(async () => {
      toggle!.click();
      await Promise.resolve();
    });
    await flushUi(6);
    expect(disclosure!.getAttribute("data-open")).toBe("true");
    expect(container.querySelector('[data-archived-space="spc_archived"]')).not.toBeNull();

    // Archived row exposes a single inline restore button without a duplicate ⋯ menu.
    const archivedRow = container.querySelector<HTMLElement>('[data-archived-space="spc_archived"]');
    expect(archivedRow?.querySelector('button[aria-label="Space actions"], button[aria-label="空间操作"]')).toBeNull();
    const restoreBtn = archivedRow?.querySelector<HTMLButtonElement>('[data-testid="space-restore-spc_archived"]');
    expect(restoreBtn).not.toBeNull();

    // Active row menu exposes the Space field-schema editor and archive action.
    const activeMenu = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Space actions"], button[aria-label="空间操作"]',
    );
    expect(activeMenu).not.toBeNull();
    await act(async () => {
      activeMenu!.click();
      await Promise.resolve();
    });
    await flushUi(6);
    const menuLabels = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).map(
      (node) => node.textContent ?? "",
    );
    expect(menuLabels.some((label) => label.includes("Field schema settings"))).toBe(true);
    expect(menuLabels.some((label) => label.includes("Archive"))).toBe(true);
  });

  it("renders DesktopModeOnboarding behind a collapsed disclosure only when a Tauri runtime is detected", async () => {
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/workspace/storage-buckets")) {
        return Promise.resolve(jsonResponse({ summary: { totalBytes: 0, totalObjects: 0 }, buckets: [] }));
      }
      return Promise.resolve(jsonResponse({}));
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(<OfflineSyncSettings />, { container, client });
    await flushUi(8);
    expect(container.querySelector('[data-setting-id="desktop-mode-onboarding"]')).toBeNull();
    expect(container.querySelector('[data-testid="desktop-mode-onboarding"]')).toBeNull();

    await mounted.unmount();
    mounted = null;
    (globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: () => Promise.resolve(null),
      transformCallback: () => 1,
    };
    try {
      const tauriContainer = document.createElement("div");
      document.body.appendChild(tauriContainer);
      mounted = await renderWithApp(<OfflineSyncSettings />, { container: tauriContainer, client });
      await flushUi(8);
      const disclosure = tauriContainer.querySelector<HTMLElement>(
        '[data-setting-id="desktop-mode-onboarding"][data-slot="settings-disclosure"]',
      );
      expect(disclosure).not.toBeNull();
      expect(disclosure!.getAttribute("data-open")).toBe("false");
      const toggleBtn = disclosure!.querySelector<HTMLButtonElement>("button");
      expect(toggleBtn).not.toBeNull();
      await act(async () => {
        toggleBtn!.click();
        await Promise.resolve();
      });
      await flushUi(6);
      expect(disclosure!.getAttribute("data-open")).toBe("true");
      expect(
        tauriContainer.querySelector('[data-testid="desktop-mode-onboarding"]'),
      ).not.toBeNull();
    } finally {
      delete (globalThis as Record<string, unknown>).__TAURI_INTERNALS__;
    }
  });

  it("TagsTemplatesSettings uses /api/v1/tags, filters & expands 40+ tags, and governs via atomic server API + 10-hue color swatches", async () => {
    const requests: RecordedFetch[] = [];
    const makeTag = (idx: number, overrides: Partial<WorkspaceTagEntry> = {}): WorkspaceTagEntry => ({
      workspaceId: asWorkspaceId("ws_default"),
      tagKey: `tag-${idx}`,
      displayName: `tag-${idx}`,
      color: idx === 0 ? "emerald" : null,
      icon: null,
      description: "",
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
      count: 50 - idx,
      ...overrides,
    });
    let tagsStore: WorkspaceTagEntry[] = Array.from({ length: 45 }, (_, i) => makeTag(i));

    const fetchImpl = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      requests.push({ method, url, body });

      if (url.endsWith("/api/v1/tags") && method === "GET") {
        return Promise.resolve(jsonResponse({ tags: tagsStore }));
      }
      if (url.includes("/api/v1/tags/") && method === "PATCH") {
        const targetKey = decodeURIComponent(url.split("/api/v1/tags/")[1] ?? "");
        const renameTo = typeof body?.renameTo === "string" ? body.renameTo : undefined;
        const nextColor = body && "color" in body ? (body.color as string | null) : undefined;
        tagsStore = tagsStore.map((entry) =>
          entry.tagKey === targetKey
            ? {
                ...entry,
                tagKey: renameTo ?? entry.tagKey,
                displayName: renameTo ?? entry.displayName,
                color: nextColor !== undefined ? nextColor : entry.color,
              }
            : entry,
        );
        const updated = tagsStore.find((entry) => entry.tagKey === (renameTo ?? targetKey)) ?? tagsStore[0]!;
        return Promise.resolve(jsonResponse({ tag: updated, affectedDocumentCount: 12 }));
      }
      if (url.includes("/api/v1/tags/") && method === "DELETE") {
        const targetKey = decodeURIComponent(url.split("/api/v1/tags/")[1] ?? "");
        tagsStore = tagsStore.filter((entry) => entry.tagKey !== targetKey);
        return Promise.resolve(jsonResponse({ deleted: true, tag: targetKey, affectedDocumentCount: 8 }));
      }
      if (url.includes("/api/v1/templates")) return Promise.resolve(jsonResponse({ templates: [] }));
      if (url.includes("/api/v1/spaces")) return Promise.resolve(jsonResponse({ spaces: [] }));
      return Promise.resolve(jsonResponse({ ok: true }));
    };

    globalThis.fetch = fetchImpl as unknown as typeof fetch;
    resetInkadeClient();
    const client = createTestInkadeClient(fetchImpl);

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(wrapInMemoryRouter(<TagsTemplatesSettings />), { container, client });
    await flushUi(8);

    // Zero exposed ⋯ manage buttons beside tag pills
    expect(container.querySelector("[data-tag-manage]")).toBeNull();
    // Initial cap of 40 tags with Show all button
    const initialPills = container.querySelectorAll('[data-slot="tag-pill"]');
    expect(initialPills).toHaveLength(40);
    expect(initialPills[0]?.getAttribute("data-tag-color")).toBe("emerald");

    const showAllBtn = container.querySelector<HTMLButtonElement>('[data-testid="tags-show-all-btn"]');
    expect(showAllBtn).not.toBeNull();
    await act(async () => {
      showAllBtn!.click();
      await Promise.resolve();
    });
    await flushUi(4);
    expect(container.querySelectorAll('[data-slot="tag-pill"]')).toHaveLength(45);

    // Filter tags from SettingsGroup action input
    const filterInput = container.querySelector<HTMLInputElement>('input[placeholder="Filter tags…"]');
    expect(filterInput).not.toBeNull();
    await act(async () => {
      setNativeInputValue(filterInput!, "tag-0");
      await Promise.resolve();
    });
    await flushUi(4);
    expect(container.querySelectorAll('[data-slot="tag-pill"]')).toHaveLength(1);

    // Clicking tag opens TagGovernanceDialog directly
    const tagBtn = container.querySelector<HTMLButtonElement>('button[data-slot="tag-pill"]');
    expect(tagBtn).not.toBeNull();
    await act(async () => {
      tagBtn!.click();
      await Promise.resolve();
    });
    await flushUi(6);

    // Selecting rose swatch calls atomic PATCH /api/v1/tags/tag-0 with { color: "rose" }
    const roseSwatch = document.body.querySelector<HTMLButtonElement>('[data-tag-color-swatch="rose"]');
    expect(roseSwatch).not.toBeNull();
    await act(async () => {
      roseSwatch!.click();
      await Promise.resolve();
    });
    await flushUi(6);
    const colorPatch = requests.find((r) => r.method === "PATCH" && r.url.includes("/api/v1/tags/tag-0"));
    expect(colorPatch).toBeDefined();
    expect(colorPatch!.body).toEqual({ color: "rose" });

    // Renaming calls atomic PATCH /api/v1/tags/tag-0 without looping /api/v1/documents
    const renameInput = document.body.querySelector<HTMLInputElement>('input[aria-label="New tag name"]');
    expect(renameInput).not.toBeNull();
    await act(async () => {
      setNativeInputValue(renameInput!, "tag-renamed");
      await Promise.resolve();
    });
    await flushUi(4);
    const reviewBtn = findButton(document.body, (label) => label.includes("Review changes"));
    expect(reviewBtn).toBeDefined();
    await act(async () => {
      reviewBtn!.click();
      await Promise.resolve();
    });
    await flushUi(4);
    await confirmDialogAction(document.body, "Rewrite tag", "tag-governance-confirm");

    const renamePatch = requests.find(
      (r) => r.method === "PATCH" && (r.body as { renameTo?: string } | undefined)?.renameTo === "tag-renamed",
    );
    expect(renamePatch).toBeDefined();
    expect(requests.some((r) => r.url.includes("/api/v1/documents"))).toBe(false);

    // Clear remaining filter & delete a tag via atomic DELETE /api/v1/tags/:tag
    await act(async () => {
      setNativeInputValue(filterInput!, "tag-1");
      await Promise.resolve();
    });
    await flushUi(4);
    const tag1Btn = container.querySelector<HTMLButtonElement>('button[data-slot="tag-pill"]');
    await act(async () => {
      tag1Btn!.click();
      await Promise.resolve();
    });
    await flushUi(6);
    const clearModeBtn = document.body.querySelector<HTMLButtonElement>('[data-tag-governance-mode="clear"]');
    await act(async () => {
      clearModeBtn!.click();
      await Promise.resolve();
    });
    await flushUi(4);
    const reviewClearBtn = findButton(document.body, (label) => label.includes("Review changes"));
    await act(async () => {
      reviewClearBtn!.click();
      await Promise.resolve();
    });
    await flushUi(4);
    await confirmDialogAction(document.body, "Remove tag", "tag-governance-confirm");
    expect(requests.some((r) => r.method === "DELETE" && r.url.includes("/api/v1/tags/tag-1"))).toBe(true);
  });

  it("TagsTemplatesSettings switches tag sort order between count desc and name asc deterministically", async () => {
    const unsortedTags: readonly WorkspaceTagEntry[] = [
      {
        workspaceId: asWorkspaceId("ws_default"),
        tagKey: "zeta",
        displayName: "zeta",
        color: null,
        icon: null,
        description: "",
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
        count: 15,
      },
      {
        workspaceId: asWorkspaceId("ws_default"),
        tagKey: "alpha",
        displayName: "alpha",
        color: "blue",
        icon: null,
        description: "",
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
        count: 3,
      },
      {
        workspaceId: asWorkspaceId("ws_default"),
        tagKey: "middle",
        displayName: "middle",
        color: null,
        icon: null,
        description: "",
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
        count: 8,
      },
    ];

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/tags")) return Promise.resolve(jsonResponse({ tags: unsortedTags }));
      if (url.includes("/api/v1/templates")) return Promise.resolve(jsonResponse({ templates: [] }));
      if (url.includes("/api/v1/spaces")) return Promise.resolve(jsonResponse({ spaces: [] }));
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(wrapInMemoryRouter(<TagsTemplatesSettings />), { container, client });
    await flushUi(8);

    const readTagNames = () =>
      Array.from(container.querySelectorAll<HTMLElement>('[data-slot="tag-pill"]')).map((el) =>
        (el.textContent ?? "").replace(/\d+$/, "").trim(),
      );

    expect(readTagNames()).toEqual(["zeta", "middle", "alpha"]);

    const sortNameBtn = container.querySelector<HTMLButtonElement>('[data-testid="tags-sort-name"]');
    expect(sortNameBtn).not.toBeNull();
    await act(async () => {
      sortNameBtn!.click();
      await Promise.resolve();
    });
    await flushUi(4);
    expect(sortNameBtn!.getAttribute("aria-pressed")).toBe("true");
    expect(readTagNames()).toEqual(["alpha", "middle", "zeta"]);

    const sortCountBtn = container.querySelector<HTMLButtonElement>('[data-testid="tags-sort-count"]');
    expect(sortCountBtn).not.toBeNull();
    await act(async () => {
      sortCountBtn!.click();
      await Promise.resolve();
    });
    await flushUi(4);
    expect(sortCountBtn!.getAttribute("aria-pressed")).toBe("true");
    expect(readTagNames()).toEqual(["zeta", "middle", "alpha"]);
  });

  it("ShareLinksSettings eliminates duplicate DangerZone list and revokes via row menu ConfirmActionDialog", async () => {
    const requests: RecordedFetch[] = [];
    const activeLink: ShareLink = {
      id: asShareLinkId("shr_1"),
      workspaceId: asWorkspaceId("ws_default"),
      documentId: asDocumentId("doc_pub_1"),
      token: "tok_pub_secret",
      expiresAt: null,
      revokedAt: null,
      createdAt: WEB_TEST_ISO,
    };

    const fetchImpl = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      requests.push({ method, url, body: undefined });
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "user",
            userId: "usr_owner",
            workspaceId: asWorkspaceId("ws_default"),
            workspaceRole: "owner",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
          }),
        );
      }
      if (url.includes("/api/v1/share-links/shr_1") && method === "DELETE") {
        return Promise.resolve(jsonResponse({ shareLink: { ...activeLink, revokedAt: WEB_TEST_ISO } }));
      }
      if (url.includes("/api/v1/share-links")) {
        return Promise.resolve(jsonResponse({ shareLinks: [activeLink] }));
      }
      if (url.includes("/api/v1/documents")) {
        return Promise.resolve(
          jsonResponse({ documents: [{ id: asDocumentId("doc_pub_1"), title: "Public Spec" }], total: 1 }),
        );
      }
      if (url.includes("/api/v1/public-sites")) {
        return Promise.resolve(jsonResponse({ sites: [] }));
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    };

    globalThis.fetch = fetchImpl as unknown as typeof fetch;
    resetInkadeClient();
    const client = createTestInkadeClient(fetchImpl);

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(wrapInMemoryRouter(<ShareLinksSettings />), { container, client });
    await flushUi(8);

    // No DangerZone duplicate rendering of "Public Spec"
    expect(container.textContent?.match(/Public Spec/g)).toHaveLength(1);
    expect(container.textContent).not.toContain("Danger Zone");

    const rowMenuTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="More actions"], button[aria-label="更多操作"]',
    );
    expect(rowMenuTrigger).not.toBeNull();
    await act(async () => {
      rowMenuTrigger!.click();
      await Promise.resolve();
    });
    await flushUi(6);
    expect(document.body.textContent).toContain("Open public page");
    await clickMenuItem("Revoke");
    await confirmDialogAction(document.body, "Revoke");

    expect(requests.some((r) => r.method === "DELETE" && r.url.includes("/api/v1/share-links/shr_1"))).toBe(true);
  });

  it("WorkspaceMembersCard renders fallback owner name + initials avatar and WorkspaceInvitationsCard renders compact empty hint", async () => {
    const localOwner: WorkspaceMember = {
      workspaceId: asWorkspaceId("ws_default"),
      userId: "usr_local" as WorkspaceMember["userId"],
      email: "",
      name: "",
      role: "owner",
      joinedAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "user",
            userId: localOwner.userId,
            workspaceId: asWorkspaceId("ws_default"),
            workspaceRole: "owner",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
          }),
        );
      }
      if (url.includes("/members")) return Promise.resolve(jsonResponse({ members: [localOwner] }));
      if (url.includes("/invitations")) return Promise.resolve(jsonResponse({ invitations: [] }));
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(
      <>
        <WorkspaceMembersCard
          currentRole="owner"
          currentUserId={localOwner.userId}
          workspaceId={asWorkspaceId("ws_default")}
        />
        <WorkspaceInvitationsCard currentRole="owner" workspaceId={asWorkspaceId("ws_default")} />
      </>,
      { container, client },
    );
    await flushUi(8);

    expect(container.querySelector('[data-slot="identity-avatar"]')).not.toBeNull();
    expect(container.textContent).toContain("Workspace owner");
    expect(container.querySelector('[data-testid="workspace-invites-empty"]')).not.toBeNull();
  });
});
