import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId, sha256Hex } from "@inkade/core";
import { setStoredBearerToken, signOutSession } from "../../lib/api.ts";
import { collectWebRevocationDraftCandidates } from "../../lib/sync-runtime/web-session-fence.ts";
import {
  clearSessionHintCookie,
  computeSessionPrincipalHint,
  SESSION_HINT_COOKIE_NAME,
  writeCachedSessionSnapshot,
} from "../../lib/session-snapshot.ts";
import { SessionExitBlockedError } from "../../lib/sync-runtime/session-exit-guard.ts";
import {
  authorizeSessionExitDiscard,
  beginSessionExitGuard,
  cancelSessionExitGuard,
} from "../../lib/sync-runtime/session-exit-guard.ts";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { makeTestSpace } from "../../test-utils/factories.ts";
import {
  readStoredNewDocDraft,
  resolveDefaultWritableSpaceId,
  writeStoredNewDocDraft,
} from "./new-doc-draft.ts";
import { buildCreateDocumentInputFromDraft } from "./new-doc-input.ts";
import {
  drainPendingNewDocCrashSnapshotsToOutbox,
  enqueueOfflineCreateDocumentDraft,
  listAllPendingNewDocOfflineQueueItems,
} from "./new-doc-offline-queue.ts";
import type { SyncEngine } from "@inkade/sync-engine";
import type { SyncMutationOp } from "@inkade/core";

