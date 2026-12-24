import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fc from "fast-check";
import { asSpaceId, asWorkspaceId, type SyncMutationOp } from "@inkade/core";
import type { SyncEngine } from "@inkade/sync-engine";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import {
  clearNewDocDraftCreateStarted,
  draftStorageKey,
  hasNewDocDraftCreateStarted,
  markNewDocDraftCreateStarted,
  resolveActiveNewDocDraftKey,
} from "./new-doc-draft-session.ts";
import {
  deriveDeterministicDraftDocumentId,
  drainPendingNewDocCrashSnapshotsToOutbox,
  enqueueOfflineCreateDocumentDraft,
  listAllPendingNewDocOfflineQueueItems,
  OFFLINE_CREATE_QUEUE_PREFIX,
} from "./new-doc-offline-queue.ts";

const WORKSPACE_SCOPE = "http://localhost:3000";
const SPACE_ID = asSpaceId("spc_queue_test");
const WORKSPACE_ID = asWorkspaceId("ws_queue_test");
const AUTH_TOKEN_STORAGE_KEY = "inkade:auth-token";

function createFakeEngine(opts?: {
  readonly failOn?: (op: SyncMutationOp) => Error | null;
  readonly delayMs?: number;
}): {
  readonly engine: SyncEngine;
  readonly enqueuedOps: SyncMutationOp[];
} {
  const enqueuedOps: SyncMutationOp[] = [];
  const engine = {
    enqueueMutationWithProjection: async (input: { readonly op: SyncMutationOp }) => {
      if (opts?.delayMs) await new Promise((resolve) => setTimeout(resolve, opts.delayMs));
      const err = opts?.failOn?.(input.op) ?? null;
      if (err) throw err;
      enqueuedOps.push(input.op);
      return {
        record: { mutationId: `mut_${enqueuedOps.length}` },
        appliedEntities: [],
        deletedEntities: [],
      };
    },
  } as unknown as SyncEngine;
  return { engine, enqueuedOps };
}

