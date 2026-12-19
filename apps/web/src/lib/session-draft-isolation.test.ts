import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, asUserId, asWorkspaceId, type SyncMutationOp } from "@inkade/core";
import { inkadeQueryKeys, type WhoAmIScopeResponse } from "@inkade/sdk";
import type { SyncEngine } from "@inkade/sync-engine";
import { createElement } from "react";
import { SignInView } from "../components/auth/SignInView.tsx";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc } from "../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../test-utils/render-with-app.tsx";
import { createInMemoryCacheStorage } from "../test-utils/sqlite-test-harness.ts";
import {
  getActiveWorkspaceId,
  getStoredBearerToken,
  setActiveWorkspaceId,
  setStoredBearerToken,
  signOutSession,
  switchStoredBearerToken,
  TOKEN_STORAGE_KEY,
} from "./api.ts";
import { SESSION_HINT_COOKIE_NAME } from "./session-snapshot.ts";
import { IdentitySwitchBlockedError } from "./session-exit-auth.ts";
import {
  doesDraftOwnerMatch,
  resolveCurrentDraftOwnerKey,
} from "./draft-owner-key.ts";
import {
  readWebOwnerEscapeBundle,
  readWebOwnerIsolatedDrafts,
  resolveCurrentWebSessionIdentity,
} from "./sync-runtime/web-session-fence.ts";
import { performForcedSessionWipe } from "./sync-runtime/session-exit-guard.ts";
import { resetWebSessionLifecycleForTests } from "./sync-runtime/web-session-lifecycle.ts";
import { writeConflictedEmergencyDraftMarker, readConflictedEmergencyDraftMarker } from "../features/docs/emergency-draft-markers.ts";
import {
  readStoredEmergencyArticleDraft,
  writeStoredEmergencyArticleDraft,
} from "../features/shell/unload-draft-persistence.ts";
import {
  recordEmergencyOutlineOps,
  clearStoredEmergencyOutlineOps,
  readStoredEmergencyOutlineOps,
} from "../features/shell/unload-draft/outline-reconcile.ts";
import {
  readQuickCaptureDraft,
  writeQuickCaptureDraft,
} from "../features/capture/quick-capture-storage.ts";
import { readStoredNewDocDraft, writeStoredNewDocDraft } from "../features/shell/new-doc-draft.ts";
import {
  drainPendingNewDocCrashSnapshotsToOutbox,
  enqueueOfflineCreateDocumentDraft,
} from "../features/shell/new-doc-offline-queue.ts";
import {
  clearNewDocDraftCreateStarted,
  markNewDocDraftCreateStarted,
  resolveActiveNewDocDraftKey,
} from "../features/shell/new-doc-draft-session.ts";
const SCOPE = "http://localhost:3456";
const ALICE_TOKEN = "tok_alice_isolation_secret";
const BOB_TOKEN = "tok_bob_isolation_secret";

