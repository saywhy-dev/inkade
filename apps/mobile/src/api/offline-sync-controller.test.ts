import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { asDocumentId, asWorkspaceId } from "@inkade/core";
import { InkadeClient, type FetchLike, type WhoAmIScopeResponse } from "@inkade/sdk";
import {
  SqliteOfflineCacheBackend,
  type SqliteBindPrimitive,
  type SqliteDbDriver,
} from "../storage/sqlite-offline-backend.ts";
import { createOfflineFallbackWhoami } from "../store/whoami-cache.ts";
import {
  countOfflineMutationBuckets,
  createOfflineSyncController,
} from "./offline-sync-controller.ts";

const TEST_WHOAMI: WhoAmIScopeResponse = createOfflineFallbackWhoami("token");

function createBunSqliteDriver(): SqliteDbDriver {
  const db = new Database(":memory:");
  return {
    execAsync(source) {
      db.exec(source);
      return Promise.resolve();
    },
    runAsync(source, params) {
      return Promise.resolve(db.query(source).run(...(params as never[])));
    },
    getFirstAsync<T>(source: string, params: readonly SqliteBindPrimitive[]): Promise<T | null> {
      return Promise.resolve((db.query(source).get(...params) as T | undefined) ?? null);
    },
    getAllAsync<T>(source: string, params: readonly SqliteBindPrimitive[]): Promise<T[]> {
      return Promise.resolve(db.query(source).all(...params) as T[]);
    },
  };
}