describe("apps/web new-doc-offline-queue crash snapshot & single-track outbox drain", () => {
  let harness: WebDomHarness | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ url: WORKSPACE_SCOPE });
  });

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  test("persists deterministic document IDs, drains owner-matched snapshots into SyncEngine outbox, and clears drafts", async () => {
    harness!.window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, "tok_alice_secret");
    harness!.window.localStorage.setItem(
      draftStorageKey(WORKSPACE_SCOPE, "draft-one"),
      JSON.stringify({ title: "First Note" }),
    );
    markNewDocDraftCreateStarted(WORKSPACE_SCOPE, "draft-one");
    expect(hasNewDocDraftCreateStarted(WORKSPACE_SCOPE, "draft-one")).toBe(true);

    await enqueueOfflineCreateDocumentDraft(
      WORKSPACE_SCOPE,
      "draft-one",
      {
        spaceId: SPACE_ID,
        kind: "article",
        title: "First Note",
        contentMarkdown: "# Body stays intact",
        tags: ["offline"],
      },
      WORKSPACE_ID,
    );
    await enqueueOfflineCreateDocumentDraft(
      WORKSPACE_SCOPE,
      "draft-two",
      {
        spaceId: SPACE_ID,
        kind: "article",
        title: "Second Note",
        contentMarkdown: "# Also preserved",
        tags: [],
      },
      WORKSPACE_ID,
    );

    const expectedFirstId = deriveDeterministicDraftDocumentId("draft-one");
    const expectedSecondId = deriveDeterministicDraftDocumentId("draft-two");
    expect(deriveDeterministicDraftDocumentId("draft-one")).toBe(expectedFirstId);
    expect(expectedFirstId).not.toBe(expectedSecondId);

    const { engine, enqueuedOps } = createFakeEngine();
    expect(await drainPendingNewDocCrashSnapshotsToOutbox(WORKSPACE_SCOPE, engine, "tok_alice_secret")).toBe(2);
    expect(enqueuedOps).toHaveLength(2);
    expect(enqueuedOps[0]).toEqual({
      op: "object.upsert",
      entityType: "document",
      entityId: expectedFirstId,
      payload: {
        spaceId: SPACE_ID,
        kind: "article",
        title: "First Note",
        contentMarkdown: "# Body stays intact",
        tags: ["offline"],
      },
    });
    expect(enqueuedOps[1]).toMatchObject({
      op: "object.upsert",
      entityType: "document",
      entityId: expectedSecondId,
    });
    expect(listAllPendingNewDocOfflineQueueItems()).toHaveLength(0);
    expect(harness!.window.localStorage.getItem(draftStorageKey(WORKSPACE_SCOPE, "draft-one"))).toBeNull();
    expect(hasNewDocDraftCreateStarted(WORKSPACE_SCOPE, "draft-one")).toBe(false);
    clearNewDocDraftCreateStarted(WORKSPACE_SCOPE, "draft-one");
  });

  test("F-P1-01 & F-P1-02: drain clears active key; enqueue/drain fail closed without owner identity", async () => {
    const activeKey = resolveActiveNewDocDraftKey(WORKSPACE_SCOPE);
    harness!.window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, "tok_active_drain");
    await enqueueOfflineCreateDocumentDraft(
      WORKSPACE_SCOPE,
      activeKey,
      {
        spaceId: SPACE_ID,
        kind: "article",
        title: "Active Drain",
        contentMarkdown: "Body",
        tags: [],
      },
      WORKSPACE_ID,
    );
    const { engine } = createFakeEngine();
    expect(
      await drainPendingNewDocCrashSnapshotsToOutbox(WORKSPACE_SCOPE, engine, "tok_active_drain"),
    ).toBe(1);
    expect(resolveActiveNewDocDraftKey(WORKSPACE_SCOPE)).not.toBe(activeKey);

    // No owner identity: fail-closed (never writes "local-unscoped")
    harness!.window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    await enqueueOfflineCreateDocumentDraft(
      WORKSPACE_SCOPE,
      "no-owner-draft",
      {
        spaceId: SPACE_ID,
        kind: "article",
        title: "No Owner",
        contentMarkdown: "Should not persist",
        tags: [],
      },
      WORKSPACE_ID,
    );
    expect(listAllPendingNewDocOfflineQueueItems()).toHaveLength(0);
    const rawQueue = harness!.window.localStorage.getItem(`${OFFLINE_CREATE_QUEUE_PREFIX}${WORKSPACE_SCOPE}`);
    expect(rawQueue).toBeNull();
    expect(await drainPendingNewDocCrashSnapshotsToOutbox(WORKSPACE_SCOPE, engine)).toBe(0);
  });

  test("attaches canonical v4 document projection using item.queuedAt when workspaceId is provided and rejects empty spaceId/documentId", async () => {
    harness!.window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, "tok_proj_v4");
    const storageKey = `${OFFLINE_CREATE_QUEUE_PREFIX}${WORKSPACE_SCOPE}`;
    await enqueueOfflineCreateDocumentDraft(
      WORKSPACE_SCOPE,
      "proj-doc",
      {
        spaceId: SPACE_ID,
        kind: "article",
        title: "Projected Title",
        contentMarkdown: "# Projected body",
        tags: ["v4"],
      },
      WORKSPACE_ID,
    );
    const queuedList = JSON.parse(harness!.window.localStorage.getItem(storageKey) ?? "[]") as Array<
      Record<string, unknown>
    >;
    const fixedQueuedAt = "2026-12-21T01:02:03.000Z";
    queuedList[0] = { ...queuedList[0], queuedAt: fixedQueuedAt };
    queuedList.push({
      id: "offline_create_empty_space",
      kind: "create_document",
      input: { spaceId: "", kind: "article", title: "Invalid" },
      ownerScope: queuedList[0]?.ownerScope,
    });
    harness!.window.localStorage.setItem(storageKey, JSON.stringify(queuedList));
    const parsedItems = listAllPendingNewDocOfflineQueueItems();
    expect(parsedItems).toHaveLength(1);
    expect(parsedItems[0]?.item.queuedAt).toBe(fixedQueuedAt);

    // Empty documentId is ignored in favor of deterministic derivation.
    queuedList[0] = { ...queuedList[0], documentId: "" };
    harness!.window.localStorage.setItem(storageKey, JSON.stringify([queuedList[0]]));
    expect(listAllPendingNewDocOfflineQueueItems()[0]?.item.documentId).toBeUndefined();

    const capturedInputs: Array<{ readonly op: SyncMutationOp; readonly projection?: unknown }> = [];
    const engine = {
      enqueueMutationWithProjection: (input: {
        readonly op: SyncMutationOp;
        readonly projection?: unknown;
      }) => {
        capturedInputs.push(input);
        return Promise.resolve({
          record: { mutationId: "mut_proj_1" },
          appliedEntities: [],
          deletedEntities: [],
        });
      },
    } as unknown as SyncEngine;

    expect(
      await drainPendingNewDocCrashSnapshotsToOutbox(WORKSPACE_SCOPE, engine, "tok_proj_v4", {
        workspaceId: WORKSPACE_ID,
      }),
    ).toBe(1);
    expect(capturedInputs).toHaveLength(1);
    expect(capturedInputs[0]?.projection).toMatchObject({
      puts: [
        {
          key: `document:${deriveDeterministicDraftDocumentId("proj-doc")}`,
          entityType: "document",
          entityId: deriveDeterministicDraftDocumentId("proj-doc"),
          spaceId: SPACE_ID,
          scopeRootType: "document",
          scopeRootId: deriveDeterministicDraftDocumentId("proj-doc"),
          syncSeq: 0,
          version: 1,
          updatedAt: fixedQueuedAt,
          data: {
            id: deriveDeterministicDraftDocumentId("proj-doc"),
            workspaceId: WORKSPACE_ID,
            spaceId: SPACE_ID,
            kind: "article",
            title: "Projected Title",
            contentMarkdown: "# Projected body",
            tags: ["v4"],
            version: 1,
            createdAt: fixedQueuedAt,
            updatedAt: fixedQueuedAt,
          },
        },
      ],
    });
  });

  test("retains snapshot on outbox enqueue failure and drains once outbox recovers", async () => {
    harness!.window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, "tok_keep_on_err");
    await enqueueOfflineCreateDocumentDraft(WORKSPACE_SCOPE, "bad-keep", {
      spaceId: SPACE_ID,
      kind: "article",
      title: "Keep Me",
      contentMarkdown: "Important unsaved body",
      tags: ["keep"],
    });

    const failing = createFakeEngine({ failOn: () => new Error("sqlite locked") });
    let drainError: unknown = null;
    try {
      await drainPendingNewDocCrashSnapshotsToOutbox(WORKSPACE_SCOPE, failing.engine, "tok_keep_on_err");
    } catch (err) {
      drainError = err;
    }
    expect(drainError).toBeInstanceOf(Error);
    expect((drainError as Error).message).toContain("sqlite locked");
    const byId = new Map(listAllPendingNewDocOfflineQueueItems().map((e) => [e.draftKey, e.item]));
    expect(byId.get("bad-keep")?.input.contentMarkdown).toBe("Important unsaved body");
    expect("attempts" in (byId.get("bad-keep") ?? {})).toBe(false);
    expect("status" in (byId.get("bad-keep") ?? {})).toBe(false);
    expect("idempotencyKey" in (byId.get("bad-keep") ?? {})).toBe(false);
    expect("workspaceId" in (byId.get("bad-keep") ?? {})).toBe(false);

    // Once outbox recovers, pending owned entry drains cleanly.
    const recovering = createFakeEngine();
    expect(await drainPendingNewDocCrashSnapshotsToOutbox(WORKSPACE_SCOPE, recovering.engine, "tok_keep_on_err")).toBe(1);
    expect(recovering.enqueuedOps).toHaveLength(1);
    expect(listAllPendingNewDocOfflineQueueItems()).toHaveLength(0);
  });

  test("handles malformed entries, enforces single-flight drain, and isolates owners", async () => {
    harness!.window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, "tok_owner_a");
    await enqueueOfflineCreateDocumentDraft(WORKSPACE_SCOPE, "outline-a", {
      spaceId: SPACE_ID,
      kind: "outline",
      title: "Offline Outline",
      contentMarkdown: "- First heading",
      tags: ["outline"],
    });

    const storageKey = `${OFFLINE_CREATE_QUEUE_PREFIX}${WORKSPACE_SCOPE}`;
    const existingRaw = JSON.parse(harness!.window.localStorage.getItem(storageKey) ?? "[]") as unknown[];
    harness!.window.localStorage.setItem(
      storageKey,
      JSON.stringify([
        ...existingRaw,
        null,
        { id: "", kind: "create_document", workspaceId: "ws_1", input: { spaceId: SPACE_ID } },
        { id: "bad", kind: "unknown_kind", workspaceId: "ws_1", input: { spaceId: SPACE_ID } },
        { id: "bad_input", kind: "create_document", workspaceId: "ws_1", input: {} },
      ]),
    );
    expect(listAllPendingNewDocOfflineQueueItems()).toHaveLength(1);

    // Wrong owner cannot drain Owner A's snapshot
    const wrongOwner = createFakeEngine();
    expect(await drainPendingNewDocCrashSnapshotsToOutbox(WORKSPACE_SCOPE, wrongOwner.engine, "tok_owner_b")).toBe(0);
    expect(wrongOwner.enqueuedOps).toHaveLength(0);
    expect(listAllPendingNewDocOfflineQueueItems()).toHaveLength(1);

    // Concurrent drains serialize via single-flight lock and enqueue exactly once
    const ownerA = createFakeEngine({ delayMs: 5 });
    const [countA, countB] = await Promise.all([
      drainPendingNewDocCrashSnapshotsToOutbox(WORKSPACE_SCOPE, ownerA.engine, "tok_owner_a"),
      drainPendingNewDocCrashSnapshotsToOutbox(WORKSPACE_SCOPE, ownerA.engine, "tok_owner_a"),
    ]);
    expect(countA).toBe(1);
    expect(countB).toBe(1);
    expect(ownerA.enqueuedOps).toHaveLength(1);
    expect(listAllPendingNewDocOfflineQueueItems()).toHaveLength(0);
  });

  test("property invariant: arbitrary crash snapshots satisfy deterministic-ID zero-loss conservation across outbox drains", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            draftKey: fc.stringMatching(/^[a-z0-9]{4,12}$/),
            title: fc.string({ minLength: 1, maxLength: 32 }),
            contentMarkdown: fc.string({ minLength: 1, maxLength: 80 }),
            tags: fc.array(fc.stringMatching(/^[a-z0-9]{2,8}$/), { maxLength: 3 }),
            failFirst: fc.boolean(),
          }),
          { minLength: 1, maxLength: 5 },
        ),
        async (draftSpecs) => {
          harness!.reset();
          harness!.window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, "tok_prop_user");

          const uniqueSpecs = draftSpecs.map((spec, idx) => ({
            ...spec,
            uniqueDraftKey: `${spec.draftKey}_${idx}`,
          }));
          const failSet = new Set(
            uniqueSpecs
              .filter((s) => s.failFirst)
              .map((s) => deriveDeterministicDraftDocumentId(s.uniqueDraftKey)),
          );
          for (const spec of uniqueSpecs) {
            await enqueueOfflineCreateDocumentDraft(
              WORKSPACE_SCOPE,
              spec.uniqueDraftKey,
              {
                spaceId: SPACE_ID,
                kind: "article",
                title: spec.title,
                contentMarkdown: spec.contentMarkdown,
                tags: spec.tags,
              },
              WORKSPACE_ID,
            );
          }

          const { engine, enqueuedOps } = createFakeEngine({
            failOn: (op) => {
              if (op.op === "object.upsert" && op.entityType === "document" && failSet.has(op.entityId)) {
                failSet.delete(op.entityId);
                return new Error("transient failure");
              }
              return null;
            },
          });

          for (let round = 0; round < uniqueSpecs.length + 2; round += 1) {
            await drainPendingNewDocCrashSnapshotsToOutbox(WORKSPACE_SCOPE, engine, "tok_prop_user").catch(
              () => undefined,
            );
          }

          expect(listAllPendingNewDocOfflineQueueItems()).toHaveLength(0);
          expect(enqueuedOps).toHaveLength(uniqueSpecs.length);
          const byEntityId = new Map(
            enqueuedOps
              .filter((op): op is Extract<SyncMutationOp, { op: "object.upsert"; entityType: "document" }> =>
                op.op === "object.upsert" && op.entityType === "document",
              )
              .map((op) => [op.entityId, op]),
          );
          for (const spec of uniqueSpecs) {
            const expectedId = deriveDeterministicDraftDocumentId(spec.uniqueDraftKey);
            const op = byEntityId.get(expectedId);
            expect(op).toBeDefined();
            expect(op?.payload.contentMarkdown).toBe(spec.contentMarkdown);
            expect(op?.payload.tags).toEqual(spec.tags);
          }
        },
      ),
      { numRuns: 30 },
    );
  });
});
