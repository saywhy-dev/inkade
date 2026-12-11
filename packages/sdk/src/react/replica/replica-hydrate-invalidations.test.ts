import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentRecord,
} from "@inkade/core";
import { MemoryReplicaStore, type ReplicaSyncMeta } from "@inkade/sync-engine";
import { QueryClient } from "@tanstack/react-query";
import { inkadeQueryKeys } from "../../query-keys.ts";
import {
  hydrateDocumentListsFromReplica,
  hydrateQueryClientFromReplica,
} from "./replica-hydrate.ts";
import { buildReplicaEntityRecord } from "./replica-readers.ts";

const DOC_ID = asDocumentId("doc_hydrate_invalidation");

function makeDoc(title: string, version: number): DocumentRecord {
  return {
    id: DOC_ID,
    workspaceId: asWorkspaceId("ws_hydrate"),
    spaceId: asSpaceId("spc_hydrate"),
    kind: "article",
    title,
    slug: "hydrate-invalidations",
    dailyDate: null,
    contentMarkdown: "# body",
    contentText: "body",
    excerpt: "body",
    version,
    trashedAt: null,
    properties: null,
    tags: [],
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    updatedAt: "2026-12-09T10:00:00.000Z",
    createdAt: "2026-12-09T09:00:00.000Z",
  };
}

async function seedReplica(title: string, version: number): Promise<MemoryReplicaStore> {
  const store = new MemoryReplicaStore("hydrate-invalidations");
  const doc = makeDoc(title, version);
  await store.applyEntriesMonotonic([
    buildReplicaEntityRecord("document", DOC_ID, doc, {
      spaceId: doc.spaceId,
      scopeRootType: "document",
      scopeRootId: DOC_ID,
      version,
      updatedAt: doc.updatedAt,
    }),
  ]);
  return store;
}

describe("hydrateQueryClientFromReplica invalidation budget", () => {
  const SUMMARY_KEY = JSON.stringify(inkadeQueryKeys.workspaceSummary());

  test("one hydrate pass invalidates workspace-summary at most once", async () => {
    const queryClient = new QueryClient();
    const store = await seedReplica("synced", 2);
    await store.putMeta(steadyMeta(9));
    const calls = trackInvalidations(queryClient);

    await hydrateQueryClientFromReplica(queryClient, store, {
      online: true,
      changedDocumentIds: [DOC_ID],
    });

    const summaryCalls = calls.filter((call) => JSON.stringify(call.queryKey) === SUMMARY_KEY);
    expect(summaryCalls).toHaveLength(1);
    const serializedKeys = calls.map((call) => JSON.stringify(call.queryKey));
    expect(new Set(serializedKeys).size).toBe(serializedKeys.length);
  });

  test("an explicit pull delta converges workspace-summary once even before bootstrap metadata", async () => {
    const queryClient = new QueryClient();
    const store = await seedReplica("pulled without meta", 2);
    const calls = trackInvalidations(queryClient);

    await hydrateQueryClientFromReplica(queryClient, store, {
      online: true,
      changedDocumentIds: [DOC_ID],
    });

    const summaryCalls = calls.filter((call) => JSON.stringify(call.queryKey) === SUMMARY_KEY);
    expect(summaryCalls).toHaveLength(1);
  });

  test("intermediate bootstrap passes stay quiet and the steady pass fires counters once", async () => {
    const queryClient = new QueryClient();
    const store = await seedReplica("bootstrapping", 2);
    await store.putMeta(bootstrappingMeta(10));
    await hydrateDocumentListsFromReplica(queryClient, store, { online: false });
    const calls = trackInvalidations(queryClient);

    await hydrateQueryClientFromReplica(queryClient, store, { online: true });
    await hydrateQueryClientFromReplica(queryClient, store, { online: true });
    expect(calls.filter((call) => JSON.stringify(call.queryKey) === SUMMARY_KEY)).toHaveLength(0);

    await store.putMeta(steadyMeta(12));
    await hydrateQueryClientFromReplica(queryClient, store, { online: true });
    expect(calls.filter((call) => JSON.stringify(call.queryKey) === SUMMARY_KEY)).toHaveLength(1);
  });

  test("a poke that carries no document delta re-refetches neither lists nor backlinks nor counters", async () => {
    const queryClient = new QueryClient();
    const store = await seedReplica("already synced", 3);
    await store.putMeta(steadyMeta(20));
    await hydrateQueryClientFromReplica(queryClient, store, { online: true });

    // A local title save writes the authoritative version into QueryCache, then pokes sync; the
    // following pull carries the exact same version.
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), makeDoc("already synced", 3));
    const calls = trackInvalidations(queryClient);

    await hydrateQueryClientFromReplica(queryClient, store, { online: true });

    const refetched = calls.filter((call) => call.refetchType !== "none");
    expect(refetched).toEqual([]);
  });
});

interface InvalidationCall {
  readonly queryKey: readonly unknown[];
  readonly refetchType: string | undefined;
}

function trackInvalidations(queryClient: QueryClient): InvalidationCall[] {
  const calls: InvalidationCall[] = [];
  const original = queryClient.invalidateQueries.bind(queryClient);
  queryClient.invalidateQueries = (filters, options) => {
    calls.push({ queryKey: filters?.queryKey ?? [], refetchType: filters?.refetchType });
    return original(filters, options);
  };
  return calls;
}

function steadyMeta(lastSeq: number): ReplicaSyncMeta {
  return {
    key: "primary",
    syncEpoch: "epoch_1",
    lastSeq,
    scopeHash: null,
    bootstrapComplete: true,
    bootstrapPhase: "ready",
    bootstrapStartSeq: null,
    bootstrapCursor: null,
    lastChecksumAt: null,
    lastPullAt: null,
    lastPushAt: null,
    serverInstanceId: null,
  };
}

function bootstrappingMeta(lastSeq: number): ReplicaSyncMeta {
  return { ...steadyMeta(lastSeq), bootstrapComplete: false, bootstrapPhase: "hot" };
}