describe("@inkade/mobile offline-sync-controller", () => {
  test("single-flight lock replays queued mutation only once across concurrent flushOfflineQueueNow calls", async () => {
    const backend = new SqliteOfflineCacheBackend(() => Promise.resolve(createBunSqliteDriver()));
    await backend.putMutation({
      id: "mut_single_flight",
      kind: "update_document",
      workspaceId: asWorkspaceId("ws_1"),
      documentId: asDocumentId("doc_sf_1"),
      queuedAt: "2026-12-01T00:00:00.000Z",
      attempts: 0,
      input: { title: "Single Flight Title", expectedVersion: 1 },
    });

    let fetchCalls = 0;
    let releaseFetch!: () => void;
    const fetchGate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });

    const slowFetch: FetchLike = async () => {
      fetchCalls += 1;
      await fetchGate;
      return new Response(
        JSON.stringify({
          document: { id: "doc_sf_1", title: "Single Flight Title", version: 2 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const syncTransitions: Array<{ syncing: boolean; pending: number; dead: number }> = [];
    let appliedBatches = 0;

    const controller = createOfflineSyncController({
      backend,
      getConnection: () => ({
        status: "connected",
        baseUrl: "http://127.0.0.1:3456",
        authMode: "token",
        token: "tok_sf",
        whoami: TEST_WHOAMI,
      }),
      createClient: (baseUrl, _authMode, token) =>
        new InkadeClient({ baseUrl, ...(token ? { token } : {}), fetch: slowFetch }),
      setSyncState: (syncing, pending, dead) => {
        syncTransitions.push({ syncing, pending, dead });
      },
      onApplied: () => {
        appliedBatches += 1;
      },
    });

    const p1 = controller.flushOfflineQueueNow(false);
    const p2 = controller.flushOfflineQueueNow(false);
    expect(controller.isFlushing()).toBe(true);

    releaseFetch();
    await Promise.all([p1, p2]);

    expect(fetchCalls).toBe(1);
    expect(appliedBatches).toBe(1);
    expect(controller.isFlushing()).toBe(false);
    expect(syncTransitions.at(-1)).toEqual({ syncing: false, pending: 0, dead: 0 });
    expect(await backend.listMutations()).toHaveLength(0);
  });

  test("triggers onConflicts callback on HTTP 409 VERSION_CONFLICT and records dead-letter count", async () => {
    const backend = new SqliteOfflineCacheBackend(() => Promise.resolve(createBunSqliteDriver()));
    await backend.putMutation({
      id: "mut_conflict_409",
      kind: "update_document",
      workspaceId: asWorkspaceId("ws_1"),
      documentId: asDocumentId("doc_409"),
      queuedAt: "2026-12-01T00:00:00.000Z",
      attempts: 0,
      input: { title: "Conflicting Edit", expectedVersion: 1 },
    });

    const conflictIds: string[] = [];
    let nonConflictDeadCalls = 0;
    const syncTransitions: Array<{ syncing: boolean; pending: number; dead: number }> = [];

    const conflictFetch: FetchLike = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: { code: "VERSION_CONFLICT", message: "Stale version" },
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
      );

    const controller = createOfflineSyncController({
      backend,
      getConnection: () => ({
        status: "connected",
        baseUrl: "http://127.0.0.1:3456",
        authMode: "token",
        token: "tok_409",
        whoami: TEST_WHOAMI,
      }),
      createClient: (baseUrl) => new InkadeClient({ baseUrl, fetch: conflictFetch }),
      setSyncState: (syncing, pending, dead) => {
        syncTransitions.push({ syncing, pending, dead });
      },
      onConflicts: (res) => {
        conflictIds.push(...res.conflicts.map((c) => c.mutation.id));
      },
      onDeadLetters: () => {
        nonConflictDeadCalls += 1;
      },
    });

    await controller.flushOfflineQueueNow(false);

    expect(conflictIds).toEqual(["mut_conflict_409"]);
    expect(nonConflictDeadCalls).toBe(0);
    expect(syncTransitions.at(-1)).toEqual({ syncing: false, pending: 0, dead: 1 });
  });

  test("resets isSyncingQueue to false in finally and releases lock when a callback or replay throws", async () => {
    const backend = new SqliteOfflineCacheBackend(() => Promise.resolve(createBunSqliteDriver()));
    await backend.putMutation({
      id: "mut_throw_1",
      kind: "update_document",
      workspaceId: asWorkspaceId("ws_1"),
      documentId: asDocumentId("doc_err"),
      queuedAt: "2026-12-01T00:00:00.000Z",
      attempts: 0,
      input: { title: "Boom", expectedVersion: 1 },
    });

    const syncHistory: boolean[] = [];
    const controller = createOfflineSyncController({
      backend,
      getConnection: () => ({
        status: "connected",
        baseUrl: "http://127.0.0.1:3456",
        authMode: "token",
        token: "tok_err",
        whoami: TEST_WHOAMI,
      }),
      createClient: (baseUrl) =>
        new InkadeClient({
          baseUrl,
          fetch: () =>
            Promise.resolve(
              new Response(JSON.stringify({ document: { id: "doc_err", version: 2 } }), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            ),
        }),
      setSyncState: (syncing) => {
        syncHistory.push(syncing);
      },
      onApplied: () => {
        throw new Error("Simulated query invalidation crash");
      },
    });

    const caught = await controller.flushOfflineQueueNow(false).catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe("Simulated query invalidation crash");
    expect(syncHistory).toContain(true);
    expect(syncHistory.at(-1)).toBe(false);
    expect(controller.isFlushing()).toBe(false);

    expect(
      countOfflineMutationBuckets([
        {
          id: "1",
          kind: "daily_append",
          workspaceId: asWorkspaceId("ws_1"),
          date: "2026-12-01",
          queuedAt: "2026-12-01T00:00:00.000Z",
          attempts: 0,
          status: "pending",
          input: { contentMarkdown: "a" },
        },
        {
          id: "2",
          kind: "daily_append",
          workspaceId: asWorkspaceId("ws_1"),
          date: "2026-12-01",
          queuedAt: "2026-12-01T00:00:00.000Z",
          attempts: 1,
          status: "dead_letter",
          nextRetryAt: null,
          lastError: { status: 400, message: "Bad payload", at: "2026-12-01T00:00:01.000Z" },
          input: { contentMarkdown: "b" },
        },
        {
          id: "3",
          kind: "daily_append",
          workspaceId: asWorkspaceId("ws_1"),
          date: "2026-12-01",
          queuedAt: "2026-12-01T00:00:00.000Z",
          attempts: 1,
          status: "evicted",
          input: { contentMarkdown: "c" },
        },
      ]),
    ).toEqual({ pendingCount: 1, deadLetterCount: 1 });
  });
});
