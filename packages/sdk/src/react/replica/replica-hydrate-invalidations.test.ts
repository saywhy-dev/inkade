import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityAttachmentId,
  asObjectId,
  asSpaceId,
  asWorkspaceId,
  type AttachmentId,
  type CustomEntityType,
  type DocumentRecord,
  type ObjectBlobRecord,
  type ObjectTypeRecord,
} from "@inkade/core";
import { MemoryReplicaStore, type ReplicaSyncMeta } from "@inkade/sync-engine";
import { type InfiniteData, InfiniteQueryObserver, QueryClient, QueryObserver } from "@tanstack/react-query";
import { inkadeQueryKeys } from "../../query-keys.ts";
import {
  hydrateDocumentListsFromReplica,
  hydrateQueryClientFromReplica,
} from "./replica-hydrate.ts";
import {
  resolveDirtyDelta,
  SYNCED_ENTITY_CACHE_REGISTRY,
} from "./synced-entity-registry.ts";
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
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    sourceUrl: null,
    sourceMeta: null,
    trashGeneration: null,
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
    expect(calls.filter((call) => call.refetchType !== "none")).toEqual([]);

    await store.putMeta(steadyMeta(12));
    await hydrateQueryClientFromReplica(queryClient, store, { online: true });
    expect(calls.filter((call) => JSON.stringify(call.queryKey) === SUMMARY_KEY)).toHaveLength(1);
    expect(
      calls.filter(
        (call) =>
          JSON.stringify(call.queryKey) === JSON.stringify(inkadeQueryKeys.documentsPrefix()) &&
          call.refetchType !== "none",
      ),
    ).toHaveLength(1);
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

  test("defers tasks/documents refetch during hasPendingOutbox and flushes once outbox drains", async () => {
    const queryClient = new QueryClient();
    const store = await seedReplica("delta while pending", 2);
    await store.putMeta(steadyMeta(25));
    const calls = trackInvalidations(queryClient);

    await hydrateQueryClientFromReplica(queryClient, store, {
      online: true,
      hasPendingOutbox: true,
      changedDocumentIds: [DOC_ID],
    });
    const refetchedDuringPending = calls.filter((call) => call.refetchType !== "none");
    expect(refetchedDuringPending).toEqual([]);

    calls.length = 0;
    await hydrateQueryClientFromReplica(queryClient, store, {
      online: true,
      hasPendingOutbox: false,
    });
    expect(calls.some((c) => JSON.stringify(c.queryKey) === JSON.stringify(inkadeQueryKeys.tasksPrefix()) && c.refetchType !== "none")).toBe(true);
    expect(calls.some((c) => JSON.stringify(c.queryKey) === JSON.stringify(inkadeQueryKeys.documentsPrefix()) && c.refetchType !== "none")).toBe(true);
    expect(calls.filter((c) => JSON.stringify(c.queryKey) === SUMMARY_KEY)).toHaveLength(1);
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

describe("Sync V3 object_type, object_blob, and custom:* hydration invalidations", () => {
  test("SYNCED_ENTITY_CACHE_REGISTRY and Delta hydration track object_type, object_blob, and custom:* without full scans", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const store = await seedReplica("v3 custom hydrate", 1);
    const wsId = asWorkspaceId("ws_test");
    const spcId = asSpaceId("spc_test");
    const customType: CustomEntityType = "custom:reading_note";
    const typeRecord: ObjectTypeRecord = {
      workspaceId: wsId,
      typeId: customType,
      name: "Reading Note",
      pluralName: "Reading Notes",
      icon: "table",
      description: "",
      capabilities: ["tags"],
      defaultLayout: "table",
      builtIn: false,
      allowAgentWrite: false,
      version: 1,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      deletedAt: null,
    };
    const objId = asObjectId("obj_custom_1");
    const blobId = "att_custom_1" as AttachmentId;
    const blobRecord: ObjectBlobRecord = {
      id: asEntityAttachmentId("eat_custom_1"),
      workspaceId: wsId,
      spaceId: spcId,
      objectType: customType,
      objectId: objId,
      blobId,
      role: "inline",
      source: "explicit",
      sourceRefId: "",
      createdAt: "2026-12-01T00:00:00.000Z",
      deletedAt: null,
    };
    await store.applyEntriesMonotonic([
      {
        key: `object_type:${customType}`,
        entityType: "object_type",
        entityId: customType,
        spaceId: null,
        scopeRootType: null,
        scopeRootId: null,
        syncSeq: 2,
        version: 1,
        updatedAt: typeRecord.updatedAt,
        data: typeRecord,
      },
      {
        key: `${customType}:${objId}`,
        entityType: customType,
        entityId: objId,
        spaceId: spcId,
        scopeRootType: customType,
        scopeRootId: objId,
        syncSeq: 3,
        version: 1,
        updatedAt: typeRecord.updatedAt,
        data: { id: objId, typeId: customType, title: "Deep Work" },
      },
      {
        key: `object_blob:${blobRecord.id}`,
        entityType: "object_blob",
        entityId: blobRecord.id,
        spaceId: spcId,
        scopeRootType: customType,
        scopeRootId: objId,
        syncSeq: 4,
        version: 1,
        updatedAt: blobRecord.createdAt,
        data: blobRecord,
      },
    ]);
    await store.putMeta(steadyMeta(4));

    const activeEntitiesKey = inkadeQueryKeys.entitiesQuery({ entityTypes: [customType] });
    const inactiveAttKey = inkadeQueryKeys.entityAttachments({ entityType: customType });
    queryClient.setQueryData(inactiveAttKey, []);
    const obs = new QueryObserver(queryClient, {
      queryKey: activeEntitiesKey,
      queryFn: () => ({ items: [], nextCursor: null, hasMore: false }),
    });
    const unsub = obs.subscribe(() => undefined);

    const dirty = await resolveDirtyDelta({
      delta: {
        upserts: [
          { entityType: "object_type", entityId: customType },
          { entityType: customType, entityId: objId },
          { entityType: "object_blob", entityId: blobRecord.id },
        ],
      },
      replicaStore: store,
      hasOutlineOrDailyQueries: false,
    });
    expect(dirty.dirtyTypes.has("object_type")).toBe(true);
    expect(dirty.dirtyTypes.has("object_blob")).toBe(true);
    expect(dirty.dirtyTypes.has(customType)).toBe(true);
    expect(SYNCED_ENTITY_CACHE_REGISTRY.document.collectionTokens).toContain("document");

    const calls = trackInvalidations(queryClient);
    await hydrateQueryClientFromReplica(queryClient, store, {
      online: true,
      delta: {
        upserts: [
          { entityType: "object_type", entityId: customType },
          { entityType: customType, entityId: objId },
          { entityType: "object_blob", entityId: blobRecord.id },
        ],
      },
    });
    unsub();

    expect(
      calls.some((c) => JSON.stringify(c.queryKey) === JSON.stringify(inkadeQueryKeys.entitiesQueryPrefix())),
    ).toBe(true);
    expect(queryClient.getQueryState(inactiveAttKey)?.isInvalidated).toBe(true);
  });

  test("replica hydration invalidation passes cancelRefetch:false and keeps active fetchNextPage page 2", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const store = await seedReplica("hydrated doc", 2);
    await store.putMeta(steadyMeta(2));

    const trashKey = [...inkadeQueryKeys.documents({ trashedOnly: true }), "infinite"] as const;
    let releasePage2!: () => void;
    let page2Started!: () => void;
    const page2StartedPromise = new Promise<void>((resolve) => {
      page2Started = resolve;
    });
    const page2Gate = new Promise<void>((resolve) => {
      releasePage2 = resolve;
    });

    interface TrashTestPage {
      readonly documents: ReadonlyArray<{ readonly id: string }>;
      readonly total: number;
      readonly hasMore: boolean;
    }

    const observer = new InfiniteQueryObserver<
      TrashTestPage,
      Error,
      InfiniteData<TrashTestPage, number>,
      typeof trashKey,
      number
    >(queryClient, {
      queryKey: trashKey,
      initialPageParam: 0,
      queryFn: async ({ pageParam, signal }) => {
        if (pageParam === 0) {
          return { documents: [{ id: "d1" }], total: 2, hasMore: true };
        }
        page2Started();
        await page2Gate;
        if (signal.aborted) throw new Error("aborted");
        return { documents: [{ id: "d2" }], total: 2, hasMore: false };
      },
      getNextPageParam: (last, all) => (last.hasMore ? all.length : undefined),
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await observer.refetch();

    const cancelOptions: Array<boolean | undefined> = [];
    const origInv = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = (filters, opts) => {
      if (JSON.stringify(filters?.queryKey) === JSON.stringify(inkadeQueryKeys.documentsPrefix())) {
        cancelOptions.push(opts?.cancelRefetch);
      }
      return origInv(filters, opts);
    };

    const nextPromise = observer.fetchNextPage();
    await page2StartedPromise;

    await hydrateQueryClientFromReplica(queryClient, store, {
      online: true,
      changedDocumentIds: [DOC_ID],
    });
    expect(cancelOptions).toContain(false);

    releasePage2();
    const res = await nextPromise;
    expect(res.data?.pages).toHaveLength(2);
    const data = queryClient.getQueryData<{ readonly pages: ReadonlyArray<{ readonly documents: ReadonlyArray<{ readonly id: string }> }> }>(trashKey);
    expect(data?.pages).toHaveLength(2);
    expect(data?.pages.flatMap((p) => p.documents.map((d) => d.id))).toEqual(["d1", "d2"]);
    unsubscribe();
  });
});

