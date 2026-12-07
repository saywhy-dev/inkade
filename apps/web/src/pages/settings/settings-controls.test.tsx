import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asApiTokenId,
  asAuditBatchId,
  asDocumentId,
  asProjectRuleId,
  asSpaceId,
  asWorkspaceId,
  type ApiTokenRecord,
  type BatchRollbackResult,
  type ImportCommitResult,
  type ImportPreviewResult,
  type ProjectScopeRule,
  type StorageBucketsResponse,
} from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type React from "react";
import { act } from "react";
import { resetInkadeClient } from "../../lib/api.ts";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestSpace, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { BackupImportTab } from "./BackupImportTab.tsx";
import { BackupSettings } from "./BackupSettings.tsx";
import { OfflineSyncSettings } from "./OfflineSyncSettings.tsx";
import { ScopeRulesSettings } from "./ScopeRulesSettings.tsx";
import { TokensSettings } from "./TokensSettings.tsx";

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

function installManualRaf(): {
  runTo(timestampMs: number): void;
  restore(): void;
} {
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  let nextId = 1;
  const queue = new Map<number, FrameRequestCallback>();

  globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id: number) => {
    queue.delete(id);
  };

  return {
    runTo(timestampMs: number) {
      const entries = [...queue.entries()];
      queue.clear();
      for (const [, cb] of entries) {
        cb(timestampMs);
      }
    },
    restore() {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancel;
    },
  };
}