describe("new-doc-draft offline queue single-flight, corrupted storage tolerance, and writable space filtering", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("enforces single-flight lock on concurrent drainPendingNewDocCrashSnapshotsToOutbox calls", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const scope = "http://localhost:3456";
    const spaceId = asSpaceId("spc_research");
    setStoredBearerToken("tok_sf_test");

    writeStoredNewDocDraft(scope, {
      draftKey: "draft_sf_1",
      kind: "article",
      spaceId,
      title: "Offline Single Flight",
      contentMarkdown: "Important offline body",
      tags: ["offline"],
      properties: null,
      updatedAt: "2026-12-01T00:00:00.000Z",
    });

    await enqueueOfflineCreateDocumentDraft(scope, "draft_sf_1", {
      spaceId,
      kind: "article",
      title: "Offline Single Flight",
      contentMarkdown: "Important offline body",
      tags: ["offline"],
    });

    let enqueueCalls = 0;
    let releaseEnqueue!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseEnqueue = resolve;
    });

    const engine = {
      enqueueMutationWithProjection: async () => {
        enqueueCalls += 1;
        await gate;
        return { record: { mutationId: "mut_1" }, appliedEntities: [], deletedEntities: [] };
      },
    } as unknown as SyncEngine;

    const p1 = drainPendingNewDocCrashSnapshotsToOutbox(scope, engine, "tok_sf_test");
    const p2 = drainPendingNewDocCrashSnapshotsToOutbox(scope, engine, "tok_sf_test");
    const p3 = drainPendingNewDocCrashSnapshotsToOutbox(scope, engine, "tok_sf_test");
    releaseEnqueue();

    const results = await Promise.all([p1, p2, p3]);
    expect(enqueueCalls).toBe(1);
    expect(results).toEqual([1, 1, 1]);
    // Draft is cleared after successful drain into SyncEngine outbox
    expect(readStoredNewDocDraft(scope, "draft_sf_1")).toBeNull();
  });

  it("tolerates corrupted localStorage JSON in both draft storage and offline create queue", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const scope = "http://localhost:3456";

    window.localStorage.setItem(`inkade:new-doc-draft:v1:${scope}:broken_key`, "{not-valid-json");
    window.localStorage.setItem(
      `inkade:new-doc-draft:v1:${scope}:bad_shape`,
      JSON.stringify({ title: "missing spaceId" }),
    );
    window.localStorage.setItem(`inkade:offline-create-queue:v1:${scope}`, "[corrupt");

    expect(readStoredNewDocDraft(scope, "broken_key")).toBeNull();
    expect(readStoredNewDocDraft(scope, "bad_shape")).toBeNull();

    let enqueued = 0;
    const engine = {
      enqueueMutationWithProjection: () => {
        enqueued += 1;
        return Promise.resolve({ record: { mutationId: "mut_corrupt" }, appliedEntities: [], deletedEntities: [] });
      },
    } as unknown as SyncEngine;
    const applied = await drainPendingNewDocCrashSnapshotsToOutbox(scope, engine);
    expect(applied).toBe(0);
    expect(enqueued).toBe(0);
  });

  it("resolveDefaultWritableSpaceId filters archived and out-of-scope spaces", () => {
    const archivedResearch = makeTestSpace({
      id: asSpaceId("spc_archived"),
      slug: "research",
      archivedAt: "2026-11-01T00:00:00.000Z",
    });
    const readOnlyInbox = makeTestSpace({
      id: asSpaceId("spc_readonly"),
      slug: "research",
      name: "Read-only Research",
    });
    const writableProjects = makeTestSpace({
      id: asSpaceId("spc_writable"),
      slug: "projects",
      name: "Writable Projects",
    });

    // Principal scope only allows spc_writable -> ignores archived and read-only preferred space
    const resolved = resolveDefaultWritableSpaceId(
      [archivedResearch, readOnlyInbox, writableProjects],
      [writableProjects.id],
      readOnlyInbox.id,
    );
    expect(resolved).toBe(writableProjects.id);

    // Without principal scope restriction, active non-archived research space wins over archived
    const openResolved = resolveDefaultWritableSpaceId([
      archivedResearch,
      readOnlyInbox,
      writableProjects,
    ]);
    expect(openResolved).toBe(readOnlyInbox.id);
  });

  it("blocks unguarded signOutSession with queued drafts and wipes them only after explicit discard", async () => {
    harness = installWebDomHarness({ url: "https://shared-host.test/", locale: "en-US" });
    const scope = "https://shared-host.test";
    const spaceId = asSpaceId("spc_research");
    const origFetch = globalThis.fetch;

    try {
      setStoredBearerToken("ink_alice_secret");
      writeStoredNewDocDraft(scope, {
        draftKey: "draft_alice_1",
        kind: "article",
        spaceId,
        title: "Alice Confidential Draft",
        contentMarkdown: "Confidential body",
        tags: [],
        properties: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      });
      await enqueueOfflineCreateDocumentDraft(scope, "draft_alice_1", {
        spaceId,
        kind: "article",
        title: "Alice Confidential Draft",
        contentMarkdown: "Confidential body",
        tags: [],
      });
      window.localStorage.setItem("inkade:qc-offline-queue:v1", '[{"id":"qc_1"}]');
      window.localStorage.setItem("inkade:qc-cached-spaces:v1", '[{"id":"spc_secret"}]');
      window.localStorage.setItem("inkade:workspace-tabs", '{"state":{}}');

      // Even BEFORE sign-out, a session carrying Bob's token must NOT drain Alice's queued item
      const bobEnqueued: SyncMutationOp[] = [];
      const bobEngine = {
        enqueueMutationWithProjection: (input: { readonly op: SyncMutationOp }) => {
          bobEnqueued.push(input.op);
          return Promise.resolve({ record: { mutationId: "mut_bob" }, appliedEntities: [], deletedEntities: [] });
        },
      } as unknown as SyncEngine;
      const bobDrained = await drainPendingNewDocCrashSnapshotsToOutbox(scope, bobEngine, "ink_bob_other");
      expect(bobDrained).toBe(0);
      expect(bobEnqueued).toEqual([]);

      // An explicit sign-out must no longer wipe unsynced drafts without a guard decision.
      globalThis.fetch = (() =>
        Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }))) as unknown as typeof fetch;
      let blockedByGuard = false;
      try {
        await signOutSession();
      } catch (error) {
        blockedByGuard = error instanceof SessionExitBlockedError;
      }
      expect(blockedByGuard).toBe(true);
      expect(readStoredNewDocDraft(scope, "draft_alice_1")).not.toBeNull();

      // Only an explicit discard of the inspected unsynced data may clear the user scope.
      const report = await beginSessionExitGuard();
      expect(report.blocked).toBe(true);
      try {
        await signOutSession(undefined, authorizeSessionExitDiscard(report));
      } finally {
        cancelSessionExitGuard();
      }

      expect(readStoredNewDocDraft(scope, "draft_alice_1")).toBeNull();
      expect(window.localStorage.getItem(`inkade:offline-create-queue:v1:${scope}`)).toBeNull();
      expect(window.localStorage.getItem("inkade:qc-offline-queue:v1")).toBeNull();
      expect(window.localStorage.getItem("inkade:qc-cached-spaces:v1")).toBeNull();
      expect(window.localStorage.getItem("inkade:workspace-tabs")).toBeNull();
    } finally {
      globalThis.fetch = origFetch;
      setStoredBearerToken(null);
    }
  });
});