function seedAliceDrafts() {
  const docId = asDocumentId("doc_alice_secret");
  writeStoredNewDocDraft(SCOPE, {
    draftKey: "draft_alice_1",
    kind: "article",
    spaceId: asSpaceId("spc_research"),
    title: "Alice Private Draft",
    contentMarkdown: "Alice confidential body",
    tags: [],
    properties: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
  markNewDocDraftCreateStarted(SCOPE, "draft_alice_1");
  resolveActiveNewDocDraftKey(SCOPE);
  writeQuickCaptureDraft({
    intent: "note",
    destination: "space",
    title: "Alice Capture",
    spaceId: "spc_research",
    text: "Alice capture secret",
    sourceUrl: "",
    tagsText: "",
    captureAsTodo: false,
    markForAde: false,
  });
  writeStoredEmergencyArticleDraft(SCOPE, {
    documentId: docId,
    baseVersion: 2,
    cleanMarkdown: "server clean",
    contentMarkdown: "Alice emergency body",
    updatedAt: "2026-12-01T00:01:00.000Z",
  });
  writeConflictedEmergencyDraftMarker(SCOPE, {
    documentId: docId,
    baseVersion: 2,
    serverDoc: makeTestDoc({ id: docId, title: "Server Doc", contentMarkdown: "server clean" }),
    updatedAt: "2026-12-01T00:01:00.000Z",
  });
  recordEmergencyOutlineOps(
    SCOPE,
    asDocumentId("doc_alice_outline"),
    [{ op: "create", tempId: "tmp_a", contentMarkdown: "Alice outline node" }],
    [],
  );
  return enqueueOfflineCreateDocumentDraft(SCOPE, "draft_alice_queue", {
    spaceId: asSpaceId("spc_research"),
    kind: "article",
    title: "Alice Queued Doc",
    contentMarkdown: "Alice queued secret",
    tags: [],
  });
}

describe("cross-account localStorage draft isolation & ownerKey validation", () => {
  let harness: WebDomHarness | null = null;
  const prevCaches = Object.getOwnPropertyDescriptor(globalThis, "caches");
  const prevFetch = globalThis.fetch;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
    if (prevCaches) Object.defineProperty(globalThis, "caches", prevCaches);
    else Reflect.deleteProperty(globalThis, "caches");
    globalThis.fetch = prevFetch;
    resetWebSessionLifecycleForTests();
  });

  it("quarantines User A drafts + conflict markers + SW caches under A's owner key on blocked identity switch, and User B cannot read or replay them", async () => {
    harness = installWebDomHarness({ url: `${SCOPE}/`, locale: "en-US" });
    const cachesMock = createInMemoryCacheStorage();
    Object.defineProperty(globalThis, "caches", { configurable: true, value: cachesMock });
    await cachesMock.open("inkade-att-ns_alice");
    await cachesMock.open("inkade-att-ns_bob");

    setStoredBearerToken(ALICE_TOKEN);
    const aliceIdentity = resolveCurrentWebSessionIdentity({ baseUrl: SCOPE });
    await seedAliceDrafts();

    await switchStoredBearerToken(BOB_TOKEN);
    expect(getStoredBearerToken()).toBe(BOB_TOKEN);
    expect(harness.window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBe(BOB_TOKEN);

    // Shared-key drafts, markers, queues, and active session markers are gone.
    expect(readStoredNewDocDraft(SCOPE, "draft_alice_1")).toBeNull();
    expect(readQuickCaptureDraft()).toBeNull();
    expect(readStoredEmergencyArticleDraft(SCOPE, asDocumentId("doc_alice_secret"))).toBeNull();
    expect(readConflictedEmergencyDraftMarker(SCOPE, asDocumentId("doc_alice_secret"))).toBeNull();
    expect(readStoredEmergencyOutlineOps(SCOPE, asDocumentId("doc_alice_outline"))).toBeNull();
    expect(harness.window.localStorage.getItem(`inkade:offline-create-queue:v1:${SCOPE}`)).toBeNull();
    expect(harness.window.localStorage.getItem("inkade:quick-capture-draft:v1")).toBeNull();
    expect(harness.window.localStorage.getItem(`inkade:doc-emergency-draft:v1:${SCOPE}:doc_alice_secret`)).toBeNull();
    expect(harness.window.localStorage.getItem(`inkade:doc-emergency-conflict:v1:${SCOPE}:doc_alice_secret`)).toBeNull();

    // Previous owner's drafts are preserved under their ownerKey, not under Bob's.
    const aliceIsolated = readWebOwnerIsolatedDrafts(aliceIdentity.ownerKey);
    expect(aliceIsolated.length).toBeGreaterThanOrEqual(5);
    expect(
      aliceIsolated.some((draft) => draft.contentMarkdown.includes("Alice confidential body")),
    ).toBe(true);
    expect(
      aliceIsolated.some((draft) => draft.contentMarkdown.includes("Alice capture secret")),
    ).toBe(true);
    expect(
      aliceIsolated.some((draft) => draft.contentMarkdown.includes("Alice emergency body")),
    ).toBe(true);
    expect(readWebOwnerIsolatedDrafts(resolveCurrentWebSessionIdentity().ownerKey)).toHaveLength(0);

    // Bob's drain path enqueues nothing.
    const enqueued: SyncMutationOp[] = [];
    const bobEngine = {
      enqueueMutationWithProjection: (input: { readonly op: SyncMutationOp }) => {
        enqueued.push(input.op);
        return Promise.resolve({ record: { mutationId: "mut_bob" }, appliedEntities: [], deletedEntities: [] });
      },
    } as unknown as SyncEngine;
    expect(await drainPendingNewDocCrashSnapshotsToOutbox(SCOPE, bobEngine, BOB_TOKEN)).toBe(0);
    expect(enqueued).toEqual([]);

    // SW attachment caches are cleared before the new account completes login.
    expect(await cachesMock.has("inkade-att-ns_alice")).toBe(false);
  });

  it("fails closed on draft reads when the active ownerKey does not match, without destructive clearing", () => {
    harness = installWebDomHarness({ url: `${SCOPE}/`, locale: "en-US" });
    setStoredBearerToken(ALICE_TOKEN);
    void seedAliceDrafts();

    // Bypass identity-switch cleanup entirely by writing Bob's token directly.
    harness.window.localStorage.setItem(TOKEN_STORAGE_KEY, BOB_TOKEN);

    expect(readStoredNewDocDraft(SCOPE, "draft_alice_1")).toBeNull();
    expect(readQuickCaptureDraft()).toBeNull();
    expect(readStoredEmergencyArticleDraft(SCOPE, asDocumentId("doc_alice_secret"))).toBeNull();
    expect(readConflictedEmergencyDraftMarker(SCOPE, asDocumentId("doc_alice_secret"))).toBeNull();
    expect(readStoredEmergencyOutlineOps(SCOPE, asDocumentId("doc_alice_outline"))).toBeNull();
    // Raw content is still present but unreadable by the wrong owner.
    expect(harness.window.localStorage.getItem(`inkade:doc-emergency-draft:v1:${SCOPE}:doc_alice_secret`)).not.toBeNull();
    expect(doesDraftOwnerMatch(resolveCurrentDraftOwnerKey(SCOPE), resolveCurrentDraftOwnerKey(SCOPE))).toBe(true);
  });

  it("normal sign-out clears conflict markers, new-doc session markers, and cached qc whoami metadata", async () => {
    harness = installWebDomHarness({ url: `${SCOPE}/`, locale: "en-US" });
    globalThis.fetch = Object.assign(
      () => Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })),
      { preconnect: () => undefined },
    );
    setStoredBearerToken(ALICE_TOKEN);
    harness.window.localStorage.setItem(
      `inkade:doc-emergency-conflict:v1:${SCOPE}:doc_marker_only`,
      JSON.stringify({ documentId: "doc_marker_only", baseVersion: 1, serverDoc: makeTestDoc(), updatedAt: "2026-01-01T00:00:00.000Z" }),
    );
    harness.window.localStorage.setItem("inkade:new-doc-draft-active:v1:test", "draft_x");
    harness.window.localStorage.setItem("inkade:new-doc-draft-create-started:v1:test:draft_x", "2026-01-01T00:00:00.000Z");
    harness.window.localStorage.setItem(
      "inkade:qc-cached-whoami:v1",
      JSON.stringify({ serverUrl: SCOPE, tokenHash: "abc", whoami: {} }),
    );
    clearStoredEmergencyOutlineOps(SCOPE, asDocumentId("doc_unused"));
    clearNewDocDraftCreateStarted(SCOPE, "unused");

    await signOutSession();
    expect(harness.window.localStorage.getItem(`inkade:doc-emergency-conflict:v1:${SCOPE}:doc_marker_only`)).toBeNull();
    expect(harness.window.localStorage.getItem("inkade:new-doc-draft-active:v1:test")).toBeNull();
    expect(harness.window.localStorage.getItem("inkade:new-doc-draft-create-started:v1:test:draft_x")).toBeNull();
    expect(harness.window.localStorage.getItem("inkade:qc-cached-whoami:v1")).toBeNull();
  });

  it("TOKEN_REVOKED preserves unsynced server-replica drafts into an owner-isolated escape bundle before clearing shared keys", async () => {
    harness = installWebDomHarness({ url: `${SCOPE}/`, locale: "en-US" });
    setStoredBearerToken(ALICE_TOKEN);
    const aliceIdentity = resolveCurrentWebSessionIdentity({ baseUrl: SCOPE });
    const docId = asDocumentId("doc_revoked_server_edit");
    writeStoredEmergencyArticleDraft(SCOPE, {
      documentId: docId,
      baseVersion: 3,
      cleanMarkdown: "server baseline",
      contentMarkdown: "unsynced server-replica edit before revocation",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    writeConflictedEmergencyDraftMarker(SCOPE, {
      documentId: docId,
      baseVersion: 3,
      serverDoc: makeTestDoc({ id: docId, title: "Server Doc", contentMarkdown: "server baseline" }),
      updatedAt: "2026-12-01T00:00:00.000Z",
    });

    const outcome = await performForcedSessionWipe("token_revoked", { identity: aliceIdentity });
    expect(outcome.action).toBe("token_revoked");
    expect(harness.window.localStorage.getItem(`inkade:doc-emergency-draft:v1:${SCOPE}:${docId}`)).toBeNull();
    expect(harness.window.localStorage.getItem(`inkade:doc-emergency-conflict:v1:${SCOPE}:${docId}`)).toBeNull();

    const escaped = readWebOwnerEscapeBundle(aliceIdentity.ownerKey);
    expect(escaped).not.toBeNull();
    expect(
      escaped?.serverReplicaDrafts.some(
        (draft) => draft.contentMarkdown === "unsynced server-replica edit before revocation",
      ),
    ).toBe(true);
    expect(readWebOwnerEscapeBundle(resolveCurrentWebSessionIdentity().ownerKey)).toBeNull();
  });

  it("cookie-to-token identity switch quarantines cookie-owner drafts and purges SW attachment caches", async () => {
    harness = installWebDomHarness({ url: `${SCOPE}/`, locale: "en-US" });
    const cachesMock = createInMemoryCacheStorage();
    Object.defineProperty(globalThis, "caches", { configurable: true, value: cachesMock });
    await cachesMock.open("inkade-att-ns_cookie_alice");
    harness.document.cookie = `${SESSION_HINT_COOKIE_NAME}=hint_alice; Path=/; SameSite=Lax`;
    setActiveWorkspaceId(asWorkspaceId("ws_alice"));
    const draftKey = `inkade:new-doc-draft:v1:${SCOPE}:draft_cookie_unowned`;
    const conflictKey = `inkade:doc-emergency-conflict:v1:${SCOPE}:doc_cookie_conflict`;
    harness.window.localStorage.setItem(
      draftKey,
      JSON.stringify({
        draftKey: "draft_cookie_unowned",
        kind: "article",
        spaceId: "spc_research",
        title: "Cookie Owner Draft",
        contentMarkdown: "Cookie owner confidential body",
        tags: [],
        properties: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      }),
    );
    harness.window.localStorage.setItem(
      conflictKey,
      JSON.stringify({
        documentId: "doc_cookie_conflict",
        baseVersion: 2,
        serverDoc: makeTestDoc({
          id: asDocumentId("doc_cookie_conflict"),
          title: "Cookie Conflict",
          contentMarkdown: "server body",
        }),
        updatedAt: "2026-12-01T00:00:00.000Z",
      }),
    );
    harness.window.localStorage.setItem(
      "inkade:quick-capture-draft:v1",
      JSON.stringify({ title: "Cookie Capture", text: "Cookie capture secret" }),
    );

    await switchStoredBearerToken(BOB_TOKEN);

    expect(getStoredBearerToken()).toBe(BOB_TOKEN);
    expect(getActiveWorkspaceId()).toBeNull();
    expect(harness.window.localStorage.getItem(draftKey)).toBeNull();
    expect(harness.window.localStorage.getItem(conflictKey)).toBeNull();
    expect(harness.window.localStorage.getItem("inkade:quick-capture-draft:v1")).toBeNull();

    const aliceIsolated = readWebOwnerIsolatedDrafts("cookie:hint_alice");
    expect(aliceIsolated.some((draft) => draft.contentMarkdown.includes("Cookie owner confidential body"))).toBe(true);
    expect(aliceIsolated.some((draft) => draft.contentMarkdown.includes("Cookie capture secret"))).toBe(true);
    expect(readWebOwnerIsolatedDrafts(resolveCurrentDraftOwnerKey() ?? "")).toHaveLength(0);
    expect(readWebOwnerIsolatedDrafts("cookie:hint_bob")).toHaveLength(0);
    expect(await cachesMock.has("inkade-att-ns_cookie_alice")).toBe(false);
  });

  it("fails closed before clearing workspace or credentials when quarantine cannot persist", async () => {
    harness = installWebDomHarness({ url: `${SCOPE}/`, locale: "en-US" });
    setStoredBearerToken(ALICE_TOKEN);
    setActiveWorkspaceId(asWorkspaceId("ws_alice"));
    const draftKey = `inkade:new-doc-draft:v1:${SCOPE}:draft_quarantine_fail`;
    harness.window.localStorage.setItem(
      draftKey,
      JSON.stringify({
        draftKey: "draft_quarantine_fail",
        kind: "article",
        spaceId: "spc_research",
        title: "Keep On Failure",
        contentMarkdown: "Must survive failed quarantine",
        tags: [],
        properties: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      }),
    );
    const storage = harness.window.localStorage;
    const storageProto = Object.getPrototypeOf(storage) as object;
    const originalDescriptor = Object.getOwnPropertyDescriptor(storageProto, "setItem");
    const originalSetItem = (originalDescriptor as { readonly value?: unknown } | undefined)
      ?.value as ((this: Storage, key: string, value: string) => void) | undefined;
    if (!originalSetItem) throw new Error("localStorage.setItem unavailable");
    Object.defineProperty(storageProto, "setItem", {
      configurable: true,
      writable: true,
      value: function setItemWithQuarantineFailure(key: string, value: string): void {
        if (key.startsWith("inkade:isolated-owner-drafts:v1:")) {
          throw new Error("Simulated quarantine write failure");
        }
        originalSetItem.call(this as Storage, key, value);
      },
    });
    let blockedFailure = false;
    try {
      await switchStoredBearerToken(BOB_TOKEN);
    } catch (error) {
      blockedFailure = error instanceof IdentitySwitchBlockedError;
    } finally {
      if (originalDescriptor) Object.defineProperty(storageProto, "setItem", originalDescriptor);
    }
    expect(blockedFailure).toBe(true);
    expect(getStoredBearerToken()).toBe(ALICE_TOKEN);
    expect(getActiveWorkspaceId()).toBe(asWorkspaceId("ws_alice"));
    expect(harness.window.localStorage.getItem(draftKey)).not.toBeNull();
  });

  it("cookie preserveSessionOnRelogin quarantines unowned drafts under the pre-whoami owner, never the new account", async () => {
    harness = installWebDomHarness({ url: `${SCOPE}/`, locale: "en-US" });
    harness.document.cookie = `${SESSION_HINT_COOKIE_NAME}=hint_alice; Path=/; SameSite=Lax`;
    const draftKey = `inkade:new-doc-draft:v1:${SCOPE}:draft_relogin_unowned`;
    const conflictKey = `inkade:doc-emergency-conflict:v1:${SCOPE}:doc_relogin_conflict`;
    harness.window.localStorage.setItem(
      draftKey,
      JSON.stringify({
        draftKey: "draft_relogin_unowned",
        kind: "article",
        spaceId: "spc_research",
        title: "Relogin Unowned Draft",
        contentMarkdown: "Alice relogin private body",
        tags: [],
        properties: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      }),
    );
    harness.window.localStorage.setItem(
      conflictKey,
      JSON.stringify({
        documentId: "doc_relogin_conflict",
        baseVersion: 1,
        serverDoc: makeTestDoc({
          id: asDocumentId("doc_relogin_conflict"),
          title: "Relogin Conflict",
          contentMarkdown: "Alice relogin conflict body",
        }),
        updatedAt: "2026-12-01T00:00:00.000Z",
      }),
    );

    const makeWhoami = (userId: string, workspaceId: string): WhoAmIScopeResponse => ({
      workspaceId: asWorkspaceId(workspaceId),
      principalKind: "user",
      tokenId: null,
      tokenName: "",
      userId: asUserId(userId),
      scope: {
        permission: "admin",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
      },
      visibleSpaces: [],
      effectiveSummary: {
        permission: "admin",
        allowedSpaceIds: "*",
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        allowedTrustTiers: null,
        denyHardDelete: false,
        allowGovernanceMutation: false,
      },
    });
    const fetchMock = Object.assign(
      (input: RequestInfo | URL, _init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("/api/v1/whoami")) {
          harness!.document.cookie = `${SESSION_HINT_COOKIE_NAME}=hint_bob; Path=/; SameSite=Lax`;
          return Promise.resolve(
            new Response(JSON.stringify(makeWhoami("usr_bob", "ws_bob")), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      },
      { preconnect: () => undefined },
    ) as typeof fetch;
    globalThis.fetch = fetchMock;
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), makeWhoami("usr_alice", "ws_alice"));
    const client = createTestInkadeClient(fetchMock);
    let authenticated = false;
    const app = await renderWithApp(
      createElement(SignInView, {
        allowSignup: false,
        onAuthenticated: () => {
          authenticated = true;
        },
        preserveSessionOnRelogin: true,
      }),
      { container: harness.container, client, queryClient },
    );
    try {
      const emailInput = harness.container.querySelector<HTMLInputElement>('input[type="email"]');
      const passwordInput = harness.container.querySelector<HTMLInputElement>('input[type="password"]');
      if (!emailInput || !passwordInput) throw new Error("SignInView inputs not rendered");
      const setInput = (input: HTMLInputElement, value: string): void => {
        const descriptor = Object.getOwnPropertyDescriptor(
          harness!.window.HTMLInputElement.prototype,
          "value",
        );
        descriptor?.set?.call(input, value);
        input.dispatchEvent(new harness!.window.Event("input", { bubbles: true }));
        input.dispatchEvent(new harness!.window.Event("change", { bubbles: true }));
      };
      setInput(emailInput, "alice@example.com");
      setInput(passwordInput, "password12345");
      harness.container.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
      await waitForCondition(() => authenticated, { label: "preserveSessionOnRelogin finished" });

      expect(harness.window.localStorage.getItem(draftKey)).toBeNull();
      expect(harness.window.localStorage.getItem(conflictKey)).toBeNull();
      const aliceIsolated = readWebOwnerIsolatedDrafts("cookie:hint_alice");
      expect(aliceIsolated.some((draft) => draft.contentMarkdown.includes("Alice relogin private body"))).toBe(true);
      expect(readWebOwnerIsolatedDrafts("cookie:hint_bob")).toHaveLength(0);
    } finally {
      await app.unmount();
    }
  });
});