async function triggerHoldConfirm(button: HTMLButtonElement): Promise<void> {
  const raf = installManualRaf();
  try {
    await act(async () => {
      button.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
    });
    await act(async () => {
      raf.runTo(0);
      await Promise.resolve();
    });
    await act(async () => {
      raf.runTo(1700);
      await Promise.resolve();
    });
  } finally {
    raf.restore();
  }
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

describe("Settings consoles (Tokens, ScopeRules, OfflineSync, BackupImport)", () => {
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

  it("TokensSettings reveals one-time plaintext rawToken + MCP config on create and revokes via hold-to-confirm", async () => {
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
      if (url.includes("/api/v1/documents")) {
        return Promise.resolve(jsonResponse({ documents: [], total: 0, hasMore: false }));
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
        return Promise.resolve(
          jsonResponse({
            token: { ...existingToken, revokedAt: WEB_TEST_ISO },
          }),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    };

    globalThis.fetch = fetchImpl as unknown as typeof fetch;
    resetInkadeClient();
    const client = createTestInkadeClient(fetchImpl);

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(wrapInMemoryRouter(<TokensSettings />), { container, client });
    await flushUi(8);

    // 1. Open Create Token dialog
    const createBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("Create") || btn.textContent?.includes("创建"),
    );
    expect(createBtn).toBeDefined();
    await act(async () => {
      createBtn!.click();
      await Promise.resolve();
    });
    await flushUi(6);

    // 2. Fill token name inside portaled dialog and submit
    const tokenNameInput = document.body.querySelector<HTMLInputElement>(
      'form input[name="tokenName"]',
    );
    expect(tokenNameInput).not.toBeNull();
    await act(async () => {
      setNativeInputValue(tokenNameInput!, "CI Pipeline Bot");
      await Promise.resolve();
    });

    const submitBtn = document.body.querySelector<HTMLButtonElement>('form button[type="submit"]');
    expect(submitBtn).not.toBeNull();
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
    expect(
      plaintextField !== undefined || bodyTextWithReveal.includes("ink_live_plaintext_once_999"),
    ).toBe(true);
    expect(bodyTextWithReveal).toContain("/mcp");

    // Dismiss one-time reveal dialog and confirm plaintext is cleared from DOM
    const dismissRevealBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ).at(-1);
    expect(dismissRevealBtn).toBeDefined();
    await act(async () => {
      dismissRevealBtn!.click();
      await Promise.resolve();
    });
    await flushUi(6);
    expect(document.body.textContent ?? "").not.toContain("ink_live_plaintext_once_999");

    // 4. Revoke existing token via HoldConfirmButton
    const holdRevokeBtn = container.querySelector<HTMLButtonElement>(
      'button[data-slot="hold-confirm-button"]',
    );
    expect(holdRevokeBtn).not.toBeNull();
    await triggerHoldConfirm(holdRevokeBtn!);
    await flushUi(8);

    const revokeCall = requests.find(
      (r) => r.method === "POST" && r.url.includes("/api/v1/tokens/tok_existing_1/revoke"),
    );
    expect(revokeCall).toBeDefined();
  });

  it("ScopeRulesSettings drives AutonomyDial, live rule matching, and rule create/edit/delete CRUD", async () => {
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
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "owner",
            tokenId: null,
            workspaceId: "ws_default",
            scope: existingToken.scope,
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
      if (url.includes("/api/v1/scope-rules/rule_eng_1") && method === "PATCH") {
        const body = parsedBody as Partial<ProjectScopeRule>;
        const updated = { ...rulesStore[0]!, ...body };
        rulesStore = rulesStore.map((r) => (r.id === updated.id ? updated : r));
        return Promise.resolve(jsonResponse({ rule: updated }));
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

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(<ScopeRulesSettings />, { container, client });
    await flushUi(8);

    // 1. AutonomyDial switch to read_only -> patches primary active token with permission="read"
    const readOnlyStop = container.querySelector<HTMLButtonElement>(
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
    expect((autonomyPatch!.body as { scope: ApiTokenRecord["scope"] }).scope.permission).toBe(
      "read",
    );
    expect((autonomyPatch!.body as { scope: ApiTokenRecord["scope"] }).scope.denyHardDelete).toBe(
      true,
    );

    // 2. Live matcher input tests rule match + extraInstructions preview vs no-match
    const matcherInput = container.querySelector<HTMLInputElement>("input");
    expect(matcherInput).not.toBeNull();
    await act(async () => {
      setNativeInputValue(matcherInput!, "inkade-monorepo");
      await Promise.resolve();
    });
    await flushUi(4);
    expect(container.textContent).toContain("Keep edits scoped to docs");
    expect(container.textContent).toContain("Engineering");

    await act(async () => {
      setNativeInputValue(matcherInput!, "completely-unrelated");
      await Promise.resolve();
    });
    await flushUi(4);
    expect(container.textContent).not.toContain("Keep edits scoped to docs");

    // 3. Create Rule via dialog
    const createRuleBtn = container.querySelector<HTMLButtonElement>("button");
    expect(createRuleBtn).not.toBeNull();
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

    // 4. Edit existing rule via Edit button
    const editBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("Edit") || btn.textContent?.includes("编辑"),
    );
    expect(editBtn).toBeDefined();
    await act(async () => {
      editBtn!.click();
      await Promise.resolve();
    });
    await flushUi(6);

    const editPatternInput = document.body.querySelector<HTMLInputElement>(
      'form input[name="pattern"]',
    );
    expect(editPatternInput).not.toBeNull();
    await act(async () => {
      setNativeInputValue(editPatternInput!, "inkade-core*");
      await Promise.resolve();
    });
    const saveEditBtn = document.body.querySelector<HTMLButtonElement>('form button[type="submit"]');
    await act(async () => {
      saveEditBtn!.click();
      await Promise.resolve();
    });
    await flushUi(10);

    const patchRuleCall = requests.find(
      (r) => r.method === "PATCH" && r.url.includes("/api/v1/scope-rules/rule_eng_1"),
    );
    expect(patchRuleCall).toBeDefined();
    expect((patchRuleCall!.body as { pattern: string }).pattern).toBe("inkade-core*");

    // 5. Delete rule via DangerZone select + HoldConfirmButton
    const deleteSelectTrigger = container.querySelector<HTMLButtonElement>(
      'button[role="combobox"]',
    );
    expect(deleteSelectTrigger).not.toBeNull();
    await act(async () => {
      deleteSelectTrigger!.click();
      await Promise.resolve();
    });
    await flushUi(6);

    const ruleOption = Array.from(
      document.body.querySelectorAll<HTMLElement>('[role="option"]'),
    ).find((opt) => opt.textContent?.includes("inkade-core*"));
    expect(ruleOption).toBeDefined();
    await act(async () => {
      ruleOption!.click();
      await Promise.resolve();
    });
    await flushUi(6);

    const holdDeleteBtn = container.querySelector<HTMLButtonElement>(
      'button[data-slot="hold-confirm-button"]',
    );
    expect(holdDeleteBtn).not.toBeNull();
    expect(holdDeleteBtn!.disabled).toBe(false);
    await triggerHoldConfirm(holdDeleteBtn!);
    await flushUi(8);

    const deleteRuleCall = requests.find(
      (r) => r.method === "DELETE" && r.url.includes("/api/v1/scope-rules/rule_eng_1"),
    );
    expect(deleteRuleCall).toBeDefined();
  });

  it("OfflineSyncSettings deletes ONLY inkade_replica_* IndexedDB stores and preserves inkade_outbox_* and unrelated databases", async () => {
    const deletedNames: string[] = [];
    let currentDbs = [
      { name: "inkade_replica_ns_alpha" },
      { name: "inkade_replica_ns_beta" },
      { name: "inkade_outbox_ns_alpha" },
      { name: "other-app-store" },
      { name: "auth-session-db" },
    ];

    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      value: {
        databases: () => Promise.resolve([...currentDbs]),
        deleteDatabase: (name: string) => {
          deletedNames.push(name);
          currentDbs = currentDbs.filter((d) => d.name !== name);
          const req: {
            onsuccess: (() => void) | null;
            onerror: (() => void) | null;
            onblocked: (() => void) | null;
            error: Error | null;
          } = {
            onsuccess: null,
            onerror: null,
            onblocked: null,
            error: null,
          };
          queueMicrotask(() => req.onsuccess?.());
          return req;
        },
      },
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
      if (url.includes("/api/v1/workspace/storage-buckets")) {
        return Promise.resolve(jsonResponse(buckets));
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(<OfflineSyncSettings />, { container, client });
    await flushUi(8);

    expect(container.textContent).not.toContain("inkade-yjs:");

    const holdClearBtn = container.querySelector<HTMLButtonElement>(
      'button[data-slot="hold-confirm-button"]',
    );
    expect(holdClearBtn).not.toBeNull();
    await triggerHoldConfirm(holdClearBtn!);
    await flushUi(8);

    expect(deletedNames).toEqual(["inkade_replica_ns_alpha", "inkade_replica_ns_beta"]);
    expect(currentDbs.map((d) => d.name)).toEqual([
      "inkade_outbox_ns_alpha",
      "other-app-store",
      "auth-session-db",
    ]);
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
        requests.push({
          method,
          url,
          jsonBody: JSON.parse(init.body),
        });
      } else {
        requests.push({ method, url });
      }

      if (url.includes("/api/v1/import/preview")) return Promise.resolve(jsonResponse(previewRes));
      if (url.includes("/api/v1/import/commit")) return Promise.resolve(jsonResponse(commitRes));
      if (url.includes("/api/v1/audit/batches/batch_docx_42/rollback")) {
        return Promise.resolve(jsonResponse(rollbackRes));
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    const space = makeTestSpace({ id: asSpaceId("spc_eng"), name: "Engineering", slug: "eng" });
    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(<BackupImportTab activeSpaces={[space]} />, { container, client });
    await flushUi(4);

    // Initially obsidian format renders the text payload <textarea>
    expect(container.querySelector("textarea")).not.toBeNull();

    // Selecting a .DOCX file automatically switches format to "docx" and hides raw text payload textarea
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(fileInput).not.toBeNull();
    const docxFile = new File(["PK\x03\x04fake-docx"], "Quarterly-Report.DOCX", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    Object.defineProperty(fileInput!, "files", {
      configurable: true,
      value: [docxFile],
    });
    await act(async () => {
      fileInput!.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    await flushUi(4);

    expect(container.querySelector("textarea")).toBeNull();

    // Step 1 -> Preview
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

    // Step 2 -> Commit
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

    // Step 3 -> Force Rollback
    const rollbackBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))[0];
    expect(rollbackBtn).toBeDefined();
    await act(async () => {
      rollbackBtn!.click();
      await Promise.resolve();
    });
    await flushUi(8);

    const rollbackReq = requests.find((r) =>
      r.url.includes("/api/v1/audit/batches/batch_docx_42/rollback"),
    );
    expect(rollbackReq).toBeDefined();
    expect(rollbackReq!.method).toBe("POST");
    expect(rollbackReq!.jsonBody).toEqual({ force: true });
    expect(rollbackBtn!.disabled).toBe(true);
  });

  it("BackupSettings mounts MarkdownMirrorPanel and LocalToRemoteMigrationWizard and executes browser Markdown mirror", async () => {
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
      if (url.includes("/api/v1/spaces")) {
        return Promise.resolve(jsonResponse({ spaces: [testSpace] }));
      }
      if (url.includes(`/api/v1/documents/${testDoc.id}`)) {
        return Promise.resolve(jsonResponse({ document: testDoc }));
      }
      if (url.includes("/api/v1/documents")) {
        return Promise.resolve(jsonResponse({ documents: [testDoc] }));
      }
      if (url.includes("/api/v1/rss") || url.includes("/api/v1/webhooks")) {
        return Promise.resolve(jsonResponse({ feeds: [], webhooks: [], items: [] }));
      }
      return Promise.resolve(jsonResponse({}));
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    mounted = await renderWithApp(<BackupSettings />, { container, client });
    await flushUi(8);

    const wizard = container.querySelector('[data-testid="desktop-migration-wizard"]');
    const startMigrationBtn = container.querySelector('[data-testid="migration-start-btn"]');
    const mirrorPanel = container.querySelector('[data-testid="desktop-markdown-mirror-panel"]');
    const runMirrorBtn = container.querySelector<HTMLButtonElement>('[data-testid="mirror-run-now-btn"]');
    expect(wizard).not.toBeNull();
    expect(startMigrationBtn).not.toBeNull();
    expect(mirrorPanel).not.toBeNull();
    expect(runMirrorBtn).not.toBeNull();

    await act(async () => {
      runMirrorBtn!.click();
      await Promise.resolve();
    });
    await flushUi(8);

    const stats = container.querySelector('[data-testid="mirror-stats-summary"]');
    expect(stats).not.toBeNull();
    expect(stats!.textContent).toContain("1");
  });

  it("OfflineSyncSettings mounts DesktopModeOnboarding cleanly", async () => {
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

    expect(container.querySelector('[data-testid="desktop-mode-onboarding"]')).not.toBeNull();
  });
});
