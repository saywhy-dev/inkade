import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import { createInkadeClient } from "@inkade/sdk";
import { setStoredBearerToken, signOutSession } from "../../lib/api.ts";
import { SessionExitBlockedError } from "../../lib/sync-runtime/session-exit-guard.ts";
import {
  authorizeSessionExitDiscard,
  beginSessionExitGuard,
  cancelSessionExitGuard,
} from "../../lib/sync-runtime/session-exit-guard.ts";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc, makeTestSpace } from "../../test-utils/factories.ts";
import {
  enqueueOfflineCreateDocumentDraft,
  flushPendingNewDocOfflineQueue,
  readStoredNewDocDraft,
  resolveDefaultWritableSpaceId,
  writeStoredNewDocDraft,
} from "./new-doc-draft.ts";

describe("new-doc-draft offline queue single-flight, corrupted storage tolerance, and writable space filtering", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("enforces single-flight lock on concurrent flushPendingNewDocOfflineQueue calls", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const scope = "http://localhost:3456";
    const spaceId = asSpaceId("spc_research");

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

    let createCalls = 0;
    let releaseCreate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });

    const client = createTestInkadeClient();
    client.documents.create = async (input) => {
      createCalls += 1;
      await gate;
      return makeTestDoc({
        id: asDocumentId("doc_flushed_1"),
        spaceId: input.spaceId,
        title: input.title ?? "Untitled",
        contentMarkdown: input.contentMarkdown ?? "",
      });
    };

    const p1 = flushPendingNewDocOfflineQueue(scope, client);
    const p2 = flushPendingNewDocOfflineQueue(scope, client);
    const p3 = flushPendingNewDocOfflineQueue(scope, client);
    releaseCreate();

    const results = await Promise.all([p1, p2, p3]);
    expect(createCalls).toBe(1);
    expect(results).toEqual([1, 1, 1]);
    // Draft is cleared after successful flush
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

    const client = createTestInkadeClient();
    const applied = await flushPendingNewDocOfflineQueue(scope, client);
    expect(applied).toBe(0);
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

      // Even BEFORE sign-out, a client carrying Bob's token must NOT flush Alice's queued item
      const bobPostedBodies: string[] = [];
      const bobClient = createInkadeClient({
        baseUrl: scope,
        token: "ink_bob_other",
        fetch: (_input: string | URL | Request, init?: RequestInit) => {
          bobPostedBodies.push(typeof init?.body === "string" ? init.body : "");
          return Promise.resolve(new Response(JSON.stringify({ id: "doc_bob" }), { status: 201 }));
        },
      });
      const bobFlushed = await flushPendingNewDocOfflineQueue(scope, bobClient);
      expect(bobFlushed).toBe(0);
      expect(bobPostedBodies).toEqual([]);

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