describe("new-doc-draft offline queue owner scope (fail-closed replay)", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
    setStoredBearerToken(null);
  });

  function makeWhoami(userId: string) {
    return {
      workspaceId: "ws_default",
      principalKind: "user",
      tokenId: null,
      tokenName: "",
      userId,
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
      },
      visibleSpaces: [],
      effectiveSummary: {
        permission: "write",
        allowedSpaceIds: "*",
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        denyHardDelete: false,
      },
    };
  }

  it("never replays queued items that lack an ownerScope marker, with or without a bearer token", async () => {
    harness = installWebDomHarness({ url: "https://failclosed.test/", locale: "en-US" });
    const scope = "https://failclosed.test";
    window.localStorage.setItem(
      `inkade:offline-create-queue:v1:${scope}`,
      JSON.stringify([
        {
          id: "offline_create_legacy",
          kind: "create_document",
          workspaceId: "ws_default",
          input: {
            spaceId: "spc_research",
            kind: "article",
            title: "Legacy token hash without owner scope",
            contentMarkdown: "secret body",
            tags: [],
          },
          queuedAt: "2026-12-01T00:00:00.000Z",
          attempts: 0,
          status: "pending",
          ownerTokenHash: "aaaaaaaaaaaaaaaa",
        },
        {
          id: "offline_create_corrupt",
          kind: "create_document",
          workspaceId: "ws_default",
          input: {
            spaceId: "spc_research",
            kind: "article",
            title: "No owner marker at all",
            contentMarkdown: "secret body",
            tags: [],
          },
          queuedAt: "2026-12-01T00:00:01.000Z",
          attempts: 0,
          status: "pending",
        },
      ]),
    );

    let enqueued = 0;
    const engine = {
      enqueueMutationWithProjection: () => {
        enqueued += 1;
        return Promise.resolve({ record: { mutationId: "mut_unowned" }, appliedEntities: [], deletedEntities: [] });
      },
    } as unknown as SyncEngine;

    expect(await drainPendingNewDocCrashSnapshotsToOutbox(scope, engine, "ink_bob_token")).toBe(0);
    expect(await drainPendingNewDocCrashSnapshotsToOutbox(scope, engine)).toBe(0);
    expect(enqueued).toBe(0);
    expect(window.localStorage.getItem(`inkade:offline-create-queue:v1:${scope}`)).not.toBeNull();
  });

  it("binds cookie-session drafts to the cookie principal and blocks replay after a principal switch", async () => {
    harness = installWebDomHarness({ url: "https://cookie-host.test/", locale: "en-US" });
    const scope = "https://cookie-host.test";
    const alice = makeWhoami("usr_alice");
    const bob = makeWhoami("usr_bob");
    const aliceHint = computeSessionPrincipalHint(alice as never);
    const bobHint = computeSessionPrincipalHint(bob as never);
    document.cookie = `${SESSION_HINT_COOKIE_NAME}=${aliceHint}; Path=/; SameSite=Lax`;
    writeCachedSessionSnapshot(
      { initialized: true, hasUsers: true, authMode: "better-auth", allowSignup: true, workspace: null },
      alice as never,
      scope,
    );

    const enqueued: SyncMutationOp[] = [];
    const engine = {
      enqueueMutationWithProjection: (input: { readonly op: SyncMutationOp }) => {
        enqueued.push(input.op);
        return Promise.resolve({ record: { mutationId: "mut_c" }, appliedEntities: [], deletedEntities: [] });
      },
    } as unknown as SyncEngine;

    const enqueue = async (key: string) => {
      await enqueueOfflineCreateDocumentDraft(scope, key, {
        spaceId: asSpaceId("spc_research"),
        kind: "article",
        title: key,
        contentMarkdown: `Body ${key}`,
        tags: [],
      });
    };

    await enqueue("cookie_alice_1");
    const stored = JSON.parse(
      window.localStorage.getItem(`inkade:offline-create-queue:v1:${scope}`) ?? "[]",
    ) as Array<{ ownerScope?: string }>;
    expect(stored[0]?.ownerScope).toBe(`cookie:${aliceHint}`);
    expect(await drainPendingNewDocCrashSnapshotsToOutbox(scope, engine)).toBe(1);
    expect(enqueued).toHaveLength(1);

    // Another cookie principal must not be able to drain Alice's queued drafts.
    await enqueue("cookie_alice_2");
    document.cookie = `${SESSION_HINT_COOKIE_NAME}=${bobHint}; Path=/; SameSite=Lax`;
    expect(await drainPendingNewDocCrashSnapshotsToOutbox(scope, engine)).toBe(0);
    expect(enqueued).toHaveLength(1);

    // Returning to the same principal resumes drain into outbox.
    document.cookie = `${SESSION_HINT_COOKIE_NAME}=${aliceHint}; Path=/; SameSite=Lax`;
    expect(await drainPendingNewDocCrashSnapshotsToOutbox(scope, engine)).toBe(1);
    expect(enqueued).toHaveLength(2);

    // A bearer-token principal and an empty cookie jar are equally unable to drain cookie drafts.
    await enqueue("cookie_alice_3");
    document.cookie = `${SESSION_HINT_COOKIE_NAME}=${bobHint}; Path=/; SameSite=Lax`;
    expect(await drainPendingNewDocCrashSnapshotsToOutbox(scope, engine, "ink_bob_token")).toBe(0);
    clearSessionHintCookie();
    expect(await drainPendingNewDocCrashSnapshotsToOutbox(scope, engine)).toBe(0);
    expect(enqueued).toHaveLength(2);
  });

  it("blocks voluntary sign-out inspection when only new-doc-offline-queue has unsynced create records and retains them", async () => {
    harness = installWebDomHarness({ url: "https://queue-guard.test/", locale: "en-US" });
    const scope = "https://queue-guard.test";
    setStoredBearerToken("ink_alice_queue_guard");

    await enqueueOfflineCreateDocumentDraft(scope, "queue_only_doc_1", {
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Queued Offline Creation Only",
      contentMarkdown: "Must never be silently dropped",
      tags: ["queue"],
    });

    // Even with zero new-doc-draft entries, SessionLifecycleController sees createQueueItems >= 1
    expect(listAllPendingNewDocOfflineQueueItems()).toHaveLength(1);
    const report = await beginSessionExitGuard();
    try {
      expect(report.blocked).toBe(true);
      expect(report.totals.createQueueItems).toBe(1);
    } finally {
      cancelSessionExitGuard();
    }

    let exitError: unknown = null;
    try {
      await signOutSession();
    } catch (error) {
      exitError = error;
    }
    expect(exitError).toBeInstanceOf(SessionExitBlockedError);
    expect(listAllPendingNewDocOfflineQueueItems()).toHaveLength(1);
    expect(listAllPendingNewDocOfflineQueueItems()[0]?.item.input.title).toBe(
      "Queued Offline Creation Only",
    );
  });

  it("persists ownerKey on StoredNewDocDraft and prioritizes it in collectWebRevocationDraftCandidates", () => {
    harness = installWebDomHarness({ url: "https://owner-draft.test/", locale: "en-US" });
    const scope = "https://owner-draft.test";
    const aliceToken = "ink_alice_draft_owner";
    const expectedAliceOwnerKey = `tok:${sha256Hex(aliceToken).slice(0, 16)}`;

    setStoredBearerToken(aliceToken);
    writeStoredNewDocDraft(scope, {
      draftKey: "draft_owned_1",
      kind: "article",
      spaceId: asSpaceId("spc_research"),
      title: "Alice Owned Draft",
      contentMarkdown: "Stored with explicit ownerKey",
      tags: [],
      properties: null,
      updatedAt: "2026-12-01T00:00:00.000Z",
    });

    const loaded = readStoredNewDocDraft(scope, "draft_owned_1");
    expect(loaded?.ownerKey).toBe(expectedAliceOwnerKey);

    // Even if another token is later placed in storage before candidate collection,
    // collectWebRevocationDraftCandidates preserves Alice's persisted ownerKey.
    setStoredBearerToken("ink_bob_different_token");
    const candidates = collectWebRevocationDraftCandidates({
      endpoint: scope,
      accountId: "tok:bob",
      sessionId: "tok:bob",
      ownerKey: "tok:bob",
    });
    const ownedCandidate = candidates.find((c) => c.id === "draft:draft_owned_1");
    expect(ownedCandidate?.ownerKey).toBe(expectedAliceOwnerKey);
  });

  it("F-P1-02: buildCreateDocumentInputFromDraft preserves cleanBody for outline docs", () => {
    const built = buildCreateDocumentInputFromDraft({
      spaceId: asSpaceId("spc_research"),
      kind: "outline",
      title: "My Outline",
      contentMarkdown: "- First bullet\n  - Nested bullet",
      tags: ["outline"],
      properties: null,
    });
    expect(built.kind).toBe("outline");
    expect(built.contentMarkdown).toBe("- First bullet\n  - Nested bullet");
  });
});
